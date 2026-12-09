---
name: release-bay
description: Release Bay's coordinator toolkit for ecoffie/market-assassin. Use when acting as Release Bay to answer "what's ready to merge", take in a builder's FLIP, assign work to a builder lane (AG-1, AG-2, …), or merge a PR Eric approved. Compact one-line outputs instead of raw GitHub dumps.
---

# Release Bay toolkit

Release authority is unchanged: root `CLAUDE.md` rule 15 and `docs/agents/release-trains.md` win over this file. These scripts only make the routine steps mechanical and compact.

All scripts live in `.claude/skills/release-bay/scripts/` and use `gh api` and `jq`.

| Task | Command | Writes to GitHub? |
|---|---|---|
| What's ready | `queue-status.sh [PR…] [N=LOW\|MEDIUM]` | no |
| Take in a FLIP | `flip-intake.sh <PR> [--no-codex]` | label swap `next:ag-*` → `next:release-bay`; one `@codex review` comment when Codex counts |
| Assign work | `assign.sh <lane> <PR> <task.md>` or `assign.sh <lane> --new "<title>" <task.md>` | label + task comment (or a new issue) |
| Merge | `merge.sh <PR> <full-sha> --eric "<Eric's words>" [--tier HIGH\|MEDIUM\|LOW]` | the merge only |

## Rules the scripts enforce

- **Counting reviews** are verdicts at the **exact head SHA** from a model family that did **not** build the PR. Builder families come from commit trailers: `Claude-Session:` / `Co-Authored-By: Claude` → claude; `Agent-Session: …-gemini` / `ag-N` → gemini; `Agent-Session: …codex` → codex. Reviews come from `## Independent review (Reviewer A|B)` comments naming the full head SHA (family from `**Model:**`, or "Grok") and from the Codex GitHub reviewer's state comment.
- **HIGH needs 2 distinct counting families; LOW and MEDIUM need 1.** Default tier is HIGH; pass a lower tier only when the classifier and reviewers agree.
- **merge.sh refuses** on a moved head, a draft, a non-clean merge state, a `verify` run that isn't green, an open CHANGES REQUESTED, too few counting reviews, or an `--eric` quote that doesn't name the PR. It merges one PR, waits for main's Vercel deploy, and checks getmindy.ai. One HIGH per run.
- **Merge-only deltas** (Eric, 2026-12-09): a Claude reviewer may confirm a head whose only new first-parent commits since an approved head are merges of `main`. The scripts don't apply that rule automatically; Release Bay checks with `git log --first-parent` and `git show --remerge-diff`, then the Claude delta review counts.

## Gaps to know

- A builder that omits its `Agent-Session:` trailer is invisible to `build_families`: confirm who built it before trusting the COUNTING column.
- Never: `vercel --prod`/`promote`/`rollback`/`redeploy`, `npm run migrate -- --go`, production env or flag changes, `--no-verify`.
