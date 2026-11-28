#!/usr/bin/env npx tsx
/**
 * update-connection-fidelity.ts — records the connection-fidelity programme
 * (2026-11-28) in the memory DB.
 *
 * The programme started as a review of three proposals (TLS session
 * resumption, DNS caching, ping-before-reuse) and found, by running the
 * composed stack, four production defects that outranked all of them. This
 * script records the defects, their fixes, the PR state, the operational
 * lessons and the work still open. Idempotent: every fact is upserted, so
 * re-running it refreshes statuses without duplicating rows.
 */

import { getMemoryDb, ensureSchema, upsertFact, createTask, type Scope } from "./memory-db.ts";

const facts: Array<{
    id: string;
    scope: Scope;
    statement: string;
    base_confidence: number;
    stability?: "stable" | "evolving" | "experimental";
    coupling: string;
    detail: string;
    agents_must_know: string;
}> = [
    {
        id: "bugs/h1-over-tls-no-response",
        scope: "bugs",
        statement:
            "HTTP/1.1 over TLS never delivered a response in @browsercore/fetch <= 0.2.26: every https origin whose ALPN selected http/1.1 (or no ALPN) hung until timeoutMs. Fixed in fetch 0.2.27 (branch fix/http1-over-tls-data).",
        base_confidence: 1.0,
        coupling: "@browsercore/fetch, @browsercore/http1",
        detail:
            "Root cause: Http1ConnectionImpl is push-driven (consumes only transport \"data\" events, never read()); TlsTransportAdapter forwarded only close/error and never emitted \"data\". The one test of that branch faked both the TLS and the HTTP/1.1 connection. Fix: the adapter runs a single pump owning tls.read() while a \"data\" listener is attached (push mode, HTTP/1.1) and stays a pure passthrough otherwise (pull mode, HTTP/2); terminal contract: on a failed read it emits \"error\" at most once and then exactly one \"close\", last; the pool treats an entry whose effective transport (the TLS adapter for https) has closed as dead at take time and watches its close. Verified by execution on the composed stack: ~20 ms instead of a 30 s timeout; a server reset before any response rejects in 1-2 ms with ConnectionClosedError.",
        agents_must_know:
            "- First review found a blocker: the first fix emitted only \"error\" on silent TLS death; HTTP/1.1 listens only for \"close\", so in-flight requests still hung. Terminal sequence must be error (<=1) then close (exactly once, last).\n- TlsConnectionImpl emits NO event when the peer dies silently during application reads and emits \"close\" only on a LOCAL close; the adapter compensates. Any new TLS consumer must handle this.",
    },
    {
        id: "bugs/certificate-signature-parse-throw",
        scope: "bugs",
        statement:
            "@browsercore/tls <= 0.4.18 rejected the handshake for ANY chain containing a certificate signed with an algorithm outside four hardcoded OIDs (SHA-384/512 RSA, ECDSA-SHA512, Ed25519, non-SHA-256 RSA-PSS), even with chain verification off. Fixed in tls 0.4.19 + contracts 0.2.8.",
        base_confidence: 1.0,
        coupling: "@browsercore/tls, @browsercore/contracts",
        detail:
            "parseCertificate called oidToSignatureScheme at PARSE time and it threw. Fix: a full SignatureAlgorithmIdentifier parser (RFC 5280 §4.1.1.2, RFC 4055; non-minimal DER INTEGERs rejected); Certificate.signatureAlgorithm is a discriminated union {kind:\"supported\",scheme} | {kind:\"rejected\",reason,oid}; a rejection policy runs in EVERY mode; Certificate now has ONE canonical definition in @browsercore/contracts (with selfSigned) and tls re-exports it. Verified by execution: an RSA/SHA-384 self-signed server certificate is accepted in 10 ms (was rejected in 13 ms).",
        agents_must_know:
            "- tls 0.4.19 declares @browsercore/contracts ^0.2.8: publish contracts 0.2.8 FIRST or tls's engine conformance proof fails to compile.\n- RFC 4055 PSS parameters have NO pSourceAlgorithm; the fields are hashAlgorithm, maskGenAlgorithm, saltLength, trailerField.",
    },
    {
        id: "bugs/create-client-no-platform",
        scope: "bugs",
        statement:
            "browsersmith <= 0.0.23: createClient() without an explicit platform threw \"createClient requires an events provider\" — the README \"What it does\" examples were broken in the published package. Fixed in browsersmith 0.0.24.",
        base_confidence: 1.0,
        coupling: "browsersmith, @browsercore/fetch",
        detail:
            "src/client.ts createClient forwarded options to fetch's createClient without a platform; fetch has had no EventProvider fallback since its 0.2.x refactor. fetch() and crawl() worked because they pass the default platform. tests/client-defaults.test.ts mocked fetch's createClient and never saw the throw. Fix: createClient passes `platform: rest.platform ?? defaultPlatform` (laziness preserved). Covered by the first real-loopback tests in browsersmith.",
        agents_must_know:
            "- Mocking the layer you are configuring hides contract breaks: at least one test per entry point must run the real composition.",
    },
    {
        id: "bugs/http1-interim-desync",
        scope: "bugs",
        statement:
            "@browsercore/http1 <= 0.2.7: interim 1xx responses (103 Early Hints, 100 Continue) were returned as the FINAL response and the real response was left buffered for the next request; Content-Length outranked Transfer-Encoding; a truncated body resolved as success; conflicting framing headers mis-framed; connections stayed reusable after a mid-message failure. Fixed in http1 0.2.8.",
        base_confidence: 1.0,
        coupling: "@browsercore/http1, @browsercore/fetch",
        detail:
            "Fixes on branch fix/connection-close-response-framing: a pure framing classifier; ConnectionClosedError carries bytesReceived; ResponseTruncatedError; interim 1xx responses are drained and skipped (optional onInformationalResponse hook; 101 and more than 10 interim responses are typed errors); ONE joined header extraction feeds classifier and parser; any desynchronising outcome abandons the connection and later requests reject with a typed ConnectionClosedError.",
        agents_must_know:
            "- A connection left mid-message must be closed by the state machine, not merely documented as unusable.",
    },
    {
        id: "bugs/gap-report-false-cells",
        scope: "bugs",
        statement:
            "@browsercore/testing captures/IMPERSIONATION_GAPS_REPORT.md contained false cells (rows 5, 8, 9, 11, 12, 14, 18); row 12 claimed \"we resume tickets\" although pre_shared_key is never offered. Corrected with a dated erratum in testing 0.2.12; every capture is curl-impersonate output or a synthetic fixture — none was recorded from a real browser.",
        base_confidence: 1.0,
        coupling: "@browsercore/testing, browsersmith docs",
        detail:
            "The chrome-140 and firefox-128 TLS ClientHello files in BOTH repos are 96-byte synthetic stubs; the real curl-impersonate captures (chrome-131, firefox-133, safari-17) ship inside the published @browsercore/testing package. CaptureMeta.source gained \"synthetic-fixture\". A docs pass in browsersmith corrected the byte-for-byte/real-browser claims — and its first attempt introduced NEW falsehoods, all caught in adversarial review.",
        agents_must_know:
            "- Truth passes need the same adversarial verification as code: every corrected sentence must be checked against primary evidence.",
    },
    {
        id: "operational/oxlint-1-95-lint-drift",
        scope: "operational",
        statement:
            "oxlint 1.95.0 (published 2026-11-23) breaks `npm run lint` on every repo that uses a caret range without a committed lockfile (type-aware no-meaningless-void-operator now rejects `void x;`) and breaks `npm install` on repos that pin oxlint-tsgolint exactly to 7.0.2007 (ERESOLVE).",
        base_confidence: 1.0,
        coupling: "all repos, CI",
        detail:
            "Affected: fetch (2 errors), testing (8), http1 (1); http2 and http1 (install). Fixes used: delete the meaningless void statements; set oxlint-tsgolint to \"^7.0.2008\".",
        agents_must_know:
            "- Always run the four gates on the UNTOUCHED tree first; a red baseline is a stop condition.\n- `void x;` for an unused binding is no longer accepted: prefix the parameter with `_`.",
    },
    {
        id: "architecture/fetch-stale-connection-retry",
        scope: "architecture",
        statement:
            "@browsercore/fetch 0.2.28 resends a request transparently when it fails on a REUSED connection before any response (final headers OR an interim 1xx) with a connection-class error — Chromium's rule (net/http/http_network_transaction.cc ShouldResendRequest).",
        base_confidence: 0.95,
        coupling: "@browsercore/fetch, @browsercore/http1 0.2.8, @browsercore/http2 0.2.17",
        detail:
            "A pure classifier (src/retry.ts) drives a loop in client.ts dispatch: reused && !responseStarted && connection error -> resend, any method, identical bytes (cookies not re-evaluated); HTTP/2 GOAWAY(NO_ERROR)/RST_STREAM(REFUSED_STREAM)/ping timeout are resent without the reuse precondition (budget 2); connection-error budget 50 (Chromium 140 has no separate constant; kept defensively); a 408 on a reused HTTP/1.1 connection is resent once; timeoutMs is per attempt; opt-out via retryOnStaleConnection; one typed `requestResend` event per resend. Verified on the composed stack with a TCP relay that cuts exactly one connection: HTTP/2 and HTTP/1.1 over TLS, cut before or after the request is written, resent in ~17 ms (20/20).",
        agents_must_know:
            "- RST_STREAM(NO_ERROR) before headers is NOT resent (Chromium: ERR_HTTP2_PROTOCOL_ERROR); a GOAWAY whose last_stream_id covers the in-flight stream is waited on, not resent. Both confirmed from the Chromium source.\n- To test a fix end to end, cut the connection at the TCP level; a scripted `read()` rejection is not a shape a real socket produces on the HTTP/2 path.",
    },
    {
        id: "architecture/http2-preface-ping-and-headers-hook",
        scope: "architecture",
        statement:
            "@browsercore/http2 0.2.16 adds an OPT-IN Chrome-style preface PING (Http2Options.prefacePing); 0.2.17 adds Http2Request.onResponseHeaders and typed fatal frame errors.",
        base_confidence: 0.95,
        coupling: "@browsercore/http2, @browsercore/fetch",
        detail:
            "Chrome (Chromium 140 net/spdy/spdy_session.cc): before HEADERS or a non-empty DATA frame on a session with no read for >10 s, send a PING (id from 1, +1 per ping) without waiting; CheckPingStatus RE-ARMS while the ping is unacknowledged and drains the session once no read has happened for 10 s. Documented deviations: no heartbeat trigger; ACKs matched by opaque data. browsersmith does not enable prefacePing yet (wiring pending).",
        agents_must_know:
            "- \"Browsers never ping before reuse\" is FALSE for HTTP/2; it is true for HTTP/1.1.\n- Establish protocol behaviour from the upstream source and quote it.",
    },
    {
        id: "architecture/tls12-building-blocks",
        scope: "architecture",
        statement:
            "TLS 1.2 is being built in @browsercore/tls on branch feat/tls12-handshake as small pure subsets under src/tls12/. DONE and approved: PRF + key derivation (L1), AEAD record protection (L2), one suite table (U1), peer key algorithm + signature-scheme compatibility (L3a), handshake messages + ECDHE agreement + ServerKeyExchange verification (L3b, with a fix round in progress). NOT built: ServerHello policy (L3c), handshake driver (L4), record-layer integration (L5), Node-oracle end-to-end tests (L6).",
        stability: "experimental",
        base_confidence: 0.9,
        coupling: "@browsercore/tls",
        detail:
            "Scope: the six ECDHE AEAD suites Chrome offers (0xC02B, 0xC02F, 0xC02C, 0xC030, 0xCCA9, 0xCCA8); CBC and static-RSA suites are rejected. L1 is checked against NIST ACVP and OpenSSL vectors plus an independent reference PRF. L2 follows BoringSSL: the AES-GCM explicit nonce is the 64-bit big-endian sequence number. L3a rules (all from BoringSSL): certificate signatures are checked by key TYPE only; TLS 1.2 ServerKeyExchange by key type too (curve-generic ECDSA); the curve is checked only in TLS 1.3 CertificateVerify; a handshake scheme must also be in the client's offered list; RSA-PSS needs modulus >= 2*hash+2 bytes. The branch is stacked on the certificate branch (fix/certificate-signature-algorithms) and declares contracts ^0.2.8.",
        agents_must_know:
            "- Go's crypto/tls prf_test.go does NOT contain the commonly cited TLS 1.2 PRF vectors; use NIST ACVP / OpenSSL vectors.\n- Do not export src/tls12/* from the barrel until the integrating commit wires and documents them.\n- CertificateRequest signature pairs must be kept as raw numbers (BoringSSL never aborts on unknown pairs); point-encoding checks belong at key agreement, not at ServerKeyExchange parse.",
    },
    {
        id: "architecture/certificate-validation-default",
        scope: "architecture",
        statement:
            "By default the stack validates ONLY that the leaf certificate matches the hostname. Chain verification is OPT-IN: fetch 0.2.29 adds `trustAnchors`, browsersmith 0.0.25 adds `systemTrustAnchors()` (Node's bundled Mozilla roots via node:tls rootCertificates PLUS certificates from the NODE_EXTRA_CA_CERTS file, which rootCertificates alone does not include). Whether to change the default is the maintainer's decision.",
        stability: "evolving",
        base_confidence: 0.95,
        coupling: "@browsercore/tls, @browsercore/fetch, browsersmith",
        detail:
            "tls 0.4.19 (branch fix/certificate-signature-algorithms): path building from the leaf to a trust anchor with backtracking (root-omitted, out-of-order and cross-signed chains), pinned leaves anchored by DN+SPKI without a signature check, CA constraints, pathLen, validity; unrecognized critical extensions rejected; EKU serverAuth enforced like Chromium 140 (leaf AND intermediates). IN PROGRESS: name constraints (dNSName / iPAddress; a critical nameConstraints certificate is rejected until this lands) and malformed non-critical extension values. Real end-to-end tests in browsersmith: root-omitted chain verifies in 13 ms; wrong root, expired leaf and wrong host are rejected with the reason named.",
        agents_must_know:
            "- Do not describe browsersmith as performing \"real certificate-validating handshakes\" by default.\n- Name constraints must land before opt-in verification is called production-ready.",
    },
    {
        id: "patterns/verify-composed-stack-by-execution",
        scope: "patterns",
        statement:
            "Green unit suites with 94-99% coverage did not reveal four production defects of the composed stack. Acceptance for stack-level work must include running the COMPOSED stack (browsersmith + local builds of the changed packages, symlinked into a scratch checkout) against loopback servers: an HTTP/1.1-only node:https server, an RSA/SHA-384 certificate, createClient() with no arguments, a TCP relay that cuts a pooled connection.",
        base_confidence: 1.0,
        coupling: "process, all repos",
        detail:
            "Adversarial review with mutation testing caught, after the implementer reported done: a missing terminal \"close\" that left in-flight HTTP/1.1 requests hanging; a lookup table resolving Object.prototype names; a response mix-up pinned as expected by a test; inverted direction docs on crypto methods; a table stricter than BoringSSL; a README pointer to a section title that does not exist in the published package. Process that worked: baseline gates on the untouched tree first; a binding spec per subset; independent reviewer that re-runs gates and mutates the implementation; fixes as new commits; stop-and-report instead of improvising. Several of the orchestrator's own harnesses were wrong before the stack was (flags not reset, a relay that stopped forwarding, a one-shot kill applied to the resend) — check the harness before blaming the stack.",
        agents_must_know:
            "- With symlinked (file:) packages a build resolves its own dependencies from its own worktree: snapshot EVERY changed package into its own worktree or the swap silently does not take effect.\n- Background agents cannot get answers from AskUserQuestion; briefs must say \"if blocked, stop and report\".",
    },
    {
        id: "operational/pr-gate-and-release-order-2026-11-28",
        scope: "operational",
        statement:
            "PR state on 2026-11-28: six PRs open and green in CI — browsercore-contracts #19 (0.2.8), browsercore-http1 #52 (0.2.8), browsercore-http2 #67 (0.2.16) and #68 (0.2.17, stacked on #67), browsercore-testing #65 (0.2.12), browsersmith #80 (0.0.24). Not open yet because validate-pr rejects their unpublished dependencies: tls 0.4.19 (needs contracts 0.2.8), fetch 0.2.27/0.2.28/0.2.29 (need contracts 0.2.8, http1 0.2.8, http2 0.2.16/0.2.17), browsersmith 0.0.25 (needs fetch 0.2.29, tls 0.4.19, http1 0.2.8, http2 0.2.17, contracts 0.2.8), feat/tls12-handshake (no version bump yet; needs contracts 0.2.8).",
        base_confidence: 0.95,
        coupling: "all repos, dev repo",
        detail:
            "Rules applied: only the pr-gatekeeper agent runs `gh pr create`, only after `npx tsx scripts/validate-pr.ts --repo <worktree> --branch <branch>` exits 0 (run from /Users/matte/all-projects/browsercore-dev). validate-pr has NO docs-only exemption: a branch without a version bump fails its version check, so docs-only commits were folded into the browsersmith 0.0.24 PR. PR bodies use the maintainer's template (## What does this PR change? / ## Checklist with checked boxes that are true / ## AI-assisted contribution?). Merge order: contracts, http1, http2 #67 then #68, testing, browsersmith #80; then open the next layer in DAG order. @browsercore/testing pins exact versions of everything and needs a cascade bump after tls/fetch publish.",
        agents_must_know:
            "- Open blocked PRs as soon as the versions they declare are live on npm; never bypass the gate, never merge on the maintainer's behalf.\n- fetch branches pin @browsercore/contracts 0.2.8 (dependency + override) to match the tls they resolve; this was consistency hygiene, NOT a proven CI break (the predicted type error could not be reproduced with linked worktrees).",
    },
    {
        id: "operational/local-tooling-notes",
        scope: "operational",
        statement:
            "On this machine: the `npm` on PATH (~/.local/bin/npm, 10.9.8) crashes installing browsersmith; use Node 26's bundled npm 11.19.0 (`node /opt/homebrew/Cellar/node/26.5.0/lib/node_modules/npm/bin/npm-cli.js`). `localhost` lookups occasionally stall for several seconds under parallel load (seen twice), so real-TLS loopback tests pin the resolver. npm `overrides` conflict with `file:` dependencies (EOVERRIDE): for local development set the override to the reference form (`\"$@browsercore/fetch\"`).",
        base_confidence: 0.9,
        coupling: "local tooling",
        detail:
            "Verified 2026-11-28. LibreSSL is the `openssl` on PATH; use /opt/homebrew/opt/openssl@3/bin/openssl for certificate fixtures. Node 26.5.0 (OpenSSL 3.6) serves as a TLS 1.2 and TLS 1.3 oracle.",
        agents_must_know:
            "- A failed install may not be a repo problem; check which npm and which openssl are on PATH first.",
    },
    {
        id: "architecture/connection-fidelity-open-followups",
        scope: "architecture",
        statement:
            "Known, reported, NOT built (out of the programme's scope so far): (1) @browsercore/transport waits for BOTH address families to resolve before connecting (Chrome connects as each family resolves); (2) @browsercore/http2 accepts a SETTINGS frame whose length is not a multiple of 6 (RFC 9113 §6.5 requires FRAME_SIZE_ERROR); (3) pool.teardown(url, proxy) is keyed by origin, so under concurrent requests a teardown can evict a newer pooled entry; (4) TlsConnectionImpl emits no event when the peer dies silently (the fetch adapter compensates); (5) TLS session resumption, the real-Chrome capture harness and the preface-PING wiring in fetch/browsersmith are planned, not started; (6) TLS 1.2: ServerHello policy, driver, record-layer integration, end-to-end tests; (7) CertificateVerify (TLS 1.3) must additionally check that the scheme matches the certificate key.",
        stability: "evolving",
        base_confidence: 0.85,
        coupling: "@browsercore/transport, @browsercore/http2, @browsercore/fetch, @browsercore/tls, @browsercore/testing",
        detail:
            "Reviewer-requested items still valid: resumption belongs in the stack (half-built: tickets parsed and cached per connection, pre_shared_key never offered); DNS caching does not belong (injectable Platform.network.dns); ping-and-wait is not Chrome behaviour.",
        agents_must_know:
            "- Treat these as candidates with evidence, not as fixes in flight.",
    },
];

const task = {
    id: "connection-fidelity-programme-2026-11-28",
    title: "Connection fidelity programme: HTTP/1.1 over TLS, certificate parsing, createClient(), stale-connection retry, opt-in verification, TLS 1.2",
    description:
        "Open PRs (CI green): browsercore-contracts #19, browsercore-http1 #52, browsercore-http2 #67 + #68, browsercore-testing #65, browsersmith #80. " +
        "Pushed branches waiting for upstream publishes before their PR can pass validate-pr: tls fix/certificate-signature-algorithms (0.4.19; name-constraints subset in progress), " +
        "fetch fix/http1-over-tls-data (0.2.27), feat/stale-connection-retry (0.2.28), feat/trust-anchor-option (0.2.29); browsersmith feat/trust-anchor-option (0.0.25, implemented, review in progress); tls feat/tls12-handshake (TLS 1.2 building blocks + handshake messages, no version bump). " +
        "Worktrees live under /Users/matte/.zcode/worktrees/cf/<repo>; orchestration scratch (harness scripts, PR bodies) under /tmp/bs-cert-check and /tmp/bs-pr. " +
        "Orchestrator-owned snapshots to remove at the end: worktrees browsercore-tls-verify, browsercore-tls-verify2, browsercore-fetch-verify, browsercore-fetch-retry-verify, browsersmith-e2e; redundant branches feat/tls12-key-derivation, feat/tls12-record-protection (cherry-picked), docs/capture-provenance-and-fidelity-claims and fix/crypto-provider-signature-schemes (folded into browsersmith PR #80). " +
        "Every subset passed an independent adversarial review with mutation testing. Remaining: name constraints, CertificateVerify key check, TLS 1.2 ServerHello policy/driver/record integration/e2e, resumption (opt-in, default off), real-Chrome capture harness, preface-PING wiring, open the blocked PRs in DAG order.",
    repo: "polyrepo",
};

async function main() {
    const db = await getMemoryDb();
    await ensureSchema(db);

    for (const fact of facts) {
        try {
            await upsertFact(db, fact);
            console.log(`✓ ${fact.id}`);
        } catch (e) {
            console.log(`✗ ${fact.id}: ${e}`);
        }
    }

    // An in-progress task so the next session's brief lists the programme.
    const existing = (await db.prepare("SELECT id FROM tasks WHERE id = ?").get(task.id)) as
        | { id: string }
        | null
        | undefined;
    if (!existing) {
        await createTask(db, task);
        console.log(`✓ task ${task.id}`);
    } else {
        await db.prepare(
            "UPDATE tasks SET title = ?, description = ?, repo = ? WHERE id = ?",
        ).run(task.title, task.description, task.repo, task.id);
        console.log(`↻ task ${task.id}`);
    }
    // libSQL rejects `INSERT OR IGNORE` (and the upsert form differs from
    // SQLite's), so guard each link with an existence check instead.
    for (const fact of facts) {
        const linked = (await db.prepare(
            "SELECT 1 AS present FROM task_facts WHERE task_id = ? AND fact_id = ? AND relationship = 'created'",
        ).get(task.id, fact.id)) as { present: number } | null | undefined;
        if (linked !== null && linked !== undefined) {
            continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- links are written in a fixed order
        await db.prepare(
            "INSERT INTO task_facts (task_id, fact_id, relationship) VALUES (?, ?, 'created')",
        ).run(task.id, fact.id);
    }

    await db.close();
}
main();
