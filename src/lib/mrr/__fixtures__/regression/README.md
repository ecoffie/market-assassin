# MRR regression baselines (MRR-09)

`src/lib/mrr/regression-baseline.unit.test.ts` runs the real report generator (`runPhase1`) on each case here with every
external call mocked, and compares the result to the committed `baseline.json`.

| File | What it is |
|---|---|
| `input.json` | The requirement intake, generic and synthetic. |
| `tools.json` | Synthetic tool responses (`tools`) and BigQuery rows (`bq`), built by `build-fixtures.py`. No real firm, person, pilot office or customer appears. |
| `baseline.json` | The normalized output: every rendered cell, the limitations, §12, and the plain text of the MRR and appendix documents. |
| `CHANGELOG.md` | One `- removed: <note>` line for each limitation, scope note or citation a PR removes from the baseline. |

## When the generator changes

1. Run `python3 src/lib/mrr/__fixtures__/regression/build-fixtures.py` if you changed the synthetic data.
2. Run `UPDATE_MRR_BASELINE=1 npx vitest run src/lib/mrr/regression-baseline`.
3. Commit the baseline diff with the change. Reviewers read that diff as the change's effect on a real report.
4. If a note, scope line or citation disappeared, add a `- removed:` line to that case's `CHANGELOG.md`. The update
   run warns you when this happens.

Any call the fixtures do not cover fails the test. An unexpected tool call names the tool; an unexpected BigQuery
query prints its first lines. Add the response to `tools.json` through `build-fixtures.py` rather than loosening the mock.

## The cases

| Case | What it exercises |
|---|---|
| `541330-R425-FL` | A thin, partially sampled market with SBA size-exception firms, two firms under one parent, and a full (capped) §9 page of 50 awards with the search's total estimate (312). |
| `333318-6910-FL` | A state-scoped manufacturing NAICS whose only registered small business is capable. Today §12 prints "Not met"; MRR-01's scope guard must change that. |
| `541512-DA01-FL` | A deeper market with three capable parent companies on a sample, an other-than-small capable firm, and an empty §9 search (a measured zero). |
