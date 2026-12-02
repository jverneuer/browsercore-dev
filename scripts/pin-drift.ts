#!/usr/bin/env npx tsx
/**
 * pin-drift.ts — registry pin-drift check for the @browsercore polyrepo.
 *
 * Read-only. For every family package in the graph, read the PUBLISHED
 * manifest (`npm view <name>@latest ...`), resolve each `@browsercore/*` range
 * against the registry (`npm view <name>@<range> version --json`, highest
 * answer), and print one row for every dependency that does not resolve to
 * `latest`. The decision logic lives in pin-drift-core.ts; this script owns
 * the npm/filesystem I/O and the exit code.
 *
 * Exit codes: 0 = no unallowlisted drift and no stale allowlist entry,
 * 1 = at least one row is not covered by scripts/pin-drift.allowlist.json (or
 * an entry is stale), 2 = the registry could not be read (never a silent pass).
 *
 * Usage:
 *   npx tsx scripts/pin-drift.ts                # full table (runtime + dev)
 *   npx tsx scripts/pin-drift.ts --runtime-only # ignore devDependencies
 *   npx tsx scripts/pin-drift.ts --json         # machine-readable rows
 */

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
    compareVersions,
    evaluatePinDrift,
    parseRange,
    type AllowlistEntry,
    type DependencyKind,
    type PinDriftResult,
    type PublishedManifest,
    type RegistryPackage,
} from "./pin-drift-core.js";

const HERE = import.meta.dirname;
const NPM_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 64 * 1024 * 1024;

// ═══════════════════════════════════════════════════════════════════════════
// npm view — the only registry access; a failure here is never a silent pass
// ═══════════════════════════════════════════════════════════════════════════

type NpmViewOutcome = { readonly ok: true; readonly stdout: string } | { readonly ok: false; readonly stderr: string };

function npmView(args: readonly string[]): Promise<NpmViewOutcome> {
    return new Promise((resolvePromise) => {
        execFile(
            "npm",
            [...args, "--json"],
            { encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: NPM_TIMEOUT_MS },
            (error, stdout, stderr) => {
                if (error !== null) {
                    resolvePromise({ ok: false, stderr });
                    return;
                }
                resolvePromise({ ok: true, stdout });
            },
        );
    });
}

/** npm prints `npm error code E404` as the first line of a 404 response. */
const NPM_E404_RE = /^npm (?:error|ERR!) code E404$/mu;

function registryFailure(message: string, stderr: string): Error {
    const detail = stderr.trim().split("\n")[0] ?? "";
    return new Error(`registry failure: ${message}${detail === "" ? "" : ` (${detail})`}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// External-data validation — validate at the boundary, then trust the types
// ═══════════════════════════════════════════════════════════════════════════

function asRangeMap(raw: unknown): Readonly<Record<string, string>> | undefined {
    if (raw === undefined) { return undefined; }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        const got = Array.isArray(raw) ? "an array" : typeof raw;
        throw new TypeError(`expected an object of ranges, got ${got}`);
    }
    const out: Record<string, string> = {};
    for (const [name, range] of Object.entries(raw)) {
        if (typeof range !== "string") {
            throw new TypeError(`range of ${name} is not a string`);
        }
        out[name] = range;
    }
    return out;
}

function asManifest(raw: unknown, requested: string): PublishedManifest {
    if (typeof raw !== "object" || raw === null) {
        throw new TypeError(`manifest of ${requested} is not an object`);
    }
    const obj = raw as Record<string, unknown>;
    const name = obj["name"];
    const version = obj["version"];
    if (typeof name !== "string" || typeof version !== "string") {
        throw new TypeError(`manifest of ${requested} has no string name/version`);
    }
    const dependencies = asRangeMap(obj["dependencies"]);
    const devDependencies = asRangeMap(obj["devDependencies"]);
    return {
        name,
        version,
        ...(dependencies === undefined ? {} : { dependencies }),
        ...(devDependencies === undefined ? {} : { devDependencies }),
    };
}

function asRegistryPackage(raw: unknown, requested: string): RegistryPackage {
    if (typeof raw !== "object" || raw === null) {
        throw new TypeError(`registry answer for ${requested} is not an object`);
    }
    const obj = raw as Record<string, unknown>;
    const versions = obj["versions"];
    const distTags = obj["dist-tags"];
    if (!Array.isArray(versions) || versions.some((version) => typeof version !== "string")) {
        throw new TypeError(`registry answer for ${requested} has no string versions array`);
    }
    if (typeof distTags !== "object" || distTags === null) {
        throw new TypeError(`registry answer for ${requested} has no dist-tags object`);
    }
    const latest = (distTags as Record<string, unknown>)["latest"];
    if (typeof latest !== "string") {
        throw new TypeError(`registry answer for ${requested} has no string dist-tags.latest`);
    }
    return { versions: versions as readonly string[], latest };
}

/** Highest clean-semver version in an `npm view ... version --json` answer. */
function highestVersion(raw: unknown): string | null {
    const candidates: readonly string[] = Array.isArray(raw)
        ? raw.filter((entry): entry is string => typeof entry === "string")
        : typeof raw === "string"
            ? [raw]
            : [];
    let highest: string | null = null;
    for (const candidate of candidates) {
        if (parseRange(candidate) === null) { continue; }
        if (highest === null || (compareVersions(candidate, highest) ?? 0) > 0) {
            highest = candidate;
        }
    }
    return highest;
}

// ═══════════════════════════════════════════════════════════════════════════
// Family roster — resolve-graph.ts's own output, so no second list is kept
// ═══════════════════════════════════════════════════════════════════════════

interface GraphFile {
    readonly nodes: Readonly<Record<string, unknown>>;
}

function readRoster(): readonly string[] {
    const graphPath = join(HERE, "..", "workspace", "graph.json");
    let raw: string;
    try {
        raw = readFileSync(graphPath, "utf8");
    } catch {
        throw new Error(`cannot read ${graphPath}; run \`npx tsx scripts/resolve-graph.ts\` first`);
    }
    const graph = JSON.parse(raw) as Partial<GraphFile>;
    const nodes = graph.nodes;
    if (typeof nodes !== "object" || nodes === null) {
        throw new Error(`${graphPath} has no nodes object`);
    }
    const roster = Object.keys(nodes).sort();
    if (roster.length === 0) {
        throw new Error(`${graphPath} lists no packages`);
    }
    return roster;
}

function readAllowlist(): readonly AllowlistEntry[] {
    const raw = readFileSync(join(HERE, "pin-drift.allowlist.json"), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
        throw new TypeError("pin-drift.allowlist.json must be an array");
    }
    return parsed.map((entry) => {
        if (typeof entry !== "object" || entry === null) {
            throw new TypeError("pin-drift.allowlist.json entries must be objects");
        }
        const obj = entry as Record<string, unknown>;
        const pkg = obj["package"];
        const dependency = obj["dependency"];
        const declared = obj["declared"];
        const reason = obj["reason"];
        const issue = obj["issue"];
        if (
            typeof pkg !== "string"
            || typeof dependency !== "string"
            || typeof declared !== "string"
            || typeof reason !== "string"
            || typeof issue !== "string"
        ) {
            throw new TypeError("pin-drift.allowlist.json entries need string package/dependency/declared/reason/issue");
        }
        return { package: pkg, dependency, declared, reason, issue };
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// Registry reads
// ═══════════════════════════════════════════════════════════════════════════

async function fetchManifest(name: string): Promise<PublishedManifest> {
    const outcome = await npmView(["view", `${name}@latest`, "name", "version", "dependencies", "devDependencies"]);
    if (!outcome.ok) {
        throw registryFailure(`could not read the published manifest of ${name}`, outcome.stderr);
    }
    return asManifest(JSON.parse(outcome.stdout) as unknown, name);
}

async function fetchRegistryPackage(name: string): Promise<RegistryPackage> {
    const outcome = await npmView(["view", name, "versions", "dist-tags"]);
    if (!outcome.ok) {
        throw registryFailure(`could not read the published versions of ${name}`, outcome.stderr);
    }
    return asRegistryPackage(JSON.parse(outcome.stdout) as unknown, name);
}

/**
 * Resolve every distinct declared range through `npm view <name>@<range>
 * version --json` and keep the highest answer, so the registry — not this
 * script — owns the range semantics. An E404 ("no match found") is a real
 * answer (null); any other failure is a registry failure.
 */
async function fetchResolvedVersions(pairs: readonly (readonly [string, string])[]): Promise<ReadonlyMap<string, string | null>> {
    const results = await Promise.all(pairs.map(async ([dependency, declared]): Promise<readonly [string, string | null]> => {
        const key = `${dependency}\u0000${declared}`;
        const outcome = await npmView(["view", `${dependency}@${declared}`, "version"]);
        if (!outcome.ok) {
            if (NPM_E404_RE.test(outcome.stderr)) {
                return [key, null];
            }
            throw registryFailure(`could not resolve ${dependency}@${declared}`, outcome.stderr);
        }
        return [key, highestVersion(JSON.parse(outcome.stdout) as unknown)];
    }));
    return new Map(results);
}

function collectDeclaredPairs(manifests: readonly PublishedManifest[], runtimeOnly: boolean): readonly (readonly [string, string])[] {
    const seen = new Set<string>();
    const pairs: (readonly [string, string])[] = [];
    for (const manifest of manifests) {
        const maps: readonly Readonly<Record<string, string>>[] = runtimeOnly
            ? [manifest.dependencies ?? {}]
            : [manifest.dependencies ?? {}, manifest.devDependencies ?? {}];
        for (const map of maps) {
            for (const [dependency, declared] of Object.entries(map)) {
                if (!dependency.startsWith("@browsercore/")) { continue; }
                const key = `${dependency}\u0000${declared}`;
                if (seen.has(key)) { continue; }
                seen.add(key);
                pairs.push([dependency, declared]);
            }
        }
    }
    return pairs;
}

// ═══════════════════════════════════════════════════════════════════════════
// Report
// ═══════════════════════════════════════════════════════════════════════════

const KIND_LABEL: Readonly<Record<DependencyKind, string>> = {
    dependency: "dependency",
    devDependency: "devDependency",
};

function allowlistLabel(row: PinDriftResult["rows"][number]): string {
    return row.allowlisted ? `yes (${row.allowlistIssue ?? "allowlisted"})` : "no";
}

function printTable(result: PinDriftResult): void {
    if (result.rows.length === 0 && result.staleAllowlistEntries.length === 0) {
        console.log("no drift");
        return;
    }

    const headers = ["PACKAGE", "VERSION", "KIND", "DEPENDENCY", "DECLARED", "RESOLVED", "LATEST", "ALLOWLIST"] as const;
    const lines: readonly (readonly string[])[] = result.rows.map((row) => [
        row.package,
        row.packageVersion,
        KIND_LABEL[row.kind],
        row.dependency,
        row.declared,
        row.resolved ?? "unresolved",
        row.latest ?? "unknown",
        allowlistLabel(row),
    ]);
    const widths = headers.map((header, index) => {
        let width = header.length;
        for (const line of lines) {
            const cell = line[index];
            if (cell !== undefined && cell.length > width) { width = cell.length; }
        }
        return width;
    });

    const render = (cells: readonly (string | undefined)[]): string =>
        cells.map((cell, index) => (cell ?? "").padEnd(widths[index] ?? 0)).join("  ").trimEnd();

    console.log("PIN DRIFT — published @browsercore manifests vs registry latest\n");
    console.log(render(headers));
    console.log(widths.map((width) => "-".repeat(width)).join("  "));
    for (const line of lines) {
        console.log(render(line));
    }

    if (result.staleAllowlistEntries.length > 0) {
        console.log("\nStale allowlist entries (the list may not outlive its exception):");
        for (const stale of result.staleAllowlistEntries) {
            const current = stale.currentDeclared ?? "absent";
            console.log(`  ${stale.entry.package} ${stale.entry.dependency} ${stale.entry.declared} — ${stale.reason} (current: ${current})`);
        }
    }

    const unallowlisted = result.rows.filter((row) => !row.allowlisted).length;
    console.log(
        `\n${result.rows.length} row(s), ${unallowlisted} unallowlisted, `
        + `${result.staleAllowlistEntries.length} stale allowlist entr${result.staleAllowlistEntries.length === 1 ? "y" : "ies"}`,
    );
}

function printJson(result: PinDriftResult): void {
    console.log(JSON.stringify(result, null, 2));
}

// ═══════════════════════════════════════════════════════════════════════════
// Main
// ═══════════════════════════════════════════════════════════════════════════

async function main(): Promise<number> {
    const flags = new Set(process.argv.slice(2));
    const runtimeOnly = flags.has("--runtime-only");
    const jsonOnly = flags.has("--json");

    const roster = readRoster();
    const allowlist = readAllowlist();

    const fetched = await Promise.all(roster.map(async (name) => {
        const [manifest, registryPackage] = await Promise.all([fetchManifest(name), fetchRegistryPackage(name)]);
        return { manifest, registryPackage };
    }));
    const manifests = fetched.map((item) => item.manifest);
    const registry: Record<string, RegistryPackage> = {};
    for (const item of fetched) {
        registry[item.manifest.name] = item.registryPackage;
    }

    // Every family dependency must have registry data; a missing entry means
    // the roster and the manifests disagree, which is a setup failure, not a
    // silent pass.
    for (const manifest of manifests) {
        for (const dependency of Object.keys(manifest.dependencies ?? {})) {
            if (dependency.startsWith("@browsercore/") && registry[dependency] === undefined) {
                throw new Error(`no registry data for ${dependency} (declared by ${manifest.name}); refresh workspace/graph.json`);
            }
        }
        for (const dependency of Object.keys(manifest.devDependencies ?? {})) {
            if (dependency.startsWith("@browsercore/") && registry[dependency] === undefined) {
                throw new Error(`no registry data for ${dependency} (declared by ${manifest.name}); refresh workspace/graph.json`);
            }
        }
    }

    const pairs = collectDeclaredPairs(manifests, runtimeOnly);
    const resolvedVersions = await fetchResolvedVersions(pairs);
    const resolve = (dependency: string, declared: string): string | null =>
        resolvedVersions.get(`${dependency}\u0000${declared}`) ?? null;

    const result = evaluatePinDrift({ manifests, registry, allowlist, runtimeOnly, resolve });
    if (jsonOnly) {
        printJson(result);
    } else {
        printTable(result);
    }
    return result.exitCode;
}

try {
    process.exit(await main());
} catch (error) {
    console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
}
