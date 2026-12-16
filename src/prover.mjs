const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Check one source with the prover. Returns { status, verified, detail }.
 * `verified` is true only when the prover answers 2xx with verified === true.
 * Retries while the prover is busy (429), honouring Retry-After, until `deadline`.
 */
export async function checkSource({ endpoint, apiKey, route, source, project, deadline, fetchImpl = globalThis.fetch, now = Date.now, wait = sleep }) {
  let attempt = 0;
  for (;;) {
    const remaining = deadline - now();
    if (remaining <= 0) return { status: 'timed_out', verified: false, detail: 'Gave up waiting for the prover.' };
    let r;
    try {
      r = await fetchImpl(`${endpoint}/v1/${route}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ source, project, stream: false }),
        signal: AbortSignal.timeout(Math.max(1000, remaining)),
      });
    } catch (e) {
      if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { status: 'timed_out', verified: false, detail: 'No verdict before the timeout.' };
      return { status: 'unreachable', verified: false, detail: 'The prover could not be reached.' };
    }
    if (r.status === 429) {
      attempt += 1;
      const ra = Number(r.headers.get('retry-after'));
      const delay = Math.min(60_000, Math.max(1000, (Number.isFinite(ra) && ra > 0 ? ra : 5 * attempt) * 1000));
      if (now() + delay >= deadline) return { status: 'busy', verified: false, detail: 'The prover stayed busy until the timeout.' };
      await wait(delay);
      continue;
    }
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
