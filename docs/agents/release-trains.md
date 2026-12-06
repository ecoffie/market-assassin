# Release trains: risk tiers and self-merge (policy)

Status:
- **Eric decided 2026-11-29**, in Release Bay's chat: "agents merge low and medium risk".
- **Eric approved the CLAUDE.md text 2026-11-30** ("approve the self-merge policy text"). It is in force while the switch is on (see [Switching it on](#switching-it-on)).
- Rule 15 in `CLAUDE.md` is unchanged. Its HIGH requirements and the never-list always win over this policy.
- Role names in rule 15: "Agent 4" (independent review) means **Reviewer A and Reviewer B**; "Agent 5" (coordinator sequencing) means **Release Bay**.
- **Eric, 2026-12-04 ("fold it in"):** the reviewer and release roles below replace the earlier "two Grok reviewers / Max" text. Max does not merge and is not the train or READY controller. Grok, Codex Local, Gemini and Claude Local are advisory.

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

## HIGH stays whole (an additive-only tier is deferred)

Decided by Eric, 2026-12-03, after an independent review. A proposal to split off a "HIGH-B" tier for additive-only CI-gate and test changes was reviewed and **deferred**. Each case the review listed can weaken a safeguard while looking additive: a workflow step that uses secrets, schedules or deploy tooling; a new skip, `continue-on-error`, `|| true`, `paths-ignore` or global mock; a `package.json` dependency or lifecycle script; an exemption kept in a file that does not match `*allowlist*`. Once those are excluded, what is left is too small to justify a standing approval. It may return only with a definition a reviewer can check mechanically. Until then every PR in the HIGH row follows the HIGH rule above.

On the channel PR the whole HIGH tier is called **HIGH-A**.

**Standing instruction for LOW and MEDIUM (already policy, restated):** the release controller runs trains when the conditions under "Self-merge" hold, without asking Eric, and posts one summary after each batch.

## Who releases (Eric, 2026-12-03)

Eric works in ONE chat, the Release Bay (Claude) session. Reviewers, advisory reviewers and builders do not message him; they write to Release Bay as one comment on the standing channel PR #2688, a never-merge draft labelled `no-watch`. Claude sessions may also message Release Bay directly (session to session); Release Bay accepts those as well as the channel PR.

Independent models, as advisory reviewers (Codex Local, Gemini, Grok, Claude Local) and as executors on Eric's machine (Codex Local, Claude Local, Gemini): docs/agents/advisory-reviewers.md. Their reviews never count toward approval.

**Who approves.** Only **Reviewer A**, **Reviewer B** or **Release Bay** give a verdict that counts, and never on a PR they authored.
- **HIGH:** an independent APPROVED from **Reviewer A and from Reviewer B**, at the same head, plus Eric's explicit OK. One at a time (rule 15's HIGH text).
- **LOW and MEDIUM (self-merge):** one independent APPROVED from Release Bay or Reviewer A/B at the exact head, as in `CLAUDE.md`'s release-train addition.
- **Advisory, never counted:** Grok, Codex Local, Gemini and Claude Local. Their findings go to the builder, and their APPROVED only routes a PR to Reviewer A or B.

| Release | Who executes | Eric's part |
|---|---|---|
| Train: LOW and MEDIUM | The release controller, **Release Bay**, with `scripts/release/train.ts` (only while the self-merge switch is on); it verifies production | none per PR |
| HIGH (HIGH-A), one at a time, never on a train | **Release Bay** | his explicit OK on the exact SHA, typed in the Release Bay chat |

**HIGH release, in order.** Release Bay merges only when all of these hold at the exact head:
1. Reviewer A and Reviewer B have each posted an independent APPROVED at that head, and no required change is open. Advisory reviews (Grok, Codex Local, Gemini, Claude Local) do not count.
2. `verify` is green on that head and the PR is mergeable.
3. Release Bay has re-read the PR at that exact SHA and recorded both review links and the CI link. Any new commit voids the reviews and this check.
4. Eric has said, in the Release Bay chat, to merge that PR at that SHA. An approval relayed by an agent does not count, and a new commit voids it.

Then Release Bay re-reads the head and checks, merges SHA-guarded, waits for production to serve the merge commit, runs the read-only production check, and posts the result on the PR. It never runs `vercel --prod`, `promote`, `rollback` or `redeploy`, and never applies a migration; a migration needs Eric's separate approval.

**Rules that keep it safe.**
- A PR's author never approves it. For a PR that Release Bay authored, Reviewer A and Reviewer B give the counting reviews, and Eric names on that PR, for that SHA, who merges it.
- One merger at a time: Release Bay sequences every merge, at the reviewed head with `verify` green, on Eric's per-PR word for anything self-merge does not cover. Nightly-team auto-merge under rule 15 is separate. Merges are spaced one production build apart.
- A PR is HIGH unless it is clearly LOW or MEDIUM. A reviewer-declared higher tier wins.

**`scripts/release/merge-batch.ts` is the rule-15 per-PR path, not self-merge.** It merges PRs Eric OK'd one by one, as `N:SHA:TIER` with `--eric-ok N:SHA` per PR (echoed in the report and log), one production build apart, SHA-guarded. The tier is the higher of the declared tier and `classifyRisk()` on the changed files. A batch of more than one PR that contains a HIGH is refused before any merge, so HIGH still runs one at a time. LOW/MEDIUM needs one independent APPROVED review (Reviewer A, Reviewer B or Release Bay) at that SHA; HIGH needs Reviewer A and Reviewer B. It does not read `train.ts` approval records and is never a substitute for the self-merge train below. It counts only comments by OWNER, MEMBER or COLLABORATOR accounts (the repo is public), and prints why each other review was ignored. **Review comment format:** a `## Independent review (Reviewer A|Reviewer B|Release Bay)` heading, then `**Head:** \`<full 40-char sha>\`` and `**Verdict:** APPROVED | CHANGES REQUESTED`. The formats already used on past PRs (`### Verdict: APPROVE`, and delta re-reviews stating `**APPROVED.**` or `**My APPROVE carries to this head.**`) are read too.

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

## Evals first (Eric, 2026-12-05)

Every PR that enters review from 2026-12-05 03:44Z must (1) name the eval that proves it (a test suite, oracle, replay or harness suite), (2) record that eval's baseline on main, and (3) show before → after results in the PR body. Reviewers request changes when any is missing. Exempt: docs-only or LOW chores that state 'no eval: <reason>'. PRs already in review before then are grandfathered. The shared eval harness design is pending Eric's approval (docs/agents/evals-first.md, planned).

## The never-list (unchanged, same as the nightly team)

No train, reviewer or agent:
- runs `vercel --prod`, `vercel promote`, `vercel rollback` or `vercel redeploy`;
- runs `npm run migrate -- --go`;
- changes a production env var or flag.

## Changing this policy

This file, `CLAUDE.md`, the switch file and the classifier are all HIGH. They change only with a second reviewer and
Eric's explicit OK.
