import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureProver } from '../src/start.mjs';

const KEY = 'lpk_' + 'a1B2c3D4'.repeat(4);
const TOKEN = 'fo1_test-token-do-not-leak';
const EP = 'https://prover.example';
const FLY = 'https://api.machines.dev/v1/apps/musebook-prover/machines';

const okHealth = () => new Response('{"ok":true,"model_configured":true}');
const downHealth = () => new Response('{"ok":false}', { status: 503 });

/**
 * A fetch mock routing three surfaces: the prover /health (answers down
 * until `state.up` flips, or per `health` override), the Fly Machines API
 * (records calls, serves `machines`), and everything else (throws).
 */
function mockFetch({ machines = [], flyStatus = 200, health } = {}) {
  const calls = [];
  const state = { up: false };
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url, auth: init.headers?.authorization });
    if (url === `${EP}/health`) return health ? health(state) : (state.up ? okHealth() : downHealth());
    if (url.startsWith('https://api.machines.dev')) {
      if (flyStatus !== 200) return new Response('{}', { status: flyStatus });
      if (method === 'GET' && url === FLY) return new Response(JSON.stringify(machines));
      if (method === 'POST' && url.startsWith(`${FLY}/`) && url.endsWith('/start')) { state.up = true; return new Response('{}'); }
      throw new Error(`unexpected Fly call ${method} ${url}`);
    }
    throw new Error(`unexpected call ${method} ${url}`);
  };
  return { calls, state, fetchImpl, flyCalls: () => calls.filter((c) => c.url.startsWith('https://api.machines.dev')) };
}

const base = (m, extra = {}) => ({ endpoint: EP, flyApp: 'musebook-prover', fetchImpl: m.fetchImpl, wait: async () => {}, ...extra });

test('health ok -> no Fly calls, nothing started', async () => {
  const m = mockFetch({ health: () => okHealth() });
  const r = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN }));
  assert.equal(r.started, false);
  assert.equal(m.flyCalls().length, 0);
});

test('health down + no token -> clear failure, no Fly calls', async () => {
  const m = mockFetch();
  await assert.rejects(ensureProver(base(m, { mode: 'auto' })), /no fly-api-token was provided/);
  assert.equal(m.flyCalls().length, 0);
});

test('health down + start-prover never -> clear failure even with a token, no Fly calls', async () => {
  const m = mockFetch();
  await assert.rejects(ensureProver(base(m, { mode: 'never', flyToken: TOKEN })), /start-prover is 'never'/);
  assert.equal(m.flyCalls().length, 0);
});

test('health down + token -> stopped machines started, started ones skipped, health polled until ok', async () => {
  const m = mockFetch({ machines: [{ id: 'm1', state: 'stopped' }, { id: 'm2', state: 'started' }, { id: 'm3', state: 'suspended' }] });
  const r = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN }));
  assert.equal(r.started, true);
  const fly = m.flyCalls();
  assert.equal(fly[0].method, 'GET'); assert.equal(fly[0].url, FLY); assert.equal(fly[0].auth, `Bearer ${TOKEN}`);
  const starts = fly.filter((c) => c.method === 'POST').map((c) => c.url);
  assert.deepEqual(starts, [`${FLY}/m1/start`, `${FLY}/m3/start`]);
  assert.ok(m.calls.filter((c) => c.url === `${EP}/health`).length >= 2); // initial check + poll
});

test('always mode starts machines even when health already answers ok', async () => {
  const m = mockFetch({ health: () => okHealth(), machines: [{ id: 'm1', state: 'stopped' }] });
  const r = await ensureProver(base(m, { mode: 'always', flyToken: TOKEN }));
  assert.equal(r.started, true);
  assert.deepEqual(m.flyCalls().map((c) => c.method), ['GET', 'POST']);
});

test('Fly 403 -> stops at once, no start attempted, token not in the error', async () => {
  const m = mockFetch({ flyStatus: 403, machines: [{ id: 'm1', state: 'stopped' }] });
  const err = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN })).catch((e) => e);
  assert.match(err.message, /Fly rejected the fly-api-token \(HTTP 403\)/);
  assert.ok(!err.message.includes(TOKEN));
  assert.equal(m.flyCalls().filter((c) => c.method === 'POST').length, 0);
});

test('Fly app with no machines -> clear failure', async () => {
  const m = mockFetch({ machines: [] });
  await assert.rejects(ensureProver(base(m, { mode: 'auto', flyToken: TOKEN })), /has no machines/);
});

test('machines started but health never ok -> start-timeout failure', async () => {
  const m = mockFetch({ health: () => downHealth(), machines: [{ id: 'm1', state: 'stopped' }] });
  let t = 1_000_000;
  const err = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN, timeoutSec: 10, now: () => t, wait: async (ms) => { t += ms; } })).catch((e) => e);
  assert.match(err.message, /did not answer ok within 10 seconds/);
});

// End to end through the real entrypoint, with one routing mock for all HTTP.
async function e2eMain(fetchImpl, extraEnv = {}) {
  const d = mkdtempSync(join(tmpdir(), 'lpa-start-'));
  writeFileSync(join(d, 'A.lean'), 'theorem a : True := trivial');
  const out = join(d, 'out.txt'); const sum = join(d, 'sum.md');
  writeFileSync(out, ''); writeFileSync(sum, '');
  const saved = { ...process.env };
  Object.assign(process.env, {
    GITHUB_WORKSPACE: d, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum,
    'INPUT_API-KEY': KEY, INPUT_PATHS: '.', INPUT_MODE: 'verify', INPUT_PROJECT: 'core',
    INPUT_ENDPOINT: EP, INPUT_TIMEOUT: '30', 'INPUT_START-TIMEOUT': '30', ...extraEnv,
  });
  const { main } = await import('../src/index.mjs');
  const logs = [];
  const run = async () => {
    const orig = console.log; console.log = (...a) => logs.push(a.join(' '));
    try { await main(process.env, { fetchImpl, wait: async () => {} }); } finally { console.log = orig; }
  };
  const restore = () => { Object.keys(process.env).forEach((k) => { if (!(k in saved)) delete process.env[k]; }); Object.assign(process.env, saved); };
  return { out, logs, run, restore };
}

test('entrypoint: prover down + fly token -> action starts it, then verifies the file', async () => {
  const m = mockFetch({ machines: [{ id: 'm1', state: 'stopped' }] });
  const verifyCalls = [];
  const fetchImpl = async (url, init) => {
    if (url === `${EP}/v1/verify`) { verifyCalls.push(url); return new Response('{"verified":true}'); }
    return m.fetchImpl(url, init);
  };
  const t = await e2eMain(fetchImpl, { 'INPUT_FLY-API-TOKEN': TOKEN });
  await t.run();
  assert.deepEqual(verifyCalls, [`${EP}/v1/verify`]);
  assert.ok(m.flyCalls().some((c) => c.method === 'POST' && c.url === `${FLY}/m1/start`));
  assert.match(readFileSync(t.out, 'utf8'), /verified=1/);
  assert.ok(t.logs.some((l) => l === `::add-mask::${TOKEN}`));
  assert.ok(!t.logs.filter((l) => !l.startsWith('::add-mask::')).join('\n').includes(TOKEN));
  t.restore();
});

test('entrypoint: Fly 403 -> action stops before any verify call', async () => {
  const m = mockFetch({ flyStatus: 403, machines: [{ id: 'm1', state: 'stopped' }] });
  let verifyCalls = 0;
  const fetchImpl = async (url, init) => {
    if (url === `${EP}/v1/verify`) { verifyCalls += 1; return new Response('{"verified":true}'); }
    return m.fetchImpl(url, init);
  };
  const t = await e2eMain(fetchImpl, { 'INPUT_FLY-API-TOKEN': TOKEN });
  await assert.rejects(t.run(), /Fly rejected the fly-api-token \(HTTP 403\)/);
  assert.equal(verifyCalls, 0);
  t.restore();
});

test('entrypoint: prover down + no fly token -> clear failure before any verify call', async () => {
  const m = mockFetch();
  let verifyCalls = 0;
  const fetchImpl = async (url, init) => {
    if (url === `${EP}/v1/verify`) { verifyCalls += 1; return new Response('{"verified":true}'); }
    return m.fetchImpl(url, init);
  };
  const t = await e2eMain(fetchImpl);
  await assert.rejects(t.run(), /no fly-api-token was provided/);
  assert.equal(verifyCalls, 0);
  t.restore();
});

// ---- Review fixes: bounded Fly requests, and machines already starting ----

/** Fly mock whose machine list changes over time: `states[n]` is the list returned by the n-th GET. */
function flySequence(states, { startStatus = () => 200 } = {}) {
  const calls = [];
  const state = { up: false, lists: 0 };
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url, signal: init.signal });
    if (url === `${EP}/health`) return state.up ? okHealth() : downHealth();
    if (method === 'GET' && url === FLY) {
      const s = states[Math.min(state.lists, states.length - 1)];
      state.lists += 1;
      return new Response(JSON.stringify(s));
    }
    if (method === 'POST' && url.endsWith('/start')) {
      const id = url.slice(FLY.length + 1, -'/start'.length);
      const st = startStatus(id);
      if (st !== 200) return new Response('{}', { status: st });
      state.up = true;
      return new Response('{}');
    }
    throw new Error(`unexpected call ${method} ${url}`);
  };
  return { calls, state, fetchImpl, flyCalls: () => calls.filter((c) => c.url.startsWith('https://api.machines.dev')) };
}

const clock = () => { let t = 1_000_000; return { now: () => t, wait: async (ms) => { t += ms; } }; };

test('every Fly request carries an abort signal', async () => {
  const m = flySequence([[{ id: 'm1', state: 'stopped' }]]);
  await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN }));
  const fly = m.flyCalls();
  assert.ok(fly.length >= 2);
  for (const c of fly) assert.ok(c.signal instanceof AbortSignal, `${c.method} ${c.url} has no abort signal`);
});

test('Fly request that never answers -> clear timeout error', async () => {
  const fetchImpl = (url, init = {}) => {
    if (url === `${EP}/health`) return Promise.resolve(downHealth());
    return new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
    });
  };
  const err = await ensureProver({ endpoint: EP, flyApp: 'musebook-prover', mode: 'auto', flyToken: TOKEN, flyTimeoutMs: 50, fetchImpl }).catch((e) => e);
  assert.match(err.message, /Fly Machines API did not answer within 0.1 seconds \(GET \/v1\/apps\/musebook-prover\/machines\)/);
  assert.ok(!err.message.includes(TOKEN));
});

test('Fly response whose body stalls -> clear timeout error', async () => {
  const fetchImpl = async (url, init = {}) => {
    if (url === `${EP}/health`) return downHealth();
    return {
      ok: true, status: 200,
      text: () => new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason));
      }),
    };
  };
  const err = await ensureProver({ endpoint: EP, flyApp: 'musebook-prover', mode: 'auto', flyToken: TOKEN, flyTimeoutMs: 50, fetchImpl }).catch((e) => e);
  assert.match(err.message, /Fly Machines API did not answer within 0.1 seconds/);
});

test('machine already starting -> no second start request, waits until started, then health', async () => {
  const m = flySequence([
    [{ id: 'm1', state: 'starting' }],
    [{ id: 'm1', state: 'starting' }],
    [{ id: 'm1', state: 'started' }],
  ]);
  m.state.up = false;
  const orig = m.fetchImpl;
  let polls = 0;
  m.fetchImpl = async (url, init) => { if (url === `${EP}/health` && m.state.lists >= 3) m.state.up = true; return orig(url, init); };
  const r = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN, ...clock() }));
  assert.equal(r.started, true);
  assert.equal(m.flyCalls().filter((c) => c.method === 'POST').length, 0);
  assert.ok(m.state.lists >= 3);
});

test('machine already replacing -> no start request, waits until started', async () => {
  const m = flySequence([[{ id: 'm1', state: 'replacing' }], [{ id: 'm1', state: 'started' }]]);
  const orig = m.fetchImpl;
  m.fetchImpl = async (url, init) => { if (url === `${EP}/health` && m.state.lists >= 2) m.state.up = true; return orig(url, init); };
  await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN, ...clock() }));
  assert.equal(m.flyCalls().filter((c) => c.method === 'POST').length, 0);
});

test('machine stopping -> waits until stopped, then starts it once', async () => {
  const m = flySequence([
    [{ id: 'm1', state: 'stopping' }],
    [{ id: 'm1', state: 'stopped' }],
    [{ id: 'm1', state: 'started' }],
  ]);
  await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN, ...clock() }));
  assert.deepEqual(m.flyCalls().filter((c) => c.method === 'POST').map((c) => c.url), [`${FLY}/m1/start`]);
});

test('machine stuck starting -> start-timeout failure, no start request', async () => {
  const m = flySequence([[{ id: 'm1', state: 'starting' }]]);
  const err = await ensureProver(base(m, { mode: 'auto', flyToken: TOKEN, timeoutSec: 10, ...clock() })).catch((e) => e);
  assert.match(err.message, /did not reach 'started' within 10 seconds \(m1=starting\)/);
  assert.equal(m.flyCalls().filter((c) => c.method === 'POST').length, 0);
});

test('start rejected because the machine began starting meanwhile -> not fatal', async () => {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    if (url === EP + '/health') return n >= 2 ? okHealth() : downHealth();
    if (method === 'GET' && url === FLY) { n += 1; return new Response(JSON.stringify([{ id: 'm1', state: n === 1 ? 'stopped' : n === 2 ? 'starting' : 'started' }])); }
    if (method === 'POST') return new Response('{}', { status: 412 });
    throw new Error('unexpected');
  };
  const r = await ensureProver({ endpoint: EP, flyApp: 'musebook-prover', mode: 'auto', flyToken: TOKEN, fetchImpl, ...clock() });
  assert.equal(r.started, true);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
});

test('start rejected and machine still stopped -> error', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url });
    if (url === `${EP}/health`) return downHealth();
    if (method === 'GET' && url === FLY) return new Response(JSON.stringify([{ id: 'm1', state: 'stopped' }]));
    if (method === 'POST') return new Response('{}', { status: 500 });
    throw new Error('unexpected');
  };
  await assert.rejects(ensureProver({ endpoint: EP, flyApp: 'musebook-prover', mode: 'auto', flyToken: TOKEN, fetchImpl, ...clock() }), /answered HTTP 500 on POST/);
});

test('all machines destroyed -> clear failure', async () => {
  const m = flySequence([[{ id: 'm1', state: 'destroyed' }]]);
  await assert.rejects(ensureProver(base(m, { mode: 'auto', flyToken: TOKEN })), /is destroyed/);
});
