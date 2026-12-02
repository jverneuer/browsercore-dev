/**
 * pin-drift-core.ts — pure decision core for the registry pin-drift check.
 *
 * pin-drift.ts performs I/O (npm registry, filesystem) and calls process.exit,
 * so it cannot be imported from a test. Everything the check DECIDES lives
 * here as pure functions over plain data, unit-tested in
 * tests/pin-drift-core.test.ts without touching the network or filesystem:
 *
 *   1. parseRange        — classify a declared range as exact / caret / tilde
 *                          (the styles the family uses) or unsupported.
 *   2. resolveRange      — the highest published version a range matches, from
 *                          a published version list. Pure, so the CLI can pass
 *                          the same decision through an injected npm-view
 *                          resolver while the tests exercise the real semver
 *                          semantics over fixtures.
 *   3. evaluatePinDrift  — one row per family dependency whose resolved
 *                          version differs from `latest`, plus the allowlist
 *                          staleness verdict and the exit code.
 *
 * No `semver` dependency: the family's ranges are exact (`0.2.3`), caret
 * (`^0.2.3`) and tilde (`~0.2.3`). A grep of the 19 checkouts found only exact
 * and caret; tilde is supported because the brief names it, and `>=`/`<` are
 * NOT implemented because the family does not use them. An unsupported range
 * is never silently accepted — it becomes an unresolved row that fails closed.
 *
 * The check is READ-ONLY: it mutates nothing and writes nothing. Exact pins
 * stay in fetch/testing/devtools and caret floors stay at the delivery layer;
 * this module only reports what is behind.
 */

// ═══════════════════════════════════════════════════════════════════════════
// Input model
// ═══════════════════════════════════════════════════════════════════════════

/** A published package manifest, as `npm view <name>@latest ...` reports it. */
export interface PublishedManifest {
    readonly name: string;
    readonly version: string;
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
}

/** The published versions of one family package plus its `latest` dist-tag. */
export interface RegistryPackage {
    readonly versions: readonly string[];
    readonly latest: string;
}

/** One accepted exception: a declared range that is allowed to stay behind. */
export interface AllowlistEntry {
    readonly package: string;
    readonly dependency: string;
    readonly declared: string;
    readonly reason: string;
    readonly issue: string;
}

/** `dependency` for runtime ranges, `devDependency` for CI-only ranges. */
export type DependencyKind = "dependency" | "devDependency";

/** The range styles the family uses. Anything else is `unsupported`. */
export type RangeStyle = "exact" | "caret" | "tilde" | "unsupported";

/** One family dependency that does not resolve to `latest`. */
export interface PinDriftRow {
    readonly package: string;
    readonly packageVersion: string;
    readonly kind: DependencyKind;
    readonly dependency: string;
    readonly declared: string;
    readonly rangeStyle: RangeStyle;
    /** Highest version the declared range resolves to, or null when unknown. */
    readonly resolved: string | null;
    /** `latest` dist-tag of the dependency, or null when it has no registry entry. */
    readonly latest: string | null;
    /** True when an allowlist entry covers package + dependency + declared. */
    readonly allowlisted: boolean;
    readonly allowlistReason: string | null;
    readonly allowlistIssue: string | null;
}

/** Why an allowlist entry no longer matches the published manifest. */
export type StaleAllowlistReason = "package-not-found" | "dependency-not-found" | "declared-changed";

/** An allowlist entry whose declared range no longer matches the manifest. */
export interface StaleAllowlistEntry {
    readonly entry: AllowlistEntry;
    readonly reason: StaleAllowlistReason;
    /** The manifest's current declared range, or null when it cannot be found. */
    readonly currentDeclared: string | null;
}

export interface PinDriftResult {
    readonly rows: readonly PinDriftRow[];
    readonly staleAllowlistEntries: readonly StaleAllowlistEntry[];
    /** 0 = every row is allowlisted and no entry is stale; 1 = drift to dispatch. */
    readonly exitCode: 0 | 1;
}

/**
 * The resolution strategy. The default resolves from the published version
 * list; the CLI injects a resolver backed by `npm view <name>@<range> version
 * --json` so the registry, not this module, answers "what does this range
 * resolve to". A null answer means "no published version matches" — the row
 * fails closed.
 */
export type RangeResolver = (dependency: string, declared: string) => string | null;

export interface PinDriftInput {
    readonly manifests: readonly PublishedManifest[];
    /** Published versions + latest per family package name. */
    readonly registry: Readonly<Record<string, RegistryPackage>>;
    readonly allowlist: readonly AllowlistEntry[];
    /** Ignore devDependencies (CI-only ranges) entirely. */
    readonly runtimeOnly?: boolean;
    readonly resolve?: RangeResolver;
}

// ═══════════════════════════════════════════════════════════════════════════
// Semver primitives — clean numeric X.Y.Z only (the family publishes no
// prerelease versions; a non-clean string is ignored, never guessed at)
// ═══════════════════════════════════════════════════════════════════════════

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/u;

function parseSemver(version: string): readonly [number, number, number] | null {
    const match = SEMVER_RE.exec(version);
    if (match === null) { return null; }
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (major === undefined || minor === undefined || patch === undefined) { return null; }
    return [major, minor, patch] as const;
}

/** Negative => a < b, 0 => equal, positive => a > b. Null if either is not clean semver. */
export function compareVersions(a: string, b: string): number | null {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (pa === null || pb === null) { return null; }
    for (let i = 0; i < 3; i++) {
        const left = pa[i] ?? 0;
        const right = pb[i] ?? 0;
        if (left !== right) { return left - right; }
    }
    return 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// Range parsing and resolution
// ═══════════════════════════════════════════════════════════════════════════

export interface ParsedRange {
    readonly style: RangeStyle;
    readonly major: number;
    readonly minor: number;
    readonly patch: number;
}

const EXACT_RE = /^(\d+)\.(\d+)\.(\d+)$/u;
const CARET_RE = /^\^(\d+)\.(\d+)\.(\d+)$/u;
const TILDE_RE = /^~(\d+)\.(\d+)\.(\d+)$/u;

function triple(match: RegExpExecArray): readonly [number, number, number] | null {
    const major = Number(match[1]);
    const minor = Number(match[2]);
    const patch = Number(match[3]);
    if (major === undefined || minor === undefined || patch === undefined) { return null; }
    return [major, minor, patch] as const;
}

/**
 * Classify a declared range. Exact, caret and tilde are the family's styles;
 * anything else (`>=`, `<`, `workspace:`, `file:`, partials, prereleases) is
 * `unsupported` and fails closed.
 */
export function parseRange(range: string): ParsedRange | null {
    const exact = EXACT_RE.exec(range);
    if (exact !== null) {
        const parts = triple(exact);
        if (parts === null) { return null; }
        return { style: "exact", major: parts[0], minor: parts[1], patch: parts[2] };
    }
    const caret = CARET_RE.exec(range);
    if (caret !== null) {
        const parts = triple(caret);
        if (parts === null) { return null; }
        return { style: "caret", major: parts[0], minor: parts[1], patch: parts[2] };
    }
    const tilde = TILDE_RE.exec(range);
    if (tilde !== null) {
        const parts = triple(tilde);
        if (parts === null) { return null; }
        return { style: "tilde", major: parts[0], minor: parts[1], patch: parts[2] };
    }
    return null;
}

/** Lower bound of a parsed range. */
function lowerBound(range: ParsedRange): string {
    return `${range.major}.${range.minor}.${range.patch}`;
}

/**
 * Whether `version` satisfies the parsed range, using npm's semantics:
 * - exact: identity.
 * - caret: `^1.2.3` := >=1.2.3 <2.0.0; on a 0.x package the minor is breaking,
 *   so `^0.2.3` := >=0.2.3 <0.3.0 and `^0.0.3` := >=0.0.3 <0.0.4.
 * - tilde: `~1.2.3` := >=1.2.3 <1.3.0 (patch updates only).
 */
export function satisfiesRange(version: string, range: ParsedRange): boolean {
    const parsed = parseSemver(version);
    if (parsed === null) { return false; }
    const ordering = compareVersions(version, lowerBound(range));
    if (ordering === null || ordering < 0) { return false; }

    if (range.style === "exact") { return ordering === 0; }
    if (range.style === "tilde") {
        return parsed[0] === range.major && parsed[1] === range.minor;
    }
    // caret
    if (range.major > 0) { return parsed[0] === range.major; }
    if (range.minor > 0) { return parsed[0] === 0 && parsed[1] === range.minor; }
    return parsed[0] === 0 && parsed[1] === 0 && parsed[2] === range.patch;
}

/**
 * The highest published version the range matches, or null when none does.
 * This is the pure resolver the tests exercise; the CLI injects the
 * registry-backed resolver instead.
 */
export function resolveRange(range: string, versions: readonly string[]): string | null {
    const parsed = parseRange(range);
    if (parsed === null) { return null; }
    let highest: string | null = null;
    for (const version of versions) {
        if (!satisfiesRange(version, parsed)) { continue; }
        if (highest === null || (compareVersions(version, highest) ?? 0) > 0) {
            highest = version;
        }
    }
    return highest;
}

// ═══════════════════════════════════════════════════════════════════════════
// Decision
// ═══════════════════════════════════════════════════════════════════════════

const FAMILY_PREFIX = "@browsercore/";

function findAllowlistEntry(
    allowlist: readonly AllowlistEntry[],
    pkg: string,
    dependency: string,
    declared: string,
): AllowlistEntry | null {
    for (const entry of allowlist) {
        if (entry.package === pkg && entry.dependency === dependency && entry.declared === declared) {
            return entry;
        }
    }
    return null;
}

function declaredRangeInManifest(
    manifest: PublishedManifest,
    dependency: string,
    runtimeOnly: boolean,
): string | null {
    const runtime = manifest.dependencies?.[dependency];
    if (runtime !== undefined) { return runtime; }
    if (runtimeOnly) { return null; }
    const dev = manifest.devDependencies?.[dependency];
    return dev ?? null;
}

/**
 * Decide the pin drift for a set of published manifests. Pure: the npm and
 * filesystem I/O happens in pin-drift.ts and arrives here as plain data.
 *
 * A row is emitted for every `@browsercore/*` dependency whose resolved version
 * differs from `latest` (or whose range is unsupported / unresolvable, which
 * fails closed). Rows are sorted by package, kind and dependency so the report
 * is deterministic.
 */
export function evaluatePinDrift(input: PinDriftInput): PinDriftResult {
    const { manifests, registry, allowlist } = input;
    const runtimeOnly = input.runtimeOnly ?? false;
    const resolve: RangeResolver = input.resolve
        ?? ((dependency, declared) => {
            const entry = registry[dependency];
            return entry === undefined ? null : resolveRange(declared, entry.versions);
        });

    const rows: PinDriftRow[] = [];
    for (const manifest of manifests) {
        const kinds: readonly DependencyKind[] = runtimeOnly
            ? ["dependency"]
            : ["dependency", "devDependency"];
        for (const kind of kinds) {
            const declaredMap = kind === "dependency" ? manifest.dependencies : manifest.devDependencies;
            for (const [dependency, declared] of Object.entries(declaredMap ?? {})) {
                if (!dependency.startsWith(FAMILY_PREFIX)) { continue; }
                const registryEntry = registry[dependency];
                const latest = registryEntry?.latest ?? null;

                const parsed = parseRange(declared);
                let resolved: string | null;
                if (parsed === null) {
                    // Unsupported range style: this check cannot resolve it, so
                    // it must not pass silently.
                    resolved = null;
                } else {
                    resolved = resolve(dependency, declared);
                }

                const upToDate = resolved !== null && latest !== null
                    && (compareVersions(resolved, latest) ?? 0) === 0;
                if (upToDate) { continue; }

                const entry = findAllowlistEntry(allowlist, manifest.name, dependency, declared);
                rows.push({
                    package: manifest.name,
                    packageVersion: manifest.version,
                    kind,
                    dependency,
                    declared,
                    rangeStyle: parsed?.style ?? "unsupported",
                    resolved,
                    latest,
                    allowlisted: entry !== null,
                    allowlistReason: entry?.reason ?? null,
                    allowlistIssue: entry?.issue ?? null,
                });
            }
        }
    }

    rows.sort((a, b) => {
        if (a.package !== b.package) { return a.package < b.package ? -1 : 1; }
        if (a.kind !== b.kind) { return a.kind < b.kind ? -1 : 1; }
        if (a.dependency !== b.dependency) { return a.dependency < b.dependency ? -1 : 1; }
        return 0;
    });

    const staleAllowlistEntries = collectStaleAllowlistEntries(manifests, allowlist, runtimeOnly);
    const unallowlisted = rows.some((row) => !row.allowlisted);
    const exitCode: 0 | 1 = unallowlisted || staleAllowlistEntries.length > 0 ? 1 : 0;

    return { rows, staleAllowlistEntries, exitCode };
}

/**
 * An allowlist entry may not outlive its exception: if the package is not in
 * the roster, the dependency is no longer declared, or the declared range has
 * changed, the entry is stale and fails the check.
 */
function collectStaleAllowlistEntries(
    manifests: readonly PublishedManifest[],
    allowlist: readonly AllowlistEntry[],
    runtimeOnly: boolean,
): StaleAllowlistEntry[] {
    const stale: StaleAllowlistEntry[] = [];
    for (const entry of allowlist) {
        const manifest = manifests.find((candidate) => candidate.name === entry.package);
        if (manifest === undefined) {
            stale.push({ entry, reason: "package-not-found", currentDeclared: null });
            continue;
        }
        const current = declaredRangeInManifest(manifest, entry.dependency, runtimeOnly);
        if (current === null) {
            // With --runtime-only a devDependency entry is out of scope, not stale.
            if (runtimeOnly && manifest.devDependencies?.[entry.dependency] !== undefined) { continue; }
            stale.push({ entry, reason: "dependency-not-found", currentDeclared: null });
            continue;
        }
        if (current !== entry.declared) {
            stale.push({ entry, reason: "declared-changed", currentDeclared: current });
        }
    }
    return stale;
}
