# memory/index.md — Master Index

Auto-maintained. Last updated: 2026-11-30 (event-bus fix recorded as released with the full 2026-11-30 cascade and its closed issues; final end-to-end validation recorded; certificate-default flip in flight; active facts checked free of machine-local paths).

## Open Questions (0)

No open questions.

## Facts by Scope

### architecture (15)
architecture/certificate-validation-default · architecture/connection-fidelity-open-followups · architecture/extracted-backends · architecture/fetch-stale-connection-retry · architecture/http2-preface-ping-and-headers-hook · architecture/no-hard-wires-invariant · architecture/owner-decisions-in-force · architecture/platform-composition-root · architecture/polyrepo-layer-boundaries · architecture/remediation-2-7-complete-2026-11-17 · architecture/replaceability-audit-2026-11-16 · architecture/runtime-coupling-audit-2026-11-16 · architecture/tls12-building-blocks · architecture/unification-program-complete-2026-11-17 · architecture/workers-platform-feasibility

### contracts (3)
contracts/event-provider · contracts/platform-interface · contracts/transport-interface

### patterns (4)
patterns/platform-threading · patterns/polyrepo-dep-resolution · patterns/stacked-branches-squash-merge-runbook · patterns/verify-composed-stack-by-execution

### operational (27)
operational/actions-run-creation-degradation-2026-11-16 · operational/cascade-break-contracts-0.2.8-2026-11-28 · operational/ci-reusable-workflow · operational/coordinator-notes · operational/crawlee-package-2026-11-16-oidc · operational/current-versions · operational/dep-alignment-2026-11-15-merged · operational/dev-ci-self-call-broken · operational/e2e-final-validation-2026-11-30 · operational/event-bus-fix-released-2026-11-30 · operational/external-integrations-prepared-2026-11-17 · operational/fingerprint-fidelity-wave-2026-11-15-complete · operational/fix-program-complete-2026-11-16 · operational/local-npm-path-broken · operational/local-tooling-notes · operational/npm-publish-flow-oidc · operational/oidc-publish-diagnostics · operational/oidc-trusted-publishing-live · operational/open-threads-2026-11-30 · operational/oxlint-1-95-lint-drift · operational/oxlint-tsgolint-peer-drift-2026-11 · operational/proxy-chain-complete-2026-11-16 · operational/release-trains-2026-11-29-30 · operational/release-wave-2026-11-15-resolved · operational/repo-recovery-2026-08-09 · operational/test-hardening-complete-2026-11-18 · operational/verification-marketing-wave-2026-11-17

### bugs (10)
bugs/bug2-adapter-fallback · bugs/bug6-key-schedule · bugs/certificate-signature-parse-throw · bugs/create-client-no-platform · bugs/event-bus-listener-leak-cross-delivery · bugs/gap-report-false-cells · bugs/h1-over-tls-no-response · bugs/h2-hpack-reuse-desync-0.2.10-shipped · bugs/http1-interim-desync · operational/stack-findings-issues-2026-11-16

## Confidence Distribution

| Range | Count | Notes |
|---|---|---|
| 0.9–1.0 (verbatim) | 58 | npm/GitHub-verified, code-verified, ADRs |
| 0.7–0.9 (strong) | 1 | Multi-file inference, machine-observed |
| 0.5–0.7 (weak) | 0 | — |

## Incident Log

- **2026-08-09**: `.memory/browsercore.db` was permanently lost because `.memory/` was in `.gitignore` (line 7). A rogue E2E agent deleted 10 of 15 repos from disk; re-cloning wiped the gitignored DB. Rebuilt from `scripts/seed-memory.ts`. Removed `.memory/` from `.gitignore`. The DB is now tracked by git.
