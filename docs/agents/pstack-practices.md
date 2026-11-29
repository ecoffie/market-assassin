# Practices adopted from pstack

Status: Eric decided 2026-11-29 in Release Bay's chat: "adopt pstack + set up benchmarks".

**Credit.** These practices are adapted from **pstack** by Lauren Tan, `github.com/cursor/plugins/tree/main/pstack`,
read at commit `4d5593e`. The sources are:
- `README.md`;
- `skills/poteto-mode/SKILL.md`;
- the playbooks `bug-fix.md`, `autopilot-full.md`, `shipping.md` and `opening-a-pr.md`.

pstack is MIT-licensed. Its notice is reproduced at the end of this file, as the license requires.

Our rules still win. `CLAUDE.md` rule 15 and `docs/agents/release-trains.md` decide who may merge. Nothing here lets
anyone merge without an independent verdict, or deploy without asking.

## 1. Verdict freshness by `git patch-id`

A review verdict covers a **patch**, not a commit. Merging main in, or rebasing, gives a PR a new head without
changing its patch.
- Check with `npx tsx scripts/review/verdict-fresh.ts <reviewed-sha> <PR-or-head>`. It compares the per-file
  `git patch-id --verbatim` of the PR's own diff at both SHAs, so whitespace counts and an indentation change in YAML is
  a real change. Logic: `src/lib/review/verdict-freshness.ts`.
- **The verdict stands** when the patch is the same, or the only drift is Markdown docs or **newly added** tests. The
  drifted docs or tests still get a look, because the old verdict never saw them.
- **Re-review at the new head** for any other drift, including:
  - changed or removed tests;
  - test setup (`src/test/*.setup.ts`);
  - allowlists and fixtures;
  - anything under `.github/` (including the PR template);
  - release-authority docs (`CLAUDE.md`, `release-and-worktrees.md`, `release-trains.md`, `nightly-team.md`);
  - non-Markdown docs, some of which production reads (`docs/ops/published-urls.txt`).

## 2. Merge read-back and trunk drift

- **Read back every merge.** A merge call can report success when the PR was only queued. A PR is merged when it reads
  `merged: true` with base `main`. The release train (`scripts/release/train.ts`, from #2731 and #2734) does this after each merge and stops if the read-back fails.
- **Re-check trunk right before merging.** The question is whether main's changes can affect the patch, not whether
  main moved.
  - If main changed a file this PR changes since the head's merge-base, the merge result was never tested. Merge main
    in, re-run `verify`, and re-check the verdict (§1). The train skips such a PR automatically.
  - Otherwise merge. Re-syncing on every trunk move never ends.
- **A third re-sync means escalate.** If trunk forces a third merge-main/rebase past merge prep, stop. Report to the
  release controller, who sequences the colliding work.

## 3. Bug PRs: failing repro first

- Commit the failing test or repro **before** the fix, so history shows it red and then green.
- The PR body's `## Verification` pastes the **failing-then-passing output verbatim**, and ticks the template's
  regression-check box.
- Skip the separate commit only when the repro would be expensive or integration-heavy, and say so in the PR.
- This matches the nightly team's existing rule: a new test fails on `main` and passes with the fix.

## 4. What blocks a PR

Only three things block:
- a bug a user would hit;
- a failed gate;
- a doc the PR made wrong.

The reviewer must show it: a failing run at the head, or the doc line. Everything else goes in a **follow-up**: style,
nice-to-haves, and problems the base already has (unless the PR copies them or newly reaches them). Name the follow-up
and leave the verdict unblocked.

## 5. PR template

`.github/pull_request_template.md` has a fixed shape, under 40 lines, with these headings in order:
1. `## Why`
2. `## What changed`
3. `## Scope` (includes the risk tier)
4. `## Tradeoffs` (only rejected alternatives)
5. `## Blast radius`
6. `## Verification`

The `prod-check` block follows them. Drop empty headings. Bug PRs follow §3.

## 6. Hourly stuck-agent audit (report only)

`npx tsx scripts/ops/stuck-agent-audit.ts [--json out.json]` classifies open PRs by **side effects** (pushes, CI,
mergeability), never by status text. Logic: `src/lib/ops/stuck-agents.ts`.

| State | Meaning |
|---|---|
| **stuck** | verify red and untouched for more than 2 h · verify pending for more than 90 min · a merge conflict with no push for 6 h · no push for 24 h and not green |
| **waiting** | green and quiet. It is waiting on a reviewer or Eric, so answer it. Not stuck. |
| **active** | pushed recently, or CI is still inside its normal window |
| **parked** | no activity for more than 14 days. Counted, not chased. |

The Watcher runs it hourly and routes the report. It never comments, labels, pushes or merges.

## Not adopted (on purpose)

- **Owners merging without an independent verdict.** Here a merge needs an independent reviewer's APPROVED at the exact
  head, and self-merge goes only through the release train.
- **Acting without asking on deploys or other irreversible writes.** Our never-list is unchanged: no `vercel --prod`,
  promote, rollback or redeploy, no `migrate --go`, and no production env or flag change.
- pstack's model routing, Cursor-specific tools (Origin, cloud agents, `/loop`) and prose-style skills. These are out
  of scope for this repo.

## pstack license (MIT)

```
MIT License

Copyright (c) 2026 Lauren Tan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
