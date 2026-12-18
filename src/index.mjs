import { readFileSync, appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolveFiles } from './files.mjs';
import { checkSource } from './prover.mjs';
import { ensureProver } from './start.mjs';

const MAX_BYTES = 60_000;
const readInput = (env, name, def = '') => (env[`INPUT_${name.toUpperCase().replace(/ /g, '_')}`] ?? def).trim();
const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const setOutput = (env, k, v) => env.GITHUB_OUTPUT && appendFileSync(env.GITHUB_OUTPUT, `${k}=${v}\n`);
const icon = { verified: '✅', not_verified: '❌', timed_out: '⏱️', busy: '⏳', key_rejected: '🔑', unreachable: '🔌', prover_error: '⚠️', budget_exhausted: '⛔' };

export async function main(env = process.env, deps = {}) {
  const input = (name, fallback) => readInput(env, name, fallback);
  const apiKey = input('api-key');
  if (apiKey) console.log(`::add-mask::${apiKey}`);
  if (!/^lpk_[A-Za-z0-9_-]{16,128}$/.test(apiKey)) throw new Error('api-key must be a prover key starting with lpk_. See the README for the one-time CI key setup (or mint one at https://lean.trading/prover) and store it as a repository secret.');
  const flyToken = input('fly-api-token');
  if (flyToken) console.log(`::add-mask::${flyToken}`);

  const mode = input('mode', 'verify');
  if (mode !== 'verify' && mode !== 'prove') throw new Error('mode must be verify or prove');
  const project = input('project', 'core');
  if (project !== 'core' && project !== 'mathlib') throw new Error('project must be core or mathlib');
  const endpoint = input('endpoint', 'https://prover.clawdcompute.us').replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$/.test(endpoint)) throw new Error('endpoint must be an https origin, for example https://prover.clawdcompute.us');
  const timeoutSec = Number(input('timeout', '300'));
  if (!Number.isFinite(timeoutSec) || timeoutSec < 10 || timeoutSec > 3600) throw new Error('timeout must be between 10 and 3600 seconds');
  const maxRetries = Number(input('max-retries', '10'));
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 50) throw new Error('max-retries must be an integer between 0 and 50');
  const maxFiles = Number(input('max-files', '50'));
  if (!Number.isInteger(maxFiles) || maxFiles < 1) throw new Error('max-files must be a positive integer');
  const budgetInput = input('max-requests', '0');
  const maxRequests = Number(budgetInput);
  if (!/^\d+$/.test(budgetInput) || !Number.isSafeInteger(maxRequests)) throw new Error('max-requests must be a nonnegative safe integer (0 means unlimited)');
  const startProver = input('start-prover', 'auto');
  if (startProver !== 'auto' && startProver !== 'always' && startProver !== 'never') throw new Error('start-prover must be auto, always or never');
  const flyApp = input('fly-app', 'musebook-prover');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(flyApp)) throw new Error('fly-app must be a Fly app name (lowercase letters, digits and dashes)');
  const startTimeoutSec = Number(input('start-timeout', '180'));
  if (!Number.isFinite(startTimeoutSec) || startTimeoutSec < 10 || startTimeoutSec > 3600) throw new Error('start-timeout must be between 10 and 3600 seconds');

  const root = env.GITHUB_WORKSPACE || process.cwd();
  const files = resolveFiles(input('paths', '.') || '.', root);
  if (!files.length) throw new Error('No .lean files matched the paths input.');
  if (files.length > maxFiles) throw new Error(`${files.length} files matched; max-files is ${maxFiles}.`);

  const sources = files.map((f) => ({ ...f, source: readFileSync(f.abs, 'utf8') }));
  const oversized = sources.filter((f) => Buffer.byteLength(f.source, 'utf8') > MAX_BYTES);
  if (oversized.length) throw new Error(`Files exceed the ${MAX_BYTES}-byte limit: ${oversized.map((f) => JSON.stringify(f.rel)).join(', ')}. No files sent.`);
  if (maxRequests && maxRequests < sources.length) throw new Error(`max-requests (${maxRequests}) is below the ${sources.length} matched files. No files sent.`);

  let requests = 0;
  const hasBudget = () => maxRequests === 0 || requests < maxRequests;
  const reserveRequest = () => {
    if (!hasBudget()) return false;
    requests += 1;
    setOutput(env, 'requests', requests);
    return true;
  };
  setOutput(env, 'requests', 0);
  await ensureProver({ endpoint, mode: startProver, flyApp, flyToken, timeoutSec: startTimeoutSec, fetchImpl: deps.fetchImpl, now: deps.now, wait: deps.wait, log: (m) => console.log(m) });

  const results = [];
  for (const f of sources) {
    const now = deps.now ?? Date.now;
    const res = await checkSource({ endpoint, apiKey, route: mode, source: f.source, project, deadline: now() + timeoutSec * 1000, fetchImpl: deps.fetchImpl, now, wait: deps.wait, maxRetries, reserveRequest, hasBudget });
    results.push({ file: f.rel, ...res });
    console.log(`${res.verified ? 'PASS' : 'FAIL'} ${f.rel} (${res.status})`);
    if (!res.verified) console.log(`::error file=${esc(f.rel)}::${esc(`${res.status}: ${res.detail}`)}`);
    if (res.status === 'key_rejected') break; // every other file would fail the same way
  }

  const verified = results.filter((r) => r.verified).length;
  const failed = results.length - verified;
  setOutput(env, 'verified', verified); setOutput(env, 'failed', failed); setOutput(env, 'total', results.length);

  if (env.GITHUB_STEP_SUMMARY) {
    const rows = results.map((r) => `| ${r.file.replace(/\|/g, '\\|')} | ${icon[r.status] ?? ''} ${r.status} |`).join('\n');
    appendFileSync(env.GITHUB_STEP_SUMMARY, `### LEAN Prover (${mode}, ${project})\n\n${verified}/${files.length} verified. Hosted proof requests attempted: ${requests}${maxRequests ? ` / ${maxRequests} allowed` : ''}.\n\n| File | Result |\n| --- | --- |\n${rows}\n\n_A file passes only when the prover reports verified: true. A kernel check of one file is not a security audit of a program._\n`);
  }
  if (failed) throw new Error(`${failed} of ${files.length} file(s) not verified.`);
}

// Compare resolved, percent-encoded URLs so the entrypoint still runs from paths with spaces or symlinks.
function isEntrypoint() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href; } catch { return false; }
}

if (isEntrypoint()) {
  main().catch((e) => { console.log(`::error::${esc(e.message)}`); process.exitCode = 1; });
}
