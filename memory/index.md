# memory/index.md — Master Index

Auto-maintained. Last updated: 2026-11-30 (memory refresh: token-era publish narratives superseded by OIDC facts, versions re-verified against npm, lockfile-tracking set recorded; 2026-08 refactor-status and 2026-11-28 PR-snapshot facts superseded earlier).

## Open Questions (0)

No open questions.

## Facts by Scope

### architecture (15)
certificate-validation-default · connection-fidelity-open-followups · extracted-backends · fetch-stale-connection-retry · http2-preface-ping-and-headers-hook · no-hard-wires-invariant · owner-decisions-in-force · platform-composition-root · polyrepo-layer-boundaries · remediation-2-7-complete-2026-11-17 · replaceability-audit-2026-11-16 · runtime-coupling-audit-2026-11-16 · tls12-building-blocks · unification-program-complete-2026-11-17 · workers-platform-feasibility

### contracts (3)
event-provider · platform-interface · transport-interface

### patterns (4)
platform-threading · polyrepo-dep-resolution · stacked-branches-squash-merge-runbook · verify-composed-stack-by-execution

### operational (26)
actions-run-creation-degradation-2026-11-16 · cascade-break-contracts-0.2.8-2026-11-28 · ci-reusable-workflow · coordinator-notes · crawlee-package-2026-11-16-oidc · current-versions · dep-alignment-2026-11-15-merged · dev-ci-self-call-broken · event-bus-hygiene-in-flight · external-integrations-prepared-2026-11-17 · fingerprint-fidelity-wave-2026-11-15-complete · fix-program-complete-2026-11-16 · local-npm-path-broken · local-tooling-notes · npm-publish-flow-oidc · oidc-publish-diagnostics · oidc-trusted-publishing-live · open-threads-2026-11-30 · oxlint-1-95-lint-drift · oxlint-tsgolint-peer-drift-2026-11 · proxy-chain-complete-2026-11-16 · release-trains-2026-11-29-30 · release-wave-2026-11-15-resolved · repo-recovery-2026-08-09 · test-hardening-complete-2026-11-18 · verification-marketing-wave-2026-11-17

### bugs (9)
bug2-adapter-fallback · bug6-key-schedule · certificate-signature-parse-throw · create-client-no-platform · gap-report-false-cells · h1-over-tls-no-response · h2-hpack-reuse-desync-0.2.10-shipped · http1-interim-desync · stack-findings-issues-2026-11-16

## Confidence Distribution

| Range | Count | Notes |
|---|---|---|
| 0.9–1.0 (verbatim) | 56 | npm/GitHub-verified, code-verified, ADRs |
| 0.7–0.9 (strong) | 1 | Multi-file inference, machine-observed |
| 0.5–0.7 (weak) | 0 | — |

## Incident Log

- **2026-08-09**: `.memory/browsercore.db` was permanently lost because `.memory/` was in `.gitignore` (line 7). A rogue E2E agent deleted 10 of 15 repos from disk; re-cloning wiped the gitignored DB. Rebuilt from `scripts/seed-memory.ts`. Removed `.memory/` from `.gitignore`. The DB is now tracked by git.
