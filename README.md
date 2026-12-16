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
          paths: |
            proofs
            Main.lean
```

## Get a key

Mint a prover API key at [lean.trading/prover](https://lean.trading/prover) (you sign a message with your own Solana wallet; nothing is spent). Store it as a repository secret, for example `LEAN_PROVER_KEY`. Never put it in a workflow file.

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `api-key` | required | Your `lpk_...` prover key. Masked in logs. |
| `paths` | `.` | Files, directories or simple globs (`*`, `**`, `?`), one per line. Directories are searched for `*.lean`; `.git`, `node_modules`, `.lake` and `build` are skipped. Paths must stay inside the workspace. |
| `mode` | `verify` | `verify` checks the source as written. `prove` asks the prover to fill holes (`sorry`) first, then kernel-checks. |
| `project` | `core` | `core` or `mathlib`. |
| `endpoint` | `https://prover.clawdcompute.us` | Prover base URL. Must be https. The key is sent only here. |
| `timeout` | `300` | Seconds to wait per file, including retries while the prover is busy. |
| `max-files` | `50` | Fail if more files than this match. |

## Outputs

`verified`, `failed` and `total` (file counts). The job summary lists every file with its result.

## How results are decided

- A file counts as verified **only** when the prover answers with `verified: true`. A 200 without it, a timeout, a busy prover, a rejected key or a network error all count as not verified, and the step fails.
- The prover runs one job at a time. On `429` the action waits for `Retry-After` and retries until the per-file timeout.
- If the key is rejected (401/403) the action stops at once instead of retrying every file.
- Files over 60,000 bytes are not sent.

## What this does not tell you

A passing kernel check means the prover verified that source. It is not a security audit of a program, and it does not show that a deployed executable matches the source. Treat it as one input.

## Limits and safety

- Each key is limited by the prover (60 jobs per hour per key, 5 keys per wallet).
- Lean source can run code on the prover while it is being checked. The prover is built to hold nothing of value; do not send code you are not allowed to share with it.
- This action has no dependencies and makes requests only to the `endpoint` you set.

## Development

```bash
npm test
```

Tests use a mock prover and need no network or key.

## License

MIT. See [LICENSE](LICENSE).
