import { describe, it, expect } from "vitest";
import {
    renderMetric,
    badgeColor,
    renderCoverageMarkdown,
    renderBadge,
    CoverageSummarySchema,
    METRICS,
    type CoverageSummary,
    type MetricTotals,
} from "../src/coverage-md.js";

const makeSummary = (overrides: Partial<Record<keyof CoverageSummary["total"], MetricTotals>> = {}): CoverageSummary => ({
    total: {
        statements: { total: 100, covered: 90, pct: 90 },
        branches: { total: 50, covered: 40, pct: 80 },
        functions: { total: 20, covered: 18, pct: 90 },
        lines: { total: 200, covered: 180, pct: 90 },
        ...overrides,
    },
});

/**
 * A vitest-4 / istanbul summary as emitted: zero-total metrics carry the string
 * `"Unknown"` (quoted by the bug report), entries carry the extra `skipped`
 * field, and one file has a mix of unknown and measured metrics.
 */
const ISTANBUL_UNKNOWN_SUMMARY = `{
  "total": {
    "statements": { "total": 0, "covered": 0, "skipped": 0, "pct": "Unknown" },
    "branches": { "total": 50, "covered": 40, "skipped": 0, "pct": 80 },
    "branchesTrue": { "total": 0, "covered": 0, "skipped": 0, "pct": "Unknown" },
    "functions": { "total": 0, "covered": 0, "skipped": 0, "pct": "Unknown" },
    "lines": { "total": 0, "covered": 0, "skipped": 0, "pct": "Unknown" }
  },
  "/repo/src/a.ts": {
    "statements": { "total": 10, "covered": 9, "skipped": 0, "pct": 90 },
    "branches": { "total": 0, "covered": 0, "skipped": 0, "pct": "Unknown" },
    "functions": { "total": 2, "covered": 2, "skipped": 0, "pct": 100 },
    "lines": { "total": 10, "covered": 9, "skipped": 0, "pct": 90 }
  }
}`;

describe("renderMetric", () => {
    it("formats pct, covered, and total", () => {
        expect(renderMetric({ pct: 95, covered: 19, total: 20 })).toBe("95% (19/20)");
    });

    it("renders 0% correctly", () => {
        expect(renderMetric({ pct: 0, covered: 0, total: 10 })).toBe("0% (0/10)");
    });

    it("renders 100% correctly", () => {
        expect(renderMetric({ pct: 100, covered: 5, total: 5 })).toBe("100% (5/5)");
    });

    it("renders a zero-total metric as n/a", () => {
        expect(renderMetric({ pct: "Unknown", covered: 0, total: 0 })).toBe("n/a (0/0)");
    });
});

describe("badgeColor", () => {
    it("returns brightgreen for pct >= 90", () => {
        expect(badgeColor(90)).toBe("brightgreen");
        expect(badgeColor(100)).toBe("brightgreen");
    });

    it("returns green for 75 <= pct < 90", () => {
        expect(badgeColor(75)).toBe("green");
        expect(badgeColor(89)).toBe("green");
    });

    it("returns yellow for 50 <= pct < 75", () => {
        expect(badgeColor(50)).toBe("yellow");
        expect(badgeColor(74)).toBe("yellow");
    });

    it("returns red for pct < 50", () => {
        expect(badgeColor(49)).toBe("red");
        expect(badgeColor(0)).toBe("red");
    });

    it("returns a neutral color when pct is unknown", () => {
        expect(badgeColor("Unknown")).toBe("lightgrey");
    });
});

describe("istanbul \"Unknown\" pct", () => {
    it("parses a summary containing zero-total metrics", () => {
        const raw: unknown = JSON.parse(ISTANBUL_UNKNOWN_SUMMARY);
        const parsed = CoverageSummarySchema.parse(raw);
        expect(parsed.total.statements.pct).toBe("Unknown");
        expect(parsed.total.branches.pct).toBe(80);
    });

    it("rejects a pct string other than the istanbul Unknown literal", () => {
        const raw = {
            total: {
                statements: { total: 0, covered: 0, skipped: 0, pct: "n/a" },
                branches: { total: 1, covered: 1, skipped: 0, pct: 100 },
                functions: { total: 1, covered: 1, skipped: 0, pct: 100 },
                lines: { total: 1, covered: 1, skipped: 0, pct: 100 },
            },
        };
        expect(() => CoverageSummarySchema.parse(raw)).toThrow();
    });

    it("renders unknown and measured metrics in the same tables", () => {
        const parsed = CoverageSummarySchema.parse(JSON.parse(ISTANBUL_UNKNOWN_SUMMARY));
        const fileEntries = Object.entries(parsed)
            .filter(([key]) => key !== "total")
            .map(([file, m]) => ({ file, m }));
        const md = renderCoverageMarkdown(parsed, fileEntries);

        expect(md).toContain("| Statements | n/a (0/0) |");
        expect(md).toContain("| Branches | 80% (40/50) |");

        const aRow = md.split("\n").find((line) => line.includes("`/repo/src/a.ts`"));
        expect(aRow).toBe("| `/repo/src/a.ts` | 90% (9/10) | n/a (0/0) | 100% (2/2) | 90% (9/10) |");
    });
});

describe("METRICS", () => {
    it("lists all four coverage metrics", () => {
        expect(METRICS).toHaveLength(4);
        expect(METRICS.map((m) => m.key)).toEqual(["statements", "branches", "functions", "lines"]);
    });

    it("assigns human-readable labels", () => {
        expect(METRICS.map((m) => m.label)).toEqual(["Statements", "Branches", "Functions", "Lines"]);
    });
});

describe("renderCoverageMarkdown", () => {
    it("emits a markdown heading", () => {
        const md = renderCoverageMarkdown(makeSummary(), []);
        expect(md.startsWith("# Coverage report")).toBe(true);
    });

    it("includes a Total section with a table", () => {
        const md = renderCoverageMarkdown(makeSummary(), []);
        expect(md).toContain("## Total");
        expect(md).toContain("| Metric | Coverage |");
        expect(md).toContain("| Statements | 90% (90/100) |");
        expect(md).toContain("| Branches | 80% (40/50) |");
        expect(md).toContain("| Functions | 90% (18/20) |");
        expect(md).toContain("| Lines | 90% (180/200) |");
    });

    it("includes a Per-file section with a table", () => {
        const md = renderCoverageMarkdown(makeSummary(), [
            { file: "src/foo.ts", m: makeSummary().total },
        ]);
        expect(md).toContain("## Per-file");
        expect(md).toContain("| File | Statements | Branches | Functions | Lines |");
        expect(md).toContain("| `src/foo.ts` |");
    });

    it("renders multiple files", () => {
        const md = renderCoverageMarkdown(makeSummary(), [
            { file: "src/a.ts", m: makeSummary().total },
            { file: "src/b.ts", m: makeSummary().total },
        ]);
        expect(md).toContain("`src/a.ts`");
        expect(md).toContain("`src/b.ts`");
    });

    it("renders no per-file rows when given empty entries", () => {
        const md = renderCoverageMarkdown(makeSummary(), []);
        expect(md).not.toContain("| `src/");
    });

    it("renders a file with partial (non-round) percentages", () => {
        const md = renderCoverageMarkdown(makeSummary(), [
            {
                file: "src/coverage-md.ts",
                m: {
                    statements: { total: 21, covered: 19, pct: 90.4 },
                    branches: { total: 6, covered: 5, pct: 83.3 },
                    functions: { total: 9, covered: 9, pct: 100 },
                    lines: { total: 14, covered: 13, pct: 92.8 },
                },
            },
        ]);
        expect(md).toContain("90.4% (19/21)");
        expect(md).toContain("83.3% (5/6)");
        expect(md).toContain("100% (9/9)");
        expect(md).toContain("92.8% (13/14)");
    });

    it("always emits a trailing newline after the per-file table", () => {
        const md = renderCoverageMarkdown(makeSummary(), [
            { file: "src/a.ts", m: makeSummary().total },
        ]);
        expect(md.endsWith("\n")).toBe(true);
    });

    it("puts the Total section before the Per-file section", () => {
        const md = renderCoverageMarkdown(makeSummary(), [
            { file: "src/a.ts", m: makeSummary().total },
        ]);
        expect(md.indexOf("## Total")).toBeLessThan(md.indexOf("## Per-file"));
    });

    it("renders a numeric-only summary byte-for-byte unchanged", () => {
        const expected = [
            "# Coverage report",
            "",
            "Generated from `coverage-summary.json` by `coverage-md` (@browsercore/dev).",
            "",
            "## Total",
            "",
            "| Metric | Coverage |",
            "| --- | --- |",
            "| Statements | 90% (90/100) |",
            "| Branches | 80% (40/50) |",
            "| Functions | 90% (18/20) |",
            "| Lines | 90% (180/200) |",
            "",
            "## Per-file",
            "",
            "| File | Statements | Branches | Functions | Lines |",
            "| --- | --- | --- | --- | --- |",
            "",
        ].join("\n");
        expect(renderCoverageMarkdown(makeSummary(), [])).toBe(expected);
    });
});

describe("renderBadge", () => {
    it("returns a shields.io endpoint payload", () => {
        const badge = renderBadge(92);
        expect(badge).toEqual({
            schemaVersion: 1,
            label: "coverage",
            message: "92%",
            color: "brightgreen",
            namedLogo: "vitest",
        });
    });

    it("uses green for 80%", () => {
        expect(renderBadge(80).color).toBe("green");
    });

    it("uses yellow for 60%", () => {
        expect(renderBadge(60).color).toBe("yellow");
    });

    it("uses red for 30%", () => {
        expect(renderBadge(30).color).toBe("red");
    });

    it("grades an unknown percentage as n/a, not as a failure", () => {
        expect(renderBadge("Unknown")).toEqual({
            schemaVersion: 1,
            label: "coverage",
            message: "n/a",
            color: "lightgrey",
            namedLogo: "vitest",
        });
    });
});
