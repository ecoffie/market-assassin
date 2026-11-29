# Release trains: risk tiers and self-merge (policy)

Status:
- **Eric decided 2026-11-29**, in Release Bay's chat: "agents merge low and medium risk".
- **Not in force** until Eric approves the CLAUDE.md text and switches it on (see [Switching it on](#switching-it-on)).
- Rule 15 in `CLAUDE.md` is unchanged and wins on any conflict.

The mechanics (how a train merges, waits for one build and verifies once) are in
`docs/agents/release-and-worktrees.md` under "Release trains". This file is the policy: **who may merge what**.

## Tiers

`src/lib/release/risk-tier.ts` labels each PR from its changed files.
- The PR takes its worst file, and is LOW only when **every** file is LOW.
- When the classifier cannot see enough to call a file LOW, it calls the file MEDIUM.

| Tier | Files | Who merges |
|---|---|---|
| **HIGH** | Stripe, payments, billing, checkout · auth, access control, session, MFA, OAuth, `src/proxy.ts`, middleware · `supabase/migrations/**`, migrate scripts · env and flag files (`.env*`, `vercel.json`, `flags.ts`, feature-flags) · release tooling (`scripts/release/**`, `src/lib/release/**`, `.github/workflows/**`, `.githooks/**`, pre-push) · the release-authority files (`CLAUDE.md`, this file, `release-and-worktrees.md`, `nightly-team.md`, `self-merge.json`) · any script that adds a `--go` or `--apply` switch (bulk writes) | A **second reviewer** plus **Eric's explicit OK**, one at a time, never on a train. Agent 4 review and coordinator sequencing apply where rule 15 requires them. |
| **MEDIUM** | Everything else: product code, API routes, components, a modified script (its unchanged lines are not visible in the diff), and a new script with any write marker | The **authoring agent**, by self-merge (below) |
| **LOW** | `docs/**`, `tasks/**`, `*.md` (except the release-authority files) · test files and fixtures · a **new** script with no production write path | The **authoring agent**, by self-merge (below) |

These write markers keep a new script out of LOW:
- the flags `--go`, `--apply`, `--write`, `--commit`;
- Supabase `.insert`, `.update`, `.upsert`, `.delete` and `.rpc`;
- HTTP POST, PUT, PATCH and DELETE;
- `sendEmail` and `sendOpsAlert`;
- shelling out to `gh`, `vercel`, `git`, `psql` or `supabase`.

## Self-merge (LOW and MEDIUM)

The authoring agent may merge its own LOW or MEDIUM PR **only through the release train**:
`npx tsx scripts/release/train.ts <PR:SHA> --approved-by reviewer`. A raw merge is never allowed. The train refuses the
PR unless ALL of these hold:
1. An independent reviewer (Release Bay or Reviewer A/B, never the author) returned **APPROVED at the exact head**.
   The `PR:SHA` pin is that head. If the head moved, the train refuses the PR.
2. `verify` is green on that head.
3. The automated gates pass: tier not HIGH; mergeable; and main has not changed a file this PR changes since the
   head's merge-base (trunk drift).
4. There are no conflicts and no `no-auto-merge` label.
5. The self-merge switch is on, and the revert guard has not tripped since it was switched on.

After each merge, the train reads the PR back. It must read as merged into main, or the train stops. It then waits for
one production build that contains the train and verifies production once. On a failed check it stops and
**prepares** draft revert PRs. A revert is a merge to main and needs Eric's word.

## Revert guard

The train reads first-parent merge commits on main, from local `git log`. It counts merged PRs ("Merge pull request
#N") and reverts:
- a merge whose title or PR title starts with "Revert";
- a merge of a `revert-NNNN-…` branch (GitHub's) or a `revert/pr-…` branch (the train's).

All PRs count, not only agent PRs.

The guard **trips** at **2 reverts in 7 days**, or at a revert rate **above 1%** of merged PRs.

A trip is **sticky**:
- The train checks every moment since the switch's `enabled_at`, not only the current 7-day window.
- Self-merge stays off until Eric re-enables it with a newer `enabled_at`.
- Eric's own batch approval (`--approved-by eric`) is not blocked by the guard.

Every train report prints the rate and the switch state. The live figure on 2026-11-29 was "Revert rate (7 days):
0 reverts / 278 merged PRs = 0.0%."

## Switching it on

The switch is `docs/agents/self-merge.json` on main. It ships with `"enabled": false`.
- Agent sessions cannot read GitHub Actions repo variables, so the switch is a file every agent can read. A missing or
  unreadable file means off.
- Changing the file is a HIGH change: Eric's explicit OK only.
- Eric sets `"enabled": true`, `"enabled_at": "<ISO time>"` and `"enabled_by"` only **after** `train.ts` is merged and
  has completed **one real train cleanly**.

## The never-list (unchanged, same as the nightly team)

No train, reviewer or agent:
- runs `vercel --prod`, `vercel promote`, `vercel rollback` or `vercel redeploy`;
- runs `npm run migrate -- --go`;
- changes a production env var or flag.

## Changing this policy

This file, `CLAUDE.md`, the switch file and the classifier are all HIGH. They change only with a second reviewer and
Eric's explicit OK.
