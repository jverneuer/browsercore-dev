# Pickup protocol — connection-fidelity programme

Paused by the maintainer on 2026-11-28 (credits). Written at 19:45 CET after the last running
agent (name constraints, §4.4) had finished and its commit was pushed. No agent is running.
This file is the single source of truth for resuming; everything it references outside a repo
lives in `~/.zcode/handoff/2026-11-28/`.

Standing instructions from the maintainer (still valid at pickup):

- "You merge PRs" — merging is delegated. Gatekeeper rules apply: `validate-pr` exit 0, CI green,
  squash, `npm view` confirms the version before anything downstream moves.
- Orchestrate and judge; subagents do the legwork. Every change loops
  implement → adversarial review → fix → re-review until verified. No stubs, no half work.
- Push branches as you go. No leftover branches, local or remote. Keep the dev memory current.
- The main topic is the plan (the improvements). Docs and hygiene are side tracks that run in parallel.

## 0. First ten minutes at pickup

1. Read this file, then `ls -R ~/.zcode/handoff/2026-11-28/`.
2. `cd /Users/matte/all-projects/browsercore-dev && git checkout main && git pull --ff-only &&
   npx tsx scripts/memory-session.ts brief`.
3. Ask the maintainer for the decisions in §8 (D1 unblocks everything else).
4. Do §1 (P0) before anything else.

## 1. P0 — two `main` branches are red after today's merges (cascade break)

**What happened.** contracts 0.2.8 (PR #19, merged first today) renamed a required field of the
`Certificate` type: `signatureScheme` → `signatureAlgorithm`, plus `selfSigned`. Its own source
comment says "(0.2.8, breaking)" (`src/tls-engine.ts:276` at 5682f85). It shipped as a **patch**.
By the repo rules a breaking change is a minor bump that needs explicit approval — this was the
orchestrator's mistake: it was never flagged to the maintainer.

browsersmith PR #80 merged ~20 minutes later. Its CI uses `npm install` without a lockfile, so
`main` resolved contracts `^0.2.7` → 0.2.8 together with tls `^0.4.17` → 0.4.18 (the tls version
that still expects the old type). Publish run
[46172200852](https://github.com/jverneuer/browsersmith/actions/runs/46172200852) failed:

```
src/wiring.ts(98,9): error TS2322: Type '(ctx: HandshakeContext, profile: ClientHelloConfig, serverName: string,
trustAnchors: ..., generateKeyShares: ..., now: number) => Promise<...>' is not assignable to type
'(ctx: TlsHandshakeContext, config: ClientH...
```

**Impact at pause.**

| Repo | State | Evidence |
|---|---|---|
| browsersmith `main` (f3d8c6e, 0.0.24) | merged, **not published**; npm latest 0.0.23 | run 46172200852 failure |
| tls `main` (073c13e, 0.4.18) | **unverified** — no CI run since 2026-11-17; source still uses the old field | — |
| devtools `main` (4407caf) | **unverified** — depends on tls `^0.4.17`; no run since 2026-11-17 | — |
| http2, http3, proxy, platform-workers | resolve contracts 0.2.8 by caret but do not use `Certificate` → expected fine | — |
| fetch `main`, testing `main`, quic `main` | exact pins on contracts → unaffected | — |
| users | unaffected: nothing broken at runtime, latest published browsersmith is 0.0.23 | — |

**Repair (in this order).**

1. Ship tls 0.4.19 from its approved commit `3c4c749` (see §4.4). Its gate passes now that
   contracts 0.2.8 is live. The branch tip is `ab7fcd2` = `3c4c749` + the UNREVIEWED
   name-constraints commit, so open the PR from a worktree AT `3c4c749` (push it as its own
   branch, e.g. `fix/certificate-conformance-0.4.19`) or review `ab7fcd2` first and ship both as
   0.4.19. If 0.4.19 ships from `3c4c749`, name constraints need a bump commit to 0.4.20.
2. Re-run the failed browsersmith publish once tls 0.4.19 is on npm:
   `gh run rerun 46172200852 --repo jverneuer/browsersmith --failed`, then
   `npm view browsersmith@0.0.24 version`.
3. Trigger/inspect CI on tls `main` and devtools `main`; fix what is red.
4. Decision D2 (§8): compat alias in contracts or accept the break.

**Rule to add at pickup** (to `CLAUDE.md` "Version Bumping" / "Cross-Repo Workflow"): before merging
a type change in a Layer-0/1 package, typecheck every downstream `main` that resolves it by caret
against the new version, or make the change backward compatible. Track no lockfile means `main`
moves under you.

## 2. Published today

| Package | Version | PR | Merge commit | npm |
|---|---|---|---|---|
| @browsercore/contracts | 0.2.8 | #19 | 5682f85 | live |
| @browsercore/http1 | 0.2.8 | #52 | 6d4bafa | live |
| @browsercore/http2 | 0.2.16 | #67 | c076cf2 | live |
| browsersmith | 0.0.24 | #80 | f3d8c6e | **not published** (§1) |

npm latest at pause: contracts 0.2.8, http1 0.2.8, http2 0.2.16, tls 0.4.18, fetch 0.2.26,
testing 0.2.11, transport 0.2.11, crypto 0.2.8, crawlee 0.2.4, browsersmith 0.0.23, dev 0.2.3.

## 3. Open PRs

| PR | Repo | Head → base | State | Next action |
|---|---|---|---|---|
| #65 | browsercore-testing | `docs/capture-provenance-and-gap-report` → main | approved, CI green, 0.2.12 | **Merge.** (The merge agent skipped it: the orchestrator's table had a typo in the reviewed SHA. Real head: `d5b654b80b8ec326efe2896eaff98c9d6cec620b`.) |
| #68 | browsercore-http2 | `feat/response-headers-hook` → `feat/http2-preface-ping` | integrated onto main (`c2c83a4`, tree byte-identical to reviewed `79b0d84`), gates green, validate-pr passes, 0.2.17 | Gatekeeper: `gh pr edit 68 --base main` → CI green → squash-merge → `npm view @browsercore/http2@0.2.17` → delete BOTH http2 remote branches. |

## 4. Branch register (every branch that exists, and its next action)

Main checkouts of contracts, http1, http2, browsersmith were fast-forwarded to `origin/main`
during the wind-down. Session-root worktree `/Users/matte/.zcode/worktrees/b7e2/browsersmith`
is detached at 4b1351d (no branch) and must stay — it is the agent session's workspace root.

### 4.1 browsercore-fetch — three approved branches, PR bodies ready

PR bodies: `~/.zcode/handoff/2026-11-28/bs-pr/f1.md`, `f2.md`, `f3.md` (placeholders `#<F1>`,
`#<F2>` for the stacked PR numbers). Worktrees `~/.zcode/worktrees/cf/browsercore-fetch`,
`-retry`, `-trust`. Their `node_modules/@browsercore/*` are symlinks into other worktrees
(`cf/browsercore-contracts`, `cf/browsercore-http1`, `cf/browsercore-tls-verify2`,
`cf/browsercore-http2-retry`, `cf/browsercore-fetch-trust`). **Before each PR: delete those
symlinks, `npm install` with the Node-bundled npm, re-run the four gates** so the branch is
proven against the published packages, not dev builds.

| Branch | Tip | Version | Waits for | Sequence |
|---|---|---|---|---|
| `fix/http1-over-tls-data` (F1) | 8f57ad6 | 0.2.27 | nothing — all deps on npm | refresh from npm → gates → validate-pr → PR (base main) with `f1.md` → CI → merge |
| `feat/stale-connection-retry` (F2) | 8e0c97e | 0.2.28 | http2 0.2.17 (PR #68) | after F1 merged: merge-main (§6; expect conflicts in `README.md`, `package.json`, `src/dispatch.ts`, `tests/helpers/test-conns.ts`) → refresh → gates → PR with `f2.md` → merge |
| `feat/trust-anchor-option` (F3) | 3892f86 | 0.2.29 | same as F2 only — published tls 0.4.18 already has `trustAnchors` | after F2 merged: merge-main (expect `package.json`, `src/client.ts`) → refresh → gates → PR with `f3.md` → merge |

Gate numbers from the last local run (dev builds): 402 / 471 / 486 tests, coverage ≥ 96 on every
metric. Open risk: F1 pins contracts "0.2.8" with tls ^0.4.18 — if fetch CI fails typecheck the
same way browsersmith did, ship tls 0.4.19 first (§1).

### 4.2 browsersmith

| Branch | Tip | State | Next action |
|---|---|---|---|
| `feat/trust-anchor-option` (0.0.25) | bbc4e00 (pushed) | feature commit ec32944 **approved** by review B3; merge 8a10276 brings main/#80 in; four fix commits 0149214, 6d12a7e, f23568b, bbc4e00 (B3 minors: comment truth, multi-line import extraction + test, tmpdir scratch, doc sentence) **unreviewed**; gates green (828 tests) | adversarial review — also fix `src/core.ts` header + README, which still claim "a release gate greps the built entry" (no such gate) → push → PR after fetch 0.2.29 and tls 0.4.19 are live (deps: fetch ^0.2.29, tls ^0.4.19, http1 "0.2.8", http2 ^0.2.17, contracts ^0.2.8) → PR body still to draft |
| `fix/create-client-default-platform` | cc0dcf9 local only | merged (#80), remote deleted | delete local branch + worktree `cf/browsersmith-fix` |

Worktree: `~/.zcode/worktrees/cf/browsersmith-trust` (node_modules link into other worktrees;
refresh from npm before the PR; its overrides need the reference form `"$@browsercore/<pkg>"`
only while `file:` links exist — never commit either).

### 4.3 browsercore-http2

`feat/http2-preface-ping` (e12b546, merged as c076cf2, remote kept only as #68's base) and
`feat/response-headers-hook` (c2c83a4, PR #68). After #68 merges: delete both remote branches,
both local branches and worktrees `cf/browsercore-http2`, `cf/browsercore-http2-retry` — but
only after the fetch worktrees are refreshed from npm (they link into `cf/browsercore-http2-retry`).

### 4.4 browsercore-tls

| Branch | Tip | State | Next action |
|---|---|---|---|
| `fix/certificate-signature-algorithms` | `ab7fcd2` pushed = approved `3c4c749` + `ab7fcd2` "feat: process name constraints and malformed extension values like Chrome" (T2b-2; 84 files, +6296/−258; new `src/certificates/{extension-values,general-names,name-constraints,name-match}.ts`, `TlsMalformedExtensionError`, reason `name-constraint-violation`, README + plan + fixtures + 4 test files; 973 tests, gates green; still version 0.4.19) | approved through 3c4c749; `ab7fcd2` **UNREVIEWED**; worktree `cf/browsercore-tls` is clean at `ab7fcd2` | P0: merge 0.4.19 from `3c4c749` (§1). Then adversarial review of `ab7fcd2` → fix loop → bump 0.4.20 → push → PR → merge. Reviewer pointers from the implementer: probe the OpenSSL-divergence fixtures (upper-case / trailing-dot under a bare constraint, ip-only and no-SAN acceptance, wildcard-excluded rejection); `pathNameConstraintsError` holder ordering with 3+ intermediates; AKI/SAN parse strictness against real-world certs. Deviations it declares: no CN fallback and no empty-SAN rejection exist at the pinned revision (implemented, tests pin it); `cRLDistributionPoints` is not parsed at parse time; caller-supplied anchors always enforce their constraints. The pre-existing empty-EKU-sequence rejection (reason `missing-server-auth-eku`) remains a documented deviation |
| `feat/tls12-handshake` | 6b00954 pushed | TLS 1.2 building blocks; **review verdict: APPROVE WITH REQUIRED FIXES** (§5.1); no version bump; based on the older cert tip 22ae0db (lacks 932d2c7/f1fcb0e originals — cherry-picked as e25c8e9/57a71c2 — and 3c4c749 + T2b-2) | fix loop (§5.1) → after 0.4.19 is on main: merge main into it (§6; not simulated) → L3c → T3 → L4 → L5 → L6 (§7) |
| `feat/tls12-key-derivation` | c63fd59, local only | redundant (cherry-picked as 76100cd/9d98831) | remove worktree `cf/browsercore-tls-l1`, delete branch |
| `feat/tls12-record-protection` | c0ec86a, local only | redundant (cherry-picked as 07a2812/9048336) | remove worktree `cf/browsercore-tls-l2`, delete branch |
| snapshot worktrees | `cf/browsercore-tls-verify` (bfa1ef7), `cf/browsercore-tls-verify2` (f1fcb0e) | orchestrator snapshots; fetch/browsersmith-trust node_modules link into verify2's `dist` | remove with `git worktree remove --force` once those worktrees are refreshed from npm |

Nothing in `src/tls12/` is reachable through `connectTls` yet; the handshake driver still rejects
TLS 1.2 (`src/connection/handshake-driver.ts:163-167`). The package description "TLS 1.3-only … TLS 1.2
is rejected with a typed error" is therefore true and was corrected in 6c39c30.

### 4.5 Merged branches whose local refs remain

Delete local branch + worktree (after dependents are refreshed): contracts
`fix/certificate-signature-algorithm-contract` (5e64fdb, `cf/browsercore-contracts`), http1
`fix/connection-close-response-framing` (abfe08b, `cf/browsercore-http1`). Testing
`docs/capture-provenance-and-gap-report` and its worktree go after PR #65 merges.

### 4.6 browsercore-dev

| Branch | Tip | State | Next action |
|---|---|---|---|
| `chore/record-connection-fidelity-memory` | 12efaa6 + this protocol | memory facts | fast-forwarded to `main` during the wind-down; branch deleted |
| `chore/validate-pr-docs-only` | 41ed77e pushed | dev 0.2.4; **unreviewed**; `validate-pr` now skips the version check for docs/tests/CI-only diffs; 48 tests, 31 mutations killed, gates green; PR body `bs-pr/dev-validate-pr.md` | adversarial review → PR → merge. Docs-only PRs can only be opened after this is merged AND the dev checkout is on the new `main` (the gatekeeper runs the script from the dev checkout) |

Allowlist as implemented: `*.md` anywhere; `*.txt` under `docs/` or root `llm.txt`; images under
`docs/`; first path segment `tests`, `test`, or a `__tests__` segment; `.github/`; exactly
`tsconfig.test.json` and `vitest.config.ts`. Never exempt: `package.json`, `package-lock.json`,
`*.lock`, `src/**`, `scripts/**`, `bin/**`, every other config. `examples/**` is NOT exempt.

### 4.7 Documentation branches — all `docs/readme-accuracy`, pushed, no PR

Every one needs (a) the gate fix merged, (b) an independent review, then PR → CI → merge.
Durable evidence per repo: `~/.zcode/handoff/2026-11-28/docs-audits/`, `docs-reviews/`.

| Repo | Commit | Review state | Notes |
|---|---|---|---|
| proxy | 8d8e97b | **APPROVE WITH REQUIRED FIXES** (§5.2) | fix → re-review → PR |
| profiles | 6b8e8ff | unreviewed | |
| cookies | 73b3a0c | unreviewed | |
| compression | d65a207 | unreviewed | |
| platform-workers | 4251cd5 | unreviewed | also edits `examples/demo-worker.ts` → outside the allowlist: revert that hunk, bump, or extend the allowlist (D4) |
| devtools | 2b3aaa5 | unreviewed | 7 files; deleted two self-marked template sample pages; `CODING_STANDARDS.md` §1 reworded |
| crawlee | 7e2f292 | unreviewed | |
| http3 | a810c4d | unreviewed | **lint drift on main** (6 errors) → combine with the code fix (§9) |
| crypto | `fix/lint-baseline-and-docs` 937e821 (c1b9a14 lint fix 0.2.9 + docs) | unreviewed | has a version bump → does not need the gate fix |
| quic | — | audit blocked | lint drift on main (5 errors) → code fix + bump first, then audit |

Not yet audited (docs phase 3): contracts, http1, http2, testing, browsersmith, fetch, tls,
transport (after D3), and the dev repo's own process docs (`CLAUDE.md`, `agents/*/AGENT.md`:
document stacked PRs + the merge-main runbook; `agents/top-orchestrator/AGENT.md` says "16
independent git repos" — stale; `agents/release-manager/AGENT.md` layer list omits proxy and
platform-workers).

`CODING_STANDARDS.md` is inconsistent across the docs branches: compression, cookies, http3 and
devtools reworded the false "every tsconfig.json inherits tsconfig.base.json" line; profiles and
crypto left it. Settle all copies in ONE pass (D5).

### 4.8 Remote leftover found during the snapshot

`jverneuer/browsercore-platform-workers` has a remote branch `chore/test-typecheck-gate` (4af43c0)
with no local branch and no PR — the same pattern as the crawlee leftover deleted today. Verify its
content is on `main`, bundle it to `~/.zcode/branch-archive/2026-11-28/`, delete it.

## 5. Review verdicts waiting for a fix loop

### 5.1 TLS 1.2 handshake messages — commit 6b00954 (`feat/tls12-handshake`)

APPROVE WITH REQUIRED FIXES. All BoringSSL citations verified at the pinned revision
(0a0009998fa180695f3e2071805dc03c9a5f3124; note `ssl/t1_lib.cc` does not exist there —
`tls12_check_peer_sigalg` is in `ssl/extensions.cc:336`). Gates green (1524 tests).

1. **MAJOR** — `src/tls12/server-key-exchange.ts:127-132` throws a bare `TlsHandshakeError` when the
   server's chosen scheme is unacceptable; `src/tls.ts:620` maps it to `handshake_failure` (40).
   BoringSSL sends `illegal_parameter` (47) for both conjuncts of `tls12_check_peer_sigalg`
   (not advertised, or `ssl_pkey_supports_algorithm` false — which includes the RSA-PSS
   key-too-small case). Same for the unknown-sigalg parse rejection
   (`src/tls12/messages.ts:149-155`). The commit's own comment at
   `server-key-exchange.ts:86` states the right alert. Fix: dedicated typed errors → mapped to
   ILLEGAL_PARAMETER → pinned in `tests/alert-mapping-coverage.test.ts`.
2. **MINOR** — stale doc comment `src/tls12/messages.ts:371-374` (dangling `{@link POINT_LENGTH_BY_GROUP}`,
   now in `key-agreement.ts:98`, module-private; parse takes the point as-is).
3. **MINOR** — CertificateRequest empty/odd list: abort conditions match BoringSSL, but the alert is
   `decode_error` (50) there, `handshake_failure` (40) here. Fix before the TLS 1.2 driver wires alerts.
4. **MINOR** — `src/connection/handshake-messages.ts:390-435` (`verifyCertificateVerify`, TLS 1.3)
   never calls `signatureSchemeAllowedForKey`; BoringSSL applies `ssl_pkey_supports_algorithm`
   there. This is plan item **T3**.
5. **NIT** — `src/tls.ts:607` "mapped by TYPE" overstates.

Mutation survivors to close: m5 (swapping the `illegal_parameter` arms) and m6 (disabling the
class check for `Tls12UnsupportedGroupError`/`Tls12BadEcdhePointError`) both SURVIVE — those two
classes are routed only because their messages contain the substring "illegal". Route by class,
pin by test. m6b answer: the PSS gate is dead code for `id-RSASSA-PSS` keys, not a correctness gap
(BoringSSL cannot import such an SPKI at that revision).

### 5.2 Proxy README — commit 8d8e97b

APPROVE WITH REQUIRED FIXES. Gates green (157 tests).

1. **MINOR (required)** — README `ensureProxyError()` row says "stringify the rest"; the code
   (`src/errors.ts:202`) uses string values as the message and "unknown proxy error" for anything
   else (`tests/errors.test.ts:79-80`).
2. NITs: `ProxyTunnelError` is any non-zero reply code (1–255), not "1–8"; "before dialing" is
   only true for direct handshake callers; `socks5ReplyMeaning(0)` returns "unassigned reply code";
   unchanged text: "twelve-line request" is 3–4 lines, "in v0.1.0" while the package is 0.1.5.

## 6. Merge runbook for stacked branches under squash merges (proven today on http2 #68)

Squash stays: `generate-changelog.ts` builds release notes from `main`'s commit subjects. No
force-push anywhere (gatekeeper rule; every `main` has `allow_force_pushes=false` and requires
branches to be up to date).

For a downstream branch D after its upstream PR was squash-merged (S = the squash commit on `main`):

1. `git fetch origin`; HEAD is the reviewed tip; tree clean.
2. `git diff origin/main HEAD > before.patch`.
3. `git merge origin/main`. Conflicts appear wherever D's own additions sit in a region the
   upstream also edited — NOT only on the `package.json` version line.
4. For each conflicted file: `git checkout --ours -- <file> && git add <file>`. A conflicted file
   that is not on the expected list means `main` carries something D lacks → `git merge --abort`.
5. **Proof:** `git diff --cached --stat <reviewed-tip>` prints nothing (merged tree is
   byte-identical to the reviewed tree).
6. `git commit -m "chore: merge main (PR #N) into <branch>"`; then `git diff --stat <reviewed-tip> HEAD`
   is empty, `git merge-base --is-ancestor origin/main HEAD` exits 0, and the after-delta equals
   the before-delta ignoring `index` lines.
7. Four gates → `npx tsx scripts/validate-pr.ts --repo <worktree> --branch <branch>` → `git push`.
8. Gatekeeper: `gh pr edit <n> --base main` (never delete a branch that is still a PR's base) →
   CI green → `gh pr merge <n> --squash --match-head-commit <SHA> --subject "<title> (#n)"` →
   wait for the publish run → `npm view <pkg>@<v>` → delete remote branch.

Expected conflict lists from the dry run (evidence `branch-hygiene/*-delta-*.patch`):
http2 #68 — done, exactly `README.md`, `package.json`, `src/connection.ts`, `tests/barrel.test.ts`;
fetch stage 1 — `README.md`, `package.json`, `src/dispatch.ts`, `tests/helpers/test-conns.ts`;
fetch stage 2 — `package.json`, `src/client.ts`; browsersmith trust — done (also
`tests/client-defaults.test.ts`, `tests/wiring-lazy.test.ts`: "feature block vs unchanged base
text" conflicts in tests, same keep-ours rule, feature hunks verified byte-identical).
Gate conditions before any merge: state OPEN, base `main`, `mergeStateStatus` CLEAN, every check
SUCCESS or SKIPPED, head SHA equals the reviewed SHA (copy it from `git rev-parse`, never by hand).

## 7. Main-plan status

**Done and landing**

- contracts 0.2.8, http1 0.2.8, http2 0.2.16 live; http2 0.2.17 integrated (#68); testing 0.2.12
  (#65) ready to merge; browsersmith 0.0.24 merged, publish blocked (§1).
- fetch 0.2.27 (HTTP/1.1 over TLS), 0.2.28 (stale-connection retry), 0.2.29 (`trustAnchors`):
  approved, PR bodies written (§4.1).
- tls 0.4.19 certificate conformance: approved through `3c4c749`; name constraints +
  malformed extension values committed as `ab7fcd2` (unreviewed, §4.4).
- browsersmith 0.0.25 (`systemTrustAnchors()`): feature approved, integration done, fix review pending.

**TLS 1.2** (`feat/tls12-handshake`, same package, ships as its own version after 0.4.20):
L1 key derivation ✓, L2 record protection ✓, L3a ✓, L3b fix reviewed (§5.1). Remaining in order:
fix loop → merge main → **L3c** ServerHello policy → **T3** TLS 1.3 CertificateVerify scheme/key
rule → **L4** handshake driver incl. `decrypt_error` alert wiring → **L5** record-layer integration
→ **L6** end-to-end against a real TLS 1.2 server (Node/OpenSSL oracle) → README + package
description ("TLS 1.3 and 1.2") + version bump. Until then every TLS 1.2-only server is rejected.

**Transport — research complete, implementation NOT started, decision D3 needed.**

Headline: default Chrome 140 ALSO waits for the whole lookup before the first SYN. Source at tag
140.0.7339.100: `net/socket/transport_connect_job.cc` (classic path: one resolution, full
completion at `:244-271`, split by family `:374-389`, IPv6 job at `:396-399`, IPv4 after
`kIPv6FallbackTime = 300 ms` (`transport_connect_job.h:110-117`), sequential within a family
(`transport_connect_sub_job.cc:244-262`), IPv4 starts immediately when IPv6 fails
(`transport_connect_job.cc:469-485`), 4-minute job timeout (`connect_job.cc:113-116`), error =
last-finishing failed sub-job, IPv6 reachability probe drops AAAA
(`host_resolver_manager.cc:780-795`)). Streaming connect is `HappyEyeballsV3`
(`net/base/features.cc:86-89`, `FEATURE_DISABLED_BY_DEFAULT`; resolution delay 50 ms
`dns_task_results_manager.cc:75-81`, attempt delay 250 ms `http_stream_pool.h:98-102`, parallel
attempts); whether the release finch seed enables it is UNKNOWN.

Our transport (`src/transport.ts:207-261`, `src/resolve.ts:82-129`): same shape, but (1) two
per-family lookups (`Promise.allSettled`, `resolve.ts:89-92`) instead of one — the contract is
`lookup(hostname, family: 4 | 6)` (`contracts/src/tcp-transport.ts:87-95`); (2) only the FIRST
address of each family is tried; (3) DNS time is outside the 10 s connect budget and DNS has no
timeout; (4) no IPv6 probe; (5) `close()` during connect can let a later socket reopen
(`transport.ts:314`). Measured with published 0.2.11: first SYN at 1002 ms when either lookup
takes 1 s. Callers: only fetch dials (`fetch/src/dispatch.ts:316`, no clock/timeout passed).
platform-workers' passthrough resolver relies on the dedupe (`workers-dns.ts:9-13`).
Exact pins on transport: http1, http2, quic at "0.2.9" (none of them call `connect`).
Tests to update: `tests/deterministic-clock.test.ts:403-436`, the `resolveHostCandidates` block of
`tests/dual-stack.test.ts`. Demo: `he-demo/demo.mjs`.

**Session resumption — design done, nothing built.** `plans/resumption-plan.md`. Finding: tls
0.4.19 already parses NewSessionTicket and derives PSKs but never offers them; `psk_key_exchange_modes`
is already sent. Subsets R0 contracts (`TlsSessionStore` + ticket record) → R1 ClientHello PSK
encoding/binder → R2 key schedule + resumed state machine → R3 `sessionStore` option + install
seam → R4 reuse policy/expiry → R5 fetch dep bump + browsersmith opt-in flag (default off) with a
Node-TLS-server oracle asserting `isSessionReused()` → R6 docs. Renumber versions (plan predates
today's merges). Capture a real Chrome 140 resumed ClientHello before R1.

**Real-Chrome capture harness — design done, nothing built.** `plans/chrome-capture-harness-plan.md`,
PoC `chrome-capture/poc.mjs` (GO: headless Chrome → recording relay → local TLS 1.3 + H2 server,
real ClientHello captured, no sudo). Machine has Chrome 158 / CfT 149; pinned
`140.0.7339.207` is downloadable. Subsets C1 relay → C2 normaliser → C3 fixture writer +
provenance manifest → C4 conformance tests → C5 re-capture recipe. Use an RSA-2048 server cert.

**HTTP/2 SETTINGS frame length — gap verified, fix NOT started.** `fixes/http2-settings-length.md`.
`src/frame/frame.ts:282` silently drops 1–5 trailing octets and applies the rest
(RFC 9113 §6.5 requires FRAME_SIZE_ERROR); ACK with non-zero length accepted
(`src/stream/stream.ts:829-832`). Needs a typed `FrameSizeError` (code 0x6). Branch
`fix/settings-frame-length` from http2 `main` AFTER #68 merges (0.2.18).

**Queued:** preface-PING wiring in fetch/browsersmith (after the fetch stack merges);
fetch `pool.teardown` keyed race; TLS connection emits no event on silent death; testing
exact-pin cascade (0.2.13) after the fetch/tls versions land; crawlee cascade after browsersmith.

## 8. Decisions for the maintainer

- **D1 (P0):** ship tls 0.4.19 from `3c4c749` now to turn browsersmith/tls `main` green?
  Recommended yes.
- **D2:** contracts 0.2.8 is breaking-as-patch. Accept, or publish 0.2.9 with a deprecated
  optional `signatureScheme` alias for external consumers?
- **D3:** transport connect strategy — (1) match Chrome and remove the real waste: one lookup,
  all addresses per family, DNS inside the budget, cancel fix [recommended default];
  (2) Happy Eyeballs v3 style (first family to answer gets the first SYN after 50 ms, parallel
  attempts after 250 ms) — faster where IPv6 is black-holed, diverges from default Chrome;
  (3) both, (2) behind an opt-in flag.
- **D4:** the gate's docs-only allowlist as implemented (§4.6) — keep, or add `examples/**`?
- **D5:** `CODING_STANDARDS.md` — sync every repo copy to the canonical
  `.claude/code-standards.md` and fix its false "every tsconfig.json inherits tsconfig.base.json"
  norm (or make the repos inherit), in one cross-repo pass.
- **D6:** commit lockfiles in the 19 repos to stop tool drift (§9)?
- **D7:** delete the stale `PLAN.md` files repo-wide (crypto's and devtools' are already removed
  on their branches)?
- **D8:** keep or delete the four backup bundles in `~/.zcode/branch-archive/2026-11-28/`
  (browsersmith ×3, crawlee ×1; every deleted branch is also still reachable on GitHub via its PR).
- **D9:** the wind-down fast-forwarded the dev repo's `main` directly (the repo's own convention for
  "chore: record … in memory DB" commits; a docs-only dev PR cannot pass the old gate). Veto if unwanted.

## 9. Follow-ups found today (not fixed)

- **Lint drift** — current `oxlint` 1.95 flags `void x;` under `typescript(no-meaningless-void-operator)`;
  no lockfiles → CI goes red on the next run in each repo: quic (5: `src/packet/packet.ts:228-229`,
  `packet-protection.ts:415`, `connection.ts:731,860`), http3 (6: `connection.ts`, `stream/stream.ts`),
  crypto (1, fixed on its branch). Fix = remove the statements, patch bump, per repo. Other repos
  may follow; run `npm run lint -- --deny-warnings` on every `main` at pickup.
- **`coverage-md` tool** (dev `src/coverage-md.ts`) silently rejects vitest 4 summaries (`branchesTrue`
  has `pct: "Unknown"`, fails its zod schema) → `COVERAGE.md` rotted in every repo.
- devtools: declared CLI `bin` is inert (`dist/cli.js` has no shebang, no `dispatch(process.argv)`).
- platform-workers: `src/events/workers-event-provider.ts:5` header says "8-method" (contracts has 7).
- crawlee: `.github/workflows/ci.yml:1-8` header says "browsercore-proxy"; `src/client.ts:17-19` and
  `src/types.ts:24-26` claim `safari → chrome-140` (code maps to safari-18).
- compression: `CompressionErrorOptions` not re-exported from `src/index.ts`; `src/types.ts:73-77`
  mentions `x-gzip`/empty that `ContentEncoding` cannot express. cookies: `src/index.ts:5` stale
  consumer list; `src/types.ts:120` "RFC 6256" typo. http3: README said quic/transport devDeps are
  "test use only" (nothing imports them).
- `CODING_STANDARDS.md` copies in every audited repo predate canonical §21/§22 and the lint section.
- fetch F3: "FetchError with `cause` on failed verification" is code-backed but not exercised
  end-to-end in fetch's own suite (the real-handshake proof lives in the tls package).

## 10. Lessons from today

- Copy SHAs with `git rev-parse`; a hand-typed table cost the #65 merge.
- A Layer-0 type change must be checked against every downstream `main` BEFORE merge (§1).
- An agent's final message can be a fragment (the http2 integrator stopped with a merge resolved
  and staged but uncommitted) — check `git rev-parse -q --verify MERGE_HEAD` in the worktree, then
  resume the same agent with SendMessage; it kept its context and finished.
- Agents are not addressable by short id in TaskOutput; wait for their completion notification.
- BoringSSL at the pinned revision: `https://boringssl.googlesource.com/boringssl/+/0a0009998fa180695f3e2071805dc03c9a5f3124/<path>?format=TEXT`
  (base64) works; `raw.githubusercontent.com/chromium/chromium/140.0.7339.100/net/...` works for `net/`.
- Dry-run every post-merge integration in throwaway worktrees before trusting a runbook (§6).

## 11. Local environment

PATH `npm` (10.9.8) crashes on browsersmith → use `node /opt/homebrew/Cellar/node/26.5.0/lib/node_modules/npm/bin/npm-cli.js`.
npm `overrides` conflict with `file:` deps (EOVERRIDE) → reference form `"$@browsercore/<pkg>"`,
local only. `openssl` on PATH is LibreSSL → `/opt/homebrew/opt/openssl@3/bin/openssl`.
Node 26.5.0 / OpenSSL 3.6.3 as TLS oracle. Intermittent multi-second `localhost` getaddrinfo stall.
zsh: `set -- $spec` does not word-split (use `bash -c` or `${=var}`); put jq programs in a file.

## 12. Artefacts (`~/.zcode/handoff/2026-11-28/`)

`state-snapshot.txt` (branches/PRs at pause) · `bs-pr/` (PR bodies f1–f3, dev-validate-pr, 1–6) ·
`plans/` (resumption, capture harness) · `branch-hygiene/` (deletion evidence, merge-simulation
patches, browsersmith trust integration) · `releases/` (wave-1 evidence, http2 #68 integration) ·
`docs-audits/`, `docs-reviews/`, `fixes/` · `he-demo/demo.mjs` (transport timing demo) ·
`chrome-capture/` (PoC) · `bs-cert-check/` (composed-stack harness scripts; throwaway certs not
copied) · `pr68-body-*.md`. Source caches under `/tmp/chrome-net` were NOT copied (re-fetch).
