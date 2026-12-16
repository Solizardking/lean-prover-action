import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveFiles } from '../src/files.mjs';
import { checkSource } from '../src/prover.mjs';

const KEY = 'lpk_' + 'a1B2c3D4'.repeat(4);

function ws() {
  const d = mkdtempSync(join(tmpdir(), 'lpa-'));
  mkdirSync(join(d, 'proofs/sub'), { recursive: true });
  mkdirSync(join(d, '.lake'), { recursive: true });
  writeFileSync(join(d, 'A.lean'), 'theorem a : True := trivial');
  writeFileSync(join(d, 'proofs/B.lean'), 'theorem b : True := trivial');
  writeFileSync(join(d, 'proofs/sub/C.lean'), 'theorem c : True := trivial');
  writeFileSync(join(d, '.lake/skip.lean'), 'x');
  writeFileSync(join(d, 'notes.md'), 'x');
  return d;
}

test('resolveFiles: default dir walk skips .lake and non-lean files', () => {
  assert.deepEqual(resolveFiles('.', ws()).map((f) => f.rel), ['A.lean', 'proofs/B.lean', 'proofs/sub/C.lean']);
});
test('resolveFiles: directory, file and glob inputs', () => {
  const d = ws();
  assert.deepEqual(resolveFiles('proofs', d).map((f) => f.rel), ['proofs/B.lean', 'proofs/sub/C.lean']);
  assert.deepEqual(resolveFiles('A.lean\nproofs/B.lean', d).map((f) => f.rel), ['A.lean', 'proofs/B.lean']);
  assert.deepEqual(resolveFiles('proofs/*.lean', d).map((f) => f.rel), ['proofs/B.lean']);
  assert.deepEqual(resolveFiles('**/*.lean', d).map((f) => f.rel), ['A.lean', 'proofs/B.lean', 'proofs/sub/C.lean']);
});
test('resolveFiles: refuses paths outside the workspace, missing paths and non-lean files', () => {
  const d = ws();
  assert.throws(() => resolveFiles('../etc', d), /escapes/);
  assert.throws(() => resolveFiles('nope.lean', d), /not found/);
  assert.throws(() => resolveFiles('notes.md', d), /not a \.lean/);
});

const deadline = () => Date.now() + 5000;
const reply = (status, body, headers = {}) => async () => new Response(JSON.stringify(body), { status, headers });

test('verified counts only when verified === true', async () => {
  for (const [body, want] of [[{ verified: true }, true], [{ verified: 'true' }, false], [{ verified: false }, false], [{ ok: true }, false]]) {
    const r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: deadline(), fetchImpl: reply(200, body) });
    assert.equal(r.verified, want);
  }
});
test('sends key as Bearer to the endpoint only, with stream false', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return new Response('{"verified":true}'); };
  await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'prove', source: 'src', project: 'mathlib', deadline: deadline(), fetchImpl });
  assert.equal(seen.url, 'https://p.example/v1/prove');
  assert.equal(seen.init.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(JSON.parse(seen.init.body), { source: 'src', project: 'mathlib', stream: false });
});
test('retries on 429 using Retry-After, then succeeds', async () => {
  let n = 0; const waits = [];
  const fetchImpl = async () => (++n < 3 ? new Response('{}', { status: 429, headers: { 'retry-after': '2' } }) : new Response('{"verified":true}'));
  const r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: deadline(), fetchImpl, wait: async (ms) => { waits.push(ms); } });
  assert.equal(r.verified, true); assert.equal(n, 3); assert.deepEqual(waits, [2000, 2000]);
});
test('gives up as busy when the wait would pass the deadline', async () => {
  const fetchImpl = reply(429, {}, { 'retry-after': '30' });
  const r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: Date.now() + 1000, fetchImpl, wait: async () => {} });
  assert.equal(r.status, 'busy'); assert.equal(r.verified, false);
});
test('401/403, 5xx, timeout and network errors never count as verified and do not leak the key', async () => {
  const cases = [reply(401, {}), reply(403, {}), reply(500, { error: 'x' }), async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }, async () => { throw new Error(`boom ${KEY}`); }];
  const want = ['key_rejected', 'key_rejected', 'prover_error', 'timed_out', 'unreachable'];
  for (const [i, fetchImpl] of cases.entries()) {
    const r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: deadline(), fetchImpl });
    assert.equal(r.status, want[i]); assert.equal(r.verified, false); assert.ok(!JSON.stringify(r).includes(KEY));
  }
});

// End to end against a mock prover over HTTP, running the real entrypoint.
async function e2e({ files, verdicts, extraEnv = {} }) {
  const calls = [];
  const srv = createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      const j = JSON.parse(b); calls.push({ url: req.url, auth: req.headers.authorization, j });
      const v = verdicts.shift() ?? { verified: false };
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const d = mkdtempSync(join(tmpdir(), 'lpa-e2e-'));
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  const out = join(d, 'out.txt'); const sum = join(d, 'sum.md');
  writeFileSync(out, ''); writeFileSync(sum, '');
  const { main } = await import('../src/index.mjs');
  const saved = { ...process.env };
  Object.assign(process.env, { GITHUB_WORKSPACE: d, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum, 'INPUT_API-KEY': KEY, INPUT_PATHS: '.', INPUT_MODE: 'verify', INPUT_PROJECT: 'core', INPUT_ENDPOINT: `https://127.0.0.1:${srv.address().port}`, INPUT_TIMEOUT: '30', ...extraEnv });
  return { calls, srv, out, sum, run: () => main(process.env), done: async () => { Object.keys(process.env).forEach((k) => { if (!(k in saved)) delete process.env[k]; }); Object.assign(process.env, saved); await new Promise((r) => srv.close(r)); } };
}

test('entrypoint rejects a bad key, non-https endpoint and bad mode before any request', async () => {
  const t = await e2e({ files: { 'A.lean': 'x' }, verdicts: [], extraEnv: { 'INPUT_API-KEY': 'sk-nope' } });
  await assert.rejects(t.run(), /lpk_/);
  process.env['INPUT_API-KEY'] = KEY; process.env.INPUT_ENDPOINT = 'http://prover.example';
  await assert.rejects(t.run(), /https/);
  process.env.INPUT_ENDPOINT = 'https://prover.example'; process.env.INPUT_MODE = 'deploy';
  await assert.rejects(t.run(), /mode/);
  assert.equal(t.calls.length, 0);
  await t.done();
});

test('entrypoint end to end: one pass, one fail -> outputs, summary, error exit, key never printed', async () => {
  const t = await e2e({ files: { 'A.lean': 'theorem a : True := trivial', 'B.lean': 'theorem b : False := sorry' }, verdicts: [] });
  const seen = [];
  const fetchImpl = async (url, init) => { if (url.endsWith('/health')) return new Response('{"ok":true}'); seen.push({ url, auth: init.headers.authorization }); return new Response(JSON.stringify({ verified: seen.length === 1 })); };
  const logs = []; const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
  process.env.INPUT_ENDPOINT = 'https://prover.example';
  let err;
  try { await (await import('../src/index.mjs')).main(process.env, { fetchImpl }); } catch (e) { err = e; } finally { console.log = orig; }
  assert.match(err.message, /1 of 2/);
  assert.equal(seen.length, 2); assert.ok(seen.every((c) => c.url === 'https://prover.example/v1/verify' && c.auth === `Bearer ${KEY}`));
  const out = readFileSync(t.out, 'utf8');
  assert.match(out, /verified=1/); assert.match(out, /failed=1/); assert.match(out, /total=2/);
  const sum = readFileSync(t.sum, 'utf8');
  assert.match(sum, /1\/2 verified/); assert.match(sum, /A\.lean \| ✅ verified/); assert.match(sum, /B\.lean \| ❌ not_verified/);
  assert.ok(logs.some((l) => l.startsWith('::add-mask::')));
  assert.ok(!logs.filter((l) => !l.startsWith('::add-mask::')).join('\n').includes(KEY));
  await t.done();
});

test('entrypoint stops after a rejected key instead of hammering the prover', async () => {
  const t = await e2e({ files: { 'A.lean': 'x', 'B.lean': 'y', 'C.lean': 'z' }, verdicts: [] });
  let n = 0;
  const fetchImpl = async (url) => { if (url.endsWith('/health')) return new Response('{"ok":true}'); n++; return new Response('{}', { status: 401 }); };
  const orig = console.log; console.log = () => {}; process.env.INPUT_ENDPOINT = 'https://prover.example';
  try { await (await import('../src/index.mjs')).main(process.env, { fetchImpl }).catch(() => {}); } finally { console.log = orig; }
  assert.equal(n, 1);
  await t.done();
});

// --- Added for Marketplace readiness ---
import { symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseRetryAfter } from '../src/prover.mjs';

test('symlinks that leave the workspace are refused or skipped', () => {
  const outside = mkdtempSync(join(tmpdir(), 'lpa-out-'));
  writeFileSync(join(outside, 'secret.lean'), 'theorem s : True := trivial');
  const d = ws();
  symlinkSync(join(outside, 'secret.lean'), join(d, 'link.lean'));
  symlinkSync(outside, join(d, 'outdir'));
  symlinkSync(join(d, 'A.lean'), join(d, 'inside.lean')); // stays inside: allowed
  assert.throws(() => resolveFiles('link.lean', d), /symlink/);
  assert.throws(() => resolveFiles('outdir', d), /symlink/);
  assert.throws(() => resolveFiles('outdir/secret.lean', d), /symlink/);
  const want = ['A.lean', 'inside.lean', 'proofs/B.lean', 'proofs/sub/C.lean'];
  assert.deepEqual(resolveFiles('.', d).map((f) => f.rel), want);
  assert.deepEqual(resolveFiles('**/*.lean', d).map((f) => f.rel), want);
});

test('Retry-After: seconds and HTTP-date', () => {
  const now = Date.parse('2026-12-16T19:00:00Z');
  assert.equal(parseRetryAfter('2', now), 2000);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 19:00:20 GMT', now), 20000);
  assert.equal(parseRetryAfter('Wed, 16 Dec 2026 18:59:00 GMT', now), 0);
  assert.equal(parseRetryAfter('soon', now), null);
  assert.equal(parseRetryAfter(null, now), null);
});

test('503 (waking up) is retried; redirects are not followed; retries are capped', async () => {
  let n = 0; const waits = [];
  const fetchImpl = async (u, init) => { assert.equal(init.redirect, 'manual'); return ++n < 2 ? new Response('', { status: 503 }) : new Response('{"verified":true}'); };
  let r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: Date.now() + 120_000, fetchImpl, wait: async (ms) => waits.push(ms) });
  assert.equal(r.verified, true); assert.equal(waits.length, 1);
  r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: deadline(), fetchImpl: async () => new Response('', { status: 301, headers: { location: 'http://evil.example' } }) });
  assert.equal(r.verified, false); assert.match(r.detail, /redirect/);
  let calls = 0;
  r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: Date.now() + 3_600_000, fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '1' } }); }, wait: async () => {} });
  assert.equal(r.status, 'busy'); assert.equal(calls, 11);
  calls = 0;
  r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: Date.now() + 3_600_000, maxRetries: 2, fetchImpl: async () => { calls++; return new Response('', { status: 429 }); }, wait: async () => {} });
  assert.equal(r.status, 'busy'); assert.equal(calls, 3);
});

test('chat-completion output is never treated as verified', async () => {
  const chat = { object: 'chat.completion', choices: [{ message: { role: 'assistant', content: 'theorem t : True := trivial' } }] };
  const r = await checkSource({ endpoint: 'https://p.example', apiKey: KEY, route: 'verify', source: 'x', project: 'core', deadline: deadline(), fetchImpl: reply(200, chat) });
  assert.equal(r.verified, false);
});

test('CLI entrypoint runs from a path containing spaces', () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'lpa sp '));
  mkdirSync(join(dir, 'src'));
  for (const f of ['index.mjs', 'files.mjs', 'prover.mjs', 'start.mjs']) writeFileSync(join(dir, 'src', f), readFileSync(join(src, f)));
  const res = spawnSync(process.execPath, [join(dir, 'src', 'index.mjs')], { encoding: 'utf8', env: { ...process.env, 'INPUT_API-KEY': '' } });
  assert.equal(res.status, 1);
  assert.match(res.stdout, /api-key/);
});
