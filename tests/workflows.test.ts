import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The badge pipeline is the release gate for the Pages deploy: the generator
 * must run after the build (its bin imports dist/), and an inline fallback may
 * only run when the generator produced nothing, so older consumers still get a
 * badge while the dev >= 0.2.6 bump propagates. These assertions pin that
 * ordering and the fallback's neutral "Unknown" handling.
 */

const GENERATE_RUN = "npx coverage-md || true";
const GENERATE_STEP = "- name: Generate COVERAGE.md + badge";
const FALLBACK_STEP = "- name: Write coverage badge when coverage-md did not";

function readWorkflow(name: string): string {
    return readFileSync(fileURLToPath(new URL(`../.github/workflows/${name}`, import.meta.url)), "utf8");
}

function blockBetween(yaml: string, startMarker: string, endMarker: string): string {
    const start = yaml.indexOf(startMarker);
    if (start < 0) { return ""; }
    const end = yaml.indexOf(endMarker, start + startMarker.length);
    return end < 0 ? yaml.slice(start) : yaml.slice(start, end);
}

describe.each(["build.yml", "reusable-ci.yml"])("%s — coverage badge pipeline", (name) => {
    const yaml = readWorkflow(name);

    it("builds before generating and falls back only after the generator", () => {
        const build = yaml.indexOf("- run: npm run build");
        const generate = yaml.indexOf(GENERATE_RUN);
        const fallback = yaml.indexOf(FALLBACK_STEP);
        expect(build, "npm run build step").toBeGreaterThanOrEqual(0);
        expect(generate, "coverage-md step").toBeGreaterThanOrEqual(0);
        expect(fallback, "badge fallback step").toBeGreaterThanOrEqual(0);
        expect(build).toBeLessThan(generate);
        expect(generate).toBeLessThan(fallback);
    });

    it("keeps the generator step free of an inline badge rewrite", () => {
        const generateBlock = blockBetween(yaml, GENERATE_STEP, FALLBACK_STEP);
        expect(generateBlock).not.toContain("node -e");
    });

    it("runs the fallback only when the generator wrote no badge", () => {
        const fallbackBlock = blockBetween(yaml, FALLBACK_STEP, "- name: Record version");
        expect(fallbackBlock).toContain("[ -f .github/coverage-badge.json ]");
    });

    it("grades an unknown percentage n/a/lightgrey in the fallback", () => {
        const fallbackBlock = blockBetween(yaml, FALLBACK_STEP, "- name: Record version");
        expect(fallbackBlock).toContain("pct === 'Unknown'");
        expect(fallbackBlock).toContain("'lightgrey'");
        expect(fallbackBlock).toContain("'n/a'");
    });
});

describe("reusable-ci.yml — Pages deploy", () => {
    const yaml = readWorkflow("reusable-ci.yml");

    it("skips the badge move when the artifact carries no badge", () => {
        const deploy = yaml.slice(yaml.indexOf("_site/"));
        expect(deploy).toContain("[ -f _site/.github/coverage-badge.json ]");
    });
});
