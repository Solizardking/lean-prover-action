const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const MAX_RETRIES = 10; // per file, for 429 (busy) and 502/503/504 (e.g. a stopped machine waking up)

/** Retry-After as milliseconds: delta-seconds or an HTTP-date. null when absent or unparseable. */
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null) return null;
  const v = String(value).trim();
  if (!v) return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  const t = Date.parse(v);
  if (Number.isNaN(t)) return null;
  return Math.max(0, t - nowMs);
}

/**
 * Check one source with the prover. Returns { status, verified, detail }.
 * `verified` is true only when the prover answers 2xx with verified === true.
 * Retries while the prover is busy (429), honouring Retry-After, until `deadline`, at most MAX_RETRIES times. 502/503/504 are retried the same way.
 */
export async function checkSource({ endpoint, apiKey, route, source, project, deadline, fetchImpl = globalThis.fetch, now = Date.now, wait = sleep, maxRetries = MAX_RETRIES, reserveRequest = () => true, hasBudget = () => true }) {
  let attempt = 0;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) return { status: 'timed_out', verified: false, detail: 'Gave up waiting for the prover.' };
    if (!reserveRequest()) return { status: 'budget_exhausted', verified: false, detail: 'Hosted proof request budget exhausted; no verdict.' };
    let r;
    try {
      r = await fetchImpl(`${endpoint}/v1/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ source, project, stream: false }),
        signal: AbortSignal.timeout(Math.max(1000, remaining)),
        redirect: 'manual', // never forward the key to another host or downgrade to http
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { status: 'timed_out', verified: false, detail: 'No verdict before the timeout.' };
      return { status: 'unreachable', verified: false, detail: 'The prover could not be reached.' };
    }
    if (r.status === 429 || r.status === 502 || r.status === 503 || r.status === 504) {
      attempt += 1;
      if (attempt > maxRetries) return { status: r.status === 429 ? 'busy' : 'prover_error', verified: false, detail: `Prover kept answering HTTP ${r.status} after ${maxRetries} retries.` };
      if (!hasBudget()) return { status: 'budget_exhausted', verified: false, detail: 'Hosted proof request budget exhausted; no verdict.' };
      const ra = parseRetryAfter(r.headers.get('retry-after'), now());
      const fallback = r.status === 429 ? 5 * attempt * 1000 : Math.min(30_000, 5_000 * attempt);
      const delay = Math.min(60_000, Math.max(1000, ra && ra > 0 ? ra : fallback));
      if (now() + delay >= deadline) return { status: 'busy', verified: false, detail: 'The prover stayed busy until the timeout.' };
      await wait(delay);
      continue;
    }
    if (r.status >= 300 && r.status < 400) return { status: 'prover_error', verified: false, detail: `Prover answered HTTP ${r.status} (redirect); point endpoint at the final https URL.` };
    if (r.status === 401 || r.status === 403) return { status: 'key_rejected', verified: false, detail: 'The prover rejected the API key (revoked, mistyped or over its limit).' };
    let body = null;
    try { body = await r.json(); } catch { /* not json */ }
    if (!r.ok || !body || typeof body !== 'object') return { status: 'prover_error', verified: false, detail: `Prover answered HTTP ${r.status}.` };
    const verified = body.verified === true;
    return { status: verified ? 'verified' : 'not_verified', verified, detail: summarize(body) };
  }
}

function summarize(body) {
  const msgs = body.messages ?? body.errors ?? body.output ?? body.error;
  let s = typeof msgs === 'string' ? msgs : msgs ? JSON.stringify(msgs) : '';
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > 400 ? `${s.slice(0, 400)}…` : s;
}
