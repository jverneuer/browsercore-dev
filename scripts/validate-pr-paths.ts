/**
 * validate-pr-paths.ts — pure decision core for the PR gate's version check.
 *
 * validate-pr.ts performs I/O (git, npm registry) and calls process.exit, so it
 * cannot be imported from a test. Everything the version check DECIDES lives
 * here as pure functions over plain data, unit-tested in
 * tests/validate-pr-paths.test.ts without touching the network or filesystem:
 *
 *   1. classifyChangedFiles — which changed paths count as docs/tests/CI-only,
 *                             deletions included (a deleted docs file or stray
 *                             artifact changes no published code).
 *   2. evaluateVersion      — pass/warn/fail for the version checklist item,
 *                             given the npm registry state and the path
 *                             classification.
 *   3. parseNpmViewVersion  — the resolved version from `npm view
 *                             <name>@<range> version` stdout, so validate-pr.ts
 *                             reports versions, not npm's decorated lines.
 *   4. classifyNpmViewFailure — whether a failed npm query means the package
 *                             does not exist (authoritative E404) or cannot be
 *                             verified (outage, unparsable output).
 *
 * The PR template's rule: "`package.json` version bumped (patch) — only for
 * changes to published code; docs/tests/CI-only PRs skip this". The allowlist
 * is CLOSED on purpose: the gate must stay a gate, so every path that is not
 * explicitly listed (src/, scripts/, bin/, fixtures, any other config or
 * dotfile) is treated as published code and still requires the bump. An
 * allowlist that defaulted to "exempt" would let an unknown file silently
 * publish a stale version.
 */

// ═══════════════════════════════════════════════════════════════════════════
// Path classification
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Split `git diff -z --no-renames --name-only` stdout into paths. NUL output
 * is the only form that is never C-quoted: with line output git quotes
 * non-ASCII paths (`"tests/\303\274n\303\257code.ts"`), and the quoted bytes
 * classify as a path whose first segment is literally `"tests` — a false
 * refusal of a genuinely exempt test file.
 */
export function splitDiffPaths(stdout: string): readonly string[] {
    return stdout.split("\0").filter((path) => path !== "");
}

/**
 * How a branch's changed files relate to the version checklist item:
 * - "docs-tests-ci-only": every changed path is on the exemption allowlist —
 *   the version bump is not required.
 * - "published-code": at least one path is not exempt; `offending` lists
 *   exactly those paths (sorted, de-duplicated).
 */
export type PathClassification =
    | { readonly kind: "docs-tests-ci-only" }
    | { readonly kind: "published-code"; readonly offending: readonly string[] };

/**
 * Manifests and lock files drive what npm publishes wherever they live (a
 * nested package.json is still shipped metadata; a lockfile pins the install),
 * so they are rejected before the allowlist is even consulted — they can never
 * be exempt.
 */
const NEVER_EXEMPT_BASENAMES: ReadonlySet<string> = new Set(["package.json", "package-lock.json"]);

const DOC_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(["png", "svg", "jpg", "jpeg", "gif", "webp"]);

/** Test directories at the repo root — matched as a whole first segment. */
const TEST_ROOT_SEGMENTS: ReadonlySet<string> = new Set(["tests", "test"]);

/** Colocated test directories at any depth (Jest convention). */
const TEST_DIR_SEGMENT = "__tests__";

function basename(path: string): string {
    const lastSlash = path.lastIndexOf("/");
    return lastSlash >= 0 ? path.slice(lastSlash + 1) : path;
}

// `*.md` anywhere, or a plain-text doc: any *.txt under docs/, or the root `llm.txt`.
function isDoc(path: string, segments: readonly string[]): boolean {
    if (path.endsWith(".md")) { return true; }
    if (path === "llm.txt") { return true; }
    // Plain text is exempt only inside docs/ — a stray root *.txt is a config.
    return segments[0] === "docs" && path.endsWith(".txt");
}

/** Images are exempt only under docs/. */
function isDocsImage(path: string, segments: readonly string[]): boolean {
    if (segments[0] !== "docs") { return false; }
    const base = basename(path);
    const dot = base.lastIndexOf(".");
    // dot <= 0 also rejects extension-less files and dotfiles like docs/.hidden
    if (dot <= 0) { return false; }
    return DOC_IMAGE_EXTENSIONS.has(base.slice(dot + 1));
}

/**
 * Whole-segment matching only: `not-tests/x.ts` and `src/tests-helper.ts` are
 * NOT test code, but a `__tests__/` directory at any depth is. The root test
 * directories need a separator after the first segment too — a root-level
 * FILE named `tests` is not a directory.
 */
function isTestCode(segments: readonly string[]): boolean {
    const root = segments[0];
    const inRootTestDir = root !== undefined && segments.length > 1 && TEST_ROOT_SEGMENTS.has(root);
    return inRootTestDir || segments.includes(TEST_DIR_SEGMENT);
}

/** Anything under .github/ is CI wiring, never published. A root-level FILE named `.github` is not. */
function isCiConfig(segments: readonly string[]): boolean {
    return segments.length > 1 && segments[0] === ".github";
}

/**
 * Example code under examples/ is runnable documentation: it shows consumers
 * how to use the published packages and ships in no package (nothing under
 * examples/ is in the published `files`), so the PR template's docs-only
 * exemption covers it. Whole first segment only, and only with a separator
 * after it — `example/`, a nested `src/examples/` and a root-level FILE named
 * `examples` are ordinary published code.
 */
function isExamplesDoc(segments: readonly string[]): boolean {
    return segments.length > 1 && segments[0] === "examples";
}

/** Exactly these two root configs exist only to run the tests. */
function isTestOnlyRootConfig(path: string): boolean {
    return path === "tsconfig.test.json" || path === "vitest.config.ts";
}

/** A deletion under docs/ removes documentation only — nothing ships from docs/. */
function isDeletedDocsPath(segments: readonly string[]): boolean {
    return segments.length > 1 && segments[0] === "docs";
}

/** Editor and agent droppings, which can only sit at the repository root. */
const ROOT_DROPPING_RE = /^(?:~.*|\.#.*|#.*#|\.aider.*|.*\.swp|.*\.swo|.*\.tmp|.*\.orig|.*\.rej|.*\.bak|.*~)$/u;

/**
 * Stray non-source artifacts (a tracked tarball, OS metadata, a log, root
 * editor droppings) carry no published code, so deleting one is exempt.
 */
function isDeletedStrayArtifact(path: string, segments: readonly string[]): boolean {
    const base = basename(path);
    if (base.endsWith(".tgz") || base === ".DS_Store" || base.endsWith(".log")) { return true; }
    return segments.length === 1 && ROOT_DROPPING_RE.test(base);
}

function isExemptPath(path: string): boolean {
    const segments = path.split("/");
    return isDoc(path, segments)
        || isDocsImage(path, segments)
        || isTestCode(segments)
        || isCiConfig(segments)
        || isExamplesDoc(segments)
        || isTestOnlyRootConfig(path);
}

/**
 * Classify the branch's changed files (from `git diff --name-only`) against the
 * version-bump exemption. `deleted` lists the changed paths that were DELETED
 * (from `git diff --diff-filter=D --name-only`); a deletion cannot change the
 * published package unless it removes src/, bin/ or a manifest-listed file, so
 * a deleted docs/ file or stray artifact stays exempt while a deleted module or
 * manifest still offends. Empty input is NOT docs/tests/CI-only — it proves
 * nothing, and validate-pr.ts fails the gate on an empty diff upstream.
 */
export function classifyChangedFiles(files: readonly string[], deleted: readonly string[] = []): PathClassification {
    const paths = files.filter((file) => file !== "");
    if (paths.length === 0) {
        return { kind: "published-code", offending: [] };
    }

    const deletedPaths = new Set(deleted);
    const offending = new Set<string>();
    for (const path of paths) {
        const segments = path.split("/");
        const base = basename(path);
        // Manifest/lock check FIRST: tests/package.json is still a manifest,
        // and deleting one still changes what npm publishes.
        if (NEVER_EXEMPT_BASENAMES.has(base) || base.endsWith(".lock")) {
            offending.add(path);
            continue;
        }
        if (isExemptPath(path)) {
            continue;
        }
        if (deletedPaths.has(path) && (isDeletedDocsPath(segments) || isDeletedStrayArtifact(path, segments))) {
            continue;
        }
        offending.add(path);
    }
    return offending.size === 0
        ? { kind: "docs-tests-ci-only" }
        : { kind: "published-code", offending: [...offending].sort() };
}

// ═══════════════════════════════════════════════════════════════════════════
// Semver helpers — moved here from validate-pr.ts so the pure module owns the
// comparison and the script keeps no duplicate copy (standard §20)
// ═══════════════════════════════════════════════════════════════════════════

/** A string validated to match the numeric X.Y.Z semver core. */
type SemverVersion = string & { readonly __brand: "SemverVersion" };

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/u;

function semver(raw: string): SemverVersion | null {
    return SEMVER_RE.test(raw) ? (raw as SemverVersion) : null;
}

function semverParts(v: SemverVersion): readonly [number, number, number] {
    const parts = v.split(".").map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0] as const;
}

/**
 * Negative => a < b, 0 => equal, positive => a > b.
 * Returns null if either side is not a clean numeric semver.
 */
function compareSemver(a: string, b: string): number | null {
    const sa = semver(a);
    const sb = semver(b);
    if (!sa || !sb) { return null; }
    const [aMaj, aMin, aPat] = semverParts(sa);
    const [bMaj, bMin, bPat] = semverParts(sb);
    if (aMaj !== bMaj) { return aMaj - bMaj; }
    if (aMin !== bMin) { return aMin - bMin; }
    return aPat - bPat;
}

// ═══════════════════════════════════════════════════════════════════════════
// npm view stdout parsing — validate-pr.ts runs the subprocess, this module
// owns the parsing so the pass lines report the version, not npm's decoration
// ═══════════════════════════════════════════════════════════════════════════

/** Highest of the given clean-semver versions, or null for an empty list. */
function highestSemver(versions: readonly string[]): string | null {
    let highest: string | null = null;
    for (const version of versions) {
        if (highest === null || (compareSemver(version, highest) ?? 0) > 0) {
            highest = version;
        }
    }
    return highest;
}

/**
 * Extract the resolved version from `npm view <name>@<range> version` stdout.
 * npm decorates its human output: a single match prints the whole
 * `<name>@<range> '<version>'` line, a range matching several versions prints
 * one quoted (or JSON-array) version per line, and an exact version may print
 * bare. Return the highest semver found — the answer to "what does this range
 * resolve to" — or null when the output names no version.
 */
export function parseNpmViewVersion(stdout: string): string | null {
    const lines = stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");
    if (lines.length === 0) { return null; }

    // Quoted / JSON-array output: every quoted token that is a clean semver is
    // a candidate version; decoration around it (name, range, brackets) is not.
    const QUOTED_RE = /['"]([^'"]+)['"]/gu;
    const quoted = [...stdout.matchAll(QUOTED_RE)]
        .map((match) => match[1])
        .filter((token): token is string => token !== undefined && semver(token) !== null);
    const fromQuotes = highestSemver(quoted);
    if (fromQuotes !== null) { return fromQuotes; }

    // Bare output: one version per line (a single match, or an ascending list).
    return highestSemver(lines.filter((line) => semver(line) !== null));
}

// ═══════════════════════════════════════════════════════════════════════════
// npm failure classification — "package does not exist" vs "cannot know"
// ═══════════════════════════════════════════════════════════════════════════

/**
 * What one `npm view` query concluded:
 * - "resolved": the registry answered with a version.
 * - "not-found": the registry ANSWERED that the package does not exist (npm's
 *   E404) — the authoritative "never published".
 * - "unverifiable": the registry could not be reached (connection refused,
 *   timeout, npm missing) or its output named no version (e.g. a prerelease
 *   latest). Nothing was learned — reading this as "never published" would
 *   fail the version gate OPEN on an outage, so the gate refuses instead.
 */
export type NpmViewResult =
    | { readonly kind: "resolved"; readonly version: string }
    | { readonly kind: "not-found" }
    | { readonly kind: "unverifiable" };

/** npm prints `npm error code E404` as the first line of a 404 response. */
const NPM_E404_RE = /^npm (?:error|ERR!) code E404$/mu;

/**
 * Classify a failed `npm view` attempt from its stderr. Only npm's own E404 is
 * authoritative that the package does not exist; every other failure learns
 * nothing about the registry's state.
 */
export function classifyNpmViewFailure(stderr: string): NpmViewResult {
    return NPM_E404_RE.test(stderr) ? { kind: "not-found" } : { kind: "unverifiable" };
}

// ═══════════════════════════════════════════════════════════════════════════
// Version decision
// ═══════════════════════════════════════════════════════════════════════════

export interface VersionEvaluationInput {
    readonly pkgName: string;
    readonly localVersion: string;
    /** What npm reported about the package's published versions. */
    readonly npm: NpmViewResult;
    readonly classification: PathClassification;
    /**
     * Version in `package.json` at the merge-base with origin/main, or null
     * when it could not be read. A docs/tests/CI-only branch is measured
     * against where it was cut, not against whatever has since been released.
     */
    readonly mergeBaseVersion?: string | null;
}

export type VersionDecision = { readonly status: "pass" | "warn" | "fail"; readonly message: string };

/** How many offending paths the refusal message spells out before summarizing. */
const MAX_LISTED_OFFENDERS = 10;

/**
 * Decide the version checklist item (the PR template's rule). Pure: the git/npm
 * I/O happens in validate-pr.ts and arrives here as plain data.
 */
export function evaluateVersion(input: VersionEvaluationInput): VersionDecision {
    const { pkgName, localVersion, npm, classification, mergeBaseVersion } = input;

    // FAIL CLOSED: a version we could neither confirm nor refute is not
    // "never published" — refusing to validate is the only safe answer, so the
    // gate cannot be talked into skipping the bump by a registry outage.
    if (npm.kind === "unverifiable") {
        return {
            status: "fail",
            message: `Could not verify ${pkgName} on npm (registry unreachable); refusing to validate`,
        };
    }

    // Confirmed never published — nothing to bump above, local version is fine.
    const npmVersion = npm.kind === "resolved" ? npm.version : null;
    if (npmVersion === null) {
        return { status: "pass", message: `${pkgName} is not yet on npm; version ${localVersion} is publishable` };
    }

    // A docs/tests/CI-only branch is measured against its own starting point,
    // not against whatever has since been released: cutting a docs branch
    // before the latest release must not demand a version the branch never
    // touched. Without a readable merge-base version the npm comparison stands.
    if (classification.kind === "docs-tests-ci-only") {
        const baseVersion = mergeBaseVersion ?? null;
        const baseline = baseVersion ?? npmVersion;
        const baselineLabel = baseVersion === null ? "npm" : "merge-base with origin/main";
        const ordering = compareSemver(localVersion, baseline);
        if (ordering === null) {
            return { status: "warn", message: `Cannot compare local ${localVersion} with ${baselineLabel} ${baseline} (non-semver); verify manually` };
        }
        if (ordering < 0) {
            return {
                status: "fail",
                message: `${pkgName}: a docs/tests/CI-only change must not lower the version; ${baselineLabel} is at ${baseline}`,
            };
        }
        if (ordering === 0) {
            return {
                status: "pass",
                message: `${pkgName}: docs/tests/CI-only change — no version bump required (PR-template rule); ${baselineLabel} stays at ${baseline} and CI skips the publish`,
            };
        }
        return {
            status: "warn",
            message: `Version is bumped to ${localVersion} although no published code changed; merging will publish a release whose content is identical to ${npmVersion}`,
        };
    }

    const ordering = compareSemver(localVersion, npmVersion);
    if (ordering === null) {
        return { status: "warn", message: `Cannot compare local ${localVersion} with npm ${npmVersion} (non-semver); verify manually` };
    }

    if (ordering <= 0) {
        const bumpInstruction = `Version ${localVersion} is not bumped above npm version ${npmVersion}. Bump with: npm version patch --no-git-tag-version`;
        // The branch looked docs/tests/CI-only except for these paths — refuse
        // the exemption and name exactly what disqualified it.
        if (classification.offending.length > 0) {
            const listed = classification.offending.slice(0, MAX_LISTED_OFFENDERS);
            const hidden = classification.offending.length - listed.length;
            const suffix = hidden > 0 ? ` (+${hidden} more)` : "";
            return {
                status: "fail",
                message: `${bumpInstruction} The docs/tests/CI-only exemption does not apply because of: ${listed.join(", ")}${suffix}`,
            };
        }
        return { status: "fail", message: bumpInstruction };
    }
    return { status: "pass", message: `${pkgName}@${localVersion} is bumped above npm ${npmVersion}` };
}

// ═══════════════════════════════════════════════════════════════════════════
// Checkout assertion — the changed-file boundary diffs HEAD
// ═══════════════════════════════════════════════════════════════════════════

/**
 * The refusal message for a checkout that is not on the requested branch, or
 * null when HEAD matches. `--branch` names what the caller believes is
 * checked out, but the diff is taken from HEAD, so a mismatch would report
 * one branch's name while validating another branch's changes.
 */
export function checkoutBranchMessage(headBranch: string, expectedBranch: string): string | null {
    return headBranch === expectedBranch ? null : `checkout is on ${headBranch}, expected ${expectedBranch}`;
}

// ═══════════════════════════════════════════════════════════════════════════
// Stacked-release order — other open PRs of the same repository
// ═══════════════════════════════════════════════════════════════════════════

/** An open pull request's declared package version. */
export interface OpenPullRequestVersion {
    readonly number: number;
    readonly version: string;
}

export interface OpenPrVersionEvaluationInput {
    readonly pkgName: string;
    readonly localVersion: string;
    /** Version at the merge-base with origin/main, or null when unreadable. */
    readonly baseVersion: string | null;
    readonly classification: PathClassification;
    readonly openPullRequests: readonly OpenPullRequestVersion[];
    /** Open PRs whose package.json version could not be read. */
    readonly unreadablePullRequests?: readonly number[];
}

/**
 * Decide whether another open PR of the same repository blocks this branch.
 *
 * Publishing while a lower version is still open and unpublished wedges that
 * lower branch forever — its version can no longer exceed npm latest — so a
 * release train must merge in ascending order: a branch may not declare the
 * same or a lower version than another open PR that still claims a release.
 * A PR whose version is still the merge-base version claims nothing and is
 * ignored; a docs/tests/CI-only branch never enters the comparison.
 */
export function evaluateOpenPrVersions(input: OpenPrVersionEvaluationInput): VersionDecision {
    const { pkgName, localVersion, baseVersion, classification, openPullRequests, unreadablePullRequests } = input;

    if (classification.kind === "docs-tests-ci-only") {
        return { status: "pass", message: `${pkgName}: docs/tests/CI-only change claims no release version` };
    }

    // FAIL CLOSED: an unread PR could be the lower, unpublished one this branch
    // would publish ahead of. Reading nothing is not proof that no conflict
    // exists, and a warning here would let the higher branch wedge it.
    if (unreadablePullRequests !== undefined && unreadablePullRequests.length > 0) {
        const listed = [...unreadablePullRequests].sort((a, b) => a - b).map((n) => `#${n}`).join(", ");
        return {
            status: "fail",
            message:
                `${pkgName}: could not read the package.json version of open PR(s) ${listed};`
                + ` refusing to validate the stacked-release order (an unread lower PR could publish first and wedge this branch)`,
        };
    }

    if (baseVersion === null) {
        return {
            status: "warn",
            message: `${pkgName}: could not read the merge-base version; skipped the stacked-release check`,
        };
    }

    const claims = openPullRequests.filter((pr) => (compareSemver(pr.version, baseVersion) ?? 0) > 0);
    const conflicts = claims
        .filter((pr) => {
            const ordering = compareSemver(pr.version, localVersion);
            return ordering !== null && ordering <= 0;
        })
        .sort((a, b) => a.number - b.number);

    if (conflicts.length > 0) {
        const listed = conflicts.map((pr) => `#${pr.number} (${pr.version})`).join(", ");
        return {
            status: "fail",
            message:
                `${pkgName}@${localVersion} conflicts with open PR(s) ${listed};`
                + ` stacked releases must merge in ascending order, so this version cannot publish ahead of them`,
        };
    }
    return { status: "pass", message: `${pkgName}: no open PR of this repository holds the same or a lower version` };
}

// ═══════════════════════════════════════════════════════════════════════════
// Stacked-release order — reading another PR's version
// ═══════════════════════════════════════════════════════════════════════════

/** What `gh pr list` reports about an open PR's head, trimmed to what the lookup needs. */
export interface PullRequestSource {
    readonly isCrossRepository: boolean;
    /** Owner login of the head repository (a fork), or null when GitHub reports none. */
    readonly headOwner: string | null;
    /** Name of the head repository (a fork), or null when GitHub reports none. */
    readonly headRepo: string | null;
    readonly headRefName: string;
    /** The head commit sha when reported; the preferred ref for a fork. */
    readonly headRefOid: string | null;
}

/**
 * Where a PR's package.json lives: `"owner/repo"` and the ref to read it at.
 *
 * A PR from a fork keeps its branch in the fork, so the base repository has
 * nothing under the head branch name; the fork is read at the exact head
 * commit instead. A fork whose repository GitHub does not name cannot be
 * read at all.
 */
export function packageJsonLookup(baseSlug: string, pr: PullRequestSource): { readonly slug: string; readonly ref: string } | null {
    if (pr.isCrossRepository) {
        if (pr.headOwner === null || pr.headRepo === null) {
            return null;
        }
        return { slug: `${pr.headOwner}/${pr.headRepo}`, ref: pr.headRefOid ?? pr.headRefName };
    }
    return { slug: baseSlug, ref: pr.headRefName };
}

/** One entry of the file list `gh pr view <number> --json files` prints. */
export interface PullRequestChangedFile {
    /**
     * The path as GitHub reports it. For a rename or a copy that is the NEW
     * path only — GitHub's pull-request file list carries no previous path.
     */
    readonly path: string;
    /** GitHub's `changeType`: ADDED, COPIED, DELETED, MODIFIED, RENAMED or CHANGED. */
    readonly changeType: string;
}

/**
 * The changed files in the stdout of `gh pr view <number> --json files`, or
 * null when that is not a list of `{ path, changeType }` entries.
 */
export function parsePullRequestChangedFiles(stdout: string): readonly PullRequestChangedFile[] | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) { return null; }
    const entries = (parsed as Record<string, unknown>)["files"];
    if (!Array.isArray(entries)) { return null; }
    const changes: PullRequestChangedFile[] = [];
    for (const entry of entries) {
        if (typeof entry !== "object" || entry === null) { return null; }
        const record = entry as Record<string, unknown>;
        const path = record["path"];
        const changeType = record["changeType"];
        if (typeof path !== "string" || typeof changeType !== "string") { return null; }
        changes.push({ path, changeType });
    }
    return changes;
}

/**
 * Whether an open PR whose version could not be read can still change the
 * release order. One that changes no published code cannot: it never
 * publishes, so it is neither stacked above nor below this branch. Anything
 * else blocks — reading nothing is not proof that no conflict exists.
 *
 * The exemption needs every entry to be one GitHub reports in full: ADDED,
 * MODIFIED or DELETED. A RENAMED or COPIED entry names only its new path (a
 * rename out of src/ into docs/ would read as documentation), a CHANGED entry
 * says nothing about contents, and an unknown change type is no promise —
 * each of them blocks, whatever the path looks like.
 */
export function unreadablePullRequestBlocksRelease(changes: readonly PullRequestChangedFile[]): boolean {
    const files: string[] = [];
    const deleted: string[] = [];
    for (const change of changes) {
        if (change.changeType === "DELETED") {
            files.push(change.path);
            deleted.push(change.path);
            continue;
        }
        if (change.changeType !== "ADDED" && change.changeType !== "MODIFIED") { return true; }
        files.push(change.path);
    }
    return classifyChangedFiles(files, deleted).kind === "published-code";
}
