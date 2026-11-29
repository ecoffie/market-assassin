# Release trains: risk tiers and low-risk auto-merge (policy)

Status: **proposed 2026-11-29** (Eric via Agent 4 v3: "do all 6"). Not in force until Eric approves the CLAUDE.md text in
the release controller's chat. Rule 15 in `CLAUDE.md` is unchanged and wins on any conflict.

Mechanics (how a train merges, waits for one build and verifies once) are in
`docs/agents/release-and-worktrees.md` → "Release trains". This file is the **who may approve what** policy.

## Tiers

`src/lib/release/risk-tier.ts` labels each PR from its changed files. The PR takes its worst file. It is LOW only when
**every** file is LOW. When the classifier cannot see enough to call a file LOW, the file is MEDIUM.

| Tier | Files | Who approves | How it ships |
|---|---|---|---|
| **HIGH** | Stripe/payments/billing/checkout · auth, access control, session, MFA, OAuth, `src/proxy.ts`, middleware · `supabase/migrations/**`, migrate scripts · env and flag files (`.env*`, `vercel.json`, `flags.ts`, feature-flags) · release tooling that can merge or deploy (`scripts/release/**`, `src/lib/release/**`, `.github/workflows/**`, `.githooks/**`, pre-push) and the files that state release authority (`CLAUDE.md`, this file, `release-and-worktrees.md`, `nightly-team.md`) · any script that adds a `--go` / `--apply` switch | Eric, explicitly, per PR, plus Agent 4 review and coordinator sequencing where rule 15 requires them | One at a time. **Never on a train.** |
| **MEDIUM** | Everything else: product code, API routes, components, a modified script (its unchanged lines are not visible in the diff), a new script with any write marker | Eric's morning batch ("merge batch") | A train with `--approved-by eric` |
| **LOW** | `docs/**`, `tasks/**`, `*.md` (not the release-authority docs above) · test files and fixtures · a **new** script with no production write path | An independent reviewer (Agent 4 v3 or Reviewer A/B, never the PR's author) at an exact head, with `verify` green on that head | The next train with `--approved-by reviewer`, without Eric's per-PR word, while the revert-rate guard is open |

The write markers that keep a new script out of LOW are `--go`, `--apply`, `--write`, `--commit`, Supabase
`.insert/.update/.upsert/.delete/.rpc`, HTTP POST/PUT/PATCH/DELETE, `sendEmail`, `sendOpsAlert`, and shelling out to
`gh`, `vercel`, `git`, `psql` or `supabase`.

## Revert-rate guard

The train reads merge commits on main over the last **7 days**. It counts merged PRs ("Merge pull request #N") and
reverts:
- a merge whose title or PR title starts with "Revert";
- a merge of a `revert-NNNN-…` branch (GitHub) or a `revert/pr-…` branch (the train).

The guard **trips** at **2 reverts in 7 days**, or at a revert rate **above 1%** of merged PRs. It counts every PR, not
only agent PRs, because a human revert is just as much a signal.

When it is tripped, or main cannot be read:
- LOW PRs on a reviewer approval are refused, so everything needs Eric's approval;
- Eric's own batch approval is not blocked.

Every train report prints the rate, for example "Revert rate (7 days): 0 reverts / 275 merged PRs = 0.0%." That was the
live figure on 2026-11-29.

## The never-list (unchanged, same as the nightly team)

No train, reviewer or agent runs `vercel --prod`, `vercel promote`, `vercel rollback` or `vercel redeploy`, runs
`npm run migrate -- --go`, or changes a production env var or flag. A failed train **prepares** draft revert PRs and
stops. A revert is a merge to main and needs Eric's word.

## Changing this policy

This file, `CLAUDE.md`, and the classifier itself are HIGH. They change only on Eric's explicit word, after the
release controller's review.
