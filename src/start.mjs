const FLY_API = 'https://api.machines.dev';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Default timeout for one Fly Machines API request, including reading its body. */
export const FLY_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Is the prover answering? Healthy means GET {endpoint}/health returns 2xx
 * with a JSON body whose `ok` is exactly true — the same strictness the
 * action applies to verdicts (verified: true only). Any error, non-2xx or
 * non-JSON answer counts as down.
 */
async function healthOk(endpoint, fetchImpl) {
  try {
    const r = await fetchImpl(`${endpoint}/health`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return false;
    const body = await r.json().catch(() => null);
    return body?.ok === true;
  } catch {
    return false;
  }
}

const isTimeout = (e, signal) => signal.aborted || e?.name === 'TimeoutError' || e?.name === 'AbortError';

/**
 * One Fly Machines API call, bounded by `timeoutMs` for both the request and
 * reading the response body. Returns { status, ok, body }.
 */
async function flyRequest(fetchImpl, flyToken, flyApp, method, path, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  const secs = Math.round(timeoutMs / 100) / 10;
  const timedOut = () => new Error(`The Fly Machines API did not answer within ${secs} seconds (${method} ${path}). Fly may be slow or unreachable; re-run the job, or raise the Fly request timeout.`);
  let r;
  try {
    r = await fetchImpl(`${FLY_API}${path}`, { method, headers: { authorization: `Bearer ${flyToken}` }, signal });
  } catch (e) {
    if (isTimeout(e, signal)) throw timedOut();
    throw new Error(`Could not reach the Fly Machines API (${method} ${path}): ${e?.message ?? e}`);
  }
  if (r.status === 401 || r.status === 403) {
    throw new Error(`Fly rejected the fly-api-token (HTTP ${r.status}) on ${method} ${path}. The token must have access to the '${flyApp}' app. Create a fresh app-scoped token and update the secret; the action stops here rather than retrying.`);
  }
  let text;
  try {
    text = await r.text();
  } catch (e) {
    if (isTimeout(e, signal)) throw timedOut();
    throw new Error(`Could not read the Fly Machines API response (${method} ${path}): ${e?.message ?? e}`);
  }
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { status: r.status, ok: r.ok, body };
}

async function flyOk(fetchImpl, flyToken, flyApp, method, path, timeoutMs) {
  const res = await flyRequest(fetchImpl, flyToken, flyApp, method, path, timeoutMs);
  if (!res.ok) throw new Error(`Fly Machines API answered HTTP ${res.status} on ${method} ${path}.`);
  return res.body;
}

async function listMachines(ctx) {
  const list = await flyOk(ctx.fetchImpl, ctx.flyToken, ctx.flyApp, 'GET', `/v1/apps/${ctx.app}/machines`, ctx.flyTimeoutMs);
  return Array.isArray(list) ? list : (list?.machines ?? []);
}

// Machine states, from Fly's machine lifecycle:
// - stopped / suspended / created: not running; send a start request.
// - started: running; leave it alone.
// - starting / replacing: on the way to running; never send a start request, wait.
// - stopping: on the way to stopped; wait, then start it once it is stopped.
// - destroyed / destroying: gone or going; ignored.
const STARTABLE = new Set(['stopped', 'suspended', 'created']);
const COMING_UP = new Set(['starting', 'replacing']);
const GONE = new Set(['destroyed', 'destroying']);

/**
 * Bring the app's machines up.
 *
 * Startable machines get one start request each. Machines already `starting`
 * (or `replacing`) are not sent another start request. Machines that are
 * `stopping`, or that become startable later, are handled by polling the
 * machine list until every live machine is `started` (or nothing more can be
 * done), bounded by the same `deadline` as the health polling.
 */
async function startMachines(ctx) {
  const { flyApp, endpoint, log } = ctx;
  let machines = await listMachines(ctx);
  if (!machines.length) throw new Error(`Fly app '${flyApp}' has no machines, so there is nothing to start. Deploy the prover first (for example: fly deploy -a ${flyApp}).`);
  const live = (ms) => ms.filter((m) => m?.id && !GONE.has(m.state));
  if (!live(machines).length) throw new Error(`Every machine in Fly app '${flyApp}' is destroyed, so there is nothing to start. Deploy the prover again (for example: fly deploy -a ${flyApp}).`);

  const startRequested = new Set();
  let started = 0;
  let waited = 0;
  for (;;) {
    for (const m of live(machines)) {
      if (!STARTABLE.has(m.state) || startRequested.has(m.id)) continue;
      const path = `/v1/apps/${ctx.app}/machines/${encodeURIComponent(m.id)}/start`;
      const res = await flyRequest(ctx.fetchImpl, ctx.flyToken, flyApp, 'POST', path, ctx.flyTimeoutMs);
      startRequested.add(m.id);
      if (res.ok) { started += 1; continue; }
      if (res.status === 401 || res.status === 403) {
        throw new Error(`Fly rejected the fly-api-token (HTTP ${res.status}) on POST ${path}. The token must have access to the '${flyApp}' app. Create a fresh app-scoped token and update the secret; the action stops here rather than retrying.`);
      }
      // Something else may have started this machine between the list and the
      // start request (another workflow, or Fly autostart). If it is now
      // starting or started, carry on and wait for it instead of failing.
      const fresh = (await listMachines(ctx)).find((x) => x?.id === m.id);
      if (fresh && (fresh.state === 'started' || COMING_UP.has(fresh.state))) continue;
      throw new Error(`Fly Machines API answered HTTP ${res.status} on POST ${path}.`);
    }

    const current = live(machines);
    const pending = current.filter((m) => m.state !== 'started');
    if (!pending.length) break;
    // Machines we asked to start are left to the health polling, as before.
    // Keep polling the machine list only while some machine is still in a
    // transitional state we did not start ourselves, or is stopping.
    const watch = pending.filter((m) => !startRequested.has(m.id));
    if (!watch.length) break;
    if (ctx.now() >= ctx.deadline) {
      const states = pending.map((m) => `${m.id}=${m.state}`).join(', ');
      throw new Error(`Machines in Fly app '${flyApp}' did not reach 'started' within ${ctx.timeoutSec} seconds (${states}). Raise start-timeout, or check the app (fly logs -a ${flyApp}).`);
    }
    if (!waited) {
      log(`Waiting for machine(s) in Fly app '${flyApp}' to finish changing state (${watch.map((m) => `${m.id}=${m.state}`).join(', ')})…`);
    }
    waited += 1;
    await ctx.wait(Math.min(5000, Math.max(250, ctx.deadline - ctx.now())));
    machines = await listMachines(ctx);
  }

  const comingUp = live(machines).filter((m) => COMING_UP.has(m.state)).length;
  log(started
    ? `Started ${started} stopped machine(s) in Fly app '${flyApp}'. Waiting for ${endpoint}/health…`
    : comingUp || waited
      ? `Machine(s) in Fly app '${flyApp}' were already starting; no extra start request sent. Waiting for ${endpoint}/health…`
      : `Every machine in Fly app '${flyApp}' is already started. Waiting for ${endpoint}/health…`);
}

/**
 * Make sure the prover is up before any file is checked.
 *
 * mode 'auto' (default): if /health already answers ok, do nothing — no Fly
 * call is made. Otherwise start the prover. mode 'always': start it even if
 * it looks up. mode 'never': never start; fail if it is down.
 *
 * Starting uses the Fly Machines API with `flyToken`. A 401/403 from Fly is
 * fatal, matching the action's discipline for prover auth failures. Every Fly
 * request is bounded by `flyTimeoutMs` (default 30 s).
 */
export async function ensureProver({ endpoint, mode = 'auto', flyApp, flyToken, timeoutSec = 180, flyTimeoutMs = FLY_REQUEST_TIMEOUT_MS, fetchImpl = globalThis.fetch, now = Date.now, wait = sleep, log = () => {} }) {
  if (mode !== 'always' && (await healthOk(endpoint, fetchImpl))) {
    log(`Prover at ${endpoint} is already answering /health.`);
    return { started: false };
  }
  if (mode === 'never') {
    throw new Error(`The prover at ${endpoint} did not answer /health ok, and start-prover is 'never', so this action will not start it. Start the prover another way, or set start-prover to 'auto'.`);
  }
  if (!flyToken) {
    const why = mode === 'always' ? `start-prover is 'always'` : `the prover at ${endpoint} did not answer /health ok`;
    throw new Error(`Cannot start the prover: ${why}, and no fly-api-token was provided. Add a Fly API token for the '${flyApp}' app as the fly-api-token input (stored as a repository secret), or set start-prover to 'never' if the prover is managed elsewhere.`);
  }
  // One deadline covers bringing machines up and waiting for /health.
  const deadline = now() + timeoutSec * 1000;
  await startMachines({ endpoint, flyApp, flyToken, fetchImpl, log, flyTimeoutMs, now, wait, deadline, timeoutSec, app: encodeURIComponent(flyApp) });
  for (;;) {
    if (await healthOk(endpoint, fetchImpl)) {
      log(`Prover at ${endpoint} is answering /health.`);
      return { started: true };
    }
    if (now() >= deadline) {
      throw new Error(`Started the prover in Fly app '${flyApp}', but ${endpoint}/health did not answer ok within ${timeoutSec} seconds. The machine may still be loading its model — raise start-timeout, or check the app (fly logs -a ${flyApp}).`);
    }
    await wait(Math.min(5000, Math.max(250, deadline - now())));
  }
}
