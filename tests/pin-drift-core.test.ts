import { describe, it, expect } from "vitest";
import {
    compareVersions,
    evaluatePinDrift,
    parseRange,
    resolveRange,
    type AllowlistEntry,
    type PublishedManifest,
    type RegistryPackage,
} from "../scripts/pin-drift-core.js";

/**
 * The decision core of the pin-drift check, over fixture manifests and version
 * lists. No network and no filesystem: the npm answers arrive as plain data,
 * exactly as pin-drift.ts supplies them. Each test doubles as the killer for
 * one rule of the check (range semantics, allowlist coverage, staleness).
 */

const manifest = (
    name: string,
    version: string,
    dependencies: Readonly<Record<string, string>> = {},
    devDependencies: Readonly<Record<string, string>> = {},
): PublishedManifest => ({
    name,
    version,
    ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    ...(Object.keys(devDependencies).length > 0 ? { devDependencies } : {}),
});

const registry = (versions: readonly string[], latest: string): RegistryPackage => ({ versions, latest });

const entry = (
    pkg: string,
    dependency: string,
    declared: string,
    issue = "jverneuer/browsercore-dev#75",
): AllowlistEntry => ({
    package: pkg,
    dependency,
    declared,
    reason: "accepted exception",
    issue,
});

describe("parseRange — the family's range styles", () => {
    it("classifies an exact pin", () => {
        expect(parseRange("0.2.3")).toEqual({ style: "exact", major: 0, minor: 2, patch: 3 });
    });

    it("classifies a caret range", () => {
        expect(parseRange("^0.2.3")).toEqual({ style: "caret", major: 0, minor: 2, patch: 3 });
    });

    it("classifies a tilde range", () => {
        expect(parseRange("~0.2.3")).toEqual({ style: "tilde", major: 0, minor: 2, patch: 3 });
    });

    it("rejects an unsupported comparator range", () => {
        expect(parseRange(">=0.2.0")).toBeNull();
    });

    it("rejects a partial range", () => {
        expect(parseRange("^0.2")).toBeNull();
    });

    it("rejects a workspace protocol range", () => {
        expect(parseRange("workspace:*")).toBeNull();
    });
});

describe("resolveRange — pure range semantics over a version list", () => {
    it("resolves an exact pin to itself", () => {
        expect(resolveRange("0.2.3", ["0.2.3", "0.2.4"])).toBe("0.2.3");
    });

    it("resolves a caret floor on a 0.x package to the highest patch only", () => {
        // ^0.2.3 := >=0.2.3 <0.3.0 — a later patch resolves, a later minor does not.
        expect(resolveRange("^0.2.3", ["0.2.3", "0.2.4", "0.3.0"])).toBe("0.2.4");
    });

    it("resolves a caret floor on a 0.0.x package to the exact patch", () => {
        expect(resolveRange("^0.0.3", ["0.0.3", "0.0.4", "0.1.0"])).toBe("0.0.3");
    });

    it("resolves a caret range on a 1.x package up to the next major", () => {
        expect(resolveRange("^1.2.3", ["1.2.3", "1.9.0", "2.0.0"])).toBe("1.9.0");
    });

    it("resolves a tilde range to the highest patch of the same minor", () => {
        expect(resolveRange("~1.2.3", ["1.2.3", "1.2.9", "1.3.0"])).toBe("1.2.9");
    });

    it("returns null when no published version matches", () => {
        expect(resolveRange("^9.9.9", ["0.2.3", "0.2.4"])).toBeNull();
    });

    it("ignores non-semver versions instead of guessing", () => {
        expect(resolveRange("^0.2.3", ["0.2.3", "0.2.4", "0.3.0-beta.1"])).toBe("0.2.4");
    });
});

describe("compareVersions", () => {
    it("orders numeric versions", () => {
        expect(compareVersions("0.2.10", "0.2.9")).toBeGreaterThan(0);
        expect(compareVersions("0.2.3", "0.2.3")).toBe(0);
        expect(compareVersions("0.2.3", "0.2.4")).toBeLessThan(0);
    });

    it("returns null for a non-clean version", () => {
        expect(compareVersions("0.2.3-beta", "0.2.3")).toBeNull();
    });
});

describe("evaluatePinDrift — rows", () => {
    it("reports an exact pin that is behind latest", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": "0.2.3" })],
            registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
            package: "@browsercore/fetch",
            packageVersion: "0.5.1",
            kind: "dependency",
            dependency: "@browsercore/compression",
            declared: "0.2.3",
            rangeStyle: "exact",
            resolved: "0.2.3",
            latest: "0.2.4",
            allowlisted: false,
        });
        expect(result.exitCode).toBe(1);
    });

    it("reports a caret floor behind on a 0.x package when a later patch resolves", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/quic", "0.2.11", { "@browsercore/tls": "^0.5.0" })],
            registry: { "@browsercore/tls": registry(["0.5.0", "0.5.1", "0.6.0"], "0.6.0") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ declared: "^0.5.0", rangeStyle: "caret", resolved: "0.5.1", latest: "0.6.0" });
    });

    it("stays quiet when a caret floor already resolves to latest", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/crawlee", "0.2.12", { "@browsercore/fetch": "^0.5.1" })],
            registry: { "@browsercore/fetch": registry(["0.5.0", "0.5.1"], "0.5.1") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(0);
        expect(result.exitCode).toBe(0);
    });

    it("stays quiet when an exact pin equals latest", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/testing", "0.2.20", { "@browsercore/tls": "0.6.0" })],
            registry: { "@browsercore/tls": registry(["0.5.1", "0.6.0"], "0.6.0") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(0);
        expect(result.exitCode).toBe(0);
    });

    it("reports a devDependency row with kind devDependency", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/http2", "0.3.0", {}, { "@browsercore/dev": "0.2.5" })],
            registry: { "@browsercore/dev": registry(["0.2.5", "0.2.7"], "0.2.7") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ kind: "devDependency", dependency: "@browsercore/dev", resolved: "0.2.5", latest: "0.2.7" });
    });

    it("ignores devDependencies under runtimeOnly", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/http2", "0.3.0", {}, { "@browsercore/dev": "0.2.5" })],
            registry: { "@browsercore/dev": registry(["0.2.5", "0.2.7"], "0.2.7") },
            allowlist: [],
            runtimeOnly: true,
        });
        expect(result.rows).toHaveLength(0);
        expect(result.exitCode).toBe(0);
    });

    it("fails closed when the dependency has no registry entry", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": "0.2.3" })],
            registry: {},
            allowlist: [],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ resolved: null, latest: null, allowlisted: false });
        expect(result.exitCode).toBe(1);
    });

    it("sorts rows by package, kind and dependency", () => {
        const result = evaluatePinDrift({
            manifests: [
                manifest("@browsercore/z", "1.0.0", { "@browsercore/b": "1.0.0", "@browsercore/a": "1.0.0" }),
                manifest("@browsercore/a", "1.0.0", { "@browsercore/b": "1.0.0" }),
            ],
            registry: {
                "@browsercore/a": registry(["1.0.0", "2.0.0"], "2.0.0"),
                "@browsercore/b": registry(["1.0.0", "2.0.0"], "2.0.0"),
            },
            allowlist: [],
        });
        expect(result.rows.map((row) => `${row.package} ${row.dependency}`)).toEqual([
            "@browsercore/a @browsercore/b",
            "@browsercore/z @browsercore/a",
            "@browsercore/z @browsercore/b",
        ]);
    });
});

describe("evaluatePinDrift — allowlist", () => {
    const input = {
        manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": "0.2.3" })],
        registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
    };

    it("marks a covered row allowlisted and exits 0", () => {
        const result = evaluatePinDrift({
            ...input,
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", "0.2.3")],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ allowlisted: true, allowlistReason: "accepted exception", allowlistIssue: "jverneuer/browsercore-dev#75" });
        expect(result.exitCode).toBe(0);
        expect(result.staleAllowlistEntries).toHaveLength(0);
    });

    it("does not cover a row whose declared range differs", () => {
        const result = evaluatePinDrift({
            ...input,
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", "0.2.4")],
        });
        expect(result.rows[0]?.allowlisted).toBe(false);
        expect(result.exitCode).toBe(1);
        expect(result.staleAllowlistEntries[0]).toMatchObject({ reason: "declared-changed", currentDeclared: "0.2.3" });
    });

    it("reports a stale entry when the declared range moved on", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.2", { "@browsercore/compression": "0.2.4" })],
            registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", "0.2.3")],
        });
        expect(result.rows).toHaveLength(0);
        expect(result.staleAllowlistEntries).toHaveLength(1);
        expect(result.staleAllowlistEntries[0]).toMatchObject({ reason: "declared-changed", currentDeclared: "0.2.4" });
        expect(result.exitCode).toBe(1);
    });

    it("reports a stale entry when the package is no longer in the roster", () => {
        const result = evaluatePinDrift({
            manifests: [],
            registry: {},
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", "0.2.3")],
        });
        expect(result.staleAllowlistEntries[0]).toMatchObject({ reason: "package-not-found", currentDeclared: null });
        expect(result.exitCode).toBe(1);
    });

    it("reports a stale entry when the dependency is no longer declared", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", {})],
            registry: {},
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", "0.2.3")],
        });
        expect(result.staleAllowlistEntries[0]).toMatchObject({ reason: "dependency-not-found", currentDeclared: null });
        expect(result.exitCode).toBe(1);
    });

    it("ignores a devDependency entry under runtimeOnly instead of calling it stale", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/http2", "0.3.0", {}, { "@browsercore/dev": "0.2.5" })],
            registry: { "@browsercore/dev": registry(["0.2.5", "0.2.7"], "0.2.7") },
            allowlist: [entry("@browsercore/http2", "@browsercore/dev", "0.2.5")],
            runtimeOnly: true,
        });
        expect(result.rows).toHaveLength(0);
        expect(result.staleAllowlistEntries).toHaveLength(0);
        expect(result.exitCode).toBe(0);
    });
});

describe("evaluatePinDrift — unknown range styles fail closed", () => {
    it("reports an unsupported range as unresolved drift", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": ">=0.2.0" })],
            registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
            allowlist: [],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ rangeStyle: "unsupported", resolved: null, latest: "0.2.4", allowlisted: false });
        expect(result.exitCode).toBe(1);
    });

    it("keeps the row visible as unresolved even when an explicit allowlist entry covers it", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": ">=0.2.0" })],
            registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
            allowlist: [entry("@browsercore/fetch", "@browsercore/compression", ">=0.2.0")],
        });
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({ rangeStyle: "unsupported", resolved: null, allowlisted: true });
        expect(result.exitCode).toBe(0);
    });
});

describe("evaluatePinDrift — injected resolver", () => {
    it("uses the injected resolver instead of the version list", () => {
        const result = evaluatePinDrift({
            manifests: [manifest("@browsercore/fetch", "0.5.1", { "@browsercore/compression": "0.2.3" })],
            registry: { "@browsercore/compression": registry(["0.2.3", "0.2.4"], "0.2.4") },
            allowlist: [],
            resolve: (dependency, declared) => (dependency === "@browsercore/compression" && declared === "0.2.3" ? "0.2.4" : null),
        });
        expect(result.rows).toHaveLength(0);
        expect(result.exitCode).toBe(0);
    });
});
