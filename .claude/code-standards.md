# TypeScript Coding Standards — @browsercore polyrepo

These rules are the standard for this codebase and **every** sub-package. Every PR,
every AI-generated snippet, and every hand-written file follows them. They exist so
the intended behavior lives in the types — never in tribal knowledge or hidden assumptions.

> Design for AI modification: before committing, ask *"Could another developer or an
> LLM understand the intended behavior without asking me?"* If not — add types, split
> functions, clarify states, rename.

---

## 1. Strict compiler — never relax it

Every repo's `tsconfig.json` inherits `tsconfig.base.json` from this dev repo. Agents must:

- **Inherit, never override** — do not set `target`, `module`, `moduleResolution`, or any strictness flag locally. The base file is the single source of truth.
- **Additive only** — a repo's `tsconfig.json` may only add `include`/`exclude` paths or repo-specific `lib` entries. It must not redeclare or weaken any `compilerOption` already set in the base.
- **If a repo's tsconfig deviates** (e.g. stuck on `ES2022`/`Node16`), that is a bug — fix it by aligning to the base, not by justifying the deviation.

## 2. Every important data structure has a type

If data crosses a module boundary, it has an explicit type. No anonymous object
literals escaping a function.

```ts
// Bad
const frame = { type: 0x1, streamId: 3, data: buf };

// Good
interface HeadersFrame {
    readonly type: FrameType.HEADERS;
    readonly streamId: StreamId;
    readonly data: Uint8Array;
}
```

## 3. Never `any`

Unknown external data is `unknown`, then validated. `any` is a build failure.

## 4. Interfaces for domain objects, type aliases for states/constraints

- Interfaces for real entities (`TlsConnection`, `Http2Stream`, `Cookie`).
- Type aliases for states/constraints (`RunStatus`, `CipherSuite`).
- If values come from a known set, encode the set — never bare `string`.

## 5. Model states explicitly — make invalid states unrepresentable

No "state via nullable-field combos." Use discriminated unions.

## 6. Discriminated unions for every workflow/state

## 7. Functions declare input AND output types

## 8. One function = one decision

No `processHandshake()` that validates + persists + schedules + notifies. Split:
`validate…`, `decodeStep`, `actuate`, `recordStep`.

## 9. No hidden behavior

A function named `updateSettings` does not also flush a log. Every side effect is its
own named call.

## 10. Name things explicitly

`cipherSuite`, `observedRank`, `clientHello` — never `data`, `result`, `obj`.
The name is the documentation.

## 11. Prefer immutable data + `readonly`

```ts
const next = { ...prev, cipherSuite } as const;
interface Connection { readonly id: ConnectionId; }
```

No in-place mutation of shared state. `const` over `let`.

## 12. Validate external data immediately

Everything from outside the boundary is `unknown`: sockets, files, captures, configs.
Use **Zod** at every boundary.

## 13. Types are contracts, not documentation

```ts
// Bad   // user id
//        id: string;
// Good
type UserId = string & { __brand: "UserId" };
```

## 14. Branded/opaque ID types — load-bearing

Don't use bare `number`/`string` for IDs. This kills the "pass an X where a Y belongs"
class of bug. The project uses these brands (defined per-package, see `types.ts`):

```ts
type ConnectionId = string & { __brand: "ConnectionId" };
type StreamId     = number & { __brand: "StreamId" };
type SessionId    = string & { __brand: "SessionId" };
```

## 15. Exhaustive switches

Every `switch` over a union hits `default: assertNever(x)`. Adding a state forces every
handler to compile-error until handled.

## 16. Explicit, typed errors

Errors are part of the API. Define them in each package's `errors.ts`.

## 17. No magic strings

## 18. Clear dependency boundaries

Domain (pure protocol logic) knows nothing of AWS / HTTP / DDB / sockets. Infrastructure
adapts. The protocol state machines stay I/O-free so they're unit-testable.

**Within this repo**, the dependency graph flows upward only — never sideways or downward:

```
@browsercore/fetch
  └─ @browsercore/http2  @browsercore/http1  @browsercore/cookies  @browsercore/profiles
        └─ @browsercore/tls
              └─ @browsercore/crypto  @browsercore/transport
                    └─ node:net / node:crypto
```

A package may only import from packages *below* it in this graph.

## 19. Documentation: why, not what

Comments explain *why* ("crawl past our position so the competitor snapshot covers the
neighborhood"), never *what* the code obviously does. Priority: Types > Names > Structure >
Comments.

## 20. API contracts in one place

Domain types live in each package's `types.ts`; wire schemas in `schemas.ts`. One source
of truth, never duplicated shapes.

## 21. Runtime independence & dependency injection

Protocol layers never import `node:*` built-ins directly. When a package requires
functionality provided by a specific runtime — `node:crypto`, `node:net`, `node:zlib`,
`node:events`, etc. — that dependency must be isolated behind an internal provider
interface **before** it becomes part of the package's implementation. This is an
architectural rule, not an optimization. It keeps protocol state machines I/O-free and
unit-testable against synthetic byte streams.

**Runtime independence** — the concrete backend is hidden behind an interface:

```ts
// Bad — protocol layer reaches into the runtime
import { createHash } from "node:crypto";
const digest = createHash("sha256").update(data).digest();

// Good — protocol layer depends only on the provider interface
interface CryptoProvider {
    hash(algorithm: HashAlgorithm, data: Uint8Array): Uint8Array;
}
const digest = crypto.hash("sha256", data);
```

**Dependency injection** — injected dependencies must never be tightly coupled. A
constructor or function parameter is typed as an interface (`CryptoProvider`,
`CompressionProvider`, `Transport`) — never a concrete class. This is what makes the
provider swappable: tests inject fakes, production injects the Node-backed singleton, and
neither side knows about the other.

```ts
// Bad — depends on the concrete implementation
class TlsConnection {
    constructor(private readonly crypto: NodeCryptoProvider) {}
}

// Good — depends on the interface
class TlsConnection {
    constructor(private readonly crypto: CryptoProvider) {}
}
```

All provider interfaces use `Uint8Array` exclusively — never Node `Buffer`. Backend-specific
error codes are wrapped at the provider boundary into typed errors and never leak upward.

---

## 22. Canonical contracts — the platform-v2 invariants

These invariants are binding:

- **ONE definition per cross-package concept, in `@browsercore/contracts`**: Transport, CryptoProvider, CompressionProvider, Clock (Time), ProxyConfig, ProfileId, TlsHandshakeEngine. Implementing packages RE-EXPORT the canonical type (see transport, crypto, proxy, profiles) — never re-declare. If a shape doesn't fit, change the CONTRACT, not the call site.
- **`as unknown as` between @browsercore types is banned.** If two of our types don't line up, one of them is wrong.
- **Protocol packages never import sibling engines.** The pattern is injection: options accept an interface (contracts' TlsHandshakeEngine is the reference — quic consumes it, tls implements it, browsersmith wires it). http3's fake-quic structural contract + e2e fake is the sanctioned pattern for any replacement implementation.
- **Time flows through an injected Clock** (`options.clock ?? platform.time ?? systemClock`). No bare `setTimeout`/`Date.now()` in protocol-package src (the systemClock default body is the only sanctioned global draw). Deadlines use `monotonic()`, never wall-clock deltas. Timer handles are the opaque `TimerHandle`.
- **Platform bundles are optional; capability absence is typed.** Consumers resolve what they use and throw typed errors naming the missing capability. `Network.udp` is a factory (`UdpSocketFactory`) — per-connection sockets, never import-time bindings.
- **Crypto/Compression are synchronous BY DESIGN** (docs/design-decisions.md in contracts). Do not claim WebCrypto/CompressionStream as backends — they cannot implement the interfaces.
- **Composition roots construct eagerly nowhere**: lazy getters for exported singletons (browsersmith's `platform`), `./core`-style runtime-free entry points for edge consumers.

---

## 23. Documentation describes the present

READMEs, `docs/`, examples and every other documentation file describe the package as it is. The reader needs to know what it does and where it stops — nothing else.

- **Yes — what it does.** Behaviour, options, defaults, errors and limits, in the present tense: "The ClientHello matches Chrome 140's extension order."
- **Yes — gaps.** A missing capability is a present fact and is stated plainly and briefly: "TLS 1.2 is not supported: a server that negotiates TLS 1.2 is rejected with a typed error."
- **No — history.** No "never did", "used to", "no longer", "was fixed in", "as of 0.2.8", "previously", "introduced in", "has been". What a version changed belongs in the release notes.
- **No — plans.** No "will be", "planned", "roadmap", "future", "TODO", "not yet implemented". Work that is not done is tracked in a GitHub issue. A document may point at that issue next to the gap ("tracked in #123"); it does not describe the plan.
- **No — commentary.** No remark on how a gap compares with Chrome, how it was found, how it was verified, or which review, agent or process produced the text.

Rewrite rather than delete: a sentence that mixes history with a gap keeps the gap and loses the history. A sentence that announces a plan becomes, at most, a gap with an issue reference — and the issue is filed if it does not exist.

Code comments follow the same line: they say why the code is as it is, never how it used to be or what it will become.

---

## 24. Wire constants are verified against the oracle

Wire constants and protocol facts — IANA numbers, alert codes, extension numbers, cipher suites, Chromium and BoringSSL behaviour — are verified against the oracle's own source at the pinned revision before use. They are never taken from memory or from an author's or reviewer's claim. The verification is part of the change: a pinned test (the reference form is tls's `tests/alert-description-table.test.ts`) or a citation of the oracle source in the code.

## 25. Exported interfaces evolve additively

- **A new required member on an exported interface, or a narrowed parameter, is a breaking change.** Ship the new member optional and document who always sets it — otherwise every implementor, including every dependent's test fakes, breaks on its next install.
- **Every adversarial review of a Layer 0–2 package (0: contracts, compression, crypto, cookies, profiles, dev; 1: transport, proxy, platform-workers; 2: tls, http1, http2) includes typecheck + unit tests of every dependent's origin/main against the packed change**, not only the release gate — dependents resolve `@browsercore/*` by a mix of caret ranges and exact pins, and several track a lockfile (contracts, dev, devtools, platform-workers, proxy, tls, crawlee) — the publish lands on the next CI run of exactly those dependents that declare a caret range and track no lockfile; an exact-pin dependent breaks only in its own bump PR, a lockfile-tracked one only when the lockfile is refreshed.

## 26. Option and policy inputs are validated

Unknown keys and invalid values in option and policy inputs — wrong types, `NaN`, `Infinity` — fail with a typed error before any I/O. Nothing is silently ignored.

## 27. The review loop, push hygiene and release trains

- **Review loop** — every change goes developer → independent critical reviewer → fixes → re-review, until the reviewer approves; then the release gatekeeper. The reviewer is read-only on the branch, runs experiments in throwaway copies, and mutation-checks the tests. A test that is meant to prove a fix is shown to fail without it (the failure is in the report); a property, fragmentation or randomised test is shown to kill its target mutation.
- **Push hygiene** — the tree is grepped for conflict markers before every push; a long-running author's final report is verified against the tree by someone else; mutation experiments never run `git checkout -- <file>` on uncommitted work.
- **Live checks** — a failure against a live target is attributed to the client only after real Chrome on the same network at the same moment shows the target loading. Environment-dominated targets are labelled as such.
- **Release trains** — releases cascade bottom-up, lowest layer first: exact pins create nested duplicate copies when a lower layer publishes later. A package's stacked releases are merged in version order; the gate compares against npm latest only (#52 tracks the comparison tooling). A release's published artifact is proven on a fresh registry install, not on the worktree.
- **Documentation describes the present** — §23 governs every document: gaps and undone work become GitHub issues, what a version changed belongs in the release notes.

---

## Lint (oxlint)

Plugins: `typescript`, `unicorn`, `import`. All correctness/suspicious/pedantic rules are errors.

Key rules:
- `prefer-node-protocol` — import node builtins as `node:fs`, not `fs`
- `prefer-const`, `object-shorthand`, `curly`, `eqeqeq`, `no-var`
- `no-console` (warn), `no-debugger` (error)
- `import/no-cycle` — no circular dependencies between modules
- `import/no-duplicates`, `import/no-self-import`
- `no-unreachable`, `no-constant-condition`, `no-self-compare`
- `no-useless-constructor`, `no-unneeded-ternary`, `no-template-curly-in-string`
- `typescript/no-explicit-any` (error)
- `typescript/no-non-null-assertion` (error)
- `typescript/no-namespace` (error)
- `typescript/consistent-type-imports` (error)
- `typescript/ban-ts-comment` (error)
- `unicorn/prefer-node-protocol` (error)
- `unicorn/no-process-exit` (error)

Style rules are intentionally off (`style: "off"`) — correctness only, let the formatter handle style.

---

## The Golden Rule

Every piece of important information exists as one of: **a type, a function signature,
an explicit state model, a schema validation, or clear naming.** Never rely on tribal
knowledge or hidden assumptions.

If a file is opened where any rule is not applied, it becomes the **obligation of the
opening agent** to make the file compliant.
