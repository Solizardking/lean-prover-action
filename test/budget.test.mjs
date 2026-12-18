import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/index.mjs';

function fixture(t, budget, sources, replies = [], options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'leanlab-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (let i = 0; i < sources.length; i++) writeFileSync(join(dir, i + '.lean'), sources[i]);
  const calls = [];
  const env = { GITHUB_WORKSPACE: dir, GITHUB_OUTPUT: join(dir, 'outputs'), 'INPUT_API-KEY': 'lpk_mock_prover_test_only_abc', ...options };
  if (budget !== undefined) env['INPUT_MAX-REQUESTS'] = budget;
  const deps = { wait: async () => {}, fetchImpl: async (url, init) => {
    calls.push([url, init?.method ?? 'GET']);
    if (url.endsWith('/health')) return Response.json({ ok: true });
    assert.ok(replies.length, 'unexpected proof POST');
    return replies.shift();
  } };
  return { calls, run: () => main(env, deps), outputs: () => Object.fromEntries(readFileSync(env.GITHUB_OUTPUT, 'utf8').trim().split('\n').map((l) => l.split('='))) };
}

test('too-small budget and oversized input fail before any network call', async (t) => {
  const a = fixture(t, '1', ['a', 'b']);
  await assert.rejects(a.run(), /below the 2 matched files/);
  assert.deepEqual(a.calls, []);
  const b = fixture(t, '2', ['a', 'é'.repeat(30_001)]);
  await assert.rejects(b.run(), /60000-byte limit/);
  assert.deepEqual(b.calls, []);
});

test('proof POSTs and retry attempts share a fail-closed budget', async (t) => {
  const a = fixture(t, '2', ['a', 'b'], [new Response('', { status: 503 }), Response.json({ verified: true })]);
  await assert.rejects(a.run(), /1 of 2/);
  assert.deepEqual(a.calls.map(([, method]) => method), ['GET', 'POST', 'POST']);
  assert.deepEqual(a.outputs(), { requests: '2', verified: '1', failed: '1', total: '2' });
});

test('default keeps existing behavior and calls prover for each file', async (t) => {
  const a = fixture(t, undefined, ['same', 'same'], [Response.json({ verified: true }), Response.json({ verified: true })]);
  await a.run();
  assert.deepEqual(a.outputs(), { requests: '2', verified: '2', failed: '0', total: '2' });
});

test('model text still cannot pass in prove mode', async (t) => {
  const a = fixture(t, '1', ['a'], [Response.json({ output: 'looks correct' })], { INPUT_MODE: 'prove' });
  await assert.rejects(a.run(), /1 of 1/);
  assert.equal(a.outputs().verified, '0');
  assert.match(a.calls[1][0], /\/v1\/prove$/);
});

test('last retryable response fails immediately when the cap is reached', async (t) => {
  const a = fixture(t, '1', ['a'], [new Response('', { status: 429, headers: { 'retry-after': '1' } })]);
  await assert.rejects(a.run(), /1 of 1/);
  assert.equal(a.outputs().requests, '1');
  assert.deepEqual(a.calls.map(([, method]) => method), ['GET', 'POST']);
});
