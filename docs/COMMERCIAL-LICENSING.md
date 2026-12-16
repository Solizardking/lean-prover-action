# LEAN Prover Action: commercial licensing gate

Status: **proposal for owner review; no relicensing takes effect here**.

## Existing grants

The Action v1.0.0 shipped under the [MIT license at the release tag](https://github.com/Solizardking/lean-prover-action/blob/v1.0.0/LICENSE). Keep v1.0.0, the existing v1 alias and earlier grants intact. These MIT grants include commercial use subject to the license terms. Copyright ownership and a license to use the software are distinct. This proposal does not transfer ownership, assign contributor rights or revoke existing permissions.

The public Action client and the hosted LEAN Prover are separate. The Action's MIT license does not grant a prover account, API keys, hosted capacity, redistribution rights in separately licensed backend source, or service-level commitments. Any commercial hosted access is subject to the operator's separately approved terms.

## Owner and release baseline

8bit (Solizardking) identifies as the rights holder for original CLAWD-controlled Action material. This records the owner's declaration, not independent verification of title or approval to relicense third-party contributions.

As of December 16, 2026, v1.0.1 and main point to the same source commit (`77a6073f83baabfc47ae550e11e220d4b6454a61`). The v1.0.1 tree remains MIT. There is no unreleased implementation in this comparison to designate under CSL-2.0. Do not cut a license-only replacement of the same code or move the v1 alias as part of a commercial release.

## Proposed future scope

Use the existing [CLAWD Sovereign License v2.0 review draft](https://github.com/Solizardking/solana-clawd-ai-training/blob/main/docs/licensing/CSL-2.0-DRAFT.md) as the starting point for new original CLAWD-controlled material. Do not relabel the MIT release. Once adopted, the proposed community terms would permit noncommercial review and contribution; commercial use of covered material would need written permission from the rights holder.

| Material | Current terms / next step |
|---|---|
| v1.0.0 Action sources, tests, workflow and docs | MIT; preserve notices and tag |
| Later original Action features not previously released under MIT | Candidate only; no paths approved |
| Hosted prover source, service, secrets and infrastructure | Outside this repo and proposal; verify rights and terms separately |
| Third-party materials and future contributions | Preserve existing terms; require provenance and express contribution permission where needed |

## Required before adoption

1. Name the actual legal licensor and approved business contact. A GitHub account or brand name alone does not establish title.
2. Confirm chain of title by file. Initial history shows Solizardking and an assistant-attributed commit; this is not proof of ownership, provenance or copyrightability. Record authorship, contributor grants and any applicable third-party terms.
3. Have counsel review the existing CSL-2.0 draft and contributor terms for this project. Obtain signed contributor terms or keep uncleared contributions outside the commercial scope.
4. Approve a new versioned scope manifest: licensor, exact revision, effective date, covered new paths or changes, explicit exclusions, and retained MIT notices. Update package metadata only if accurate for the actual artifact.
5. Use a separate future major version or private commercial distribution; keep the existing v1 tags unchanged. Do not publish a restricted release until the owner approves the exact terms, scope and release.

Adoption record: declared rights holder 8bit (Solizardking); effective date none; covered material none; prior grants preserved.
