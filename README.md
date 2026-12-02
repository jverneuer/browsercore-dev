# @browsercore/dev

[![npm version](https://img.shields.io/npm/v/@browsercore/dev)](https://www.npmjs.com/package/@browsercore/dev)
[![CI](https://img.shields.io/github/actions/workflow/status/jverneuer/browsercore-dev/build.yml?label=ci)](https://github.com/jverneuer/browsercore-dev/actions/workflows/build.yml)

Shared build, lint, test, and coverage tooling for every `@browsercore/*` package. One published package is the single source of truth; consumers extend it live via npm.

## Install

```sh
npm install -D @browsercore/dev
```

## Usage

### tsconfig

```json
{
  "extends": "@browsercore/dev/tsconfig.base.json",
  "compilerOptions": { "rootDir": "src", "outDir": "dist" },
  "include": ["src/**/*.ts"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

For builds that emit declarations, extend `@browsercore/dev/tsconfig.build.base.json` instead (layers `declaration`, `declarationMap`, `sourceMap` on top of the base).

To genuinely typecheck tests (vitest only transpiles them), add a `tsconfig.test.json` extending `@browsercore/dev/tsconfig.test.base.json` and wire it as the second half of `npm run typecheck`:

```json
{
  "extends": "@browsercore/dev/tsconfig.test.base.json",
  "compilerOptions": { "rootDir": "." },
  "include": ["src/**/*.ts", "tests/**/*.ts"]
}
```

```json
"typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit"
```

The test base declares compilerOptions only (`noEmit`, declaration flags off). `rootDir` and `include` are declared by the consumer: relative paths in a tsconfig resolve against the file that declares them, so the base's own paths would resolve inside the installed `@browsercore/dev` package and could never match consumer files. Declare `exclude` locally only if you broaden `include` beyond the `src`/`tests` globs.

### vitest

```ts
import { definePackageConfig } from "@browsercore/dev/vitest";

export default definePackageConfig({ name: "<pkg>" });
```

`definePackageConfig` wires in the shared reporters (`text`, `html`, `json-summary`), v8 coverage over `src/**/*.ts`, and 30s test/hook timeouts. The `html` + `json-summary` artifacts are what the coverage report reads. Pass `{ include, coverage }` to override test globs or append coverage excludes.

### oxlint

oxlint's JSON `extends` only resolves relative file paths (not `node_modules`), so the base is consumed via a TS import:

```ts
import { defineConfig } from "oxlint";
import base from "@browsercore/dev/oxlint";

export default defineConfig({ extends: [base] });
```

Type-aware linting (`--type-aware`) requires `oxlint-tsgolint` in the consumer's devDependencies.

### coverage-md

After running vitest with coverage, generate a `COVERAGE.md` report + shields.io badge:

```sh
npx vitest run --coverage
npx coverage-md
```

The bin reads `coverage/coverage-summary.json` (written by the `json-summary` reporter), writes `COVERAGE.md` to the package root, and writes `.github/coverage-badge.json` for the badge.

A metric with no trackable items — istanbul reports its `pct` as `"Unknown"` — renders as `n/a` in the tables and grades the badge neutral (`lightgrey`) instead of as a failure.

## Scripts

| Command | Runs |
| --- | --- |
| `npm run typecheck` | `tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit` |
| `npm run lint` | `oxlint --type-aware src/ scripts/` |
| `npm test` | `vitest run` |
| `npm run build` | `tsc -p tsconfig.build.json` |

### pin-drift

Read-only registry check for the polyrepo: for every family package in `workspace/graph.json`, read the PUBLISHED manifest, resolve each `@browsercore/*` range against npm, and print every dependency that does not resolve to `latest`.

```sh
npx tsx scripts/pin-drift.ts                # runtime + devDependencies
npx tsx scripts/pin-drift.ts --runtime-only # ignore devDependencies
npx tsx scripts/pin-drift.ts --json         # machine-readable rows
```

Exit codes: `0` = no unallowlisted drift, `1` = a row is not covered by `scripts/pin-drift.allowlist.json` (or an entry is stale), `2` = the registry could not be read (never a silent pass). The allowlist holds the accepted exceptions; an entry whose `declared` range no longer matches the published manifest is reported as stale and fails the check.

## Coverage report

To produce a coverage report:

```sh
npx vitest run --coverage
npx coverage-md    # writes COVERAGE.md + .github/coverage-badge.json
```

Provider is `@vitest/coverage-v8`. The report is generated from `coverage/coverage-summary.json`.

## Contributing

Contributions are welcome: bug reports, reproductions, docs and code alike. Start with [CONTRIBUTING.md](CONTRIBUTING.md); the full guide lives in the [browsersmith repo](https://github.com/jverneuer/browsersmith/blob/main/CONTRIBUTING.md). If you are new, start with the [`good first issue`](https://github.com/jverneuer/browsercore-dev/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) label. Security issues: [SECURITY.md](SECURITY.md), never a public issue.

## License

MIT
