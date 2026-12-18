# LeanLab Prover Action

Check Lean 4 files in CI with the [Musebook LEAN prover](https://prover.clawdcompute.us). A file passes only when the Lean kernel reports `verified: true`.

[![release](https://img.shields.io/github/v/release/Solizardking/lean-prover-action)](https://github.com/Solizardking/lean-prover-action/releases)
[![license](https://img.shields.io/github/license/Solizardking/lean-prover-action)](LICENSE)
[![tests](https://img.shields.io/github/actions/workflow/status/Solizardking/lean-prover-action/test.yml?branch=main&label=tests)](https://github.com/Solizardking/lean-prover-action/actions/workflows/test.yml)

Built by Musebook, with Clawd as the mascot. No dependencies: plain Node 24 and the prover's HTTPS API.

## Quick start

```yaml
name: Lean proofs
on: [push, pull_request]
permissions:
  contents: read
jobs:
  prove:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: Solizardking/lean-prover-action@v1
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
```

By default every `.lean` file in the repository is checked with `verify` against the Lean core project on `https://prover.clawdcompute.us`.

## Set up the secret

1. Open [lean.trading/prover](https://lean.trading/prover), connect your Solana wallet and sign the one-time message. This costs nothing and sends no transaction. Copy the `lpk_...` key; it is shown only once.
2. In your repository go to **Settings → Secrets and variables → Actions → New repository secret**, name it `LEAN_PROVER_KEY` and paste the key.
3. Reference it as `${{ secrets.LEAN_PROVER_KEY }}`. Never write the key into a workflow file.

Secrets are not passed to workflows from fork pull requests, so on public repositories run this action on `push` or on pull requests from branches in the same repository.

## Alternative: a CI key without the wallet mint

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
| `api-key` | required | Your `lpk_...` prover key. Masked in logs. The key is sent only to `endpoint`. |
| `paths` | `.` | Files, directories or simple globs (`*`, `**`, `?`), one per line. Directories are searched for `*.lean`; `.git`, `node_modules`, `.lake` and `build` are skipped. Paths, including symlinks, must stay inside the workspace. |
| `mode` | `verify` | `verify` checks the source as written. `prove` asks the prover's model to fill holes (`sorry`), then kernel-checks the result. |
| `project` | `core` | `core` or `mathlib`. `mathlib` works only if it is bootstrapped on the prover. |
| `endpoint` | `https://prover.clawdcompute.us` | Prover base URL. Must be an https origin. The key is sent only here, and redirects are not followed. |
| `timeout` | `300` | Seconds to wait per file, including retries (10 to 3600). |
| `max-retries` | `10` | Maximum retries per file while the prover is busy (429) or waking up (502/503/504). |
| `max-requests` | `0` | Optional total hosted verify/prove POST attempt cap, including retries. `0` means unlimited. Health and Fly Machine calls are separate. |
| `max-files` | `50` | Fail if more files than this match. |
| `fly-api-token` | — | Fly API token for the prover app, so the action can start a stopped prover itself. Masked in logs; sent only to `api.machines.dev`. |
| `fly-app` | `musebook-prover` | Fly app that serves the prover endpoint. |
| `start-prover` | `auto` | `auto` starts the prover only when `/health` does not answer ok. `always` starts it before every run. `never` never starts it. |
| `start-timeout` | `180` | Seconds to wait for the prover to answer `/health` after starting it. |

## Outputs

| Output | Meaning |
| --- | --- |
| `verified` | Number of files the prover verified. |
| `failed` | Number of files not verified (failed, timed out, busy, or errored). |
| `total` | Number of files checked. |
| `requests` | Hosted verify/prove POST attempts, including retries; not a dollar or token estimate. |

```yaml
      - uses: Solizardking/lean-prover-action@v1
        id: lean
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
      - run: echo "${{ steps.lean.outputs.verified }} of ${{ steps.lean.outputs.total }} verified"
```

## Endpoints

| URL | What it is | Use it with this action? |
| --- | --- | --- |
| `https://prover.clawdcompute.us` | The Musebook LEAN prover API: `POST /v1/verify` and `POST /v1/prove` run the Lean 4 kernel and return a JSON result with `verified`. Runs as the Fly.io app `musebook-prover`. **Default endpoint.** | Yes |
| `https://prover.lean.trading` | The same prover service and API as `prover.clawdcompute.us`, on the lean.trading domain (it is also where its sign-in lives). | Yes, as an alternative `endpoint` |
| `https://musebook-prover.fly.dev` | The Fly.io hostname of the same app. | Yes, as an alternative `endpoint` |
| `https://lean.trading/prover` | Web page where you mint, list, revoke and try out `lpk_` prover keys. It is not an API. | No; get your key here |
| `https://prove.clawdcompute.us` | The lighter `clawd-prove` deployment of the same prover code, with its own keys. | Only if your key was minted there |
| `https://6b2222e04ac736c2cd6834b2.endpoints.huggingface.cloud` | A Hugging Face Inference Endpoint serving the `SolanaOS/lean-prover-7b-GGUF` model through a llama.cpp OpenAI-style API (`POST /v1/chat/completions`). It needs a Hugging Face token and returns generated text, never a `verified` result. | No. It is a text generator, not a checker |

The action only accepts results from the Lean checker. A language model's text is never treated as a proof: in `prove` mode the prover itself sends the model's proposal back through the Lean kernel, and the file passes only if the kernel says `verified: true`.

## Examples

**Check specific files or folders**

```yaml
      - uses: Solizardking/lean-prover-action@v1
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
          paths: |
            proofs
            Main.lean
```

**Check files matching globs**

```yaml
      - uses: Solizardking/lean-prover-action@v1
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
          paths: |
            src/**/*.lean
            proofs/*.lean
```

**Let the prover fill `sorry` holes, with a longer timeout**

```yaml
      - uses: Solizardking/lean-prover-action@v1
        with:
          api-key: ${{ secrets.LEAN_PROVER_KEY }}
          mode: prove
          timeout: '900'
```

## How results are decided

- Local preflight rejects oversized files and a request cap smaller than the matched file count before waking the prover or sending source. For example, set `max-requests: '12'` for an explicit ceiling. Exhaustion fails the step; it never skips files as verified. No verdicts are cached, and no telemetry was added.
- Before any file is checked, the action makes sure the prover is up (see "Starting the prover"). A prover that cannot be reached or started fails the step before any file is sent.
- A file counts as verified **only** when the prover answers with HTTP 2xx and `verified: true`. A 200 without it (including model text), a timeout, a busy prover, a rejected key or a network error all count as not verified, and the step fails.
- The prover runs one job at a time. On `429` the action waits for `Retry-After` (seconds or an HTTP date) and retries, up to `max-retries` times and within the per-file timeout. `502`, `503` and `504` are retried the same way.
- If the key is rejected (401/403) the action stops at once instead of retrying every file.
- Files over 60,000 bytes are not sent.

## Job summary

Each run adds a table to the workflow's job summary:

```markdown
### LEAN Prover (verify, core)

2/3 verified.

| File | Result |
| --- | --- |
| A.lean | ✅ verified |
| B.lean | ❌ not_verified |
```

## Security

- **HTTPS only.** `endpoint` must be an `https://` origin, and redirects are not followed, so the key cannot be forwarded to another host or downgraded to http.
- **Workspace-bounded paths.** `paths` cannot leave `GITHUB_WORKSPACE`, including through symlinks that point outside it.
- **Key masking.** The key is masked with `::add-mask::` before anything else, and it is never written to outputs or the summary.
- The action has no dependencies and makes requests only to the `endpoint` you set, plus the Fly Machines API (`api.machines.dev`) when it starts a stopped prover.
- Pin to a full commit SHA instead of `@v1` if you want immutable builds.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| `busy` / repeated `429` | The prover runs one job at a time for everyone. Raise `timeout` or `max-retries`, or re-run the job later. A key can start 60 jobs per hour. |
| `key_rejected` (401/403) | The key is missing, mistyped or revoked, or was minted on a different deployment. Mint a new `lpk_` key at [lean.trading/prover](https://lean.trading/prover) and update the secret. |
| `503` or slow initial response | The Fly machine stops when idle and wakes on an incoming request; loading the model can take a while. The action retries 502/503/504; if it still fails, re-run. |
| `unreachable` | Check the `endpoint` URL and that the prover is up: `curl https://prover.clawdcompute.us/healthz`. |
| `prover_error` mentioning a redirect | Point `endpoint` at the final https URL. |
| `No .lean files matched` | Check `paths`; paths are relative to the repository root. |
| `project must be core or mathlib` / Mathlib 404 | Use `core` unless Mathlib is bootstrapped on the prover. |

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

Tests use a mock prover and need no network or key. CI also runs the action itself (`uses: ./`) against a local HTTPS mock prover, with no secrets.

## License

MIT. See [LICENSE](LICENSE).
