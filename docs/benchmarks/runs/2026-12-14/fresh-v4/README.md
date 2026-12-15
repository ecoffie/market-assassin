# Fresh v4 record-error sample (2026-12-14)

Fourth FY2026 draw for Mindy's record checks (GovCon-Bench T3, B4 plan step 5), never seen by any rule or label.

- Draw: `mine.mts --fy 2026 --seed record-errors-fresh-v4 --per-month 120 --detail 1000` (public USAspending API), 1,000 records.
- Pool: `fresh-pool.mts --pool fresh-v4-pool.json --tag record-errors-fresh-v4 --name fresh-v4 --unflagged 150`. It drops every
  record already labelled (held-out, T3, fresh, fresh v3): 125 dropped, 875 left. Strata: the 3 records the current checks flag,
  plus a seeded 150 of the 872 they don't.
- `label-set.json`: the 153 records, shuffled, with no flags. This is the only file a labeller opens.
- `sealed/flag-key.json`: which records the checks flagged and the strata sizes, for scoring after labelling. Labellers must not open it.

Labels go to `scripts/record-errors-eval/fresh-v4-labels.json`, written blind by a non-Claude model.
