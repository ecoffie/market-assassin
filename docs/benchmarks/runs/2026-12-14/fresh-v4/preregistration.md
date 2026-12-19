# Fresh v4 head-to-head: frozen before any model call (2026-12-14)

Approved by Eric on 2026-12-14 ("yes run the head-to-head under $2"). Written and committed before any model was run on fresh v4
and before its labels exist.

## Arms (same 153 records, `label-set.json`, prompt `record-errors` from `src/lib/evals/record-errors/score.ts`)

1. **Plain Haiku**: `haiku-5.5 (no web)` from `scripts/recompete-eval/systems.json`, the record only.
2. **Mindy's checks**: `src/lib/usaspending/record-checks.ts` at the run commit, no model.
3. **Mindy arm**: a record counts as flagged if Mindy's checks flag it OR `mindy (haiku-5.5 + Mindy data)` (the same Haiku
   given Mindy's `get_award_detail` for the award) flags it.

## Labels

`scripts/record-errors-eval/fresh-v4-labels.json`, written blind by a non-Claude model (Antigravity). Excluded records are
not scored. The labels are not changed after the runs; a disagreement is reported, not resolved by the author of the runs.

## Pass mark

The Mindy arm passes only if it catches **more** labelled errors than plain Haiku **and** has **no more** false alarms on
labelled-clean records. Anything else is a fail and is reported as one. Ties count as a fail.

Also reported, not part of the pass mark: each arm's caught / errors and false alarms / clean, whether the right field was named,
unanswered calls, cost and time; weighted recall using the strata in `sealed/flag-key.json`.

## Spend

Hard cap $2.00 of OpenRouter for both model arms together; the run stops on the first HTTP 402. Mindy tool calls use Mindy credits.
