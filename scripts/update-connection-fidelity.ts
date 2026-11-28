#!/usr/bin/env npx tsx
/**
 * update-connection-fidelity.ts — records the connection-fidelity programme
 * (2026-11-28) in the memory DB.
 *
 * The programme started as a review of three proposals (TLS session
 * resumption, DNS caching, ping-before-reuse) and found, by running the
 * composed stack, four production defects that outranked all of them. This
 * script records the defects, their fixes, the operational lessons and the
 * work still open. Idempotent: every fact is upserted, so re-running it
 * refreshes statuses without duplicating rows.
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
            "HTTP/1.1 over TLS never delivered a response in @browsercore/fetch <= 0.2.26: every https origin whose ALPN selected http/1.1 (or no ALPN) hung until timeoutMs. Fixed in fetch 0.2.27.",
        base_confidence: 1.0,
        coupling: "@browsercore/fetch, @browsercore/http1",
        detail:
            "Root cause: Http1ConnectionImpl is push-driven (consumes only transport \"data\" events, never read()); TlsTransportAdapter forwarded only close/error and never emitted \"data\". The one test of that branch faked both the TLS and the HTTP/1.1 connection. Fix (branch fix/http1-over-tls-data): the adapter runs a single pump owning tls.read() while a \"data\" listener is attached (push mode, HTTP/1.1) and stays a pure passthrough otherwise (pull mode, HTTP/2); terminal contract: on a failed read it emits \"error\" at most once and then exactly one \"close\", last; the pool treats an entry whose effective transport (the TLS adapter for https) has closed as dead at take time and watches its close. Verified by execution on the composed stack: 21 ms instead of a 30 s timeout; a server reset before any response rejects in 1-2 ms with ConnectionClosedError.",
        agents_must_know:
            "- First review found a blocker: the first fix emitted only \"error\" on silent TLS death; HTTP/1.1 listens only for \"close\", so in-flight requests still hung. Terminal sequence must be error (<=1) then close (exactly once, last).\n- TlsConnectionImpl emits NO event when the peer dies silently during application reads and emits \"close\" only on a LOCAL close; the adapter compensates. Any new TLS consumer must handle this.\n- A test that injects the event the code under test was supposed to emit is not a test of that code.",
    },
    {
        id: "bugs/certificate-signature-parse-throw",
        scope: "bugs",
        statement:
            "@browsercore/tls <= 0.4.18 rejected the handshake for ANY chain containing a certificate signed with an algorithm outside four hardcoded OIDs (SHA-384/512 RSA, ECDSA-SHA512, Ed25519, non-SHA-256 RSA-PSS), even with chain verification off. Fixed in tls 0.4.19 + contracts 0.2.8.",
        base_confidence: 1.0,
        coupling: "@browsercore/tls, @browsercore/contracts",
        detail:
            "parseCertificate called oidToSignatureScheme at PARSE time and it threw; the error was wrapped in a misleading \"may be compressed (RFC 8879)\" message. id-RSASSA-PSS was silently mapped to sha256 regardless of parameters. Fix: a full SignatureAlgorithmIdentifier parser (RFC 5280 §4.1.1.2, RFC 4055; non-minimal DER INTEGERs rejected like BoringSSL); Certificate.signatureAlgorithm is a discriminated union {kind:\"supported\",scheme} | {kind:\"rejected\",reason,oid}; a rejection policy runs in EVERY mode (SHA-1/MD5/unknown on a non-self-signed certificate fails; self-signed certificates are exempt); Certificate now has ONE canonical definition in @browsercore/contracts (with selfSigned) and tls re-exports it. Verified by execution: an RSA/SHA-384 self-signed server certificate is accepted in 10 ms (was rejected in 13 ms).",
        agents_must_know:
            "- tls 0.4.19 declares @browsercore/contracts ^0.2.8: publish contracts 0.2.8 FIRST or tls's engine conformance proof fails to compile.\n- RFC 4055 PSS parameters have NO pSourceAlgorithm (that is RSAES-OAEP); the fields are hashAlgorithm, maskGenAlgorithm, saltLength, trailerField.\n- Do not assert the composition of Node's bundled root store in tests (SHA-1 roots are being removed); assert invariants only.\n- The Node crypto provider (browsersmith) verifies ECDSA generically: the curve is NOT enforced, only the digest.",
    },
    {
        id: "bugs/create-client-no-platform",
        scope: "bugs",
        statement:
            "browsersmith <= 0.0.23: createClient() without an explicit platform threw \"createClient requires an events provider\" — the README \"What it does\" examples were broken in the published package. Fixed in browsersmith 0.0.24.",
        base_confidence: 1.0,
        coupling: "browsersmith, @browsercore/fetch",
        detail:
            "src/client.ts createClient forwarded options to fetch's createClient without a platform; fetch has had no EventProvider fallback since its 0.2.x refactor. fetch() and crawl() worked because they pass the default platform. tests/client-defaults.test.ts mocked fetch's createClient and never saw the throw; every e2e fixture passed a platform explicitly. Fix: createClient passes `platform: rest.platform ?? defaultPlatform` (laziness preserved). Covered by the first real-loopback tests in browsersmith (tests/create-client-default-platform.test.ts).",
        agents_must_know:
            "- Mocking the layer you are configuring hides contract breaks: at least one test per entry point must run the real composition.\n- The ./core entry re-exports fetch's own fetch/createClient, which DO require a platform (or at minimum an events provider).",
    },
    {
        id: "bugs/http1-interim-desync",
        scope: "bugs",
        statement:
            "@browsercore/http1 <= 0.2.7: interim 1xx responses (103 Early Hints, 100 Continue) were returned as the FINAL response and the real response was left buffered for the next request (response mix-up); Content-Length outranked Transfer-Encoding; a truncated body resolved as success; conflicting/duplicate framing headers mis-framed; connections stayed reusable after a mid-message failure. Fixed in http1 0.2.8.",
        base_confidence: 1.0,
        coupling: "@browsercore/http1, @browsercore/fetch",
        detail:
            "Fixes on branch fix/connection-close-response-framing: a pure framing classifier (headers-incomplete | bodyless | content-length | chunked | close-delimited); ConnectionClosedError carries bytesReceived; ResponseTruncatedError (headers complete, body short); interim 1xx responses are drained and skipped (optional onInformationalResponse hook; 101 and more than 10 interim responses are typed errors); ONE joined header extraction feeds classifier and parser (Transfer-Encoding wins over Content-Length; conflicting or off-grammar Content-Length is rejected); any desynchronising outcome abandons the connection (terminal closed with reason \"desynchronised\") and later requests reject with a typed ConnectionClosedError.",
        agents_must_know:
            "- A connection left mid-message must be closed by the state machine, not merely documented as unusable.\n- Two stages that read the same header differently (first line vs last line) silently disagree: join all field lines once.",
    },
    {
        id: "bugs/gap-report-false-cells",
        scope: "bugs",
        statement:
            "@browsercore/testing captures/IMPERSIONATION_GAPS_REPORT.md contained false cells (rows 5, 8, 9, 11, 12, 14, 18); row 12 claimed \"we resume tickets\" although pre_shared_key is never offered. Corrected with a dated erratum in testing 0.2.12; every capture is curl-impersonate output or a synthetic fixture — none was recorded from a real browser.",
        base_confidence: 1.0,
        coupling: "@browsercore/testing, browsersmith docs",
        detail:
            "The chrome-140 and firefox-128 TLS ClientHello files in BOTH repos are 96-byte synthetic stubs (2 suites, 4 extensions, no key share); the real curl-impersonate captures (chrome-131, firefox-133, safari-17) ship inside the published @browsercore/testing package. CaptureMeta.source gained \"synthetic-fixture\". A docs pass in browsersmith corrected the byte-for-byte/real-browser claims — and its first attempt introduced NEW falsehoods (NewSessionTicket \"not implemented\"; \"14 of 16\" vs the test's 15; a \"17-byte\" frame that is 21 bytes), all caught in adversarial review.",
        agents_must_know:
            "- Truth passes need the same adversarial verification as code: every corrected sentence must be checked against primary evidence.\n- browsersmith's strongest real-browser pin is a hash-level JA4 from a real Chrome 146 (tests/fingerprint-computation.test.ts); byte parity is against curl-impersonate-profile captures only.",
    },
    {
        id: "operational/oxlint-1-95-lint-drift",
        scope: "operational",
        statement:
            "oxlint 1.95.0 (published 2026-11-23) breaks `npm run lint` on every repo that uses a caret range without a committed lockfile (type-aware no-meaningless-void-operator now rejects `void x;`) and breaks `npm install` on repos that pin oxlint-tsgolint exactly to 7.0.2007 (ERESOLVE). Affected: fetch (2 errors), testing (8), http1 (1), http2 and http1 (install).",
        base_confidence: 1.0,
        coupling: "all repos, CI",
        detail:
            "All CI runs on main predate the release, so main is stale-green: the next PR in an affected repo fails until a baseline fix lands. Fixes used here: delete the meaningless void statements (one `fix:` commit per repo) and set oxlint-tsgolint to \"^7.0.2008\" (one `ci:` commit). Repos with a committed lockfile (tls, contracts, proxy, platform-workers, devtools, crawlee) are not affected until their lock is refreshed.",
        agents_must_know:
            "- Always run the four gates on the UNTOUCHED tree before changing anything; a red baseline is a stop condition, not something to build on.\n- `void x;` for an unused binding is no longer accepted: prefix the parameter with `_` instead.",
    },
    {
        id: "architecture/fetch-stale-connection-retry",
        scope: "architecture",
        statement:
            "@browsercore/fetch 0.2.28 resends a request transparently when it fails on a REUSED connection before any response headers arrive with a connection-class error — Chromium's rule (net/http/http_network_transaction.cc ShouldResendRequest).",
        stability: "evolving",
        base_confidence: 0.9,
        coupling: "@browsercore/fetch, @browsercore/http1 0.2.8, @browsercore/http2 0.2.17",
        detail:
            "A pure classifier (src/retry.ts) drives a loop in client.ts dispatch: reused && !responseStarted && connection error -> resend, any method, identical bytes (cookies not re-evaluated); HTTP/2 GOAWAY(NO_ERROR)/RST_STREAM(REFUSED_STREAM)/ping timeout are resent without the reuse precondition (budget 2); connection-error budget 50; a 408 on a reused HTTP/1.1 connection is resent once; timeoutMs is per attempt; opt-out via retryOnStaleConnection; one typed event per resend on the injected EventProvider. Needs http1 0.2.8 (ConnectionClosedError vs ResponseTruncatedError tells \"before response\" from \"after\") and http2 0.2.17 (Http2Request.onResponseHeaders hook). Known deviation: for HTTP/1.1 a death after a 1xx is still resent (http1 has no response-headers hook).",
        agents_must_know:
            "- The earlier test asserting \"the error MUST surface (no band-aid retry)\" encoded a decision Chromium contradicts; it was rewritten with the citation.\n- Publish order: http1 0.2.8 and http2 0.2.16/0.2.17 before fetch 0.2.28 can pass validate-pr.",
    },
    {
        id: "architecture/http2-preface-ping-and-headers-hook",
        scope: "architecture",
        statement:
            "@browsercore/http2 0.2.16 adds an OPT-IN Chrome-style preface PING (Http2Options.prefacePing); 0.2.17 adds Http2Request.onResponseHeaders and typed fatal frame errors.",
        base_confidence: 0.95,
        coupling: "@browsercore/http2, @browsercore/fetch",
        detail:
            "Chrome (Chromium 140 net/spdy/spdy_session.cc, verified clause by clause): before HEADERS or a non-empty DATA frame on a session with no read for >10 s, send a PING (id from 1, +1 per ping) and continue without waiting; CheckPingStatus RE-ARMS while the ping is unacknowledged and drains the session (ERR_HTTP2_PING_FAILED) once no read has happened for 10 s. Deliberate documented deviations: the heartbeat call site (CheckConnectionStatus, network-activity wakeups) is not implemented, and ACKs are matched by opaque data rather than \"any ACK\". Fatal frame-dispatch errors are normalised to FrameParseError; transport failures pass through un-wrapped. browsersmith does not enable prefacePing yet (fetch/browsersmith wiring pending).",
        agents_must_know:
            "- \"Browsers never ping before reuse\" is FALSE for HTTP/2; it is true for HTTP/1.1 (kernel-state peek only).\n- Establish protocol behaviour from the upstream source and quote it; do not rely on memory (a one-shot hung check was wrong — Chrome re-arms).",
    },
    {
        id: "architecture/tls12-building-blocks",
        scope: "architecture",
        statement:
            "TLS 1.2 is being built in @browsercore/tls as small pure subsets under src/tls12/: L1 PRF + key derivation (RFC 5246, RFC 7627) and L2 AEAD record protection (RFC 5288, RFC 7905) exist as internal, unexported modules on feature branches; the handshake (messages, driver, record-layer integration) is NOT built yet.",
        stability: "experimental",
        base_confidence: 0.9,
        coupling: "@browsercore/tls",
        detail:
            "Scope: the six ECDHE AEAD suites Chrome offers (0xC02B, 0xC02F, 0xC02C, 0xC030, 0xCCA9, 0xCCA8); the CBC and static-RSA suites Chrome also advertises are rejected. L1 is checked against NIST ACVP and OpenSSL published vectors plus an independent reference PRF; the EMS master secret is 48 bytes for every suite; RFC 5246 §5 sets no 2^16 cap on PRF output. L2 follows BoringSSL exactly: the TLS 1.2 AES-GCM explicit nonce is the 64-bit big-endian sequence number (ssl/ssl_aead_ctx.cc) and the receiver trusts the wire's explicit nonce; sequence numbers are bigint. L1 and L2 each define the six-suite table separately — unify them (one table) when integrating.",
        agents_must_know:
            "- Go's crypto/tls prf_test.go does NOT contain the commonly cited TLS 1.2 PRF vectors; use NIST ACVP / OpenSSL vectors.\n- Do not export src/tls12/* from the barrel until the integrating commit wires and documents them.",
    },
    {
        id: "architecture/certificate-validation-default",
        scope: "architecture",
        statement:
            "By default the stack validates ONLY that the leaf certificate matches the hostname. Chain-of-trust, CA flags, path length and expiry are checked only when trust anchors are supplied, and browsersmith's public API supplies none. Making verification available (opt-in) and whether to change the default are separate decisions; the default is the maintainer's.",
        base_confidence: 1.0,
        coupling: "@browsercore/tls, @browsercore/fetch, browsersmith",
        detail:
            "Before this programme even the opt-in path was unusable: it required the server to send the root and could not parse SHA-1-self-signed anchors. Certificate path building from the leaf to a trust anchor (root-omitted chains, out-of-order and cross-signed intermediates) and an opt-in trust-anchor option in fetch/browsersmith are in progress.",
        agents_must_know:
            "- Do not describe browsersmith as performing \"real certificate-validating handshakes\" until chain verification is on by default.",
    },
    {
        id: "patterns/verify-composed-stack-by-execution",
        scope: "patterns",
        statement:
            "Green unit suites with 94-99% coverage did not reveal four production defects of the composed stack. Acceptance for stack-level work must include running the COMPOSED stack (browsersmith + local builds of the changed packages, symlinked into a scratch checkout) against loopback servers: an HTTP/1.1-only node:https server, an RSA/SHA-384 certificate, createClient() with no arguments.",
        base_confidence: 1.0,
        coupling: "process, all repos",
        detail:
            "Adversarial review with mutation testing caught, after the implementer reported done: a missing terminal \"close\" that left in-flight HTTP/1.1 requests hanging (fetch); a lookup table that resolved Object.prototype members and threw an untyped error (browsersmith); a response mix-up pinned as expected behaviour by a test (http1); inverted direction docs on crypto methods (tls12). Process that worked: baseline gates on the untouched tree first; a binding spec per subset; independent reviewer that re-runs gates and mutates the implementation; fixes as new commits; stop-and-report instead of improvising.",
        agents_must_know:
            "- With symlinked (file:) packages a build resolves its own dependencies from its own worktree: to test a fix end to end, snapshot EVERY changed package into its own worktree or the swap silently does not take effect.\n- Background agents cannot get answers from AskUserQuestion; briefs must say \"if blocked, stop and report\".",
    },
    {
        id: "operational/local-npm-path-broken",
        scope: "operational",
        statement:
            "On this machine the `npm` on PATH (~/.local/bin/npm, 10.9.8) crashes installing browsersmith (\"Cannot read properties of null (reading 'edgesOut')\"); use Node 26's bundled npm 11.19.0: `node /opt/homebrew/Cellar/node/26.5.0/lib/node_modules/npm/bin/npm-cli.js <command>`.",
        base_confidence: 0.95,
        coupling: "local tooling",
        detail:
            "Observed 2026-11-28: the bundled npm installs browsersmith (95 packages) and builds cleanly; the PATH npm fails. No checkout under ~/all-projects had node_modules installed before this programme.",
        agents_must_know:
            "- A failed install may not be a repo problem; check which npm is on PATH before debugging package.json.",
    },
    {
        id: "architecture/connection-fidelity-open-followups",
        scope: "architecture",
        statement:
            "Known, reported, NOT built (out of the programme's scope): (1) @browsercore/transport waits for BOTH address families to resolve before connecting, so a slow AAAA lookup delays every new connection (Chrome connects as each family resolves); (2) @browsercore/http2 accepts a SETTINGS frame whose length is not a multiple of 6 (RFC 9113 §6.5 requires FRAME_SIZE_ERROR); (3) TLS session resumption, the real-Chrome capture harness and preface-PING wiring are planned, not started.",
        stability: "evolving",
        base_confidence: 0.85,
        coupling: "@browsercore/transport, @browsercore/http2, @browsercore/tls, @browsercore/testing",
        detail:
            "(1) found by reading transport.ts _establish/resolveHostCandidates; a fix means racing per-family attempts and reworking socket adoption — moderate risk, recommended as its own subset. (2) found by adversarial review of the http2 hook; affects only malformed servers. (3) reviewer-requested items: resumption belongs in the stack (half-built: tickets parsed and cached per connection, pre_shared_key never offered); DNS caching does not belong (injectable Platform.network.dns); ping-and-wait is not Chrome behaviour.",
        agents_must_know:
            "- Treat these as candidates with evidence, not as confirmed fixes in flight.",
    },
];

const task = {
    id: "connection-fidelity-programme-2026-11-28",
    title: "Connection fidelity programme: HTTP/1.1 over TLS, certificate parsing, createClient(), stale-connection retry, TLS 1.2",
    description:
        "Local branches (NOT pushed, NOT merged) in worktrees under /Users/matte/.zcode/worktrees/cf/: " +
        "contracts fix/certificate-signature-algorithm-contract (0.2.8, approved); " +
        "tls fix/certificate-signature-algorithms (0.4.19, approved; needs contracts 0.2.8) + path building in progress; " +
        "tls feat/tls12-key-derivation and feat/tls12-record-protection (building blocks); " +
        "fetch fix/http1-over-tls-data (0.2.27, approved) and feat/stale-connection-retry (0.2.28, under review; needs http1 0.2.8 + http2 0.2.17); " +
        "http1 fix/connection-close-response-framing (0.2.8, approved); " +
        "http2 feat/http2-preface-ping (0.2.16, approved) and feat/response-headers-hook (0.2.17, approved, stacked); " +
        "testing docs/capture-provenance-and-gap-report (0.2.12, approved); " +
        "browsersmith fix/create-client-default-platform (0.0.24, approved) and docs/capture-provenance-and-fidelity-claims (approved). " +
        "Every subset passed an independent adversarial review with mutation testing.",
    repo: "polyrepo",
};

async function main() {
    const db = await getMemoryDb();
    await ensureSchema(db);

    for (const fact of facts) {
        try {
            // oxlint-disable-next-line no-await-in-loop -- facts are written in a fixed order; each write is independent
            await upsertFact(db, fact);
            console.log(`✓ ${fact.id}`);
        } catch (e) {
            console.log(`✗ ${fact.id}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    // An in-progress task so the next session's brief lists the programme.
    const existing = (await db.prepare("SELECT id FROM tasks WHERE id = ?").get(task.id)) as
        | { id: string }
        | null
        | undefined;
    if (existing === null || existing === undefined) {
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
