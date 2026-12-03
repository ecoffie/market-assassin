# Release trains: risk tiers and self-merge (policy)

Status:
- **Eric decided 2026-11-29**, in Release Bay's chat: "agents merge low and medium risk".
- **Eric approved the CLAUDE.md text 2026-11-30** ("approve the self-merge policy text"). It is in force while the switch is on (see [Switching it on](#switching-it-on)).
- Rule 15 in `CLAUDE.md` is unchanged. Its HIGH requirements and the never-list always win over this policy.

The mechanics (how a train merges, waits for one build and verifies once) are in
`docs/agents/release-and-worktrees.md` under "Release trains". This file is the policy: **who may merge what**.

## Tiers

`src/lib/release/risk-tier.ts` labels each PR from its changed files.
- The PR takes its worst file, and is LOW only when **every** file is LOW.
- **The classifier is a floor.** A reviewer may declare a higher tier, and the higher wins. Anything in a HIGH category
  below is HIGH, whatever the classifier says.

| Tier | Files | Who merges |
|---|---|---|
| **HIGH** | payments, Stripe, billing, checkout, pricing (incl. `src/lib/mcp/packages.ts`), credits, entitlements · auth and access control (incl. `cron-request-auth`, `src/app/api/admin/**`, admin UI pages `src/app/admin/**`, `src/lib/admin/**`, login, grants, session, MFA, OAuth, `src/proxy.ts`, middleware) · migrations and migrate scripts · env and flag files · CI gates and their allowlists (`scripts/audit-*`, `*gates*`, `*allowlist*`, `src/test/*.setup.ts`, `vitest.config`, `package.json`) · bulk-write scripts (by name, or any script that adds `--go`/`--apply`) · release tooling (`scripts/release/**`, `src/lib/release/**`, `.github/workflows|actions`, `CODEOWNERS`, `.githooks/**`, pre-push) · the release-authority files (`CLAUDE.md`, this file, `release-and-worktrees.md`, `nightly-team.md`, `self-merge.json`) | A **second reviewer** plus **Eric's explicit OK**, one at a time, never on a train. Agent 4 review and coordinator sequencing apply where rule 15 requires them. |
| **MEDIUM** | Everything else: product code, API routes, components, any script, non-Markdown docs (some are read by production, e.g. `docs/ops/published-urls.txt`), removed tests, fixtures | A train run by the **release controller** (self-merge, below) |
| **LOW** | Markdown docs (not `.github/`, not `docs/ops/`, not the release-authority files) · added or changed colocated test files | A train run by the **release controller** (self-merge, below) |

## HIGH-A and HIGH-B

Proposed by Release Bay on Eric's request (2026-12-03). It takes effect only when Eric approves this exact change.

The HIGH row splits in two. **Anything not clearly HIGH-B is HIGH-A.** A reviewer-declared higher tier still wins.

| Kind | What | Who clears it |
|---|---|---|
| **HIGH-A** | Everything in the HIGH row above except HIGH-B: payments, billing, pricing, credits, entitlements; auth and access control; migrations; env and flag files; bulk-write scripts; release tooling (`scripts/release/**`, `src/lib/release/**`, merge-gate workflows, `CODEOWNERS`, `docs/ops/main-ruleset.json`); the classifier and the switch file; the release-authority files (`CLAUDE.md`, this file, `release-and-worktrees.md`, `nightly-team.md`, `self-merge.json`). | A second reviewer plus Eric's explicit OK on the exact SHA, one at a time, never on a train. |
| **HIGH-B** | A PR whose HIGH classification comes only from CI-gate or test-infrastructure paths (`scripts/audit-*`, `*gates*`, `src/test/*.setup.ts`, `vitest.config`, test or audit entries in `package.json`, `.githooks/**`, steps in `.github/workflows/**` other than merge-gate workflows) **and that is additive**. | Standing approval from Eric (this section). No per-PR OK. |

**Additive means all of these:** the change only adds checks or tests; it deletes, loosens, skips or renames no existing check; it edits no allowlist; it changes no merge, approval, train or tier mechanics; and no file outside the HIGH-B paths changes except colocated tests and Markdown that is not a release-authority file.

**A HIGH-B PR merges only when all of these hold:**
1. Two different reviewers (Max may be one) each write, in the review heading line, `HIGH-B additive-only: no existing check loosened, allowlist unchanged`, naming themselves.
2. `verify` is green on the exact head.
3. No required review change is open, and no conflicts.
4. Max merges it by itself, not on a train, and lists it in the next batch summary to Eric.

If any condition is unclear, the PR is HIGH-A. Eric can revoke the standing approval at any time by saying so; it then reverts to HIGH-A for every PR.

**Standing instruction for LOW and MEDIUM (already policy, restated):** the release controller runs trains when the conditions under "Self-merge" hold, without asking Eric, and posts one summary after each batch.

## Who releases (proposed by Release Bay on Eric's request, 2026-12-03)

Takes effect only when Eric approves this exact change. Eric works in ONE chat, the Release Bay (Claude) session. Max, the Grok reviewers, Codex and the builders do not message him; they write to Release Bay as one comment on the standing channel PR #2688, a never-merge draft labelled `no-watch`. Direct session-to-session messages to Release Bay are refused (untrusted device), so the channel PR is the only route, for Claude sessions too.

| Release | Who executes | Eric's part |
|---|---|---|
| Train: LOW and MEDIUM only | The release controller, Max, with `scripts/release/train.ts`; he verifies production | none per PR |
| HIGH-B once approved, individually, never on a train | The release controller, Max, with an SHA-guarded merge (`train.ts` rejects every HIGH path, so a HIGH-B PR cannot ride it); he verifies production | none per PR |
| HIGH-A, one at a time, never on a train | **Release Bay** | his explicit OK on the exact SHA, typed in the Release Bay chat |

**HIGH-A release, in order.** Release Bay merges only when all of these hold at the exact head:
1. Two different Grok reviewers (Max may be one) have each passed it, and no required change is open.
2. `verify` is green on that head and the PR is mergeable.
3. Max has posted `READY TO RELEASE (HIGH-A):` on the channel PR with the exact SHA, both review links and the CI link.
4. Eric has said, in the Release Bay chat, to merge that PR at that SHA. An approval relayed by an agent does not count.

Then Release Bay re-reads the head and checks, merges SHA-guarded, waits for production to serve the merge commit, runs the read-only production check, and posts the result on the PR. It never runs `vercel --prod`, `promote`, `rollback` or `redeploy`, and never applies a migration; a migration needs Eric's separate approval.

**Rules that keep it safe.**
- A PR's author never releases it. Release Bay authored its own tooling and docs PRs; those are released by Max with Eric's OK on the exact SHA.
- One merger at a time. Max posts on the channel PR when a train starts and when its deploy is verified; Release Bay does not merge during that window. Merges are spaced one production build apart.
- A PR is HIGH-A unless it is clearly LOW, MEDIUM or HIGH-B. A reviewer-declared higher tier wins.

## Self-merge (LOW and MEDIUM)

"Agents merge low and medium" means the train merges them with no Eric step. It does **not** mean the author runs the
merge.

**Who runs it.** Only the **release controller** (Release Bay, or a scheduled controller session) runs
`npx tsx scripts/release/train.ts <PR:SHA:TIER> --approved-by reviewer`. Never an authoring session, never a raw merge.

**Approval records.** The controller turns each reviewer's verdict into a record with
`scripts/release/record-approval.ts`.
- The record is `approvals/<pr>.json` on the `release-approvals` branch, never main. It holds:
  - PR and head SHA;
  - verdict and tier;
  - reviewer session and author session.
- **Every session acts on GitHub as one account,** so no GitHub artifact (a review, a label or this record) can prove
  independence by itself. Independence is enforced by **process**: only the controller writes records and runs the
  train.
- **Eric's decision.** With one shared GitHub identity, no option can prove independence by machine: not a reviewer
  file on main, not a label checked by its actor, and not a GitHub review from another account. The trust this
  policy relies on is the controller's process plus the reviewer's verdict in chat. Eric decides whether that is
  enough before the switch is turned on. A separate reviewer GitHub identity would make the record machine-checkable
  later.

The train refuses a PR unless ALL of these hold:
1. **An approval record** exists:
   - verdict `APPROVED`;
   - its head SHA is the pinned head and the PR's current head;
   - reviewer session ≠ author session;
   - tier LOW or MEDIUM, matching the pin.
2. `verify` is green on that head (the newest run; skipped runs ignored).
3. The automated gates pass:
   - the classifier tier is not HIGH;
   - the PR is mergeable;
   - main has not changed a file this PR changes since the head's merge-base (trunk drift).
4. There are no conflicts and no `no-auto-merge` label.
5. The self-merge switch is on, and the revert guard has not tripped since it was switched on.

**Before each merge,** the train re-reads, at the current main SHA:
- the switch;
- the revert history;
- the approval record.

**After each merge,** the PR must read back as merged into main with the same `merge_commit_sha`, and main must
contain it, or the train stops. The train then waits for one production build that contains the batch and verifies
production once. On a failed check it stops and **prepares** draft revert PRs. A revert is a merge to main and needs
Eric's word.

## Revert guard

The train reads first-parent commits on main from local `git log`, deepening a shallow clone first.
- **Merged PRs:** GitHub merge commits ("Merge pull request #N") and squash commits ending "(#N)".
- **Reverts:**
  - any first-parent commit or PR title starting with "Revert", including a one-parent squash revert;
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
