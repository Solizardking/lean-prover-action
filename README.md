# LEAN Prover Action

Check Lean 4 files in CI with the [LEAN prover](https://lean.trading/prover). A file passes only when the prover reports `verified: true`.

```yaml
name: Lean proofs
on: [push, pull_request]
jobs:
  prove:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Solizardking/lean-prover-action@v1
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
          fly-api-token: ${{ secrets.FLY_API_TOKEN }}
          paths: |
            proofs
            Main.lean
```

## Get a key (one-time setup)

CI does not need the wallet minting flow. The prover accepts any key whose
SHA-256 digest its operator has configured, so the owner sets up one
long-lived CI key once:

1. Create a key: `KEY="lpk_$(openssl rand -base64 24 | tr '+/' '-_' | tr -d '=')"` and keep it somewhere safe — it is shown only here.
2. Compute its digest: `printf %s "$KEY" | sha256sum`
3. Add the digest to the prover's accepted hashes (space-separated, at most 32; keep any digests already there):

   ```bash
   fly secrets set LEAN_PROVER_ACCESS_KEY_HASHES="<existing digests> <new digest>" -a musebook-prover
   ```

4. Store the key itself as a repository secret, for example `LEAN_PROVER_KEY`. Never put it in a workflow file.

Keys minted at [lean.trading/prover](https://lean.trading/prover) (sign a message with your own Solana wallet; nothing is spent) also work — minting is just no longer required for CI.

## Starting the prover

The prover runs on Fly (`musebook-prover`) and scales to zero: its machines
auto-stop when idle. With `start-prover: auto` (the default) the action first
checks `GET /health` on the endpoint. If the prover answers ok, nothing else
happens — no Fly call is made. If it does not answer, the action uses the
`fly-api-token` to start the app's stopped machines through the Fly Machines
API and waits until `/health` answers ok (up to `start-timeout` seconds)
before checking any file.

One-time setup for that: create an app-scoped Fly token, for example
`fly tokens create deploy -a musebook-prover`, and store it as a repository
secret (for example `FLY_API_TOKEN`). The token is masked in logs and sent
only to `api.machines.dev`. A 401/403 from Fly stops the action at once, the
same discipline as a rejected prover key.

- `start-prover: always` starts the machines before every run, even if the prover looks up.
- `start-prover: never` never starts anything; the run fails fast if the prover is down.
- No `fly-api-token` + a down prover = a clear failure saying so, before any file is sent.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `api-key` | required | Your `lpk_...` prover CI key. Masked in logs. The key is sent only to `endpoint`. |
| `paths` | `.` | Files, directories or simple globs (`*`, `**`, `?`), one per line. Directories are searched for `*.lean`; `.git`, `node_modules`, `.lake` and `build` are skipped. Paths must stay inside the workspace. |
| `mode` | `verify` | `verify` checks the source as written. `prove` asks the prover to fill holes (`sorry`) first, then kernel-checks. |
| `project` | `core` | `core` or `mathlib`. |
| `endpoint` | `https://prover.clawdcompute.us` | Prover base URL. Must be https. |
| `timeout` | `300` | Seconds to wait per file, including retries while the prover is busy. |
| `max-files` | `50` | Fail if more files than this match. |
| `fly-api-token` | — | Fly API token for the prover app, so the action can start a stopped prover itself. Masked in logs; sent only to `api.machines.dev`. |
| `fly-app` | `musebook-prover` | Fly app that serves the prover endpoint. |
| `start-prover` | `auto` | `auto` starts the prover only when `/health` does not answer ok. `always` starts it before every run. `never` never starts it. |
| `start-timeout` | `180` | Seconds to wait for the prover to answer `/health` after starting it. |

## Outputs

`verified`, `failed` and `total` (file counts). The job summary lists every file with its result.

## How results are decided

- Before any file is checked, the action makes sure the prover is up (see "Starting the prover"). A prover that cannot be reached or started fails the step before any file is sent.
- A file counts as verified **only** when the prover answers with `verified: true`. A 200 without it, a timeout, a busy prover, a rejected key or a network error all count as not verified, and the step fails.
- The prover runs one job at a time. On `429` the action waits for `Retry-After` and retries until the per-file timeout.
- If the key is rejected (401/403) the action stops at once instead of retrying every file.
- Files over 60,000 bytes are not sent.

## What this does not tell you

A passing kernel check means the prover verified that source. It is not a security audit of a program, and it does not show that a deployed executable matches the source. Treat it as one input.

## Limits and safety

- Each key is limited by the prover (60 jobs per hour per key, 5 keys per wallet).
- Lean source can run code on the prover while it is being checked. The prover is built to hold nothing of value; do not send code you are not allowed to share with it.
- This action has no dependencies. It makes requests only to the `endpoint` you set, plus — when it starts the prover — to the Fly Machines API (`api.machines.dev`).

## Development

```bash
npm test
```

Tests use a mock prover and need no network or key.

## License

MIT. See [LICENSE](LICENSE).
