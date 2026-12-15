# P4d plan: our own fact-checker, built around Mindy's code name check (frozen 2026-12-15, before any held-back score)

P4, P4b and P4c bought off-the-shelf checkers (GLiNER alone, HHEM, MiniCheck, Granite Guardian 3.3, Lynx) and none met
the bar: they judged whole answers against 6-16K tokens of tool JSON. Eric (2026-12-15): build our own solution around
small models instead of expecting one to work out of the box. P4d does that: code does the work it can do exactly, and
the small model only answers one narrow question about what code leaves over. CPU, $0, no training.

## Data and split (fixed before any checker code)
- The P4 answer set: archived T7 answers with at least one tool call (369; 74 with a judge-listed invented entity) plus
  the 18 harness-pilot answers. Labels = the pooled judge's `invented` list, as in P4. Loader `p4d_data.py`.
- Split by QUESTION so no question's names leak: held back = the 2 of the 7 T7 questions with the lowest
  sha256("p4d-heldout:" + id) = **B2 and B3**, plus all 18 pilot answers. Build = B1, B4, B5, B6, B7.
- Build: 248 answers, 43 invented. Held back: 139 answers, 32 invented. Only counts of the held-back file were read.

## The checker (frozen)
1. Extract: Mindy's name-family checks on main (`nameViolations`, `groundingViolations`, `unsupportedIds`,
   `ungroundedVehicles`), grounded on tool results + question + attachment, exactly as `claimViolations` does.
2. Drop junk (code, `p4d_checker.mts`): `category` (kind-of-work phrase with no organisation head), `title` (document
   title made of grounded or generic parts), `orderfree` (every word in one evidence field of 200 characters or less),
   `shout` (all-caps word inside a run of three all-caps words). `salutation` is OFF: on build it lost 3 caught answers
   for 4 fewer false alarms.
3. Look up: `alias` (2023/2025 installation renames, e.g. Fort Liberty = Fort Bragg).
4. Small model on leftovers only (`p4d_leftovers.py`): `urchade/gliner_large-v2.1` (Apache-2.0, rev abd49a1f,
   base DeBERTa-v3-large, Microsoft, MIT; clean-room checked in P4) reads the one sentence holding each leftover name;
   labels organization / government agency / government office / military installation / person; a leftover with no
   overlapping entity at **0.3** or above is dropped. Acronyms, identifiers and vehicles are never sent to it.
   Threshold chosen on build (0.3: 88.4% / 18.0%; 0.5: 86.0% / 17.6%; 0.7: 81.4% / 14.6%).

## Build-set results (for the record; the scored numbers are the held-back ones)
| Arm | Answers caught (recall) | False alarms on clean answers | ms/answer |
|---|---|---|---|
| Mindy code name check on main (the bar) | 38/43 = 88.4% | 68/205 = 33.2% | 9 |
| All claim checks on main | 38/43 = 88.4% | 86/205 = 42.0% | 9 |
| P4d code steps | 38/43 = 88.4% | 39/205 = 19.0% | 7 |
| P4d code steps + small model | 38/43 = 88.4% | 37/205 = 18.0% | 7 + 189 |
Outputs: `docs/benchmarks/runs/2026-12-15/hf-p4d-fact-checker/build/`.

Label noise seen on build (reported, not fixed): the judge lists "Fort Liberty" as invented in 4 answers and is silent in
14 others where it is equally absent from the tool results; "Army Corps of Engineers" is invented to the judge in 3
answers but Mindy treats it as a generic agency. The 5 answers the code never catches are all of these two kinds.

## Pass marks (P4's answer-level bars, plus "beat our own code")
Scored once on the held-back 139 with the settings above. No change after the score.
- PM1: answers caught >= 75% (P4 PM1 answer bar).
- PM2: false alarms on clean held-back answers <= 20% (P4 PM2).
- PM3: beats Mindy's code name check on the same held-back answers: recall no lower AND false alarms at least
  one third lower.
- PM4: <= 1.5 s/answer on CPU (P4 PM4), $0.
- PM5: still flags "Fort Worth District" when the tool results lack it (P4 PM5).
The small-model step is kept only if, on held-back, it lowers false alarms without lowering recall versus the code steps
alone; otherwise the recommendation is the code steps only.

## Run (Tester)
`bash scripts/research/hf-specialist-models/run_p4d.sh heldback docs/benchmarks/runs/2026-12-15/hf-p4d-fact-checker/heldback <python-with-gliner>`
Do not commit the `tmp/` folder (it holds the answers). Write `README.md` + `summary.json` in the run folder, one ledger
Log line, own candidates.json entry.
