# Known traps: the mistakes reviewers keep finding

Built 2026-12-20 from the 116 Codex review findings on 33 PRs between 2026-12-14 and 2026-12-20 (#3338 to #3537),
read together with the Gemini 4 Neon and Claude reviews on #3411, #3485, #3500, #3506, #3527 and #3534. Each trap
below is one kind of mistake that came back more than once. Read this before writing code, and run the pre-review
self-check before you ask anyone to review.

| Trap | Findings | PRs |
|---|---:|---|
| [T1 exemption-too-broad](#t1-exemption-too-broad) | 26 | #3482 #3485 #3487 #3489 #3491 #3508 |
| [T2 wrong-population](#t2-wrong-population) | 19 | #3338 #3375 #3438 #3445 #3446 #3487 #3506 #3509 #3520 #3523 #3525 #3527 |
| [T3 resume-and-cache](#t3-resume-and-cache) | 15 | #3477 #3484 #3500 #3522 #3534 |
| [T4 record-identity](#t4-record-identity) | 15 | #3338 #3364 #3477 #3511 #3534 |
| [T5 parsing-edge-cases](#t5-parsing-edge-cases) | 15 | #3364 #3484 #3502 #3512 #3516 |
| [T6 failure-read-as-none](#t6-failure-read-as-none) | 11 | #3364 #3482 #3502 #3510 #3522 #3527 #3537 |
| [T7 incomplete-guard](#t7-incomplete-guard) | 8 | #3438 #3468 #3477 #3493 #3517 |
| [T8 twin-drift](#t8-twin-drift) | 7 | #3485 #3492 #3496 #3502 #3522 |
| [T9 summary-claims-unchecked](#t9-summary-claims-unchecked) | 1 (Eric, 2026-12-20) | action-plan forensics (11a) |

## Pre-review self-check (every PR, before requesting Codex or any reviewer)

1. Run `node scripts/self-check.mjs`. It runs the same pre-push gate as `git push` (tsc, every static audit, the
   changed-scope unit tests), eslint on the files you changed, and lists the traps below that your diff touches,
   with any added line that matches a trap pattern. Fix every finding. Note: `node scripts/self-check.mjs --traps-only --committed`
   is also enforced automatically in `.githooks/pre-push` (step 7e) and CI `verify` (`Repeated-mistake guards`), so
   trap hits, S1 state-matrix gaps, S3 untested branches, and S4 broken doc CLI commands hard-block pushes and PRs.
2. For each trap and added branch it lists, answer its questions in writing, in the PR body, under `## Self-review`.
   "Not applicable" needs a reason.
3. Run a **fresh-context adversarial pre-review** using `.claude/agents/adversarial-reviewer.md` (pass ONLY the diff
   and producer files, never your own reasoning) to attack partial-null rows, real corpus IDs, end-to-end CLI piping,
   and every added branch. Same-session self-review has confirmation bias; a branch no test reaches is where reviewers
   find bugs.
4. Code that reads tool output: meet S1 below. A new or changed check: meet S2 below. New logic in `src/lib/` or
   `scripts/eval/`: meet S3 below. Documented CLI commands: meet S4 below. After any review revision: meet S5 below.
   Research plans or SQL: meet S6 below. A true/false/unknown matcher: meet S7 below. Read EVERY finding of a review
   (all inline comments at that commit) before replying, and fix them in one push.
5. Only then ask for cross-LLM review. Codex and Neon are the second pass, not the first.

When a reviewer still finds something: fix it, add the counterexample as a test, and if it fits no trap here, add a
trap (or a check) in the same PR so it cannot come back.

### Two habits (Eric, 2026-12-21)

- **Restate the job in one sentence before answering.** If the restatement is wrong, stop and fix it before doing any
  work.
- **When something is made up, fix it with one line in the source or one fail rule.** Never answer it with a longer
  lecture in the next prompt. The document is the memory. A longer lecture is how you get a confident sentence the
  source never said.

### S1 Tool-output state matrix (enforced by `scripts/self-check.mjs`)

Code that reads a tool's output (`_meta`, `result_state`, `ignored_args`, `recordKeys(`) gets a test for EACH tool it
reads, built from the real payload shape in that tool's source (not a shape you remember), for every state the tool can
return:

| State | Example (find the real one in the tool's source) |
|---|---|
| ok | rows returned, `result_state: 'results'` |
| empty | `result_state: 'none_found'`, horizon `status: 'empty'` |
| error | `{ ok: false, error: 'sam_unavailable', count: 0, items: [] }`, which the contract annotates `none_found` |
| partial | non-empty `ignored_args`, `filter_not_applied`, `coverage: 'partial'` / `coverage_gaps` |
| timeout | `degraded: true`, `status: 'unavailable'`, `narrowed_search` (re-ran over fewer columns) |

The self-check fails when a diff adds such a reader and its tests show none of a state. The tests must also name each
tool's row array and id fields as that tool writes them. `record-keys.unit.test.ts` checks every named array against
its producer's source. Waive only with a `// state-matrix-ok: <why>` comment in that file (a waiver anywhere else does not count). Why: on #3539 Codex passed a head where a SAM
outage, a partial-coverage forecast search, an unsearched award lookup and a timed-out search all read as 0.

### S2 New checks: measure the whole repo first

A new or changed scan, lint rule or audit runs over the WHOLE repo before review, and the PR body reports its hit
count with samples (`node scripts/self-check.mjs --repo-scan` prints the table and runs on its own when
`scripts/self-check.mjs` or `scripts/audit-*.mjs` changes). Read the samples. Hits on code that is not a bug are false
positives: narrow the pattern, or say why the count is expected. Also run the check from the primary checkout and
from a linked worktree, and through a symlinked path. Why: on #3539 Neon found `.catch(() => null)` (245 uses),
`modules.sort()` and a 183,584-file sweep of `.worktrees/`, none of which a diff-only test exercised.

### S3 Changed-branch test check (enforced by `scripts/self-check.mjs`)

Every non-test file in `src/lib/` or `scripts/eval/` that adds decision branches (`if`, `case`, `catch`, ternary) is
listed under `Added decision branches` in `## Self-review`, and fails the check if it has neither a sibling unit test
nor a test in the same diff (a test named for that file, in its folder or `tests/unit/`). Waive per file, only with a
`// branch-tests-ok: <why>` comment inside that file; a waiver elsewhere in the PR does not count. When writing tests for boolean/tri-state helpers,
cover partially populated rows (`countryOnly`, `cityOnly`, `stateOnly`, empty array) — not just full objects and `{}`.

### S4 Documented CLI commands must actually run (enforced by `scripts/self-check.mjs`)

Every CLI command added to docs or comments must be executed verbatim before review. `scripts/self-check.mjs` flags
`node <path>.mts` whenever the target `.mts` file uses extensionless relative imports or `@/` aliases (which fail under
bare `node` with `ERR_MODULE_NOT_FOUND` and require `npx tsx`). When one script's `--json` output feeds another, add a
test that pipes the real producer output into the real consumer.

### S5 Revision propagation sweep (every review revision)

When a review fix introduces, narrows or renames a term, exclusion, tier or threshold (for example, narrowing "headline"
to contracts only, adding `v1_overlap`, or adding an `n >= 10` median gate), grep the entire modified file(s) for every
occurrence of the changed and related terms (`headline`, `median`, `excluded`, `unknown`, `decided`, `vehicle`, counts
lists, cross-references like "next point") and re-read the whole changed document top-to-bottom once before replying ready
for re-review. Why: on #3542 every item in review 2 came from local edits in review 1 that did not propagate to sibling
sections of `plan-v2.md`.

### S6 Research plans and SQL

`scripts/self-check.mjs` does not check plan prose (it only scans `.md` for S4 CLI commands). Any PR adding or editing `docs/research/**/plan*.md` or `*.sql` must
pass the Plan & SQL freeze gate in `.claude/skills/research-study/SKILL.md` (truth table, explicit metric tuples,
deterministic tie-breakers and anti-join holdouts, code-before-data order of work) and include the 3-counterexample trace
in `## Self-review`. Why: on #3542 the same traps (T2 wrong-population, T6 failure-read-as-none, T7 incomplete-guard,
T8 twin-drift) recurred in prose and SQL outside the code scanner.

### S7 Unknown-matrix tests (enforced by `scripts/self-check.mjs`)

A reader, classifier or matcher that answers true / false tests missing fields, partial detail (state only, city
only, country only, a city-only label) and unknown values, and those come back `null` / unknown, never `false` or 0.
The self-check fails a function returning `boolean | null` whose tests never expect `null` (waive with a
`// unknown-matrix-ok: <why>` comment in that file). A function returning plain `boolean` over data that can be missing
should return `boolean | null` instead. Why: #3547's `workIsIn` said "not in Florida" for a US award with no state
reported (Neon).

## T1 exemption-too-broad

**What happens.** A filter that suppresses a violation (a name-grounding exemption, a "zero is fine here" rule, a
"denial is not a claim" rule) fires in cases it was not written for: across sentence or list boundaries, on company
names that look like category words, answer-wide when it should apply to one claim, on facts the question itself
supplied. 20 of the 26 were in one file, `src/lib/ask-mindy/harness/name-filters.ts` (#3489).

**Rule.** Every exemption gets a negative test: the closest input on which it must NOT fire. Scope it to the smallest
unit (one claim, one entity, one sentence), never the whole answer.

**Ask yourself.** What is the nearest case where this exemption would hide a real violation? Is there a test for it?
Does it cross a `.`, `,`, `;`, `and`, a list item or a table cell?

## T2 wrong-population

**What happens.** The rows are filtered after a cap (`limit`, page, top-N), so the cap was spent on rows the filter
then removes (#3506, #3520). A metric counts the wrong rows: test-mode events, email clicks as product use, non-trial
purchases in a trial rate, inferred values treated as customer-chosen (#3438, #3446, #3523, #3506), or two populations
measuring different things pooled into one rate (#3542). In SQL on live tables, `OFFSET` across time or `DISTINCT ON`
without a unique tie-breaker shifts the population between runs (#3542).

**Rule.** Filter before you cap or rank (`scripts/audit-rank-then-filter.mjs` covers the SQL case). For every count,
write down the population in one sentence and check every source of rows against it. Never pool rows with different
underlying measurement fields into one rate, never use time-separated `OFFSET` for disjoint samples, and end every
`DISTINCT ON` / `ORDER BY` with a provably unique tie-breaker.

**Ask yourself.** Is there a `limit` before my filter? Which rows can enter this count that are not the thing named?
Which provenance (customer-chosen vs inferred) does this value have? Does every `DISTINCT ON` / `ORDER BY` break ties on
a unique key, and could live-table drift shift an `OFFSET`?

**Place of work (#3544).** A place match read the company's address: a Florida company doing the work in Alabama was a
"Florida lead", because `search_past_contracts` rows carry `recipientState` beside `popState` and a key-name pattern
(`/(city|state|…)/`) matched both. The same check missed `get_buying_offices` work places, which are in `top_places[]`,
not scalar `city` / `state`. Rule: match a row to the customer's place only through `placeOfWork()` / `workIsIn()` in
`src/lib/records/place-of-work.ts`. It reads each tool's place-of-performance fields by name, returns `null` (unknown,
never "elsewhere") for a tool with no work place, and its tests fail when a producer renames a field. Enforced:
`node scripts/self-check.mjs` flags, in harness / chat / eval / records code, a line that reads a recipient, vendor,
company, incumbent or office state or city next to a place match, and any `city|state` key-name pattern.

## T3 resume-and-cache

**What happens.** A retried or resumed run forgets what earlier attempts cost (#3522, #3534); a saved result is reused
after its inputs changed (#3484, #3500, #3522, #3534); a resumed run overwrites changes made since the failure (#3477).

**Rule.** Reuse the shared helpers: `alreadySpent` and `carryAttempts` in `src/lib/evals/pooled-grading.ts` for cost,
and a hash of every input plus the grading logic version (`GRADING_VERSION` in `src/lib/evals/action-plan.ts`)
stored with each cached result. A failed attempt's cost is unknown (`null`), never 0.

**Ask yourself.** If this run dies halfway and is restarted with different flags, what does it reuse, and is that
still valid? Where are earlier attempts' costs kept?

## T4 record-identity

**What happens.** One record counted twice (a notice with both `notice_id` and `solicitation_number`; a task order
whose USAspending key embeds the parent PIID), a nested record counted as a row (successor candidates, `parent_award`),
a UEI read as a record id, a correction attached to the wrong action (#3364, #3534).

**Rule.** Use `recordKeys()` in `src/lib/records/record-keys.ts` for "which records did this tool call return": one
key per top-level row, reposts grouped by `procurement`, unavailable horizons reported as unknown. Do not write
another id extractor. For ids inside answer TEXT, the grader's `extractIds` in `src/lib/chat/eval/grade.ts` is the
shape the graders use.

**Ask yourself.** Can one record produce two keys here? Can a nested object add a key? Is a UEI or a parent id in
the set?

## T5 parsing-edge-cases

**What happens.** Hand-written parsers miss lower case (`r699`), a trailing `?`, comma or space delimiters, two-letter
or letter-only PSC prefixes, compact vs hyphenated contract numbers, numbers sorted as strings (`10` before `9`),
fractions (#3364, #3484, #3502, #3512, #3516).

**Rule.** Write a table test with the variants before you write the regex: case, trailing punctuation, each delimiter,
shortest and longest valid form, compact and hyphenated, a neighbouring marker ("NAICS 56 and PSC R6"). Sort numbers
as numbers. Never put two quantifiers that can take the same character side by side when either may be empty
(`\s*[*_\s]*`, `(?:#+\s*)?[*\s]*`, `[*\s]*[:-]*[*\s]*`): a long run of spaces then backtracks quadratically or
cubically (the merge-gate reviewer headers took seconds on 2,000 spaces). Make each optional piece a group that starts
with a literal (`[*\s]*(?:[:-]+[*\s]*)?`), and add a timing test on 20,000 spaces.

**Ask yourself.** Which of those variants does my test table have? Can two adjacent quantifiers in my regex share a run?

## T6 failure-read-as-none

**What happens.** A failed or timed-out lookup returns an empty list, so the caller reports "not found" (#3510,
#3537). A truncated excerpt is read as "the id was never there" (#3502, #3527). A failed grade or extraction counts as
a pass or drops out of the denominator (#3482, #3522).

**Rule.** CLAUDE.md rule 5: unknown is never zero. A failure returns or records `unknown` / `null` / an error, never
`[]`, `0`, `false` or "none found". Truncated evidence is incomplete. Every denominator counts the cells that could
not be graded as ungraded.

**Ask yourself.** What does the caller see when this call throws, times out, or returns a cut excerpt? Is it
different from a real empty result?

## T7 incomplete-guard

**What happens.** A safety check that covers the common path but not its fallback: a timeout on the first call but
not the retry (#3438), the oldest successful CI run read instead of the newest (#3517), a kill switch one job ignores
(#3517), a write not verified after it ran (#3477).

**Rule.** List every path that reaches the guarded action (fallback, retry, resume, second workflow) and test each.
After a write that matters, read back and check it. When a PR gates behaviour on a stored field, list every
writer and reader of that field across the repo, not only the files in the diff: on #3506 the nightly job that
overwrote confirmed agencies and the workspace seed were both outside the diff. Pin the writer list in a test
(`src/lib/profile/agencies-writers-inventory.unit.test.ts` is the pattern). Check the scan in both directions (every
classified file is still found), and let it see a const table name and SQL, not only a literal. Put the guard in the
write itself (a filter on the stored field), not only in an earlier read. Drop a guard on fallback only for the exact
error that proves it unnecessary (a missing column proved by a read), never for any error that mentions the field
(#3588: `src/lib/profile/agencies-write-guard.ts`).

**Ask yourself.** Is there a second way to reach this action that skips my check? Who else writes this field?

## T8 twin-drift

**What happens.** Two copies of one rule disagree: an offline replay that parses differently from the route it
replays (#3502), a grader that does not know a new output form (#3496), saved files that match another script's
input pattern (#3522), state that matches by message count instead of turn id (#3492).

**Rule.** One implementation, imported by every caller (CLAUDE.md rule 9 for app and MCP). When a replay or grader
must mirror production code, import it; if that is impossible, add a parity test on the same inputs.

**Ask yourself.** Is there a second place that does the same thing? Did I change both, or better, make one call the
other?

## T9 summary-claims-unchecked

**What happens.** A results summary states something the per-run rows do not support. The action-plan report said
Haiku never found the Tampa VA janitorial contract (36C24823P0010). The 11a forensics showed one run had retrieved
it and left it out of the plan. The cause: `coverage-diff.mts` labelled a record "never retrieved" in every RUN that
lacked it and summed those labels over run pairs, and the summary read the sum as a count of records. The same
report also counted UEIs and dates as leads, and it missed that 85 of 117 retrieved-but-unused records (73%) came
from two tools. That share is the finding that decides what to build.

**Rule.** Every results report (benchmark, forensics, eval or study) passes this checklist before anyone reads it:
1. Check each claim against the per-run rows. "Never found" means no run retrieved it, which
   `assertNeverFound()` (`src/lib/evals/miss-forensics.ts`) proves. A cut result means unknown.
2. Count per record across runs, not per run pair. Say which one each number is.
3. Count what you excluded and say so: company ids (UEI, DUNS, CAGE), dates, fiscal years and industry codes are not
   records or leads.
4. Name the largest share (top tools, top questions, top cause) with its percentage. One or two causes usually explain
   most of a gap.
5. Say what the data does not justify building. Example: 2 suspected tool failures in 278 omissions do not justify
   rebuilding a search tool.

**Enforced.** `npx tsx scripts/eval/report-lint.mts <summary.md> <data.json>` (data.json may be `coverage-diff.mts --json` output as is) fails a summary that:
- calls a record never found when a run retrieved it, or when a cut result means it is unknown;
- has no exclusions line or no "not worth building" line.
`coverage-diff.mts --json` emits its `report_data`. Point 4 (the largest share) is not linted: read it from the
table and the reviewer checks the sentence. The self-check flags eval code that adds up per-run fate labels, or
that defines its own record-id regex.

**Ask yourself.** If someone opens the per-run rows, does every sentence of my summary survive? Did I count records or
labels? What is the biggest share, and what does it rule out?
