# Improvement loop mechanics

The hands-on steps for one improvement item, from duplicate check to live check. It is the repo's mechanics for bug fix, feature, eval and shipping work done under the Mindy principles (`docs/agents/principles.md`).

**How to think** (autonomy, principles, when to stop) is `docs/agents/principles.md`; engineering habits are the **poteto-mode** skill. **Who may release** is `CLAUDE.md` rule 15 and `docs/agents/release-trains.md`, and **who works** is `docs/agents/engineering-workflow.md`. All of those win over this file. Gate internals: `docs/agents/prepush-gate.md`. Worktrees and the stash: `docs/agents/release-and-worktrees.md`.

## 1. Before you build: is it already built?

Two sessions built the same eval harness on 2026-12-12; one PR was thrown away. Search first:

```bash
gh api "repos/ecoffie/market-assassin/pulls?state=open&per_page=100" --jq '.[] | "\(.number) \(.head.ref) \(.title)"' | grep -i <topic>
gh api "repos/ecoffie/market-assassin/pulls?state=closed&sort=updated&direction=desc&per_page=50" --jq '.[] | "\(.number) \(.merged_at) \(.title)"' | grep -i <topic>
git fetch origin main && git ls-tree -r --name-only origin/main | grep -i <file you would add>
```

- If it exists or is in flight, say so and stop.
- Read the living record CLAUDE.md "In-flight work" points to. A frozen item is not reopened without a production defect.

## 2. Worktree

- `.claude/worktrees/<slug>`, branched from a freshly fetched `origin/main` (`.cursor/rules/ship-after-fix.mdc`).
- Link env with `npm run env:link-worktree -- <worktree>` only.
- Use absolute paths.

## 3. Red on main, without the shared stash

The stash stack is shared by every worktree and session, and a pop can take another session's changes. Instead:

1. Commit your work.
2. `git checkout origin/main -- <source files only>`
3. Run the new tests: they must fail. Record the count, e.g. "5 of 7 fail on main; the 2 that pass are controls".
4. `git checkout HEAD -- <source files only>`

Rules:
- Never revert the test file too; that proves nothing.
- Add at least one control test that must not change.
- Test data stays synthetic: `.invalid` or the internal domain.
- No near-now date literals. `node scripts/audit-test-clock.mjs` must pass; inject a fixed `new Date('…')` instead.

## 4. Before you push

**Every producer of the output.** The most repeated review finding (8 PRs in 3 lanes, 12-05 to 12-12) is a fix that reaches one path while another path producing the same output stays broken: a fallback, a second generator, a client copy. `CLAUDE.md` rule 9 covers app vs MCP; this covers everything else.
- Name the output, then search for every producer: `git grep -nE "export (async )?function <verb>[A-Za-z0-9_]*<Output>[A-Za-z0-9_]*" origin/main -- src scripts` (use `[A-Za-z0-9_]`, not `\w`: with `-E`, macOS treats `\w` as a literal `w`), plus the writers of its table or file and the callers of its fallback.
- Fix each one, or say in the PR's **Other producers of this output** field why it needs no change.
- Example: #3292 first grounded dates only in `generateWeeklyBriefing`. At that head (`5b060f75f837`), `git grep -nE "export (async )?function generate[A-Za-z0-9_]*(Briefing|DeepDive)[A-Za-z0-9_]*" 5b060f75f837 -- src/lib/briefings/delivery` returns:
  ```
  src/lib/briefings/delivery/ai-briefing-generator.ts:159:export async function generateAIBriefing(
  src/lib/briefings/delivery/generator.ts:74:export async function generateBriefing(
  src/lib/briefings/delivery/llm-router.ts:223:export async function generateBriefingJson(
  src/lib/briefings/delivery/weekly-briefing-generator.ts:292:export async function generateWeeklyBriefing(
  src/lib/briefings/delivery/weekly-briefing-generator.ts:505:export async function generateWeeklyDeepDiveFromContracts(
  ```
  The last line is the production weekly path the review found unfixed.

- `npx vitest run <every touched dir>`
- `npx tsc --noEmit -p tsconfig.json`
- `node scripts/audit-test-clock.mjs`
- For a CLAUDE.md change: `node scripts/audit-claude-md.mjs`. The whole root is near its 35,000-char budget.
- Tier floor from `src/lib/release/risk-tier.ts`. Declare higher when it misses: a change to what customer data is stored or sent is HIGH even when the paths read MEDIUM.

Push: `git -c core.hooksPath="$PWD/.githooks" -c push.negotiate=true push origin HEAD:<branch>`, one push at a time.
- Never `--no-verify`.
- Merge main in; never rebase or force-push.
- A blocked gate writes its logs to `/tmp/mindy-prepush/<worktree>-*/`.

## 5. Gates and traps that have bitten

| Trap | Do instead |
|---|---|
| `.limit(2000)` on PostgREST returns 1,000 rows silently | Page with `.range()`, or read one page and say so |
| `sendOpsAlert` failing silently | It returns `{ ok }` and never throws: check it and report an undelivered alert |
| A helper exported from a Next route file | Breaks `next build`. Route files export handlers and `runtime` / `dynamic` / `maxDuration` only; logic lives in `src/lib` |
| A cron route trusting `x-cron-dispatch` | Only `Authorization: Bearer $CRON_SECRET` authorizes |
| An LLM call with no `tool` tag | CI fails it (`llm-usage-tags.unit.test.ts`); name the feature |
| A reply cut off at the token limit used as complete | Treat it as a logged failure (`src/lib/llm/truncation.ts`) |
| A failed read shown as empty or zero | Report `incomplete` / `unknown`. An ungraded case is never a pass; an unpriced call is never $0 |
| A file edit through a complex shell heredoc | Can be refused by the safety check; use the Edit and Write tools |

## 6. Draft PR

- Create it over REST (GraphQL is unavailable): `gh api repos/ecoffie/market-assassin/pulls -f title=… -f head=<branch> -f base=main -F draft=true -F body=@<file>`.
- The body follows `.github/pull_request_template.md`: Owner · Reviewer · Tier · Problem · Root cause · Fix · Other producers of this output · Proof (with the red-on-main count) · Risk · Production verification.
  - Add **BLOCKED for Eric** with the exact SQL or command when a production write is needed, such as a `cron_jobs` row.
  - Add a before → after table when there are several sites.
- No customer names or emails. The repo is public.
- A stacked PR sets `base` to the parent branch and says "merge #N first".

## 7. Review and the release thread

- A PASS at the exact head from a reviewer from another model family. HIGH: two, plus Eric's "merge N".
- FLIP on #2688:

  ```
  Release Bay — FLIP #<N> <full head SHA> <TIER>
  Codex pre-check: pending (Release Bay)
  ```

  Copy the SHA from `git rev-parse HEAD`; never type it. A wrong one has been posted.
- A new head means a new FLIP and a re-review.
- A superseded PR gets `SUPERSEDED #N: <reason>` on #2688 and is closed with a comment naming what replaces it.
- An owner decision goes on #2688 as `DECISION FOR ERIC: …`.
- Fix review nits that change behaviour in the same PR.

## 8. After merge

- The serving SHA contains the merge (`git merge-base --is-ancestor <merge> <serving-sha>`), and `npx tsx scripts/release/prod-check.ts <N>` passes.
- Re-run the step-1 reproduction and record before → after.
- `git worktree remove <path>`.

## POTETO truth record (customer-visible claims)

POTETO is the repo's truth-record format, `docs/engineering/poteto-*-truth-*.md`. It is not Potato v1, which is closed.

For a claim a customer sees (an incumbent, a section, a date, a figure, a share preview):

1. One truth rule, stated first: "No customer-visible X survives unless it can be verified against Y."
2. What Mindy actually holds, measured.
3. Production before, frozen (`scripts/acceptance/fixtures/`).
4. An independent, deterministic verification method. Not a second LLM.
5. Reproduced failures vs prior claims.
6. Root causes: the pipeline trace.
7. The fix, copying the gold master where one exists.
8. Before → after on the gold master, plus controls that must not change.
9. Deliberately unresolved: the honest bounds.
10. Live acceptance `scripts/acceptance/poteto-<topic>.mts`, then the REPAIR-LEDGER row, then FROZEN after the hosted check passes.
