#!/usr/bin/env npx tsx
/**
 * update-pause-handoff.ts — records the 2026-11-28 pause of the
 * connection-fidelity programme in the memory DB and points the session
 * brief at the pickup protocol (memory/handoffs/2026-11-28-connection-fidelity-pause.md).
 *
 * It upserts the cascade-break lesson (contracts 0.2.8 breaking-as-patch vs
 * tls 0.4.18), the stacked-branch squash-merge runbook (protocol §6), and
 * rewrites the programme task's description with the paused summary plus the
 * protocol's §0/§1 next actions. Idempotent: same
 * existence-check-then-upsert approach as update-connection-fidelity.ts
 * (libSQL rejects `INSERT OR IGNORE`).
 */

import { getMemoryDb, ensureSchema, upsertFact, createTask, type Scope } from "./memory-db.js";

const facts: Array<{
    id: string;
    scope: Scope;
    statement: string;
    base_confidence: number;
    stability?: "stable" | "evolving" | "experimental";
    coupling: string;
    detail: string;
    agents_must_know: string;
}> = [
    {
        id: "operational/cascade-break-contracts-0.2.8-2026-11-28",
        scope: "operational",
        statement:
            "contracts 0.2.8 renamed Certificate.signatureScheme → signatureAlgorithm (+selfSigned) and was published as a PATCH although breaking (its own source comment says so). browsersmith main 0.0.24 merged afterwards failed typecheck in publish run 46172200852 (src/wiring.ts:98 TS2322) because npm resolved contracts 0.2.8 with tls 0.4.18. tls and devtools main unverified. Repair: publish tls 0.4.19, rerun the publish, re-check mains. RULE: before merging a type change in a lower-layer package, typecheck every downstream main that resolves it by caret (no lockfiles, CI uses npm install), or keep it backward compatible; a breaking change is a minor bump needing maintainer approval.",
        base_confidence: 1.0,
        coupling: "@browsercore/contracts, @browsercore/tls, @browsercore/devtools, browsersmith, CI",
        detail:
            "contracts 0.2.8 (PR #19, 5682f85) shipped 2026-11-28; its Certificate field rename is breaking (comment \"(0.2.8, breaking)\" at src/tls-engine.ts:276) but bumped only the patch digit. browsersmith PR #80 (0.0.24, f3d8c6e) merged ~20 minutes later; its CI runs npm install without a lockfile, so main resolved contracts ^0.2.7 → 0.2.8 together with tls ^0.4.17 → 0.4.18 (still expecting the old type) and publish run 46172200852 failed at src/wiring.ts(98,9) TS2322. State at pause: browsersmith main merged but NOT published (npm latest 0.0.23 — users unaffected at runtime); tls main (073c13e, 0.4.18) and devtools main (4407caf) unverified, no CI run since 2026-11-17; http2/http3/proxy/platform-workers resolve contracts 0.2.8 by caret but do not use Certificate; fetch/testing/quic pin exact versions. Repair in this order: (1) ship tls 0.4.19 from its approved commit 3c4c749 — branch tip ab7fcd2 adds the UNREVIEWED name-constraints commit, so open the PR from a worktree at 3c4c749 (pushed as e.g. fix/certificate-conformance-0.4.19) or review ab7fcd2 first and ship both; if 0.4.19 ships from 3c4c749, name constraints need a bump commit to 0.4.20. (2) gh run rerun 46172200852 --repo jverneuer/browsersmith --failed, then npm view browsersmith@0.0.24 version. (3) trigger/inspect CI on tls main and devtools main; fix what is red. (4) decision D2: compat alias in contracts or accept the break.",
        agents_must_know:
            "- Full pickup protocol: memory/handoffs/2026-11-28-connection-fidelity-pause.md (§1 P0 repair, §8 decisions D1–D9).\n- A breaking change is a MINOR bump needing explicit maintainer approval — never a patch; never flag it only after the merge.",
    },
    {
        id: "patterns/stacked-branches-squash-merge-runbook",
        scope: "patterns",
        statement:
            "Pause protocol §6 (merge runbook): memory/handoffs/2026-11-28-connection-fidelity-pause.md — handoff 2026-11-28; proven on http2 #68 and dry-run on the fetch stack. For a downstream branch D after its upstream PR was squash-merged (S = the squash commit on main). Squash stays: generate-changelog.ts builds release notes from main's commit subjects; no force-push anywhere (gatekeeper rule).",
        base_confidence: 0.95,
        coupling: "process, all repos, dev repo",
        detail:
            "The runbook of protocol §6, copied verbatim. 1. git fetch origin; HEAD is the reviewed tip; tree clean. " +
            "2. git diff origin/main HEAD > before.patch. " +
            "3. git merge origin/main. Conflicts appear wherever D's own additions sit in a region the upstream also edited — NOT only on the package.json version line. " +
            "4. For each conflicted file: git checkout --ours -- <file> && git add <file>. A conflicted file that is not on the expected list means main carries something D lacks → git merge --abort. " +
            "5. Proof: git diff --cached --stat <reviewed-tip> prints nothing (merged tree is byte-identical to the reviewed tree). " +
            "6. git commit -m \"chore: merge main (PR #N) into <branch>\"; then git diff --stat <reviewed-tip> HEAD is empty, git merge-base --is-ancestor origin/main HEAD exits 0, and the after-delta equals the before-delta ignoring index lines. " +
            "7. Four gates → npx tsx scripts/validate-pr.ts --repo <worktree> --branch <branch> → git push. " +
            "8. Gatekeeper: gh pr edit <n> --base main (never delete a branch that is still a PR's base) → CI green → gh pr merge <n> --squash --match-head-commit <SHA> --subject \"<title> (#n)\" → wait for the publish run → npm view <pkg>@<v> → delete remote branch. " +
            "Expected conflict lists from the dry run (evidence branch-hygiene/*-delta-*.patch): http2 #68 — done, exactly README.md, package.json, src/connection.ts, tests/barrel.test.ts; fetch stage 1 — README.md, package.json, src/dispatch.ts, tests/helpers/test-conns.ts; fetch stage 2 — package.json, src/client.ts; browsersmith trust — done (also tests/client-defaults.test.ts, tests/wiring-lazy.test.ts: \"feature block vs unchanged base text\" conflicts in tests, same keep-ours rule, feature hunks verified byte-identical). " +
            "Gate conditions before any merge: state OPEN, base main, mergeStateStatus CLEAN, every check SUCCESS or SKIPPED, head SHA equals the reviewed SHA (copy it from git rev-parse, never by hand).",
        agents_must_know:
            "- Copy SHAs with git rev-parse, never by hand (a hand-typed SHA cost the #65 merge).\n- A conflicted file outside the expected list means main carries something the branch lacks → git merge --abort, do not improvise.\n- Never delete a branch that is still another PR's base; re-target that PR with gh pr edit --base main first.",
    },
];

const task = {
    id: "connection-fidelity-programme-2026-11-28",
    // The schema's CHECK constraint (scripts/memory-schema.sql) allows only
    // pending/in_progress/done/failed/cancelled — there is no 'paused' status
    // — and the session brief lists in_progress tasks only. A task paused for
    // pickup therefore KEEPS status 'in_progress' and carries the pause in the
    // description, so the brief keeps pointing at the protocol.
    description:
        "PAUSED 2026-11-28 by the maintainer (credits). Resume from memory/handoffs/2026-11-28-connection-fidelity-pause.md. " +
        "P0 at pickup: browsersmith main publish failed (run 46172200852) because contracts 0.2.8 (breaking Certificate type change shipped as a patch) met tls 0.4.18 — ship tls 0.4.19 from 3c4c749 first; testing #65 and http2 #68 are ready to merge; decisions D1–D9 in the protocol. " +
        "NEXT ACTIONS (protocol §0 — first ten minutes at pickup): (1) read the protocol, then ls -R ~/.zcode/handoff/2026-11-28/; " +
        "(2) cd /Users/matte/all-projects/browsercore-dev && git checkout main && git pull --ff-only && npx tsx scripts/memory-session.ts brief; " +
        "(3) ask the maintainer for the decisions in §8 (D1 unblocks everything else); (4) do §1 (P0) before anything else. " +
        "P0 (protocol §1 — browsersmith and tls mains are red after today's merges, cascade break): contracts 0.2.8 (PR #19, 5682f85) renamed " +
        "Certificate.signatureScheme → signatureAlgorithm (+selfSigned) as a PATCH; browsersmith PR #80 (0.0.24, f3d8c6e) merged ~20 min later, " +
        "its CI npm install resolved contracts ^0.2.7 → 0.2.8 with tls ^0.4.17 → 0.4.18, publish run 46172200852 failed src/wiring.ts(98,9) TS2322; " +
        "browsersmith main merged but NOT published (npm latest 0.0.23); tls main (073c13e, 0.4.18) and devtools main (4407caf) unverified since 2026-11-17; " +
        "users unaffected. REPAIR IN ORDER: (1) ship tls 0.4.19 from approved commit 3c4c749 — tip ab7fcd2 adds the UNREVIEWED name-constraints commit, " +
        "so open the PR from a worktree at 3c4c749 (e.g. fix/certificate-conformance-0.4.19) or review ab7fcd2 first; if 0.4.19 ships from 3c4c749, " +
        "name constraints need a bump to 0.4.20; (2) gh run rerun 46172200852 --repo jverneuer/browsersmith --failed, then npm view browsersmith@0.0.24 version; " +
        "(3) trigger/inspect CI on tls main and devtools main, fix what is red; (4) decision D2 (§8): compat alias in contracts or accept the break.",
};

// Title and repo of the programme task, only used if the row is missing
// (fresh/reseeded DB) — matches what update-connection-fidelity.ts created.
const taskFallback = {
    title:
        "Connection fidelity programme: HTTP/1.1 over TLS, certificate parsing, createClient(), stale-connection retry, opt-in verification, TLS 1.2",
    repo: "polyrepo",
};

async function main() {
    const db = await getMemoryDb();
    await ensureSchema(db);

    for (const fact of facts) {
        try {
            await upsertFact(db, fact);
            console.log(`✓ ${fact.id}`);
        } catch (e) {
            console.log(`✗ ${fact.id}: ${e}`);
        }
    }

    // Pause the existing programme task: same existence-check-then-update
    // pattern as update-connection-fidelity.ts (libSQL rejects INSERT OR
    // IGNORE). Only the description changes; title, repo, started_at and the
    // status (kept 'in_progress', see the note above) stay untouched.
    const existing = (await db.prepare("SELECT id FROM tasks WHERE id = ?").get(task.id)) as
        | { id: string }
        | null
        | undefined;
    if (!existing) {
        await createTask(db, { id: task.id, title: taskFallback.title, repo: taskFallback.repo });
        console.log(`+ task ${task.id} (recreated; was missing)`);
    }
    await db.prepare("UPDATE tasks SET description = ? WHERE id = ?").run(task.description, task.id);
    console.log(`↻ task ${task.id} (paused — description now points at the protocol)`);

    // Guarded task_facts links (libSQL rejects INSERT OR IGNORE here too).
    for (const fact of facts) {
        const linked = (await db.prepare(
            "SELECT 1 AS present FROM task_facts WHERE task_id = ? AND fact_id = ? AND relationship = 'created'",
        ).get(task.id, fact.id)) as { present: number } | null | undefined;
        if (linked !== null && linked !== undefined) {
            continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- links are written in a fixed order
        await db.prepare(
            "INSERT INTO task_facts (task_id, fact_id, relationship) VALUES (?, ?, 'created')",
        ).run(task.id, fact.id);
    }

    await db.close();
}
main();
