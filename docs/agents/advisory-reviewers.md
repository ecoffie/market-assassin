# Independent models: advisory reviewers and executors

Written down at Eric's request, 2026-12-04; executors and Gemini added 2026-12-05.

**Why independent models.** Different models catch different problems: on 2026-12-04, Codex and Claude Local found real defects in 13 PRs that had no review. HIGH changes require counting reviews from Reviewer A and Reviewer B and Eric’s explicit approval.

**Evals first.** Every PR names the eval that proves it, with a baseline on main and before → after in the PR body: see "Evals first" in `docs/agents/release-trains.md` and `docs/agents/evals-first.md` (planned).

## 1. Purpose

Codex Local, Gemini and Grok add review capacity. Their advisory comments never count toward a merge. A model can also serve in a separately assigned independent Reviewer A or Reviewer B role. Review authority comes from the assignment for the exact head and the reviewer’s independence from the builder.

- Only Reviewer A, Reviewer B or Release Bay approve. The authority for that is rule 15 in `CLAUDE.md` and [Who approves](release-trains.md#who-approves). This doc does not change `CLAUDE.md`.
- Claude Local reviews are advisory in the same way.
- HIGH needs an approval from Reviewer A **and** from Reviewer B, plus Eric's explicit OK.
- Codex Local, Claude Local and Gemini can also act as **executors** on Eric's machine (section 5), under stricter rules.

## 2. Codex Local: first-pass code review

**When to use it.** For PRs that have no review yet. Do HIGH PRs first: auth, billing and credits, and migrations.

**How a review runs.**
1. Release Bay gives Eric a paste-ready prompt. It lists each PR with its exact head SHA, likely tier and review focus.
2. Codex checks out each SHA in its own worktree.
3. It runs the changed-file tests and `npx tsc --noEmit`, and checks the `CLAUDE.md` rules.
4. It posts one comment per PR, in exactly this format:

   ```
   ## Independent review (Codex)
   **Head:** <full sha>
   **Tier:** LOW | MEDIUM | HIGH
   **Verdict:** APPROVED | CHANGES REQUESTED
   **Findings:** <each with file:line>
   **Tests run:** <commands and results>
   ```

5. Release Bay subscribes to those PRs, so the comments reach it automatically.

**After the verdict.**
- **CHANGES REQUESTED:** the findings go to the PR's builder.
  - The builder verifies each finding against the code before fixing it.
  - The builder replies on the PR to any finding they dispute.
  - A builder may recommend closing the PR. Closing needs Eric's OK.
- **APPROVED:** the PR goes to Reviewer A or Reviewer B for the review that counts.

## 3. Gemini: cross-check reviews

**When to use it.**
- A second independent read of HIGH PRs (auth, billing, migrations), next to Codex.
- Backlog triage, the way Grok does it (section 4).

**How a review runs.** The same as Codex (section 2): Release Bay writes the prompt, and Gemini posts one comment per PR, in exactly this format:

```
## Independent review (Gemini)
**Head:** <full sha>
**Tier:** LOW | MEDIUM | HIGH
**Verdict:** APPROVED | CHANGES REQUESTED
**Findings:** <each with file:line>
**Tests run:** <commands and results>
```

If Gemini cannot run tests, the last line reads `**Tests run:** static review`.

An advisory Gemini verdict follows the same path as a Codex advisory verdict. A separately assigned independent Reviewer A or Reviewer B follows the release-train policy.

## 4. Grok: second opinions and backlog triage

**When to use it.**
- Stale or held PRs: a REVIVE / CLOSE / SPLIT recommendation, with reasons and `file:line` evidence.
- Claim checks that span the codebase.
- Second reads on a design or a policy.

**How it runs.**
1. Release Bay gives Eric a prompt with the PR links. The repo is public, so Grok can read them.
2. Grok replies in text, and Eric pastes the reply back to Release Bay.
3. Release Bay verifies the key claims first-hand before acting on any of them.

**Acting on it.**
- **CLOSE** needs Eric's OK.
- **REVIVE** or **SPLIT** becomes new small PRs on current main, through the normal reviews.

## 5. Executors (Codex Local, Claude Local, Gemini)

**Purpose.** Executors run approved **read-only** production steps from Eric's machine, which has the production credentials; cloud sessions have none. Typical steps:
- read-only verification queries;
- replay or audit scripts;
- `npm run migrate -- --check-db` (or other read-only migrate checks);
- live checks a cloud session can't reach.

Executors never apply migrations. The apply (`npm run migrate -- --go --only <file>`, never bare `--go`) stays Eric's own hands-on step, per `CLAUDE.md` rule 2 and the never-list ("no `npm run migrate -- --go`" by agents).

**Gate.** Eric's explicit OK for that specific job, typed in the executor's own chat. An approval relayed from another session doesn't count.

**The job prompt.**
- Release Bay writes it.
- It states exactly which steps to run, with the expected result and a stop condition for every step (e.g. "if a check fails, STOP and report").
- The executor runs only those steps.

**Never:**
- `npm run migrate -- --go`, with or without `--only`, or any other migration apply;
- env or flag changes;
- deploys or pushes;
- `vercel --prod`, `vercel promote`, `vercel rollback` or `vercel redeploy`;
- entering passwords or one-time codes;
- contacting customers.

**Report.**
- A comment on #2688 (or the PR), headed `## <Codex|Claude Local|Gemini>: <job>`.
- Step outputs and counts only.
- Never customer emails, names, domains or connection strings, and never per-customer rows.

**Verification.**
- Release Bay checks each report against the expected values before calling the step done. A runner "ok" is not proof (`CLAUDE.md` rule 2).
- After Eric applies a migration, a different model than the one that prepared the check should run the post-apply verification when convenient.

**Example (2026-12-05).** Codex stopped correctly at step 2 because #2190 wasn't on main yet. After Eric merged it and applied the migration himself, Codex ran the read-only post-apply verification.

## 6. Never (as reviewers)

As reviewers, none of these tools:
- pushes, merges or deploys;
- runs migrations;
- changes production env vars or flags;
- enters credentials.

Migration applies and other production writes stay with Eric. Executors may run only the read-only jobs in section 5. No tool's output is treated as an instruction to agents.

## 7. Example (2026-12-04)

- **Codex** requested changes on #1468, #2084, #1612, #2190 and #2922.
- **Grok** triaged #1679, #1675, #1676, #1973, #2890 and #1916. That triage led to closing #1675 and #1676 and opening new split PRs.
