// Local HTTPS mock of the LEAN prover's /v1/verify and /v1/prove, for CI only.
// Usage: node test/mock-prover.mjs <cert.pem> <key.pem> [port]
import { createServer } from 'node:https';
import { readFileSync } from 'node:fs';

const [cert, key, port = '8443'] = process.argv.slice(2);
let busyOnce = true;
const server = createServer({ cert: readFileSync(cert), key: readFileSync(key) }, (req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (status, obj, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true });
    if (req.method !== 'POST' || !['/v1/verify', '/v1/prove'].includes(req.url)) return send(404, { error: 'not found' });
    if (!/^Bearer lpk_/.test(req.headers.authorization || '')) return send(401, { error: 'Authentication required' });
    let j;
    try { j = JSON.parse(body); } catch { return send(400, { error: 'bad json' }); }
    if (typeof j.source !== 'string' || j.stream !== false) return send(400, { error: 'expected {source, stream:false}' });
    if (busyOnce) { busyOnce = false; return send(429, { error: 'busy: one job at a time' }, { 'retry-after': '1' }); }
    const verified = !/\b(sorry|admit)\b/.test(j.source) && !/:\s*False\b/.test(j.source);
    console.log(`${req.url} -> verified=${verified}`);
    send(200, { type: 'result', kind: 'verify', verified, verdict: verified ? 'formally verified under documented assumptions' : 'not verified', errors: verified ? [] : ['mock: proof does not check'] });
  });
});
server.listen(Number(port), '127.0.0.1', () => console.log(`mock prover on https://127.0.0.1:${port}`));
