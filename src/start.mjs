const FLY_API = 'https://api.machines.dev';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function flyRequest(fetchImpl, flyToken, flyApp, method, path) {
  let r;
  try {
    r = await fetchImpl(`${FLY_API}${path}`, { method, headers: { authorization: `Bearer ${flyToken}` } });
  } catch (e) {
    throw new Error(`Could not reach the Fly Machines API (${method} ${path}): ${e?.message ?? e}`);
  }
  if (r.status === 401 || r.status === 403) {
    throw new Error(`Fly rejected the fly-api-token (HTTP ${r.status}) on ${method} ${path}. The token must have access to the '${flyApp}' app. Create a fresh app-scoped token and update the secret; the action stops here rather than retrying.`);
  }
  if (!r.ok) throw new Error(`Fly Machines API answered HTTP ${r.status} on ${method} ${path}.`);
  return r.json().catch(() => null);
}

/** Start every stopped machine in the app. Already-started machines are left alone. */
async function startMachines({ endpoint, flyApp, flyToken, fetchImpl, log }) {
  const app = encodeURIComponent(flyApp);
  const list = await flyRequest(fetchImpl, flyToken, flyApp, 'GET', `/v1/apps/${app}/machines`);
  const machines = Array.isArray(list) ? list : (list?.machines ?? []);
  if (!machines.length) throw new Error(`Fly app '${flyApp}' has no machines, so there is nothing to start. Deploy the prover first (for example: fly deploy -a ${flyApp}).`);
  let started = 0;
  for (const m of machines) {
    if (!m?.id || m.state === 'started' || m.state === 'destroyed') continue;
    await flyRequest(fetchImpl, flyToken, flyApp, 'POST', `/v1/apps/${app}/machines/${encodeURIComponent(m.id)}/start`);
    started += 1;
  }
  log(started
    ? `Started ${started} stopped machine(s) in Fly app '${flyApp}'. Waiting for ${endpoint}/health…`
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
 * fatal, matching the action's discipline for prover auth failures.
 */
export async function ensureProver({ endpoint, mode = 'auto', flyApp, flyToken, timeoutSec = 180, fetchImpl = globalThis.fetch, now = Date.now, wait = sleep, log = () => {} }) {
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
  await startMachines({ endpoint, flyApp, flyToken, fetchImpl, log });
  const deadline = now() + timeoutSec * 1000;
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
