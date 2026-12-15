# Weekly BigQuery awards ingest (1c)

Keeps `market-assasin.usaspending.awards` current from USAspending. Owner: Mindy Data Core. Eric starts every manual or
local run himself; an agent never runs the apply.

Code: `scripts/ingest-usaspending-awards.ts` (window, MERGE, completeness gate, clock stamp) ·
workflow: `.github/workflows/bq-awards-ingest.yml` · freshness oracle: `npm run verify:oracles -- --only freshness`.

## 1. Normal path: the GitHub workflow

`.github/workflows/bq-awards-ingest.yml` is scheduled **every Sunday at 14:00 UTC**. GitHub starts it late: the
runs from 11-15 to 12-06 started 19:31–21:36 UTC Sunday, and the 12-13 run started **04:47 UTC Monday** (done 05:33).
Judge a week's run only on Monday after about 08:00 UTC; the Monday weekly check runs at 15:17 UTC.
It runs in `apply_incremental` mode, under the
ingest service account (the `GCP_SA_JSON` GitHub secret, used by both the Node client and `bq`/`gcloud`). Each run:

1. **Preflight.** A dry run that writes nothing prints the watermark and the pull window.
2. **Baseline.** Captures sanitized counts and dates (`scripts/bq-awards-post-apply-verify.ts capture`).
3. **Apply.** Runs `npm run ingest:awards:apply`. It downloads a 100-day correction window, loads staging, MERGEs on
   `txn_id`, rebuilds recipients, runs the completeness gate, then stamps `data_sources[bq_awards]`.
4. **Post-apply check.** A read-only verification (`… verify`).
5. **Lookup tables.** Rebuilds them (`scripts/rebuild-award-lookups.ts --go --skip-if-current`).

A failed step uploads the run log as the `bq-awards-ingest-run-log` artifact (7 days).

The record is measured from the Actions API. The workflow succeeded every Sunday from 11-01 through 12-06 (the 12-06
run finished at 21:36Z). The `invalid_grant` failures seen around 12-07 came only from a local machine whose
`.env.local` held a revoked key. They never touched the weekly load.

### Check the last run (read-only)

```bash
gh api 'repos/ecoffie/market-assassin/actions/workflows/bq-awards-ingest.yml/runs?per_page=5' --jq '.workflow_runs[] | [.created_at, .event, .status, .conclusion] | @tsv'
```

```bash
npm run verify:oracles -- --only freshness
```

The second command needs the `.env.local` read key. A healthy result reads `freshness: BQ awards healthy` with a small
`runAge`, and cohort completeness reads `complete`.

### Catch-up: manual dispatch

If a Sunday run failed or was skipped, Eric dispatches the same workflow. Actions → **BQ awards ingest** → Run workflow:

- `mode` = `apply_incremental`
- `apply_confirmation` = `APPLY_INCREMENTAL_100_DAY_CORRECTION` (exact string; anything else fails closed before any
  BigQuery or Supabase access)

To preview only, run `mode` = `plan`, which writes nothing.

## 2. Done line

The run counts as done only when **all** of these hold:

- The workflow run concluded `success`. That covers the apply, the post-apply check and the lookup rebuild.
- The apply log shows `completeness verdict=PASS`, or `WARN` whose only `completeness WARN` line is the known
  malformed-agency-code integrity debt (204 rows on 12-13), with every settled cohort-month `status=OK`, and
  `data_sources[bq_awards] stamped successful full refresh at <run date>`. Any `completeness FAIL` line, or a settled
  month that is not OK, is not done.
- The freshness oracle reads `healthy` with a run age of 0–1 days.
- **Known-transaction check.** A transaction USAspending published since the previous run is present in the
  warehouse. For the 12-13 run that transaction is Navy `N0002496F4060` mod `P00087`, dated 2026-11-12, $1,118.5M.
  It accounts for $1.12B of DoD's $1.16B November total on USAspending, and it was published after the 12-06 run.
  Read-only check, about 8 MB on the FY2027 partition:

```bash
bq --project_id=market-assasin query --nouse_legacy_sql --maximum_bytes_billed=20000000000 'SELECT txn_id, piid, mod_number, action_date, obligation_amount FROM `market-assasin.usaspending.awards` WHERE fiscal_year = 2027 AND piid = "N0002496F4060" AND mod_number = "P00087"'
```

The query must return **one row** with `obligation_amount` ≈ 1,118,500,000. If it returns zero rows after a successful
run, that is an ingest gap. Send the run log to Data Core and do not re-run with `--from`.

Low DoD volume for recent months is expected. DoD publishes on a ~90-day delay: on 12-13, USAspending had only 43 DoD
contract awards for November 2026, and the warehouse had 42 transactions. Compare dollars and named transactions
against USAspending, not raw DoD counts.

## 3. Fallback: local apply (not the normal path)

Use this only when the workflow cannot run. Eric runs it in a checkout on his machine. It needs all of the following:

- `GCP_SA_JSON` in `.env.local`. The Node client uses it for reads: watermark, schema, completeness gate.
- `bq` / `gcloud` installed and **signed in under an account that can write** to `usaspending`. The staging load, the
  MERGE and the recipients rebuild all go through the `bq` CLI, not `GCP_SA_JSON`.
- `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, to stamp the clocks.

The order is `npm run ingest:awards` (dry run, read the window), then `npm run ingest:awards:apply`, then the done line
above. The lookup rebuild is a separate step: `npx tsx scripts/rebuild-award-lookups.ts --go --skip-if-current`.

### Known gaps under the read-only key (measured 2026-12-13)

The local `.env.local` now holds the read-only service account `mindy-bigquery-read-only@market-assasin` (key id
prefix `ddcd6db069f8`). It has table-level `dataViewer` on `awards` only, which leaves two gaps:

| Gap | What happens on a local apply | Effect |
|---|---|---|
| (a) It cannot read `usaspending.INFORMATION_SCHEMA.COLUMNS` | The schema read fails, the script logs `WARNING: awards schema read failed … using the legacy MERGE`, and it runs the 41-column MERGE | The 7 IDV identity columns, which **do exist** on `awards`, are left NULL on every newly merged row. This is silent apart from the warning. |
| (b) It cannot read `usaspending.awards_ingest_staging` (no grant) | The post-MERGE completeness gate cannot measure the staged rows and fails closed (UNMEASURED) | The MERGE is kept, but `data_sources[bq_awards]` is **not** stamped and the run ends non-green |

Until one of these is fixed, **do not use the local apply** unless the workflow is down. If you must use it, read the
log for the `legacy MERGE` warning; a run with that warning needs the IDV columns backfilled by the next workflow run
(its 100-day window rewrites those rows).

Ways to close the gaps:

- **IAM (Eric):** give the read account dataset-level read on `usaspending`. That covers `INFORMATION_SCHEMA` and the
  staging table. No agent changes IAM.
- **Code (gap a, #3386):** a failed schema read now **fails closed** (`awards schema UNREADABLE …`) before any
  download or write, instead of falling back to the 41-column MERGE. A local run under the read-only key stops at that
  line rather than writing NULL IDV columns. Gap (b) still needs IAM.

## 4. When it breaks

| Symptom | Meaning | Action |
|---|---|---|
| Workflow failed at "Fail-closed dispatch gate" | Wrong or missing confirmation string, or a missing secret | Re-dispatch with the exact string. A missing secret is Eric's to set. |
| `invalid_grant` / `BIGQUERY LOGIN FAILED` (after #3374) | The service-account key was rotated or revoked | Replace the key (the GitHub secret for the workflow, `.env.local` for a local run) |
| `completeness FAIL …` or `laggard cohort(s) not caught up` | The MERGE is kept, the clocks are not stamped | Send the log to Data Core; do not re-run with `--from` |
| Freshness `ingest_broken` | The last successful run is ≥ 8 days old (after #3374; it was > 10 before) | Check the workflow runs above, then dispatch |

The daily `/api/cron/credential-health` check probes the production `GCP_SA_JSON` (after #3378). Nothing probes the
GitHub secret or a local `.env.local`; the workflow's own run status is the signal for the GitHub secret.
