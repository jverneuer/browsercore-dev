#!/usr/bin/env npx tsx
/**
 * validate-pr.ts — Pre-PR validation gate for the @browsercore polyrepo.
 *
 * Every agent MUST run this before opening a PR. It verifies the target repo is
 * in a publish-safe state so CI never publishes a stale version and never fails
 * on a missing @browsercore/* dependency. The pr-gatekeeper agent refuses to
 * open any PR until every check here passes.
 *
 * Checks:
 *   1. Version bumped above the version currently on npm — enforced unless the
 *      branch is docs/tests/CI-only per the PR template: EVERY changed file
 *      (vs the merge-base with origin/main, renames counted on both sides)
 *      must be a Markdown doc or a plain-text doc (any *.txt under docs/, the
 *      root llm.txt), an image under docs/, test code (tests/, test/, any
 *      __tests__/ directory), something under .github/, example code under
 *      examples/ (runnable docs, not part of the published package), or
 *      exactly tsconfig.test.json / vitest.config.ts. package.json,
 *      package-lock.json, any *.lock file, src/, scripts/, bin/, fixtures and
 *      every other config or dotfile are published code and always require the
 *      bump (see validate-pr-paths.ts, the pure decision core this check
 *      delegates to). A docs/tests/CI-only branch must also not LOWER the
 *      version relative to its merge-base with origin/main. If npm cannot be
 *      reached or its answer cannot be parsed, the
 *      version check FAILS — an unverified registry never counts as "never
 *      published".
 *   2. Every @browsercore/* dependency resolves on the npm registry (a
 *      registry outage warns instead, because it proves nothing either way)
 *   3. Working tree is clean (no uncommitted changes)
 *   4. Branch name matches the conventional prefix pattern
 *   5. No stray local branches (warning, not a failure)
 *   6. The checkout at --repo is actually on --branch; the changed-file
 *      boundary diffs HEAD, so validating anything else would check the
 *      wrong branch's changes under the requested branch's name
 *   7. No other OPEN PR of the same repository declares this branch's version
 *      or a lower one — stacked releases merge in ascending order, or the
 *      lower branch can never publish (skipped with a warning when gh cannot
 *      answer). A PR from a fork is read in its own repository at its head
 *      commit; a PR whose version still cannot be read blocks unless it
 *      changes no published code, in which case it cannot publish at all
 *
 * Usage:
 *   npx tsx scripts/validate-pr.ts --repo ../browsercore-crypto --branch feat/my-branch
 *
 * The checkout at --repo must currently be on --branch — its HEAD is what
 * gets diffed and validated.
 *
 * Exit codes: 0 = safe to open PR, 1 = validation failed.
 */

import { execFile, type ExecException, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { checkoutBranchMessage, classifyChangedFiles, evaluateOpenPrVersions, evaluateVersion, parseNpmViewVersion, classifyNpmViewFailure, packageJsonLookup, splitDiffPaths, unreadablePullRequestBlocksRelease, type NpmViewResult, type OpenPullRequestVersion,
    type PullRequestSource, type PathClassification, type VersionDecision } from "./validate-pr-paths.js";

const NPM_TIMEOUT_MS = 30_000;

// ═══════════════════════════════════════════════════════════════════════════
// Result model — discriminated union, one status per check (standard §6)
// ═══════════════════════════════════════════════════════════════════════════

type CheckKind = "version" | "version-conflict" | "dependency" | "worktree" | "branch-name" | "branch-checkout" | "stray-branches";

interface CheckResult {
    readonly kind: CheckKind;
    readonly status: "pass" | "warn" | "fail";
    readonly message: string;
}

const pass = (kind: CheckKind, message: string): CheckResult => ({ kind, status: "pass", message });
const warn = (kind: CheckKind, message: string): CheckResult => ({ kind, status: "warn", message });
const fail = (kind: CheckKind, message: string): CheckResult => ({ kind, status: "fail", message });

// ═══════════════════════════════════════════════════════════════════════════
// package.json boundary — validate external data immediately (standard §12)
// ═══════════════════════════════════════════════════════════════════════════

interface PackageJson {
    readonly name: string;
    readonly version: string;
    readonly dependencies: Readonly<Record<string, string>>;
    readonly devDependencies: Readonly<Record<string, string>>;
}

type PackageResult = { readonly ok: true; readonly pkg: PackageJson } | { readonly ok: false; readonly reason: string };

function readPackageJson(repoPath: string): PackageResult {
    let raw: string;
    try {
        raw = readFileSync(resolvePath(repoPath, "package.json"), "utf8");
    } catch {
        return { ok: false, reason: `No readable package.json in ${repoPath}` };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { ok: false, reason: `package.json in ${repoPath} is not valid JSON` };
    }

    if (typeof parsed !== "object" || parsed === null) {
        return { ok: false, reason: `package.json in ${repoPath} is not an object` };
    }
    const obj = parsed as Record<string, unknown>;
    if (typeof obj["name"] !== "string" || typeof obj["version"] !== "string") {
        return { ok: false, reason: `package.json in ${repoPath} is missing string name/version` };
    }

    const deps = obj["dependencies"];
    const devDeps = obj["devDependencies"];
    const pkg: PackageJson = {
        name: obj["name"],
        version: obj["version"],
        dependencies: isStringRecord(deps) ? deps : {},
        devDependencies: isStringRecord(devDeps) ? devDeps : {},
    };
    return { ok: true, pkg };
}

function isStringRecord(value: unknown): value is Record<string, string> {
    if (typeof value !== "object" || value === null) { return false; }
    return Object.values(value).every((v) => typeof v === "string");
}

// ═══════════════════════════════════════════════════════════════════════════
// npm + git subprocess helpers
// ═══════════════════════════════════════════════════════════════════════════

/** The part of one subprocess's outcome the gate decides on. */
interface ExecOutcome {
    /** Null iff the process exited successfully. */
    readonly error: ExecException | null;
    readonly stdout: string;
    readonly stderr: string;
}

/**
 * execFile that collects all three outcomes instead of rejecting. The npm
 * failure classification needs the stderr NEXT TO the error (promisify's
 * rejection object would also carry it, but a plain resolved triple keeps the
 * classification a pure function of data).
 */
function execCommand(command: string, args: readonly string[], options: ExecFileOptionsWithStringEncoding): Promise<ExecOutcome> {
    return new Promise((resolve) => {
        execFile(command, args, options, (error, stdout, stderr) => {
            resolve({ error, stdout, stderr });
        });
    });
}

/** Query the npm registry for the highest version of `name` matching `range`. */
async function npmView(name: string, range: string): Promise<NpmViewResult> {
    const { error, stdout, stderr } = await execCommand("npm", ["view", `${name}@${range}`, "version"], {
        encoding: "utf8",
        timeout: NPM_TIMEOUT_MS,
    });
    if (error !== null) {
        // Connection refused, timeout, npm missing — or the package genuinely
        // not existing (E404). Only the classification can tell, and only the
        // E404 may stand for "never published".
        return classifyNpmViewFailure(stderr);
    }
    // npm decorates the match (`<name>@<range> '0.2.8'`, or a quoted list
    // for several) — report the resolved version, nothing else. Output with no
    // parsable version (e.g. a prerelease-only latest) verified nothing.
    const version = parseNpmViewVersion(stdout);
    return version === null ? { kind: "unverifiable" } : { kind: "resolved", version };
}

interface GitResult {
    readonly ok: boolean;
    readonly stdout: string;
}

async function runGit(repoPath: string, args: readonly string[]): Promise<GitResult> {
    const { error, stdout } = await execCommand("git", args, { cwd: repoPath, encoding: "utf8" });
    return { ok: error === null, stdout };
}

// ═══════════════════════════════════════════════════════════════════════════
// Open-PR lister — gh is best-effort; when it cannot answer the check warns
// ═══════════════════════════════════════════════════════════════════════════

interface OpenPullRequestRef extends PullRequestSource {
    readonly number: number;
}

const GITHUB_REMOTE_RE = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?$/u;

/** "owner/repo" from origin, or null when the remote is not GitHub. */
async function githubSlug(repoPath: string): Promise<string | null> {
    const remote = await runGit(repoPath, ["remote", "get-url", "origin"]);
    if (!remote.ok) { return null; }
    const match = GITHUB_REMOTE_RE.exec(remote.stdout.trim());
    if (match === null) { return null; }
    const owner = match[1];
    const repo = match[2];
    if (owner === undefined || repo === undefined) { return null; }
    return `${owner}/${repo}`;
}

/** The repository's open PRs, or null when gh cannot answer. */
async function listOpenPullRequests(repoPath: string): Promise<readonly OpenPullRequestRef[] | null> {
    const { error, stdout } = await execCommand(
        "gh",
        ["pr", "list", "--state", "open", "--json", "headRefName,headRefOid,number,isCrossRepository,headRepositoryOwner,headRepository"],
        { cwd: repoPath, encoding: "utf8", timeout: NPM_TIMEOUT_MS },
    );
    if (error !== null) { return null; }
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return null;
    }
    if (!Array.isArray(parsed)) { return null; }
    const entries: readonly unknown[] = parsed;
    const result: OpenPullRequestRef[] = [];
    for (const entry of entries) {
        if (typeof entry !== "object" || entry === null) { return null; }
        const obj = entry as Record<string, unknown>;
        if (typeof obj["headRefName"] !== "string" || typeof obj["number"] !== "number" || typeof obj["isCrossRepository"] !== "boolean") { return null; }
        const owner = obj["headRepositoryOwner"];
        const repo = obj["headRepository"];
        const ownerLogin = typeof owner === "object" && owner !== null ? (owner as Record<string, unknown>)["login"] : undefined;
        const repoName = typeof repo === "object" && repo !== null ? (repo as Record<string, unknown>)["name"] : undefined;
        const headRefOid = obj["headRefOid"];
        result.push({
            headRefName: obj["headRefName"],
            headRefOid: typeof headRefOid === "string" ? headRefOid : null,
            isCrossRepository: obj["isCrossRepository"],
            headOwner: typeof ownerLogin === "string" ? ownerLogin : null,
            headRepo: typeof repoName === "string" ? repoName : null,
            number: obj["number"],
        });
    }
    return result;
}

/**
 * The paths an open PR changes, or null when gh cannot answer. Deleted and
 * renamed paths count as deletions: removing published code is a release.
 */
async function fetchPullRequestChangedFiles(repoPath: string, number: number): Promise<{ readonly files: readonly string[]; readonly deleted: readonly string[] } | null> {
    const { error, stdout } = await execCommand(
        "gh",
        ["pr", "view", String(number), "--json", "files"],
        { cwd: repoPath, encoding: "utf8", timeout: NPM_TIMEOUT_MS },
    );
    if (error !== null) { return null; }
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) { return null; }
    const entries = (parsed as Record<string, unknown>)["files"];
    if (!Array.isArray(entries)) { return null; }
    const files: string[] = [];
    const deleted: string[] = [];
    for (const entry of entries) {
        if (typeof entry !== "object" || entry === null) { return null; }
        const record = entry as Record<string, unknown>;
        const path = record["path"];
        const changeType = record["changeType"];
        if (typeof path !== "string") { return null; }
        files.push(path);
        if (changeType === "DELETED" || changeType === "RENAMED") { deleted.push(path); }
    }
    return { files, deleted };
}

/**
 * The package.json version of an open PR, or null when unreadable. Read where
 * the PR's head lives ({@link packageJsonLookup}): the base repository for a
 * branch of this repository, the fork at the head commit for a fork PR.
 */
async function fetchPackageVersionFromPullRequest(repoPath: string, baseSlug: string, pr: PullRequestSource): Promise<string | null> {
    const where = packageJsonLookup(baseSlug, pr);
    if (where === null) { return null; }
    const { error, stdout } = await execCommand(
        "gh",
        [
            "api",
            `repos/${where.slug}/contents/package.json?ref=${encodeURIComponent(where.ref)}`,
            "--header",
            "Accept: application/vnd.github.raw",
        ],
        { cwd: repoPath, encoding: "utf8", timeout: NPM_TIMEOUT_MS },
    );
    if (error !== null) { return null; }
    let parsed: unknown;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) { return null; }
    const version = (parsed as Record<string, unknown>)["version"];
    return typeof version === "string" ? version : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// Changed-file boundary — the git output the version exemption is decided on
// ═══════════════════════════════════════════════════════════════════════════

/**
 * What the diff against origin/main lets us decide about the version check:
 * - "undetermined": no merge-base — the exemption cannot be proven, so the
 *   check falls back to the strict always-bump rule (with a warning).
 * - "empty": the branch has no changes relative to origin/main — a hard fail.
 * - "classified": the changed files classified by validate-pr-paths.ts.
 */
type ChangedFilesOutcome =
    | { readonly kind: "undetermined" }
    | { readonly kind: "empty" }
    | {
        readonly kind: "classified";
        readonly classification: PathClassification;
        /** Merge-base object name, or null when it could not be determined. */
        readonly mergeBase: string | null;
    };

/** merge-base prints a full object name (SHA-1 = 40, SHA-256 = 64 hex chars). */
const COMMIT_HASH_RE = /^[0-9a-f]{40,64}$/iu;

/** The branch's diff against origin/main, as the version exemption needs it. */
interface DiffBoundary {
    /** Validated merge-base object name, or null when it could not be determined. */
    readonly mergeBase: string | null;
    /** Every changed path, or null when the diff itself failed. */
    readonly files: readonly string[] | null;
    /** The subset of `files` the branch deletes. */
    readonly deleted: readonly string[];
}

async function changedFilesRelativeToOriginMain(repoPath: string): Promise<DiffBoundary> {
    // Best-effort refresh: an offline or shallow clone must still gate, and a
    // stale origin/main only risks a stale exemption baseline.
    await runGit(repoPath, ["fetch", "origin", "main", "--quiet"]);
    const base = await runGit(repoPath, ["merge-base", "origin/main", "HEAD"]);
    const mergeBase = base.ok ? base.stdout.trim() : "";
    // The hash is fed back as a git argument — validate it before use (§12).
    if (!COMMIT_HASH_RE.test(mergeBase)) { return { mergeBase: null, files: null, deleted: [] }; }
    // `--no-renames` is load-bearing: with rename detection a PURE rename lists
    // only its DESTINATION (`git mv src/index.ts tests/moved.ts` would look
    // like a tests-only change while the published package loses the module).
    // With --no-renames both the old and the new path are listed, and the
    // destination alone cannot classify the change.
    //
    // `-z` matters too: line output C-quotes non-ASCII paths
    // (`"tests/\303\274n\303\257code.ts"`), and the quoted bytes would
    // classify as a path starting with `"tests` — a false refusal. NUL
    // output is always the raw path.
    const diff = await runGit(repoPath, ["diff", "-z", "--no-renames", "--name-only", mergeBase, "HEAD"]);
    const deletions = await runGit(
        repoPath,
        ["diff", "-z", "--no-renames", "--diff-filter=D", "--name-only", mergeBase, "HEAD"],
    );
    return {
        mergeBase,
        files: diff.ok ? splitDiffPaths(diff.stdout) : null,
        deleted: deletions.ok ? splitDiffPaths(deletions.stdout) : [],
    };
}

function classifyChangedFilesOutcome(boundary: DiffBoundary): ChangedFilesOutcome {
    if (boundary.files === null) { return { kind: "undetermined" }; }
    if (boundary.files.length === 0) { return { kind: "empty" }; }
    return {
        kind: "classified",
        classification: classifyChangedFiles(boundary.files, boundary.deleted),
        mergeBase: boundary.mergeBase,
    };
}

/**
 * The `package.json` version at an already-validated commit — the baseline a
 * docs/tests/CI-only branch is measured against. Null when the blob is
 * unreadable or has no string version; the caller then falls back to npm.
 */
async function packageVersionAtCommit(repoPath: string, commit: string | null): Promise<string | null> {
    if (commit === null) { return null; }
    const shown = await runGit(repoPath, ["show", `${commit}:package.json`]);
    if (!shown.ok) { return null; }
    let parsed: unknown;
    try {
        parsed = JSON.parse(shown.stdout);
    } catch {
        return null;
    }
    if (typeof parsed !== "object" || parsed === null) { return null; }
    const version = (parsed as Record<string, unknown>)["version"];
    return typeof version === "string" ? version : null;
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 1 — version bumped above npm, unless the branch is docs/tests/CI-only
// ═══════════════════════════════════════════════════════════════════════════

/** The pure decision carries no check kind — tag it for the report here. */
const asVersionResult = (decision: VersionDecision): CheckResult => ({ kind: "version", ...decision });

/**
 * Without the changed-file list the exemption cannot be proven, so the
 * strictest classification stands in for it.
 */
function classificationOf(changedFiles: ChangedFilesOutcome): PathClassification {
    return changedFiles.kind === "classified"
        ? changedFiles.classification
        : { kind: "published-code", offending: [] };
}

async function checkVersionBump(
    pkg: PackageJson,
    changedFiles: ChangedFilesOutcome,
    mergeBaseVersion: string | null,
): Promise<readonly CheckResult[]> {
    // Fail fast BEFORE any npm I/O: an empty diff is already a hard fail and
    // the registry answer would go unused.
    if (changedFiles.kind === "empty") {
        return [fail("version", "Branch has no file changes relative to origin/main")];
    }

    const npm = await npmView(pkg.name, "latest");
    const classification = classificationOf(changedFiles);
    const results: CheckResult[] = changedFiles.kind === "undetermined"
        ? [warn("version", "Could not determine the changed files relative to origin/main; requiring the version bump")]
        : [];

    // An unverifiable registry turns the version decision into a fail (the
    // pure core refuses to read it as "never published") — no extra handling.
    return [...results, asVersionResult(evaluateVersion({
        pkgName: pkg.name,
        localVersion: pkg.version,
        npm,
        classification,
        mergeBaseVersion,
    }))];
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 7 — no other open PR of the same repo holds this or a lower version
// ═══════════════════════════════════════════════════════════════════════════

async function checkOpenPrVersions(
    repoPath: string,
    pkg: PackageJson,
    classification: PathClassification,
    mergeBaseVersion: string | null,
    branch: string,
): Promise<CheckResult> {
    const listed = await listOpenPullRequests(repoPath);
    if (listed === null) {
        return warn("version-conflict", "Could not list open PRs with gh; skipped the stacked-release version check");
    }

    // Only other branches can conflict — the branch being validated is
    // expected to appear once it has a PR of its own.
    const others = listed.filter((pr) => pr.headRefName !== branch);
    const baseSlug = await githubSlug(repoPath);
    const fetched: readonly { readonly number: number; readonly version: string | null }[] = baseSlug === null
        ? others.map((pr) => ({ number: pr.number, version: null }))
        : await Promise.all(
            others.map(async (pr) => ({
                number: pr.number,
                version: await fetchPackageVersionFromPullRequest(repoPath, baseSlug, pr),
            })),
        );
    // An unreadable PR that changes no published code never publishes, so it
    // cannot be stacked above or below this branch; only the rest block.
    const unreadable = fetched.filter((candidate) => candidate.version === null);
    const changedFiles = await Promise.all(unreadable.map((entry) => fetchPullRequestChangedFiles(repoPath, entry.number)));
    const exempt: number[] = [];
    const blocking: number[] = [];
    unreadable.forEach((entry, index) => {
        const changed = changedFiles[index];
        if (changed !== undefined && changed !== null && !unreadablePullRequestBlocksRelease(changed.files, changed.deleted)) {
            exempt.push(entry.number);
        } else {
            blocking.push(entry.number);
        }
    });
    const openPullRequests: readonly OpenPullRequestVersion[] = fetched
        .filter((entry): entry is { readonly number: number; readonly version: string } => entry.version !== null)
        .map((entry) => ({ number: entry.number, version: entry.version }));
    const decision = evaluateOpenPrVersions({
        pkgName: pkg.name,
        localVersion: pkg.version,
        baseVersion: mergeBaseVersion,
        classification,
        openPullRequests,
        unreadablePullRequests: blocking.sort((a, b) => a - b),
    });
    const exemptNote = exempt.length === 0
        ? ""
        : ` (open PR(s) ${[...exempt].sort((a, b) => a - b).map((n) => `#${n}`).join(", ")} change no published code; their versions could not be read and cannot affect the release order)`;
    return { kind: "version-conflict", ...decision, message: `${decision.message}${exemptNote}` };
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 2 — every @browsercore/* dependency resolves on npm
// ═══════════════════════════════════════════════════════════════════════════

const BROWSERCORE_PREFIX = "@browsercore/";
const LOCAL_REF_RE = /^(file|link|workspace):/u;

type DepSpec = { readonly kind: "semver"; readonly range: string } | { readonly kind: "local-ref"; readonly spec: string };

function classifySpec(spec: string): DepSpec {
    return LOCAL_REF_RE.test(spec) ? { kind: "local-ref", spec } : { kind: "semver", range: spec };
}

function browsercoreDeps(pkg: PackageJson): readonly { readonly name: string; readonly spec: string }[] {
    const merged: Record<string, string> = { ...pkg.devDependencies, ...pkg.dependencies };
    return Object.entries(merged)
        .filter(([name]) => name.startsWith(BROWSERCORE_PREFIX))
        .map(([name, spec]) => ({ name, spec }));
}

async function checkSingleDependency(name: string, spec: string): Promise<CheckResult> {
    const dep = classifySpec(spec);

    // A file:/link:/workspace: ref to an internal package breaks downstream installs
    // and npm publish — the published package.json would point at a local path.
    if (dep.kind === "local-ref") {
        return fail(
            "dependency",
            `Dependency ${name}@${dep.spec} is a local reference. Published packages must pin real npm versions. Set it to a published semver range before opening a PR.`,
        );
    }

    const match = await npmView(name, dep.range);
    if (match.kind === "resolved") {
        return pass("dependency", `${name}@${spec} resolves to ${match.version} on npm`);
    }

    if (match.kind === "not-found") {
        // The range did not resolve and the registry answered — disambiguate a
        // missing version from a missing package.
        const latest = await npmView(name, "latest");
        if (latest.kind === "resolved") {
            return fail(
                "dependency",
                `Dependency ${name}@${spec} does not exist on npm. Latest published is ${latest.version}. Either publish it first or use a version that exists.`,
            );
        }
        if (latest.kind === "not-found") {
            return fail(
                "dependency",
                `Dependency ${name}@${spec} does not exist on npm. Either publish it first or use a version that exists.`,
            );
        }
    }

    // Unverifiable (registry unreachable): proves nothing either way, so warn
    // instead of asserting — a warning is visible and CI's install still runs,
    // unlike the version check, whose false "never published" silently skips a
    // release and therefore fails closed.
    return warn("dependency", `Could not verify ${name}@${spec} on npm (registry unreachable); verify manually`);
}

function checkDependencies(pkg: PackageJson): Promise<CheckResult[]> {
    const deps = browsercoreDeps(pkg);
    if (deps.length === 0) {
        return Promise.resolve([pass("dependency", "No @browsercore/* dependencies to verify")]);
    }
    return Promise.all(deps.map((d) => checkSingleDependency(d.name, d.spec)));
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 3 — working tree clean
// ═══════════════════════════════════════════════════════════════════════════

async function checkWorktreeClean(repoPath: string): Promise<CheckResult> {
    const status = await runGit(repoPath, ["status", "--porcelain"]);
    if (!status.ok) {
        return warn("worktree", "Could not run `git status` in the repo; verify the working tree is clean manually");
    }
    const dirty = status.stdout.trim();
    if (dirty === "") {
        return pass("worktree", "Working tree is clean");
    }
    const files = dirty.split("\n").map((l) => l.trim()).filter(Boolean).join(", ");
    return fail("worktree", `Working tree is not clean. Uncommitted files: [${files}]`);
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 4 — branch name matches the conventional prefix pattern
// ═══════════════════════════════════════════════════════════════════════════

const BRANCH_RE = /^(feat|fix|refactor|docs|test|ci|chore|perf)\/[a-z0-9-]+$/u;

function checkBranchName(branch: string): CheckResult {
    if (BRANCH_RE.test(branch)) {
        return pass("branch-name", `Branch '${branch}' matches the naming convention`);
    }
    return fail(
        "branch-name",
        `Branch '${branch}' does not match ^(feat|fix|refactor|docs|test|ci|chore|perf)/[a-z0-9-]+$. Rename with: git branch -m ${branch} feat/<short-description>`,
    );
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 5 — stray local branches (warning only)
// ═══════════════════════════════════════════════════════════════════════════

async function checkStrayBranches(repoPath: string, currentBranch: string): Promise<CheckResult> {
    const head = await runGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const headBranch = head.ok ? head.stdout.trim() : currentBranch;

    const list = await runGit(repoPath, ["branch", "--list", "--format=%(refname:short)"]);
    if (!list.ok) {
        return warn("stray-branches", "Could not list local branches; verify manually");
    }

    const keep = new Set(["main", "master", currentBranch, headBranch]);
    const extra = list.stdout.trim().split("\n").map((b) => b.trim()).filter((b) => b !== "" && !keep.has(b));
    if (extra.length === 0) {
        return pass("stray-branches", "No stray local branches");
    }
    return warn("stray-branches", `Extra branches detected: [${extra.join(", ")}]. Consider cleaning up.`);
}

// ═══════════════════════════════════════════════════════════════════════════
// Check 6 — the checkout is on the named branch
// ═══════════════════════════════════════════════════════════════════════════

async function checkCheckoutBranch(repoPath: string, branch: string): Promise<CheckResult> {
    const head = await runGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!head.ok) {
        return warn("branch-checkout", "Could not resolve HEAD; verify the checkout is on the requested branch manually");
    }
    const mismatch = checkoutBranchMessage(head.stdout.trim(), branch);
    if (mismatch === null) {
        return pass("branch-checkout", `Checkout is on '${branch}'`);
    }
    return fail("branch-checkout", mismatch);
}

// ═══════════════════════════════════════════════════════════════════════════
// Orchestration — run all checks in parallel (npm calls are the slow path)
// ═══════════════════════════════════════════════════════════════════════════

async function runAllChecks(
    repoPath: string,
    branch: string,
    pkg: PackageJson,
    changedFiles: ChangedFilesOutcome,
    mergeBaseVersion: string | null,
): Promise<readonly CheckResult[]> {
    // Pure synchronous check — there is nothing to await, so it stays out of
    // the npm/git fan-out.
    const branchName = checkBranchName(branch);
    const classification = classificationOf(changedFiles);
    const [version, conflict, deps, worktree, checkout, stray] = await Promise.all([
        checkVersionBump(pkg, changedFiles, mergeBaseVersion),
        checkOpenPrVersions(repoPath, pkg, classification, mergeBaseVersion, branch),
        checkDependencies(pkg),
        checkWorktreeClean(repoPath),
        checkCheckoutBranch(repoPath, branch),
        checkStrayBranches(repoPath, branch),
    ]);
    return [...version, conflict, ...deps, worktree, branchName, checkout, stray];
}

function report(results: readonly CheckResult[]): number {
    const failures = results.filter((r) => r.status === "fail");
    const warnings = results.filter((r) => r.status === "warn");

    if (failures.length === 0) {
        console.log("✅ ALL CHECKS PASSED — safe to open PR");
        // Audit trail: show WHY each check passed, so a docs/tests/CI-only
        // version exemption (or a plain bump) is visible in the gate output.
        for (const r of results) {
            if (r.status === "pass") {
                console.log(`   ✓ [${r.kind}] ${r.message}`);
            }
        }
        for (const w of warnings) {
            console.log(`   ⚠  [${w.kind}] ${w.message}`);
        }
        return 0;
    }

    console.log("❌ VALIDATION FAILED\n");
    for (const f of failures) {
        console.log(`   ✗ [${f.kind}] ${f.message}`);
    }
    for (const w of warnings) {
        console.log(`   ⚠  [${w.kind}] ${w.message}`);
    }
    console.log(`\n${failures.length} check(s) failed. Fix the above before requesting a PR.`);
    return 1;
}

// ═══════════════════════════════════════════════════════════════════════════
// CLI entry
// ═══════════════════════════════════════════════════════════════════════════

type ParsedArgs = { readonly repo: string; readonly branch: string } | { readonly error: string };

function flagValue(argv: readonly string[], flag: string): string | undefined {
    const idx = argv.indexOf(flag);
    return idx >= 0 ? argv[idx + 1] : undefined;
}

function parseArgs(argv: readonly string[]): ParsedArgs {
    const repo = flagValue(argv, "--repo");
    const branch = flagValue(argv, "--branch");
    if (repo === undefined) { return { error: "Missing --repo <path> argument" }; }
    if (branch === undefined) { return { error: "Missing --branch <name> argument" }; }
    return { repo, branch };
}

async function main(): Promise<void> {
    const parsed = parseArgs(process.argv.slice(2));
    if ("error" in parsed) {
        console.error(
            `Usage: npx tsx scripts/validate-pr.ts --repo <path> --branch <branch>\n`
            + `  The checkout at <path> must be on <branch>; its HEAD is what gets validated.\n`
            + `  ${parsed.error}`,
        );
        process.exit(1);
    }

    const repoPath = resolvePath(parsed.repo);
    const pkgResult = readPackageJson(repoPath);
    if (!pkgResult.ok) {
        console.error(`❌ VALIDATION FAILED\n   ✗ ${pkgResult.reason}`);
        process.exit(1);
    }

    // The version check needs the branch's changed files and the version at
    // its merge-base, so both are taken before the checks fan out (git is
    // fast; the npm calls stay parallel).
    const changedFiles = classifyChangedFilesOutcome(await changedFilesRelativeToOriginMain(repoPath));
    const mergeBaseVersion = changedFiles.kind === "classified"
        ? await packageVersionAtCommit(repoPath, changedFiles.mergeBase)
        : null;

    const results = await runAllChecks(repoPath, parsed.branch, pkgResult.pkg, changedFiles, mergeBaseVersion);
    process.exit(report(results));
}

await main();
