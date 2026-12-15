# Fresh v4 head-to-head: result (2026-12-14)

**FAIL against the pre-registered pass mark** (`preregistration.md`, committed at `19dc119e4` before any model call): the Mindy
arm caught 19 of 23 labelled errors, plain Haiku 20. The pass mark needed more catches and no more false alarms.

| Arm | Errors caught (record flagged) | Errors caught (right field named) | False alarms on clean records | Weighted recall over the 875-record pool |
|---|---|---|---|---|
| Plain Haiku (`haiku-5.5 (no web)`) | 20/23 | 19/23 | 27/125 | 85% |
| Mindy's checks (`record-checks.ts`, no model) | 3/23 | 3/23 | 0/125 | 3% |
| Haiku + Mindy data | 19/23 | 18/23 | 14/125 | 81% |
| Mindy arm (checks OR Haiku + Mindy data) | 19/23 | 18/23 | 14/125 | 81% |

The pass mark counts a record as caught when the arm flags it at all, as pre-registered. "Right field named" is the breakdown the
pre-registration also promised: the arm named a labelled error's field (for codes, the same code, NAICS or PSC, when both say which).
It moves each model arm down by one and does not change the verdict.

What the numbers say:
- Giving Haiku Mindy's record of the award roughly halved its false alarms (27 to 14) for one fewer catch. Of the records each
  arm flagged, 58% were real errors with Mindy's data (19 of 33) and 43% without it (20 of 47). That is a real difference in how
  usable the flags are, but it is not the pre-registered claim, so it is reported as an observation, not a result.
- Mindy's rule-based checks alone catch about 1 in 30 errors (3 of 23, none false). Every check flag was also caught by Haiku with Mindy's data.
- Small sample: 23 labelled errors. One catch is the whole difference on the pass mark.

Labels: `scripts/record-errors-eval/fresh-v4-labels.json`, Antigravity (a non-Claude model), blind, branched from `84cba66b0`
before any model answer existed on the branch: 148 scored (23 errors, 125 clean), 5 excluded. Answers: `answers/`. Five Mindy-arm
calls first failed on a keep-alive reply from Mindy's server and were retried once (ids in the run file's `retried_ids`).
Spend: $0.19 of OpenRouter for both model arms (cap $2). Scorer: `scripts/record-errors-eval/score-fresh-v4.mts`.
