import { defineConfig } from "oxlint";
import type { OxlintConfig } from "oxlint";

// Standalone house config. We intentionally do NOT import from ./src/oxlint.js
// here: that file is emitted by `npm run build`, which runs AFTER lint in the
// CI gate (typecheck → lint → test → build), so the import would fail at lint
// time. The rules below match src/oxlint.ts (the @browsercore/dev/oxlint base
// that consumers extend); keep them in sync.
const config: OxlintConfig = {
    plugins: ["typescript", "unicorn", "import", "promise", "node"],
    env: {
        node: true,
    },
    categories: {
        correctness: "error",
        suspicious: "error",
        pedantic: "error",
        perf: "warn",
        style: "off",
    },
    rules: {
        "no-console": "warn",
        "no-debugger": "error",
        eqeqeq: "error",
        "no-var": "error",
        "prefer-const": "error",
        "object-shorthand": "error",
        curly: "error",
        "no-duplicate-imports": "error",
        "no-useless-constructor": "error",
        "no-unreachable": "error",
        "no-constant-condition": "error",
        "no-self-compare": "error",
        "no-template-curly-in-string": "error",
        "no-unneeded-ternary": "error",
        "typescript/no-explicit-any": "error",
        "typescript/no-non-null-assertion": "error",
        "typescript/no-namespace": "error",
        "typescript/consistent-type-imports": "error",
        "typescript/ban-ts-comment": "error",
        "unicorn/prefer-node-protocol": "error",
        "unicorn/prefer-array-find": "error",
        "unicorn/prefer-array-flat": "error",
        "unicorn/prefer-structured-clone": "error",
        "unicorn/no-array-reduce": "off",
        "unicorn/no-process-exit": "error",
        "unicorn/no-array-sort": "off",
        "unicorn/prefer-event-target": "off",
        "no-inline-comments": "off",
        "max-lines": "off",
        "max-lines-per-function": "off",
        "import/no-cycle": "error",
        "import/no-duplicates": "error",
        "import/no-self-import": "error",
        "promise/no-return-wrap": "error",
        "promise/no-nesting": "warn",
        "typescript/no-unsafe-type-assertion": "off",
        "typescript/no-unnecessary-type-assertion": "off",
        "max-classes-per-file": "off",
        "prefer-readonly-parameter-types": "off",
    },
    ignorePatterns: ["dist", "coverage", "node_modules", "*.config.js"],
    overrides: [
        // scripts/ are command-line tools: writing their report to stdout IS
        // their interface, so the no-console warning cannot apply there. src/
        // — the published library — stays guarded by the base rule.
        {
            files: ["scripts/**/*.ts"],
            rules: {
                "no-console": "off",
            },
        },
        // Legacy operational scripts (memory system, workspace, orchestrator)
        // predate the house rules; they are kept byte-for-byte where possible
        // instead of being rewritten wholesale, so the rules they fail get
        // scoped off for EXACTLY this list. The gate scripts this branch owns
        // (validate-pr.ts, validate-pr-paths.ts) are deliberately NOT in the
        // list and must pass the full rulebook — a new script must too, which
        // is why the allowance is an explicit allowlist, not a directory glob.
        {
            files: [
                "scripts/generate-changelog.ts",
                "scripts/memory-contextpack.ts",
                "scripts/memory-db.ts",
                "scripts/memory-query.ts",
                "scripts/memory-session.ts",
                "scripts/orchestrator.ts",
                "scripts/resolve-graph.ts",
                "scripts/seed-memory.ts",
                "scripts/update-ci-fact.ts",
                "scripts/update-connection-fidelity.ts",
                "scripts/update-memory-work.ts",
                "scripts/update-pause-handoff.ts",
                "scripts/update-platform-fact.ts",
                "scripts/update-platform-root-fact.ts",
                "scripts/update-session-facts.ts",
                "scripts/update-transport-fact.ts",
                "scripts/workspace.ts",
            ],
            rules: {
                "typescript/no-non-null-assertion": "off",
                "typescript/strict-boolean-expressions": "off",
                "typescript/no-floating-promises": "off",
                "typescript/switch-exhaustiveness-check": "off",
                "typescript/restrict-template-expressions": "off",
                "typescript/no-unsafe-assignment": "off",
                "typescript/no-deprecated": "off",
                "unicorn/prefer-top-level-await": "off",
                "unicorn/prefer-import-meta-properties": "off",
                "unicorn/prefer-number-coercion": "off",
                "unicorn/prefer-string-replace-all": "off",
                "unicorn/no-process-exit": "off",
                "unicorn/no-negated-condition": "off",
                "eslint/no-await-in-loop": "off",
                "eslint/no-underscore-dangle": "off",
                "eslint/require-unicode-regexp": "off",
                "eslint/no-shadow": "off",
                "eslint/radix": "off",
                "eslint/no-negated-condition": "off",
                "eslint/curly": "off",
            },
        },
    ],
};

export default defineConfig(config);
