# Research mode: job coverage eval set (v3.3, awaiting approval to freeze)

Eric, 2026-12-15: "we keep testing one off research mode ... First it was market reports now action plans. Should I be
creating more evals to test? ... capability statements would be one also."

Until now research mode (Haiku + harness vs Opus) was tested one task at a time: V1-V8 and B1-B7 (gate set), the ten
real customer questions R1-R10, and the action-plan set AP1-AP8. This folder maps **every kind of job research mode
gets** and fills the gaps, so one run says whether Haiku + harness holds up everywhere, not only on the task tested last.

| File | What |
|---|---|
| `jobs.json` | 31 jobs in five groups (find, market, lookup, deliverable, cross-cutting), each with the earlier cases that already test it and its real-usage count (`demand`) |
| `candidates.json` | 175 cases, **DRAFT v3.3**: awaiting Eric's approval to freeze; pinned by SHA-256 in the unit test while under review: not frozen until Eric approves each job's set |
| `src/lib/evals/research-coverage.ts` | the draw, split and size rules, demand weights (`demandWeights`, `weightedPassRate`), plus `customerInput` used by the grader |
| `scripts/eval/research-coverage.mts` | prints the table below, checks the rules, prints case ids for `--only` |

## Coverage (2026-12-15, v3)

Earlier cases were already used to tune the harness, so they count as practice only. "real msgs" is how many real
customer messages of that job reached Ask Mindy from 2026-11-15 to 2026-12-15 (read-only production count Eric ran on
2026-12-15; counts only, no customer text is kept here). 321 customer messages remained after dropping staff, test
and eval-runner accounts (one outside eval-runner account alone sent 1,821 messages; it is not customer demand).
Each job's target is 6 cases plus one per 5 real messages, so the jobs customers use most get the most cases.

| job | group | real msgs (30 d) | target | earlier (practice) | new practice | new held-out | total |
|---|---|---|---|---|---|---|---|
| open-opportunities | find | 30 | 12 | 5 | 5 | 2 | 12 |
| recompetes | find | 1 | 6 | 4 | 1 | 2 | 7 |
| forecasts | find | 8 | 7 | 0 | 5 | 2 | 7 |
| set-asides | find | 4 | 6 | 1 | 5 | 2 | 8 |
| buyers-offices | market | 8 | 7 | 3 | 2 | 2 | 7 |
| spend-trends | market | 7 | 7 | 1 | 5 | 2 | 8 |
| competition-level | market | 1 | 6 | 5 | 2 | 2 | 9 |
| incumbents-competitors | market | 5 | 7 | 4 | 1 | 2 | 7 |
| pricing-rates | market | 3 | 6 | 1 | 4 | 2 | 7 |
| keywords | market | 6 | 7 | 1 | 4 | 2 | 7 |
| teaming | market | 11 | 8 | 0 | 6 | 2 | 8 |
| events | market | 2 | 6 | 1 | 4 | 2 | 7 |
| agency-deep-dive | market | 5 | 7 | 1 | 4 | 2 | 7 |
| contract-vehicles | market | 4 | 6 | 0 | 4 | 2 | 6 |
| market-fit | market | 6 | 7 | 0 | 5 | 2 | 7 |
| acquisition-change | market | 0 | 6 | 0 | 4 | 2 | 6 |
| award-detail | lookup | 3 | 6 | 2 | 2 | 2 | 6 |
| solicitation-reading | lookup | 20 | 10 | 0 | 8 | 2 | 10 |
| contacts | lookup | 8 | 7 | 3 | 3 | 2 | 8 |
| company-check | lookup | 11 | 8 | 0 | 6 | 2 | 8 |
| rules-legislation | lookup | 0 | 6 | 0 | 5 | 2 | 7 |
| market-report | deliverable | 17 | 9 | 1 | 6 | 2 | 9 |
| action-plan | deliverable | 7 | - | 9 | 0 | 0 | blocked |
| capability-statement | deliverable | 13 | 8 | 1 | 5 | 2 | 8 |
| outreach-email | deliverable | 5 | 7 | 1 | 4 | 2 | 7 |
| bid-no-bid | deliverable | 8 | 7 | 0 | 5 | 2 | 7 |
| proposal-support | deliverable | 5 | 7 | 0 | 5 | 2 | 7 |
| saved-search-watch | cross-cutting | 8 | - | 0 | 0 | 0 | blocked |
| sled-boundary | cross-cutting | 4 | 6 | 0 | 4 | 2 | 6 |
| honesty-traps | cross-cutting | 0 | 6 | 0 | 5 | 2 | 7 |
| follow-ups | cross-cutting | 71 | - | 0 | 0 | 0 | blocked |

Blocked for now: action plans (AP1-AP8 are mid-run in #3482; split by the same rule once frozen), follow-ups and saved
searches. Follow-ups are **65% of real messages** (210 of 321) and every saved-search ask was a later turn, so a
multi-turn runner is the next build. Saved searches also write a schedule on the account, so they need a test account
that is cleaned up after each run.

**Pinned for review.** `V3_SHA256` in `research-coverage.ts` pins every case of v3.3 while Eric reviews it; on his
approval only the `status` line flips to FROZEN. Changing a case is a new version. Two cases (RC-OO5, RC-BNB7, buys under $15,000)
carry a `reference`: the $25,000 SAM.gov synopsis threshold, which a good answer may cite while pointing to small past
awards instead of live notices. The grader treats a reference like the customer's words: it grounds figures only.

**Review fixes folded into v3 before running** (independent review at e0b56522c): drift
words pinned (RC-ADD4 fiscal year 2027, RC-AC1 last two years, RC-SA6 fiscal year 2025), and practice cases that
shared an agency and trade with a held-out case moved to another target (RC-AC1 USDA IT, RC-OE5 Georgia furniture
dealer to GSA, RC-T3 Education help desk, RC-BNB1 Arizona landscaping, RC-SR9 VA notice 36C24E27Q0014, RC-F2 Treasury
cyber, RC-ST4 Energy cyber, RC-CC2 Larkspur, RC-ADD5 USACE Mobile; held-out RC-CL1 moved off Navy Virginia, which an
action-plan case uses). Second review (533ac9ba8): RC-AC3 DOT IT, RC-T1 Air Force pest control, RC-AD2 Walter
Reed laundry, RC-PS2 Bureau of Prisons food service, RC-CS3 NPS Florida, RC-BNB6 lab supplies NIH/USDA, RC-E3 DOE
outreach FY2027, RC-ST5 BLM wildland fire, RC-SR6 Forest Service trails, RC-HT7 VA elevators, RC-OO4 Air Force
laptops, RC-PS6 Air Force base operations; held-out RC-T6 Coast Guard vessel repair and RC-BNB7 lab supplies;
RC-CS2/RC-OE3 no longer name Bluefjord (held-out RC-HT4 asks for its UEI). Eric's review 2026-12-17: RC-BNB6 moved
to uniforms (BOP/CBP) off held-out RC-BNB7's NIH lab supplies; RC-PS6 moved to DOE IT off Air Force facilities.

**Multi-turn.** `scripts/eval/app-arm/run.mts` now runs cases with `turns` (or the pool's `follow_up_of`) in one chat
session and grades only the last answer (`src/lib/evals/multi-turn.ts`): evidence is every turn's tool results, an
earlier answer's text is never evidence, a failed earlier turn fails the case, and session cost is unmeasured if any
turn's is. Follow-up and saved-search cases will be a v4 addition for Eric's approval.

**Which grader scores what.** `grade-pooled.mts` scores facts backed by tool results. Four jobs, where a good answer may
need no tools, are marked `grader: "rubric"` with all their cases: `sled-boundary` (must state the federal-only scope,
must not report a federal zero as a state zero, must not invent state bids, must not be penalized for calling no
tools), `capability-statement`, `outreach-email` and `rules-legislation`; plus five writing-only proposal cases
(RC-PS3, RC-PS4, RC-PS5, RC-PS6, RC-PS7). They run and their transcripts are kept, but grade-pooled lists them under `unscored_rubric` and
never scores them until a rubric grader exists (next build, on the action-plan blind A/B judge). Use
`research-coverage.mts --ids practice --grader pooled` for the cases grade-pooled can score.

**Weighted score.** Each job's pass rate is weighted by its share of real messages (`demandWeights`).
`weightedPassRate` also returns `measured_share`, the share of ALL real demand behind the rate (blocked follow-ups,
saved searches and action plans are about 31% today), every unmeasured job whatever its weight, and the jobs with no
real demand (honesty traps etc.) on their own, so a failing zero-weight job stays visible. NaN counts as unmeasured. Jobs with no real
messages in the window (honesty traps, rules, acquisition change) are still run and reported on
their own: they guard against wrong answers, not traffic.

What v3 added from the production mix: solicitation reading 6 -> 10 (real notice numbers), company check 6 -> 8,
market report 6 -> 9, open opportunities 9 -> 12, more product, supply and equipment buyers, small buys under
$15,000 and $350,000 (about 10 real asks), and a new `sled-boundary` job: state, county and school-district asks,
where the answer must say plainly that Mindy covers federal buying, never invent state bids and never report a
false zero (4 real asks).

Before this set, nine jobs had **no** research-mode case at all: forecasts, teaming, solicitation reading, company
checks, rules and legislation, bid/no-bid, proposal support, honesty traps and follow-ups. Capability statements,
market reports and outreach emails had one case each (B5, B1, B7).

## How the cases were made (no hand-picking)

- **Drawn** (30 cases): where the synthetic pool `tests/fixtures/ask-mindy-regression-300.json` already has that kind
  of question, cases are copied verbatim from the mapped category: single-turn only, skipping every prompt an earlier
  research-mode set used, lowest `sha256("research-coverage-v1:draw:" + id)` first. A unit test re-runs the draw.
  A pool prompt is skipped only with a written reason in `jobs.json` (`exclude`): it points at "the open/current
  solicitation" with no number (stops being gradable when that notice closes), its answer changes with the calendar
  ("this year", no fiscal year), it belongs to another job, or it repeats a status mix the job already has.
- **Written new** (145 cases): jobs the pool lacks (forecasts, buyers, competition, pricing, keywords, teaming, events,
  agency deep dives, contract vehicles, market fit, acquisition change, award detail, solicitation reading, company
  checks and all deliverables). Solicitation cases name a real notice number checked in Mindy on 2026-12-15
  (archived notices stay readable). Industry mix: facilities, janitorial and construction are about a quarter of
  the cases; the rest are IT, products and supplies, logistics, health care and professional services. Public federal buyers and public companies
  only; the customer's own company is the fictional Larkspur Field Services LLC (the attached capability statement),
  Bluefjord Mechanical LLC or Harrowgate Facility Services Inc., or unnamed.
- **Held out**: in each job, the two new cases with the lowest `sha256("research-coverage-v1:heldout:" + id)`.
  Held-out cases are measured once at the end, never used to tune. A unit test fails if a split is moved by hand.

## Grading

Same as the gate set: `scripts/eval/mcp-arm/grade-pooled.mts` (pooled facts, decision-critical facts, ungrounded
figures, invented names; judge from another model family). One change, opt-in: `candidates.json` sets
`question_counts_as_customer_input`, so a fact the customer stated in the question ("we're an SDVOSB in Norfolk with
14 employees") is not flagged when the answer repeats it. Files without the flag grade exactly as before.

Not yet graded on quality: the deliverables other than action plans. Next step is a rubric per deliverable
(capability statement, market report, outreach email, bid/no-bid, proposal support) on the blind A/B judge built for
action plans (`src/lib/evals/action-plan.ts`).

## How to run (practice first, held-out last)

1. Practice run: Haiku + harness 3 runs, Opus research 1 run as the reference, on the practice ids
   (`research-coverage.mts --ids practice`). About $12 Haiku + $30-50 Opus at recent per-answer cost.
2. Fix failures offline from the saved traces (loop 2), one fix and one test each.
3. Held-out run once, both arms 3 runs (`--ids heldout`), for the verdict.

## Next sources of cases

- Real research-mode questions from production (read-only, question text only, de-identified, counted by job):
  shows which jobs customers actually ask most, so the set can be weighted. Needs Eric's go-ahead; he runs it.
- Harness- and judge-flagged failures: `scripts/eval/mine-failures.mts` drafts cases from run traces; tag each with a
  job from `jobs.json` before it is promoted.
