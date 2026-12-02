import { describe, it, expect } from "vitest";
import {
    checkoutBranchMessage,
    classifyChangedFiles,
    classifyNpmViewFailure,
    evaluateOpenPrVersions,
    evaluateVersion,
    packageJsonLookup,
    parseNpmViewVersion,
    parsePullRequestChangedFiles,
    splitDiffPaths,
    unreadablePullRequestBlocksRelease,
    type NpmViewResult,
    type PullRequestChangedFile,
    type PullRequestSource,
    type PathClassification,
    type VersionEvaluationInput,
} from "../scripts/validate-pr-paths.js";

/**
 * The docs/tests/CI-only allowlist is the security boundary of the PR gate's
 * version check: every positive must be proven exempt, every non-listed path
 * must offend. Each test below doubles as the killer for exactly one allowlist
 * or exclusion rule, so mutation-testing the module breaks a named test.
 */
describe("classifyChangedFiles — allowlist positives", () => {
    it("exempts a Markdown document at the root", () => {
        expect(classifyChangedFiles(["README.md"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts a Markdown document at any depth", () => {
        expect(classifyChangedFiles(["docs/guide/intro.md"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts a plain-text doc under docs/", () => {
        expect(classifyChangedFiles(["docs/api/reference.txt"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts the root llm.txt", () => {
        expect(classifyChangedFiles(["llm.txt"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts each docs/ image extension", () => {
        const images = [
            "docs/architecture.png",
            "docs/img/logo.svg",
            "docs/screenshots/shot.jpg",
            "docs/screenshots/shot.jpeg",
            "docs/screenshots/shot.gif",
            "docs/screenshots/shot.webp",
        ];
        for (const image of images) {
            expect(classifyChangedFiles([image])).toEqual({ kind: "docs-tests-ci-only" });
        }
    });

    it("exempts files under the root tests/ directory", () => {
        expect(classifyChangedFiles(["tests/validate-pr-paths.test.ts"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts files under the root test/ directory", () => {
        expect(classifyChangedFiles(["test/smoke.ts"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts a __tests__/ directory at any depth", () => {
        expect(classifyChangedFiles(["src/parser/__tests__/parse.ts"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts anything under .github/", () => {
        expect(classifyChangedFiles([".github/workflows/ci.yml", ".github/CODEOWNERS"])).toEqual({
            kind: "docs-tests-ci-only",
        });
    });

    it("exempts example code under examples/ (runnable docs, not published)", () => {
        expect(classifyChangedFiles(["examples/demo.ts"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts example code at any depth under examples/", () => {
        expect(classifyChangedFiles(["examples/a/b.md"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts a branch mixing docs, tests and examples", () => {
        expect(
            classifyChangedFiles([
                "README.md",
                "examples/demo.ts",
                "examples/a/b.md",
                "tests/foo.test.ts",
                ".github/workflows/ci.yml",
            ]),
        ).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts exactly tsconfig.test.json", () => {
        expect(classifyChangedFiles(["tsconfig.test.json"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts exactly vitest.config.ts", () => {
        expect(classifyChangedFiles(["vitest.config.ts"])).toEqual({ kind: "docs-tests-ci-only" });
    });

    it("exempts a branch whose every file is on the allowlist", () => {
        expect(
            classifyChangedFiles(["README.md", "docs/api/reference.txt", "tests/foo.test.ts", ".github/workflows/ci.yml"]),
        ).toEqual({ kind: "docs-tests-ci-only" });
    });
});

describe("classifyChangedFiles — exclusions (published code)", () => {
    const offending = (files: readonly string[]): PathClassification => ({
        kind: "published-code",
        offending: [...files],
    });

    it("never exempts package.json", () => {
        expect(classifyChangedFiles(["package.json"])).toEqual(offending(["package.json"]));
    });

    it("never exempts package-lock.json", () => {
        expect(classifyChangedFiles(["package-lock.json"])).toEqual(offending(["package-lock.json"]));
    });

    it("never exempts any *.lock file", () => {
        expect(classifyChangedFiles(["yarn.lock"])).toEqual(offending(["yarn.lock"]));
    });

    it("never exempts a *.lock file outside the root either", () => {
        expect(classifyChangedFiles(["tests/yarn.lock"])).toEqual(offending(["tests/yarn.lock"]));
    });

    it("never exempts a manifest outside the root either", () => {
        expect(classifyChangedFiles(["tests/package.json"])).toEqual(offending(["tests/package.json"]));
    });

    it("never exempts a manifest under examples/ either", () => {
        expect(classifyChangedFiles(["examples/package.json"])).toEqual(offending(["examples/package.json"]));
        expect(classifyChangedFiles(["examples/package-lock.json"])).toEqual(offending(["examples/package-lock.json"]));
    });

    it("never exempts a *.lock file under examples/ either", () => {
        expect(classifyChangedFiles(["examples/pnpm.lock"])).toEqual(offending(["examples/pnpm.lock"]));
    });

    it.each([
        ["src/x.ts"],
        ["scripts/x.ts"],
        ["bin/x.mjs"],
        ["oxlint.config.ts"],
        ["tsconfig.json"],
        ["tsconfig.build.json"],
        [".gitignore"],
        ["fixtures/x.pem"],
        ["not-tests/x.ts"],
        ["src/tests-helper.ts"],
        ["docs/x.ts"],
        // examples/ is matched as a whole first segment only.
        ["example/x.ts"],
        ["src/examples/x.ts"],
        // A root-level FILE whose name collides with an exempt directory is
        // NOT the directory — a first segment with no separator after it.
        [".github"],
        ["examples"],
        ["tests"],
        ["test"],
        // The allowlist is closed: images and plain text are exempt only under
        // docs/, the test configs only at the root, CI only at the root .github/.
        ["src/logo.png"],
        ["src/notes.txt"],
        ["config/tsconfig.test.json"],
        ["config/vitest.config.ts"],
        ["docs/.github/workflows/ci.yml"],
    ])("treats %s as published code", (file) => {
        expect(classifyChangedFiles([file])).toEqual(offending([file]));
    });
});

describe("classifyChangedFiles — deletions", () => {
    const withDeletions = (files: readonly string[], deleted: readonly string[]): PathClassification =>
        classifyChangedFiles(files, deleted);

    it("exempts a deletion under docs/ of a non-Markdown, non-image type", () => {
        expect(withDeletions(["docs/codedoc/output.json"], ["docs/codedoc/output.json"])).toEqual({
            kind: "docs-tests-ci-only",
        });
    });

    it("exempts a deletion under docs/ at any depth and extension", () => {
        expect(withDeletions(["docs/raw/legacy.bin"], ["docs/raw/legacy.bin"])).toEqual({
            kind: "docs-tests-ci-only",
        });
    });

    it("does not exempt a PRESENT non-doc file under docs/", () => {
        expect(withDeletions(["docs/data.json"], [])).toEqual({
            kind: "published-code",
            offending: ["docs/data.json"],
        });
    });

    it("exempts deletions of stray non-source artifacts", () => {
        const strays = [
            "browsercore-crypto-0.1.5.tgz",
            ".DS_Store",
            "debug.log",
            "README.md.swp",
            "notes.txt~",
        ];
        for (const path of strays) {
            expect(withDeletions([path], [path])).toEqual({ kind: "docs-tests-ci-only" });
        }
    });

    it("does not exempt a PRESENT stray artifact", () => {
        expect(withDeletions(["browsercore-crypto-0.1.5.tgz"], [])).toEqual({
            kind: "published-code",
            offending: ["browsercore-crypto-0.1.5.tgz"],
        });
    });

    it("does not exempt an editor dropping outside the root", () => {
        expect(withDeletions(["lib/notes.txt~"], ["lib/notes.txt~"])).toEqual({
            kind: "published-code",
            offending: ["lib/notes.txt~"],
        });
        expect(withDeletions(["src/backup.bak"], ["src/backup.bak"])).toEqual({
            kind: "published-code",
            offending: ["src/backup.bak"],
        });
    });

    it("never exempts a deleted src/ or bin/ file", () => {
        expect(withDeletions(["src/gone.ts"], ["src/gone.ts"])).toEqual({
            kind: "published-code",
            offending: ["src/gone.ts"],
        });
        expect(withDeletions(["bin/gone.mjs"], ["bin/gone.mjs"])).toEqual({
            kind: "published-code",
            offending: ["bin/gone.mjs"],
        });
    });

    it("never exempts a deleted manifest, even under docs/", () => {
        expect(withDeletions(["package.json"], ["package.json"])).toEqual({
            kind: "published-code",
            offending: ["package.json"],
        });
        expect(withDeletions(["docs/package.json"], ["docs/package.json"])).toEqual({
            kind: "published-code",
            offending: ["docs/package.json"],
        });
        expect(withDeletions(["package-lock.json"], ["package-lock.json"])).toEqual({
            kind: "published-code",
            offending: ["package-lock.json"],
        });
    });

    it("keeps deleting test, CI and example files exempt", () => {
        const files = ["tests/gone.test.ts", ".github/workflows/old.yml", "examples/gone.ts"];
        expect(withDeletions(files, files)).toEqual({ kind: "docs-tests-ci-only" });
    });
});

describe("splitDiffPaths — NUL-separated git output", () => {
    it("splits NUL-terminated output and drops the trailing empty entry", () => {
        expect(splitDiffPaths("src/index.ts\0tests/moved.ts\0")).toEqual(["src/index.ts", "tests/moved.ts"]);
    });

    it("keeps non-ASCII paths as the raw text git wrote (never C-quoted)", () => {
        expect(splitDiffPaths("tests/ünïcode.ts\0")).toEqual(["tests/ünïcode.ts"]);
        expect(classifyChangedFiles(splitDiffPaths("tests/ünïcode.ts\0"))).toEqual({
            kind: "docs-tests-ci-only",
        });
    });

    it("keeps paths containing spaces and quotes intact", () => {
        expect(splitDiffPaths('tests/with "space".ts\0docs/a b.md\0')).toEqual(['tests/with "space".ts', "docs/a b.md"]);
    });

    it("returns an empty list for empty output", () => {
        expect(splitDiffPaths("")).toEqual([]);
    });
});

describe("classifyChangedFiles — aggregate behavior", () => {
    it("classifies a mixed list as published-code with exactly the offending paths", () => {
        expect(
            classifyChangedFiles(["README.md", "src/x.ts", "tests/foo.test.ts", "scripts/x.ts"]),
        ).toEqual({ kind: "published-code", offending: ["scripts/x.ts", "src/x.ts"] });
    });

    it("classifies a mixed list with examples as published-code, exempting only the example paths", () => {
        expect(
            classifyChangedFiles(["README.md", "examples/demo.ts", "src/x.ts", "examples/a/b.md"]),
        ).toEqual({ kind: "published-code", offending: ["src/x.ts"] });
    });

    it("de-duplicates offending paths", () => {
        expect(classifyChangedFiles(["src/a.ts", "src/a.ts", "README.md"])).toEqual(
            offendingOf(["src/a.ts"]),
        );
    });

    it("sorts offending paths", () => {
        expect(classifyChangedFiles(["zeta.ts", "alpha.ts", "tests/x.ts", "mid.ts"])).toEqual({
            kind: "published-code",
            offending: ["alpha.ts", "mid.ts", "zeta.ts"],
        });
    });

    it("classifies an empty list as published-code with no offenders", () => {
        expect(classifyChangedFiles([])).toEqual({ kind: "published-code", offending: [] });
    });
});

const offendingOf = (offending: readonly string[]): PathClassification => ({
    kind: "published-code",
    offending: [...offending].sort(),
});

describe("parseNpmViewVersion", () => {
    it("reads the quoted version from a single-match `<name>@<range> '<version>'` line", () => {
        expect(parseNpmViewVersion("@browsercore/contracts@^0.2.8 '0.2.8'\n")).toBe("0.2.8");
    });

    it("reads a bare version from an exact-version match", () => {
        expect(parseNpmViewVersion("0.2.9\n")).toBe("0.2.9");
    });

    it("reads the version from a bare `<name> '<version>'` latest lookup", () => {
        expect(parseNpmViewVersion("@browsercore/contracts '0.2.8'\n")).toBe("0.2.8");
    });

    it("takes the highest version from a quoted per-line list", () => {
        expect(parseNpmViewVersion("'0.2.6'\n'0.2.7'\n'0.2.8'\n")).toBe("0.2.8");
    });

    it("takes the highest version from a `<name>@<resolved> '<version>'` list", () => {
        const stdout = [
            "@browsercore/contracts@0.2.6 '0.2.6'",
            "@browsercore/contracts@0.2.7 '0.2.7'",
            "@browsercore/contracts@0.2.8 '0.2.8'",
            "",
        ].join("\n");
        expect(parseNpmViewVersion(stdout)).toBe("0.2.8");
    });

    it("takes the highest version from an unquoted ascending list", () => {
        expect(parseNpmViewVersion("0.2.6\n0.2.7\n0.2.8\n")).toBe("0.2.8");
    });

    it("takes the highest version regardless of listing order", () => {
        expect(parseNpmViewVersion("'0.2.8'\n'0.2.6'\n'0.2.7'\n")).toBe("0.2.8");
    });

    it("takes the highest version from a JSON array", () => {
        expect(parseNpmViewVersion('["0.2.6","0.2.7","0.2.8"]')).toBe("0.2.8");
    });

    it("ignores blank lines around the match", () => {
        expect(parseNpmViewVersion("\n  @browsercore/transport@0.2.9 '0.2.9'  \n\n")).toBe("0.2.9");
    });

    it("returns null for empty output", () => {
        expect(parseNpmViewVersion("")).toBe(null);
        expect(parseNpmViewVersion("\n \n")).toBe(null);
    });

    it("returns null when no line holds a version", () => {
        expect(parseNpmViewVersion("npm error code E404\n")).toBe(null);
    });

    it("returns null for a prerelease-only version (feeds the unverifiable route, not 'never published')", () => {
        expect(parseNpmViewVersion("1.0.0-beta.1\n")).toBe(null);
        expect(parseNpmViewVersion("@browsercore/x@next '1.0.0-beta.1'\n")).toBe(null);
    });
});

describe("classifyNpmViewFailure — fake npm stderr, no network", () => {
    it("reads npm's E404 as an authoritative not-found", () => {
        const stderr = [
            "npm error code E404",
            "npm error 404 Not Found - GET https://registry.npmjs.org/@browsercore%2fno-such-pkg",
            "npm error 404 '@browsercore/no-such-pkg@latest' is not in the npm registry.",
            "npm error 404 Note that you can also install from a",
            "npm error 404 tarball, folder, http url, or git url.",
            "",
        ].join("\n");
        expect(classifyNpmViewFailure(stderr)).toEqual({ kind: "not-found" });
    });

    it("reads the legacy `npm ERR! code E404` spelling too", () => {
        expect(classifyNpmViewFailure("npm ERR! code E404\nnpm ERR! 404 'x@latest' is not in the npm registry\n")).toEqual({
            kind: "not-found",
        });
    });

    it("reads a connection refusal as unverifiable (nothing was learned)", () => {
        const stderr = [
            "npm error code ECONNREFUSED",
            "npm error syscall connect",
            "npm error errno ECONNREFUSED",
            "npm error network request to http://127.0.0.1:9/@browsercore%2fdev failed, reason: connect ECONNREFUSED",
            "",
        ].join("\n");
        expect(classifyNpmViewFailure(stderr)).toEqual({ kind: "unverifiable" });
    });

    it("reads a timeout as unverifiable even with empty stderr", () => {
        expect(classifyNpmViewFailure("")).toEqual({ kind: "unverifiable" });
    });

    it("reads any other npm error as unverifiable", () => {
        expect(classifyNpmViewFailure("npm error code ETIMEDOUT\nnpm error syscall connect\n")).toEqual({
            kind: "unverifiable",
        });
    });

    it("does not mistake an E404 mention in a URL for a not-found verdict", () => {
        expect(classifyNpmViewFailure("npm error network request to https://registry.npmjs.org/E404 failed\n")).toEqual({
            kind: "unverifiable",
        });
    });
});

describe("evaluateVersion — fail-closed npm registry", () => {
    const docsOnly: PathClassification = { kind: "docs-tests-ci-only" };
    const publishedWith = (offending: readonly string[]): PathClassification => ({
        kind: "published-code",
        offending,
    });

    it("refuses to validate when the registry could not be reached (published-code change)", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.4",
            npm: { kind: "unverifiable" },
            classification: publishedWith(["src/x.ts"]),
        });
        expect(decision).toEqual({
            status: "fail",
            message: "Could not verify @browsercore/dev on npm (registry unreachable); refusing to validate",
        });
    });

    it("refuses to validate when the registry could not be reached (docs-only change too)", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.3",
            npm: { kind: "unverifiable" },
            classification: docsOnly,
        });
        expect(decision.status).toBe("fail");
        expect(decision.message).toContain("refusing to validate");
    });

    it("refuses to validate when npm's output names no parsable version", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.4",
            npm: { kind: "unverifiable" },
            classification: publishedWith([]),
        });
        expect(decision.status).toBe("fail");
    });

    it("treats a confirmed not-found as never published", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/new",
            localVersion: "0.1.0",
            npm: { kind: "not-found" },
            classification: publishedWith(["src/x.ts"]),
        });
        expect(decision).toEqual({
            status: "pass",
            message: "@browsercore/new is not yet on npm; version 0.1.0 is publishable",
        });
    });

    it("takes the NpmViewResult union as input (resolved shapes compile)", () => {
        const shapes: readonly NpmViewResult[] = [
            { kind: "resolved", version: "0.2.3" },
            { kind: "not-found" },
            { kind: "unverifiable" },
        ];
        for (const npm of shapes) {
            const decision = evaluateVersion({
                pkgName: "@browsercore/dev",
                localVersion: "0.2.4",
                npm,
                classification: publishedWith(["src/x.ts"]),
            });
            expect(["pass", "fail"]).toContain(decision.status);
        }
    });
});

describe("evaluateVersion", () => {
    const docsOnly: PathClassification = { kind: "docs-tests-ci-only" };
    const publishedWith = (offending: readonly string[]): PathClassification => ({
        kind: "published-code",
        offending,
    });

    const cases: readonly {
        readonly name: string;
        readonly input: VersionEvaluationInput;
        readonly status: "pass" | "warn" | "fail";
        readonly message: string;
    }[] = [
        {
            name: "never-published package passes regardless of classification",
            input: { pkgName: "@browsercore/dev", localVersion: "0.1.0", npm: { kind: "not-found" }, classification: docsOnly },
            status: "pass",
            message: "@browsercore/dev is not yet on npm; version 0.1.0 is publishable",
        },
        {
            name: "published-code change bumped above npm passes",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.4", npm: { kind: "resolved", version: "0.2.3" }, classification: publishedWith(["src/x.ts"]) },
            status: "pass",
            message: "@browsercore/dev@0.2.4 is bumped above npm 0.2.3",
        },
        {
            name: "published-code change not bumped fails with the bump instruction",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.3", npm: { kind: "resolved", version: "0.2.3" }, classification: publishedWith([]) },
            status: "fail",
            message:
                "Version 0.2.3 is not bumped above npm version 0.2.3. Bump with: npm version patch --no-git-tag-version",
        },
        {
            name: "published-code change lowered below npm fails with the bump instruction",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.2", npm: { kind: "resolved", version: "0.2.3" }, classification: publishedWith([]) },
            status: "fail",
            message:
                "Version 0.2.2 is not bumped above npm version 0.2.3. Bump with: npm version patch --no-git-tag-version",
        },
        {
            name: "published-code refusal names the offending paths that void the exemption",
            input: {
                pkgName: "@browsercore/dev",
                localVersion: "0.2.3",
                npm: { kind: "resolved", version: "0.2.3" },
                classification: publishedWith(["package.json", "scripts/x.ts"]),
            },
            status: "fail",
            message:
                "Version 0.2.3 is not bumped above npm version 0.2.3. Bump with: npm version patch --no-git-tag-version"
                + " The docs/tests/CI-only exemption does not apply because of: package.json, scripts/x.ts",
        },
        {
            name: "published-code refusal lists at most ten offenders then summarizes",
            input: {
                pkgName: "@browsercore/dev",
                localVersion: "0.2.3",
                npm: { kind: "resolved", version: "0.2.3" },
                classification: publishedWith([
                    "a01.ts", "a02.ts", "a03.ts", "a04.ts", "a05.ts",
                    "a06.ts", "a07.ts", "a08.ts", "a09.ts", "a10.ts",
                    "a11.ts", "a12.ts",
                ]),
            },
            status: "fail",
            message:
                "Version 0.2.3 is not bumped above npm version 0.2.3. Bump with: npm version patch --no-git-tag-version"
                + " The docs/tests/CI-only exemption does not apply because of:"
                + " a01.ts, a02.ts, a03.ts, a04.ts, a05.ts, a06.ts, a07.ts, a08.ts, a09.ts, a10.ts (+2 more)",
        },
        {
            name: "docs-only change lowering the version fails",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.2", npm: { kind: "resolved", version: "0.2.3" }, classification: docsOnly },
            status: "fail",
            message: "@browsercore/dev: a docs/tests/CI-only change must not lower the version; npm is at 0.2.3",
        },
        {
            name: "docs-only change at the same version passes without a bump",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.3", npm: { kind: "resolved", version: "0.2.3" }, classification: docsOnly },
            status: "pass",
            message:
                "@browsercore/dev: docs/tests/CI-only change — no version bump required (PR-template rule);"
                + " npm stays at 0.2.3 and CI skips the publish",
        },
        {
            name: "docs-only change that still bumps warns about a no-op release",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.4", npm: { kind: "resolved", version: "0.2.3" }, classification: docsOnly },
            status: "warn",
            message:
                "Version is bumped to 0.2.4 although no published code changed;"
                + " merging will publish a release whose content is identical to 0.2.3",
        },
        {
            name: "non-semver local version warns even when the branch is docs-only",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.3-beta.1", npm: { kind: "resolved", version: "0.2.3" }, classification: docsOnly },
            status: "warn",
            message: "Cannot compare local 0.2.3-beta.1 with npm 0.2.3 (non-semver); verify manually",
        },
        {
            name: "non-semver npm version warns on a published-code change too",
            input: { pkgName: "@browsercore/dev", localVersion: "0.2.4", npm: { kind: "resolved", version: "next" }, classification: publishedWith(["src/x.ts"]) },
            status: "warn",
            message: "Cannot compare local 0.2.4 with npm next (non-semver); verify manually",
        },
    ];

    it.each(cases)("$name", ({ input, status, message }) => {
        const decision = evaluateVersion(input);
        expect(decision.status).toBe(status);
        expect(decision.message).toBe(message);
    });
});

describe("evaluateVersion — docs-only baseline is the merge-base", () => {
    const docsOnly: PathClassification = { kind: "docs-tests-ci-only" };
    const publishedWith = (offending: readonly string[]): PathClassification => ({
        kind: "published-code",
        offending,
    });

    it("passes a docs-only branch that kept the merge-base version while npm moved ahead", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.3",
            npm: { kind: "resolved", version: "0.2.4" },
            classification: docsOnly,
            mergeBaseVersion: "0.2.3",
        });
        expect(decision).toEqual({
            status: "pass",
            message:
                "@browsercore/dev: docs/tests/CI-only change — no version bump required (PR-template rule);"
                + " merge-base with origin/main stays at 0.2.3 and CI skips the publish",
        });
    });

    it("fails a docs-only branch that lowers the version below the merge-base", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.2",
            npm: { kind: "resolved", version: "0.2.4" },
            classification: docsOnly,
            mergeBaseVersion: "0.2.3",
        });
        expect(decision).toEqual({
            status: "fail",
            message:
                "@browsercore/dev: a docs/tests/CI-only change must not lower the version;"
                + " merge-base with origin/main is at 0.2.3",
        });
    });

    it("warns when a docs-only branch bumps above the merge-base", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.4",
            npm: { kind: "resolved", version: "0.2.4" },
            classification: docsOnly,
            mergeBaseVersion: "0.2.3",
        });
        expect(decision.status).toBe("warn");
        expect(decision.message).toContain("although no published code changed");
    });

    it("still requires a published-code change to bump above npm, not just above the merge-base", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.3",
            npm: { kind: "resolved", version: "0.2.3" },
            classification: publishedWith(["src/x.ts"]),
            mergeBaseVersion: "0.2.0",
        });
        expect(decision).toEqual({
            status: "fail",
            message:
                "Version 0.2.3 is not bumped above npm version 0.2.3. Bump with: npm version patch --no-git-tag-version"
                + " The docs/tests/CI-only exemption does not apply because of: src/x.ts",
        });
    });

    it("falls back to the npm comparison when the merge-base version is unavailable", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.2",
            npm: { kind: "resolved", version: "0.2.3" },
            classification: docsOnly,
            mergeBaseVersion: null,
        });
        expect(decision).toEqual({
            status: "fail",
            message: "@browsercore/dev: a docs/tests/CI-only change must not lower the version; npm is at 0.2.3",
        });
    });

    it("warns as before when the local version is non-semver against the merge-base", () => {
        const decision = evaluateVersion({
            pkgName: "@browsercore/dev",
            localVersion: "0.2.3-beta.1",
            npm: { kind: "resolved", version: "0.2.3" },
            classification: docsOnly,
            mergeBaseVersion: "0.2.3",
        });
        expect(decision.status).toBe("warn");
        expect(decision.message).toContain("non-semver");
    });
});

describe("checkoutBranchMessage — HEAD must match --branch", () => {
    it("passes when HEAD is the requested branch", () => {
        expect(checkoutBranchMessage("feat/my-branch", "feat/my-branch")).toBe(null);
    });

    it("names both branches when HEAD differs from --branch", () => {
        expect(checkoutBranchMessage("fix/other-branch", "feat/my-branch")).toBe(
            "checkout is on fix/other-branch, expected feat/my-branch",
        );
    });

    it("reports a detached HEAD as HEAD", () => {
        expect(checkoutBranchMessage("HEAD", "feat/my-branch")).toBe(
            "checkout is on HEAD, expected feat/my-branch",
        );
    });
});

describe("evaluateOpenPrVersions — stacked releases publish in ascending order", () => {
    const published: PathClassification = { kind: "published-code", offending: ["package.json"] };
    const docsOnly: PathClassification = { kind: "docs-tests-ci-only" };
    const pr = (number: number, version: string) => ({ number, version });

    it("fails when another open PR declares the same version", () => {
        expect(evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.8",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(11, "0.2.8")],
        })).toEqual({
            status: "fail",
            message:
                "@browsercore/crawlee@0.2.8 conflicts with open PR(s) #11 (0.2.8);"
                + " stacked releases must merge in ascending order, so this version cannot publish ahead of them",
        });
    });

    it("fails when another open PR still holds an unpublished lower version", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.8",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(9, "0.2.7")],
        });
        expect(decision.status).toBe("fail");
        expect(decision.message).toContain("#9 (0.2.7)");
    });

    it("lists every conflicting PR, sorted by number", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.8",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(14, "0.2.6"), pr(9, "0.2.7"), pr(3, "0.2.8")],
        });
        expect(decision.status).toBe("fail");
        expect(decision.message).toContain("#3 (0.2.8), #9 (0.2.7)");
    });

    it("passes when every other open PR declares a strictly higher version", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.7",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(12, "0.2.8")],
        });
        expect(decision).toEqual({
            status: "pass",
            message: "@browsercore/crawlee: no open PR of this repository holds the same or a lower version",
        });
    });

    it("ignores an open PR that does not claim a release (still at the merge-base)", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.7",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(21, "0.2.6")],
        });
        expect(decision.status).toBe("pass");
    });

    it("ignores non-semver versions instead of failing", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.7",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [pr(31, "next")],
        });
        expect(decision.status).toBe("pass");
    });

    it("skips the comparison for a docs/tests/CI-only change", () => {
        expect(evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.6",
            baseVersion: "0.2.6",
            classification: docsOnly,
            openPullRequests: [pr(41, "0.2.6")],
        })).toEqual({
            status: "pass",
            message: "@browsercore/crawlee: docs/tests/CI-only change claims no release version",
        });
    });

    it("fails closed when an open PR's version cannot be read", () => {
        expect(evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.8",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [],
            unreadablePullRequests: [9],
        })).toEqual({
            status: "fail",
            message:
                "@browsercore/crawlee: could not read the package.json version of open PR(s) #9;"
                + " refusing to validate the stacked-release order"
                + " (an unread lower PR could publish first and wedge this branch)",
        });
    });

    it("names every unreadable PR, sorted by number", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.8",
            baseVersion: "0.2.6",
            classification: published,
            openPullRequests: [{ number: 3, version: "0.2.7" }],
            unreadablePullRequests: [14, 9],
        });
        expect(decision.status).toBe("fail");
        expect(decision.message).toContain("#9, #14");
    });

    it("does not fail a docs-only branch for an unreadable PR", () => {
        const decision = evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.6",
            baseVersion: "0.2.6",
            classification: docsOnly,
            openPullRequests: [],
            unreadablePullRequests: [9],
        });
        expect(decision).toEqual({
            status: "pass",
            message: "@browsercore/crawlee: docs/tests/CI-only change claims no release version",
        });
    });

    it("warns and skips when the merge-base version is unavailable", () => {
        expect(evaluateOpenPrVersions({
            pkgName: "@browsercore/crawlee",
            localVersion: "0.2.7",
            baseVersion: null,
            classification: published,
            openPullRequests: [pr(51, "0.2.7")],
        })).toEqual({
            status: "warn",
            message: "@browsercore/crawlee: could not read the merge-base version; skipped the stacked-release check",
        });
    });
});

describe("packageJsonLookup — where an open PR's package.json lives", () => {
    const fork: PullRequestSource = {
        isCrossRepository: true,
        headOwner: "iyazici00",
        headRepo: "browsersmith",
        headRefName: "docs/fix-abort-error-table",
        headRefOid: "aa5406dc093ee7e07b3ff4e39f7f1f9e0b18d03f",
    };

    it("reads a fork PR in the fork, at the head commit (the branch does not exist in the base repository)", () => {
        expect(packageJsonLookup("jverneuer/browsersmith", fork)).toEqual({
            slug: "iyazici00/browsersmith",
            ref: "aa5406dc093ee7e07b3ff4e39f7f1f9e0b18d03f",
        });
    });

    it("falls back to the branch name for a fork PR without a head sha", () => {
        expect(packageJsonLookup("jverneuer/browsersmith", { ...fork, headRefOid: null })).toEqual({
            slug: "iyazici00/browsersmith",
            ref: "docs/fix-abort-error-table",
        });
    });

    it("cannot read a fork PR whose repository GitHub does not name", () => {
        expect(packageJsonLookup("jverneuer/browsersmith", { ...fork, headOwner: null })).toBeNull();
        expect(packageJsonLookup("jverneuer/browsersmith", { ...fork, headRepo: null })).toBeNull();
    });

    it("reads a branch of the base repository there, under the branch name", () => {
        expect(packageJsonLookup("jverneuer/browsercore-tls", { ...fork, isCrossRepository: false, headRefName: "fix/tls12-cbc" })).toEqual({
            slug: "jverneuer/browsercore-tls",
            ref: "fix/tls12-cbc",
        });
    });
});

describe("parsePullRequestChangedFiles — the file list `gh pr view --json files` prints", () => {
    it("keeps the path and change type of every entry and drops the rest", () => {
        const stdout = JSON.stringify({
            files: [
                { path: "docs/wiki/articles/error-handling.md", additions: 1, deletions: 1, changeType: "MODIFIED" },
                { path: "src/old.ts", additions: 0, deletions: 12, changeType: "DELETED" },
            ],
        });
        expect(parsePullRequestChangedFiles(stdout)).toEqual([
            { path: "docs/wiki/articles/error-handling.md", changeType: "MODIFIED" },
            { path: "src/old.ts", changeType: "DELETED" },
        ]);
    });

    it("is null for anything that is not a list of path/changeType entries", () => {
        expect(parsePullRequestChangedFiles("not json")).toBeNull();
        expect(parsePullRequestChangedFiles("{}")).toBeNull();
        expect(parsePullRequestChangedFiles(JSON.stringify({ files: "docs/a.md" }))).toBeNull();
        expect(parsePullRequestChangedFiles(JSON.stringify({ files: [{ path: "docs/a.md" }] }))).toBeNull();
        expect(parsePullRequestChangedFiles(JSON.stringify({ files: [{ path: 7, changeType: "ADDED" }] }))).toBeNull();
        expect(parsePullRequestChangedFiles(JSON.stringify({ files: [{ path: "docs/a.md", changeType: 1 }] }))).toBeNull();
        expect(parsePullRequestChangedFiles(JSON.stringify({ files: ["docs/a.md"] }))).toBeNull();
    });
});

describe("unreadablePullRequestBlocksRelease — only a PR that can publish can block", () => {
    const modified = (path: string): PullRequestChangedFile => ({ path, changeType: "MODIFIED" });
    const added = (path: string): PullRequestChangedFile => ({ path, changeType: "ADDED" });
    const deleted = (path: string): PullRequestChangedFile => ({ path, changeType: "DELETED" });

    it("does not block for a docs/tests/CI-only pull request", () => {
        expect(unreadablePullRequestBlocksRelease([modified("docs/wiki/articles/error-handling.md")])).toBe(false);
        expect(unreadablePullRequestBlocksRelease([modified("README.md"), added("tests/validate-pr-paths.test.ts"), added(".github/workflows/build.yml")])).toBe(false);
        expect(unreadablePullRequestBlocksRelease([deleted("docs/old.png"), deleted(".DS_Store")])).toBe(false);
    });

    it("blocks for any change to published code, including a deletion", () => {
        expect(unreadablePullRequestBlocksRelease([modified("src/index.ts")])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([modified("package.json")])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([deleted("src/index.ts")])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([added("src/new-module.ts")])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([modified("docs/a.md"), modified("src/index.ts")])).toBe(true);
    });

    it("blocks for a rename, whatever its reported path: GitHub names only the new path", () => {
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/x.md", changeType: "RENAMED" }])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/a.md", changeType: "RENAMED" }, { path: "docs/b.md", changeType: "RENAMED" }])).toBe(true);
    });

    it("blocks for a copy, a type change, an empty list and a change type it does not know", () => {
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/copy.md", changeType: "COPIED" }])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/script", changeType: "CHANGED" }])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/a.md", changeType: "UNCHANGED" }])).toBe(true);
        expect(unreadablePullRequestBlocksRelease([{ path: "docs/a.md", changeType: "" }])).toBe(true);
    });

    it("one blocking entry is enough among exempt ones", () => {
        expect(unreadablePullRequestBlocksRelease([modified("README.md"), { path: "tests/a.test.ts", changeType: "RENAMED" }])).toBe(true);
    });
});
