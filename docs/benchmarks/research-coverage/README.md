# Research mode: job coverage eval set (draft)

Eric, 2026-12-15: "we keep testing one off research mode ... First it was market reports now action plans. Should I be
creating more evals to test? ... capability statements would be one also."

Until now research mode (Haiku + harness vs Opus) was tested one task at a time: V1-V8 and B1-B7 (gate set), the ten
real customer questions R1-R10, and the action-plan set AP1-AP8. This folder maps **every kind of job research mode
gets** and fills the gaps, so one run says whether Haiku + harness holds up everywhere, not only on the task tested last.

| File | What |
|---|---|
| `jobs.json` | 29 jobs in five groups (find, market, lookup, deliverable, cross-cutting), each with the earlier cases that already test it |
| `candidates.json` | 140 new cases, **DRAFT v2** (after Eric's review): not frozen until Eric approves each job's set |
| `src/lib/evals/research-coverage.ts` | the draw and split rules, plus `customerInput` used by the grader |
| `scripts/eval/research-coverage.mts` | prints the table below, checks the rules, prints case ids for `--only` |

## Coverage (2026-12-15, v2)

Earlier cases were already used to tune the harness, so they count as practice only.

| job | group | earlier | new practice | new held-out | total |
|---|---|---|---|---|---|
| open-opportunities | find | 5 | 2 | 2 | 9 |
| recompetes | find | 4 | 1 | 2 | 7 |
| forecasts | find | 0 | 4 | 2 | 6 |
| set-asides | find | 1 | 5 | 2 | 8 |
| buyers-offices | market | 3 | 1 | 2 | 6 |
| spend-trends | market | 1 | 3 | 2 | 6 |
| competition-level | market | 5 | 1 | 2 | 8 |
| incumbents-competitors | market | 4 | 1 | 2 | 7 |
| pricing-rates | market | 1 | 3 | 2 | 6 |
| keywords | market | 1 | 3 | 2 | 6 |
| teaming | market | 0 | 4 | 2 | 6 |
| events | market | 1 | 4 | 2 | 7 |
| agency-deep-dive | market | 1 | 3 | 2 | 6 |
| contract-vehicles | market | 0 | 4 | 2 | 6 |
| market-fit | market | 0 | 4 | 2 | 6 |
| acquisition-change | market | 0 | 4 | 2 | 6 |
| award-detail | lookup | 2 | 2 | 2 | 6 |
| solicitation-reading | lookup | 0 | 4 | 2 | 6 |
| contacts | lookup | 3 | 2 | 2 | 7 |
| company-check | lookup | 0 | 4 | 2 | 6 |
| rules-legislation | lookup | 0 | 4 | 2 | 6 |
| market-report | deliverable | 1 | 3 | 2 | 6 |
| action-plan | deliverable | 9 | 0 | 0 | blocked |
| capability-statement | deliverable | 1 | 4 | 2 | 7 |
| outreach-email | deliverable | 1 | 3 | 2 | 6 |
| bid-no-bid | deliverable | 0 | 4 | 2 | 6 |
| proposal-support | deliverable | 0 | 4 | 2 | 6 |
| honesty-traps | cross-cutting | 0 | 5 | 2 | 7 |
| follow-ups | cross-cutting | 0 | 0 | 0 | blocked |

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
- **Written new** (110 cases): jobs the pool lacks (forecasts, buyers, competition, pricing, keywords, teaming, events,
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
