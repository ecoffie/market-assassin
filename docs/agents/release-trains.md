# Release trains: risk tiers and self-merge (policy)

Status:
- **Eric decided 2026-11-29**, in Release Bay's chat: "agents merge low and medium risk".
- **Eric approved the CLAUDE.md text 2026-11-30** ("approve the self-merge policy text"). It is in force while the switch is on (see [Switching it on](#switching-it-on)).
- **Narrowed 2026-12-06** (Release Bay, for Eric, #3078): the train ran **LOW only** and MEDIUM needed Eric's per-PR "merge N".
- **Restored 2026-12-06, 9:00 AM ET** (Eric reinstated Max as controller with the 2026-12-03 rules; recorded in [Reviewer A's note on #2983](https://github.com/ecoffie/market-assassin/pull/2983#issuecomment-7463732081)), and restated in Eric's research-program project instructions of 2026-12-10: "LOW or MEDIUM: Max, the release controller, merges after one independent approval and a green verify check." The controller again merges **LOW and MEDIUM** after one independent approval. This matches `CLAUDE.md`'s release-train addition ("LOW or MEDIUM").
- Rule 15 in `CLAUDE.md` is unchanged. Its HIGH requirements and the never-list always win over this policy.
- Role names in rule 15: "Agent 4" (independent review) means **Reviewer A and Reviewer B**; "Agent 5" (coordinator sequencing) means **Release Bay**.
- **Eric, 2026-12-04 ("fold it in"):** the reviewer and release roles below replace the earlier "two Grok reviewers / Max" text. Release authority belongs to the assigned Release Bay controller. Advisory reviews do not count toward approval.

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
| **MEDIUM** | Everything else: product code, API routes, components, any script, non-Markdown docs (some are read by production, e.g. `docs/ops/published-urls.txt`), removed tests, fixtures | One independent review, then the **release controller** merges it with `scripts/release/train.ts --approved-by reviewer`, no per-PR Eric step (restored 2026-12-06). `merge-batch.ts` stays the rule-15 per-PR path and needs Eric's `--eric-ok N:SHA` |
| **LOW** | Markdown docs (not `.github/`, not `docs/ops/`, not the release-authority files) · added or changed colocated test files | A train run by the **release controller** (self-merge, below) |

## HIGH stays whole (an additive-only tier is deferred)

Decided by Eric, 2026-12-03, after an independent review. A proposal to split off a "HIGH-B" tier for additive-only CI-gate and test changes was reviewed and **deferred**. Each case the review listed can weaken a safeguard while looking additive: a workflow step that uses secrets, schedules or deploy tooling; a new skip, `continue-on-error`, `|| true`, `paths-ignore` or global mock; a `package.json` dependency or lifecycle script; an exemption kept in a file that does not match `*allowlist*`. Once those are excluded, what is left is too small to justify a standing approval. It may return only with a definition a reviewer can check mechanically. Until then every PR in the HIGH row follows the HIGH rule above.

On the channel PR the whole HIGH tier is called **HIGH-A**.

**Standing instruction for LOW and MEDIUM:** the release controller merges when the conditions under "Self-merge" hold, without asking Eric, and posts one summary after each batch.

## Who releases (Eric, 2026-12-03; controller updated 2026-12-06)

**Release Bay is the release controller.** Only the session assigned to that role runs trains or merges.

Eric gives release decisions in Max’s Release Bay chat. GitHub `next:*` labels are the work queue. The assigned builder posts the FLIP on the work PR and hands it to `next:max`. Reviewers post their exact-head verdicts on the work PR. Release Bay uses the standing coordination PR #2688 for merge-batch summaries and daily status, with links to the work PRs.

### Who approves

[Advisory reviewers and read-only executors](advisory-reviewers.md) may report findings to builders. Counting reviews come from the independently assigned Reviewer A and Reviewer B roles, or from Release Bay where the tier permits one independent review. A session that built or pushed to the PR, and any reviewer from a model family that helped build it, cannot count. For HIGH PRs built by Gemini (AG-1, AG-2 or AG-3), Reviewer B (Codex) is the second reviewer. While Claude is unavailable, AG-2 (Gemini) is the second reviewer for Builder Codex, mixed Claude and Codex, and Cursor-built HIGH PRs. Reviewer B never reviews Codex-built PRs.

**Cross-LLM review before any merge (Eric, 2026-12-12: "before merge anything must pass by a reviewer from another llm").** No PR merges, on any tier and by any route (the LOW/MEDIUM train, `merge-batch.ts`, a HIGH release, nightly auto-merge, or a session merging on Eric's "merge N"), unless at least one counting reviewer that runs a **different LLM from every model that wrote the PR** has passed it at the exact head being merged. For a Claude-built PR that means Reviewer A (Grok) or Reviewer B (Gemini or Codex), never a Claude reviewer alone. The review comment names the reviewer's model, and the merge record cites that comment. A PR without such a pass waits. This adds to the rules above and below; it replaces none of them.

| Release | Who executes | Eric's part |
|---|---|---|
| Train: LOW and MEDIUM | The release controller, **Release Bay**, with `scripts/release/train.ts`; it verifies production | none per PR |
| HIGH (HIGH-A), one at a time, never on a train | **Release Bay** | his explicit OK on the exact SHA, typed in the Release Bay chat |

**HIGH release, in order.** Release Bay merges only when all of these hold at the exact head:
1. The independent Reviewer A and Reviewer B assigned by Release Bay have each passed it at that head, and no required change is open.
2. `verify` is green on that head and the PR is mergeable.
3. Release Bay has brought the PR to Eric in the Release Bay chat with its number, exact SHA, both review links and the CI link. A new commit voids the request.
4. Eric has said, in the Release Bay chat, to merge that PR at that SHA. An approval relayed by an agent does not count, and a new commit voids it.

Then Release Bay re-reads the head and checks, merges SHA-guarded, waits for production to serve the merge commit, runs the read-only production check, and posts the result on the PR. It never runs `vercel --prod`, `promote`, `rollback` or `redeploy`, and never applies a migration; a migration needs Eric's separate approval.

**The `merge-gate` check (decided by Eric, 2026-12-14; required since 2026-12-21).** `src/lib/release/merge-gate.ts` posts `merge-gate` on each head. It matches the rules above. Eric decided on 2026-12-21 ("Require merge-gate") that it is a **required** check on `main`, after #3553 and #3338 merged while it was red. `docs/ops/main-ruleset.json` records the required checks: `verify` (GitHub Actions, 15368) and `merge-gate` (app `mindy-merge-gate`, 6203594). Eric applies the ruleset in GitHub; agents never change it. If the gate app stops posting, nothing can merge: Eric can turn the ruleset off in Settings → Rules while the app is fixed. A requested review that has not finished blocks at every tier once #3582 merges.
- **LOW, MEDIUM and Eric-only:** `verify` green on the head, no unresolved CHANGES_REQUESTED, and the hard gates below. Nothing else.
- **HIGH:** the same, plus at least two exact-head PASS verdicts from reviewers on **different model families**, where a family that also helped write the PR does not count (the author family is read from `Co-Authored-By:` commit trailers, when there are any). A FAIL or NEEDS CHANGES from any accepted reviewer on the head, or an unresolved Codex P0/P1 on the head, blocks.
- **Verdict formats read** (the first non-blank line of a PR comment): `## Reviewer A (Max, Grok) — PASS @<sha>` (Max's `## Independent Review (Max, Grok) — PASS @<sha>` heading is read as `Reviewer A`, for PASS and FAIL alike), `## Reviewer B (Gemini 4 Neon) — PASS @<sha>` (also `delta PASS`), `Reviewer B (gemini-4-neon) review at <40-char sha>: PASS`, `**Reviewer B (Gemini 4 Neon) — PASS WITH NITS** at \`<sha>\` ([agent run](<url>))` (only that one parenthesised link, labelled exactly `agent run` and targeting an `http://` or `https://` URL, may follow the sha), and the live dispatch form `Reviewer A|B — model: <model> — head: <40-char sha> — verdict: PASS|FAIL|NEEDS CHANGES` (this one needs the full 40-character sha). A short `@` sha, or the sha in the "at `<sha>`" form, counts when it is 7–40 hex characters and prefixes the exact head. The header names the model; Grok, Gemini, GPT/Codex and Claude are the families it knows. Verdicts from Chinese-developed families (Kimi, GLM, DeepSeek, MiniMax, Qwen) are ignored, for or against. A Claude Shipping or poteto report is not a reviewer verdict unless it has the Reviewer A/B header. A PASS counts only in the strict forms above, with nothing after the verdict. A FAIL is read more loosely: any first line from an accepted account that starts with `Reviewer A` or `Reviewer B`, has FAIL or NEEDS CHANGES as its verdict token (any case, `**FAIL**` is fine; the token is the first word after the role or model, whether a colon, a dash or a plain space separates them and whether bold closes before it, optionally after a `verdict`, `review`, `re-review` or `result` label; or it follows `verdict:` / `verdict —` later on the line, or `review at <sha>:`), and carries a sha of 7 or more characters that prefixes the head (backticks fine) blocks, whatever follows it. The word `fail` in a note or a hyphenated word (`fail-open`), or a PASS verdict, never blocks, and a FAIL with no sha is ignored. A FAIL blocks even when its header names no single model family; only a PASS needs a known family. A header that names no family is cleared only by a later verdict from the same reviewer under the same header text, or by a new head. A PASS edited after posting never counts and blocks until the reviewer posts a fresh verdict, because the edit may have turned a FAIL into it. Codex fails closed: a FAIL (edited or not), an unresolved inline comment on the head, or any Codex item on the head that was edited by someone else or whose edit history could not be read blocks (even if no verdict can be read from it), and an edited body never counts as a PASS. An older Codex conversation comment does not wedge a new push: one whose body names only other full 40-character SHAs is ignored (short hex, comment ids and dates never count as a SHA), and one that names none is superseded by a trusted Codex PASS on the head posted after both its creation and its last edit, unless its edit history could not be checked. An untrusted item on the current head always blocks. A comment from an accepted account whose first line names the head (a whole-word sha) and an upper-case verdict word, both outside code (PASS, FAIL, NEEDS CHANGES, NEEDS WORK, CHANGES REQUESTED, ISSUES FOUND) but is not one of the headers above does not count; when a HIGH PR still lacks two families and nothing else blocks, the gate's summary quotes that line (backticks and quotes made `'`) so the reviewer can repost it with a readable header (#3590).
- **Accepted accounts:** `ecoffie` (Max and Eric post as him) and `cursor[bot]` for Reviewer A/B comments, and `chatgpt-codex-connector[bot]` for Codex (its `Codex verdict:` line or native review-state summary counts as the GPT family). An edited PASS never counts; post a new comment.
- **No owner-approval check.** `orbital/owner-approval` is no longer required for HIGH or Eric-only. Eric's approval is his "merge N" in the Release Bay chat, outside GitHub, exactly as step 4 above says.
- **Trust caveat.** `ecoffie` and `cursor[bot]` are shared accounts, so the gate cannot prove which model wrote a verdict or that a reviewer did not also build the PR. The process (Release Bay assigns the reviewers) provides that independence; the gate checks what it can read.
- **Hard gates (Eric, 2026-12-22: "a principle either has a check that exits non-zero, or it is not a merge gate").** Every one runs on the head at every tier, in the same `merge-gate` job (main's copy of the code, reading the PR through the API; it never checks the PR out), and any problem fails the check and the job. A verdict header, a label or a comment cannot waive one. Principles stay in `docs/agents/principles.md`; these are the parts that became code (`src/lib/release/hard-gates.ts`):
  - **No PASS WITH NITS over a P1 or P2.** A reviewer or Codex comment whose verdict says PASS or PASS WITH NITS but states an open P1 or P2 (a heading, a list item or `**P2:**` label, a Codex `P2 Badge`, a `Severity: P2` field) counts as a FAIL until a fresh verdict without it is posted. P3 style comments stay nits. A count ("0 P1, 0 P2"), "P2: none" and a recap marked fixed or resolved are not findings, and neither is code in a span or fence (`openPriorityFindings`, `merge-gate.ts`).
  - **Proof (Principle 2, 10).** The PR body has exactly one `## Proof` section with a `Head: <40-character sha>` equal to the PR head, and at least one fenced `$ <command>` with its verbatim output and an exit marker, one of them `# exit 0`. Checklists, prose, placeholder output (`...`, `(omitted)`) and a block stamped with an older sha fail. `node scripts/proof-block.mjs "<command>" ...` prints the block from a clean, committed head. Proof may instead sit in a file named `Proof file: \`path\``, which may carry an earlier stamp only when nothing but that file changed since (`proof-gate.ts`). The gate checks the shape and the stamp; it cannot prove the output was really produced by the command, so the independent reviewer still reads it.
  - **Self-review (Principle 10).** Exactly one `## Self-review`, stamped with the head, as `node scripts/self-check.mjs` prints it on that commit: every trap the diff touches listed with a non-blank `Answer:`, every file with added decision branches named, or the line "No known trap matched this diff" (`self-review-gate.ts`). A section copied from an older commit fails, and the next push makes the old one stale, so regenerate both after the last commit.
  - **Body claims (Principle 8).** Every repo path the body names must exist at the head (`(planned)` lines and files the PR removes are exempt). A claim written as `` `<full/path>` mentions|uses|exports|does not mention|does not use `<symbol>` `` is run against the file at the head (code only, comments ignored) and fails when false. A prose absence claim about a file ("reads the DB only, no award lookup") needs a true `does not mention`/`does not use` line for the same file, or it fails (`body-claims.ts`). That is how #3630's "find-opportunities.ts ... no award lookup" would have failed while the file calls `usaspendingCompetitionLookup`.
  - **Notice paths (Principle 11).** When the diff touches a path in `scripts/ma-skill-registry.json` `noticeVerify` (or anything named notice-verify), the canonical `fixtureProblems()` runs on the touched fixture, or on every frozen fixture when the checker, prompt or tests changed. A `must_quote` that is not in its `notice_text` fails (`notice-gate.ts`). A quote in a PR body or draft is not read by this gate; check those with `.cursor/skills/notice-verify/SKILL.md`.
  - **A gate that cannot run fails.** A file that cannot be read, a registry that cannot be loaded or an API error is a problem in the summary, never a pass.
  - **Undraft.** GitHub has no server-side veto on "Ready for review", so `.github/workflows/undraft-guard.yml` (started by `merge-gate-on-review.yml` on `ready_for_review` and on a PR opened or reopened as ready, running main's code) puts a PR back to draft, with a comment, when `verify` or `merge-gate` (the required checks in `docs/ops/main-ruleset.json`) is red on its head, or still not green after 15 minutes. `.cursor/hooks/guard-undraft.sh` stops an agent's `gh pr ready` earlier with the same reason (`scripts/release/undraft-guard.ts --check <pr>`, exit 10 for "stays in draft"; the hook allows when the checkout has no `node_modules/.bin/tsx`). #3627 left draft at fbb5dd80 while Codex's P1 had `merge-gate` red.
- **When it re-runs.** On a push, label change (for example `eric-only`) or edit through `merge-gate-on-review.yml`, which dispatches the default-branch workflow, on a review, and on a comment by the accounts above. There is no `pull_request_target` trigger (it was `startup_failure` on every run from 2026-12-11).

**Rules that keep it safe.**
- **One builder per PR head (Eric, 2026-12-21).** Before any session or agent builds on, pushes to, or dispatches a builder to an open PR, it comments `/claim <holder> [minutes]` (default 60, max 240) and waits for the `pr-claim` bot's reply. `Granted` or `Renewed`: build. `Refused`: another builder holds that head, so do not start or dispatch a second one. A claim covers the head it was granted on: any push ends it, so re-claim after pushing. `/release <holder>` frees it early; `/claim-status` reads it. Decisions are made one at a time per PR by `.github/workflows/pr-claim.yml` (`src/lib/release/pr-claim.ts`), and only that bot's comments count as records, so a claim cannot be forged by a session posting as the shared account.
- A PR's author never releases it. **Pending Eric's decision:** who releases a PR that Release Bay authored. Until he decides, such a PR waits. An exception is allowed only when Eric states it, on that PR, for that SHA.
- One merger at a time. Release Bay is the only merger. **Hold:** it never starts a per-PR merge (a HIGH release, or a MEDIUM `merge-batch.ts` run) while a train is still waiting on its production verification, and never starts a train while a per-PR merge is still waiting on its production verification. Each waits until the other's deploy is verified (or has failed and been handled). It posts on the channel PR when a train starts and when its deploy is verified. Merges are spaced one production build apart.
- A PR is HIGH unless it is clearly LOW or MEDIUM. A reviewer-declared higher tier wins.

**`scripts/release/merge-batch.ts` is the rule-15 per-PR path, not self-merge.** It merges PRs Eric OK'd one by one, as `N:SHA:TIER` with `--eric-ok N:SHA` per PR (echoed in the report and log), one production build apart, SHA-guarded. The tier is the higher of the declared tier and `classifyRisk()` on the changed files. A batch of more than one PR that contains a HIGH is refused before any merge, so HIGH still runs one at a time. LOW/MEDIUM needs one independent APPROVED review (Reviewer A, Reviewer B or Release Bay) at that SHA; HIGH needs Reviewer A and Reviewer B. It does not read `train.ts` approval records and is never a substitute for the self-merge train below. It counts only comments by OWNER, MEMBER or COLLABORATOR accounts (the repo is public), and prints why each other review was ignored. **Review comment format:** a `## Independent review (Reviewer A|Reviewer B|Release Bay)` heading, then `**Head:** \`<full 40-char sha>\`` and `**Verdict:** APPROVED | CHANGES REQUESTED`. The formats already used on past PRs (`### Verdict: APPROVE`, and delta re-reviews stating `**APPROVED.**` or `**My APPROVE carries to this head.**`) are read too.

## Self-merge (LOW and MEDIUM)

Eric's 2026-11-29 "agents merge low and medium risk" (briefly narrowed to LOW on 2026-12-06, restored the same day): the
train merges **LOW and MEDIUM** PRs with no Eric step. It does **not** mean the author runs the merge.

**Who runs it.** Only **Release Bay** runs
`npx tsx scripts/release/train.ts <PR:SHA:TIER> --approved-by reviewer` (TIER is LOW or MEDIUM). There is no scheduled controller unless Eric
re-enables one. Never an authoring session, never a raw merge.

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
   - tier matching the pin (LOW or MEDIUM).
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
