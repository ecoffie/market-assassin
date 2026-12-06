# Runbook: awards re-pulls (DoD catch-up interim + solicitation_identifier backfill)

**Every step here is a production BigQuery write. Run nothing without Eric's explicit OK for that step.**

Each step is: dry run → read the planned window and request → Eric's go → apply → read-only check.

**Background:**
- `tasks/awards-dod-publication-lag-2026-11-29.md` (planned)
- `tasks/awards-solicitation-identifier-gap-2026-11-29.md` (planned)

Expected row counts are USAspending's own `spending_by_transaction_count` (contracts + IDVs, by action date), read 2026-11-29. A download should land within a few percent of them. It's larger only by corrections published since.

Throughput reference: the 2026-10-04 `repull_window` moved 1,177,309 transactions in about 72 minutes.

## Two ways to run a window

- **A. GitHub Actions** (`bq-awards-idv-migration.yml`, `workflow_dispatch`).
  - Run `snapshot` first (clone gate), then `repull_window` with `window_from` / `window_to`.
  - Gate: `window_from ≥ 2026-01-20`, span **≤ 62 days**, confirmation `IDV-MIGRATION-repull_window`.
  - It shares the `bq-awards-ingest` concurrency group, so it never overlaps the Sunday ingest.
- **B. Local** (Claude Local, with the BigQuery writer credentials):
  ```bash
  npx tsx scripts/ingest-usaspending-awards.ts --from=<FROM> --to=<TO>            # DRY RUN: prints window + request, writes nothing
  npx tsx scripts/ingest-usaspending-awards.ts --from=<FROM> --to=<TO> --apply    # only after Eric's OK
  ```
  - A `--to` run is a partial backfill: it MERGEs and rebuilds recipients but deliberately does **not** stamp the freshness clocks.
  - Don't run it while the Sunday 14:00 UTC (9 AM ET) ingest is running.

## Step 1: DoD catch-up interim (only until the catch-up PR is merged)

The catch-up PR makes the weekly run pull this window by itself. **If the PR merges before the next Sunday run, skip this step.**

| Window | Way | Source total | Of which DoD |
|---|---|---|---|
| 2026-07-12 → 2026-08-04 (24 days) | A (`window_from=2026-07-12`, `window_to=2026-08-04`) or B | 339,501 | 183,775 |

- **Check after:** in DoD rows for Jul 12 – Aug 4 (`awarding_agency_code = '097'`), the warehouse is within 1% of the source figure for those days.
- While DoD's frontier stays stuck, this window needs repeating weekly, which is why the code fix matters.

## Step 2: solicitation_identifier, the May–June 2026 dip

| Window | Way | Source total |
|---|---|---|
| 2026-05-04 → 2026-06-13 (41 days) | A (`window_from=2026-05-04`, `window_to=2026-06-13`) or B | 757,804 |

- **Check after:** `solicitation_identifier` fill for May 2026 rises from about 1% to the level of the neighbouring months (Apr/Jul, civilian 20–30%). Use query C1 in the gap note.

## Step 3: solicitation_identifier, FY2025 (Oct 2024 – Sep 2025)

The workflow's gate refuses windows before 2026-01-20, so use **B (local)** month by month, or widen the gate in a reviewed PR first.

| Quarter | Source total |
|---|---|
| 2024-10-01 → 2024-12-31 | 1,430,294 |
| 2025-01-01 → 2025-03-31 | 1,659,537 |
| 2025-04-01 → 2025-06-30 | 1,689,797 (Apr 615,174 · May 585,491) |
| 2025-07-01 → 2025-09-30 | 1,876,130 |
| **FY2025 total** | **6,655,758** |

- Run **one calendar month per apply** (about 450–650K each, about 30–40 minutes).
- After the first month, check the fill rate on that month **before** running the rest. If USAspending's own values are sparse for 2025, stop and report; don't push 6.6M rows for little gain.

## Step 4: solicitation_identifier, FY2024 (Oct 2023 – Sep 2024)

Same as step 3, using B month by month.

| Period | Source total |
|---|---|
| FY2024 | 6,706,050 |

## What these steps never do

- Delete rows. The MERGE updates matched `txn_id`s and inserts missing ones; the identity ASSERT rolls back any extra row.
- Touch the duplicate-txn cleanup (#2656, a separate approval).
- Stamp freshness clocks: `--to` runs are partial by design.

---

## STEP 1 paste for Claude Local: DRY RUNS ONLY (nothing is written)

Eric approved the repairs on 2026-11-29 (relayed by Agent 4), under the bulk-write rule: dry run → counts + filter + sample to Eric → apply. **This block contains no `--apply` and no DML.** Every command reads only.

Run it from the `market-assassin` checkout with the usual BigQuery credentials.

### 1a. DoD interim re-pull, 2026-07-12 → 2026-08-04

Use `--to`. Without it, `--from=2026-07-12` re-pulls **every agency through today** (about 1.2M+ rows) and stamps the freshness clocks; with it, only the 24 days are pulled.

```bash
npx tsx scripts/ingest-usaspending-awards.ts --from=2026-07-12 --to=2026-08-04
```

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT awarding_agency_code = "097" AS dod, COUNT(*) AS warehouse_rows, COUNT(DISTINCT txn_id) AS txns
FROM `market-assasin.usaspending.awards`
WHERE action_date BETWEEN "2026-07-12" AND "2026-08-04"
GROUP BY 1 ORDER BY 1'
```

```bash
curl -s -X POST https://api.usaspending.gov/api/v2/search/spending_by_transaction_count/ -H 'content-type: application/json' \
  -d '{"filters":{"time_period":[{"start_date":"2026-07-12","end_date":"2026-08-04","date_type":"action_date"}],"agencies":[{"type":"awarding","tier":"toptier","name":"Department of Defense"}]}}'
```

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT txn_id, award_id, action_date, obligation_amount, awarding_sub_agency
FROM `market-assasin.usaspending.awards`
WHERE awarding_agency_code = "097" AND action_date BETWEEN "2026-07-12" AND "2026-08-04"
ORDER BY action_date DESC LIMIT 3'
```

Report:
- the planned window and request printed by the dry run;
- warehouse DoD vs non-DoD rows;
- the source DoD count (contracts + idvs);
- the 3 sample rows.

Expected: the source DoD count is about 183,775 (read 2026-11-29). The rows to be inserted = source minus warehouse DoD.

### 1b. solicitation_identifier May–June dip, 2026-05-04 → 2026-06-13

```bash
npx tsx scripts/ingest-usaspending-awards.ts --from=2026-05-04 --to=2026-06-13
```

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT FORMAT_DATE("%Y-%m", action_date) AS m, COUNT(*) AS n_rows,
       COUNTIF(solicitation_identifier IS NOT NULL) AS with_sol_id,
       ROUND(100 * COUNTIF(solicitation_identifier IS NOT NULL) / COUNT(*), 1) AS pct
FROM `market-assasin.usaspending.awards`
WHERE action_date BETWEEN "2026-04-01" AND "2026-07-31"
GROUP BY 1 ORDER BY 1'
```

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT txn_id, award_id, action_date, awarding_agency_code, solicitation_identifier
FROM `market-assasin.usaspending.awards`
WHERE action_date BETWEEN "2026-05-04" AND "2026-06-13" AND solicitation_identifier IS NULL
ORDER BY action_date LIMIT 3'
```

Report:
- the dry-run window and request;
- the month fill table (April and July are the neighbours to compare against);
- the 3 samples.

Expected source total: 757,804 transactions. Rows already present are updated in place, and new txns are inserted.

### 1c. The 140 duplicate txn_ids (read-only selection; no cleanup script runs)

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT COUNT(*) AS dup_keys, SUM(n - 1) AS extra_rows, ROUND(SUM(extra_obligation), 2) AS extra_obligation
FROM (SELECT txn_id, COUNT(*) AS n, SUM(obligation_amount) - ANY_VALUE(obligation_amount) AS extra_obligation
      FROM `market-assasin.usaspending.awards` WHERE txn_id IS NOT NULL AND txn_id != ""
      GROUP BY txn_id HAVING n > 1)'
```

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT class, spans_fy, COUNT(*) AS dup_keys FROM (
  SELECT txn_id,
    CASE WHEN COUNT(DISTINCT FORMAT("%t|%t|%t", action_date, mod_number, obligation_amount)) = 1 THEN "identical_core"
         WHEN COUNT(DISTINCT action_date) > 1 THEN "redated" ELSE "changed_same_date" END AS class,
    COUNT(DISTINCT fiscal_year) > 1 AS spans_fy
  FROM `market-assasin.usaspending.awards`
  WHERE txn_id IN (SELECT txn_id FROM `market-assasin.usaspending.awards` WHERE txn_id IS NOT NULL AND txn_id != "" GROUP BY txn_id HAVING COUNT(*) > 1)
  GROUP BY txn_id)
GROUP BY 1, 2 ORDER BY 1, 2'
```

```bash
bq query --use_legacy_sql=false --format=pretty --max_rows=6 '
SELECT txn_id, fiscal_year, action_date, mod_number, obligation_amount, award_or_idv_flag IS NULL AS pre_idv_load
FROM `market-assasin.usaspending.awards`
WHERE txn_id IN (SELECT txn_id FROM `market-assasin.usaspending.awards` WHERE txn_id IS NOT NULL AND txn_id != "" GROUP BY txn_id HAVING COUNT(*) > 1 ORDER BY txn_id LIMIT 3)
ORDER BY txn_id, action_date'
```

```bash
bq query --use_legacy_sql=false --format=csv --max_rows=400 '
SELECT txn_id, fiscal_year, action_date, mod_number, obligation_amount, award_or_idv_flag IS NULL AS pre_idv_load
FROM `market-assasin.usaspending.awards`
WHERE txn_id IN (SELECT txn_id FROM `market-assasin.usaspending.awards` WHERE txn_id IS NOT NULL AND txn_id != "" GROUP BY txn_id HAVING COUNT(*) > 1)
ORDER BY txn_id, action_date' > dup-txn-pairs-2026-11-29.csv
```

Report:
- the count, extra rows and extra obligation;
- the class table;
- the 3 sample pairs (6 rows).

Keep `dup-txn-pairs-2026-11-29.csv` **locally (never commit it)**. The pinned cleanup (A1b pattern: exact txn list, ASSERT `@@row_count`, one transaction) is built from it after Eric sees these numbers. There is no cleanup apply in step 1.

### After step 1

The apply commands go out only once Eric has seen these numbers:
- 1a and 1b: `--apply` on the same `--from` / `--to`.
- 1c: a pinned cleanup script, built from the CSV.

---

## STEP 2: applies, after Eric saw the step 1 numbers (2026-11-29)

Step 1 results (Claude Local, read-only):

| Step | Result | Plan |
|---|---|---|
| 1a | warehouse DoD 182,152 vs source 183,775 (1,623 missing) | **Skip the apply.** It would also re-merge about 155,741 civilian rows. #2666 does the DoD-only catch-up on the next Sunday run. |
| 1b | 753,323 rows in the window with no `solicitation_identifier`; source 757,804 | about 753K updated in place, about 4,481 inserted |
| 1c | 140 exact pairs; $38,446,779.74 double-counted (re-measured after 1b; was $38,462,048.71). Classes per the accepted dry run (plan `77dfa01aa7f7`, 2026-11-29): identical_core 140 · redated 0 (was 107 · 25 · 8 before 1b; 1b rewrote both copies of the redated pairs with USASpending's current values, aligning their dates). Verified read-only 2026-11-29 (executor JOB 19, BigQuery, 46 GB scanned): 0 duplicated txn_ids have copies in more than one fiscal_year, so the fiscal-year keeper guard (#2758) is a safety net for today's data, not a live correction; the next dry run should report identical_core_spans_fy = 0. Plan 77dfa01aa7f7 is retired: the apply needs the fresh dry run's hash. The next dry run also reports `identical_core_spans_fy` (same date, copies in different fiscal-year partitions) | pinned cleanup below |

On Eric's Mac, `bq` needs `export CLOUDSDK_PYTHON=/opt/homebrew/bin/python3.14`. Since 2026-11-30 it is set in `~/.zshenv` as well as `~/.zshrc`, so non-interactive shells (agent Bash tools, scripts that shell out to `bq`) get it too. Without it, `bq` falls back to Python 3.9 and the script dies with `TypeError: unsupported operand type(s) for |` before measuring anything.

### 2a. Apply 1b: the solicitation_identifier May–June dip

Don't run it while the Sunday 14:00 UTC (9 AM ET) ingest is running. The 90-minute poll budget covers the roughly 45-minute download.

```bash
export CLOUDSDK_PYTHON=/opt/homebrew/bin/python3.14
BQ_AWARDS_ACQUISITION_POLL_MINUTES=90 npx tsx scripts/ingest-usaspending-awards.ts --from=2026-05-04 --to=2026-06-13 --apply
```

The log should show:
- `download ready: ~757,800 transactions`;
- `MERGE identity … staged keys ≈757,8xx · already present ≈753,3xx … rows after MUST equal …`;
- `MERGE complete`.

As a `--to` run, it rebuilds recipients but doesn't stamp the freshness clocks.

Check afterwards (read-only): May 2026 `solicitation_identifier` fill moves from about 1% to the April/July level.

```bash
bq query --use_legacy_sql=false --format=pretty '
SELECT FORMAT_DATE("%Y-%m", action_date) AS m, COUNT(*) AS n_rows,
       ROUND(100 * COUNTIF(solicitation_identifier IS NOT NULL) / COUNT(*), 1) AS pct
FROM `market-assasin.usaspending.awards` WHERE action_date BETWEEN "2026-04-01" AND "2026-07-31"
GROUP BY 1 ORDER BY 1'
```

### 2b. The 140 duplicates: pinned cleanup (`scripts/awards-dup-txn-cleanup.ts`, PR "pinned, verified cleanup")

Run the dry run first (no write). It:
- re-derives the set by query and refuses unless it is exactly 140 pairs and $38,446,779.74 (`APPROVED` in `dup-txn-cleanup.ts`);
- looks up the 33 re-dated pairs on USAspending (public, read-only);
- prints samples marked KEEP / DELETE, and saves the transaction SQL for review.

```bash
export CLOUDSDK_PYTHON=/opt/homebrew/bin/python3.14
npx tsx scripts/awards-dup-txn-cleanup.ts
```

**Keeper rule:**
- **identical_core:** keep the copy with the lowest row fingerprint. The two copies are the same transaction.
- **redated:** keep the copy whose `action_date` equals what USAspending publishes now for that exact transaction (its id is `CONT_TX_` + `txn_id`).
- If no single copy matches, the script refuses rather than guesses.

Apply, only after Eric approves the dry-run output:

```bash
npx tsx scripts/awards-dup-txn-cleanup.ts --apply
```

- It runs one BigQuery transaction: keep 140 → delete 280 → re-insert 140, asserting each count. Any mismatch rolls the whole thing back.
- Afterwards it prints the remaining duplicated `txn_id`s (expected 0).
- Then rebuild the derived tables:
  ```bash
  bq query --nouse_legacy_sql < scripts/usaspending-ingest/rebuild-recipients-from-awards.sql
  ```
  Or let the next weekly run do it.

---

## STEP 2, on the data-repair contract (supersedes the 2a / 2b command lines above)

Both repairs now run through `src/lib/data-repair/contract.ts`:

- `--dry` measures the live pre-state and prints the plan (count, filter, 3 samples, expected post-state).
  - It writes the plan file to `~/.mindy/repair-plans/<name>-<hash12>.json` (outside the repo) and prints the hash.
- `--apply --plan <hash12>` re-measures. If anything drifted, it **refuses before writing**.
  - It then applies and verifies the post-state.
  - Every run is appended to `~/.mindy/repair-plans/runs.jsonl` (who, when, plan, outcome, count).

```bash
export CLOUDSDK_PYTHON=/opt/homebrew/bin/python3.14
```

### 2a. solicitation_identifier May–June dip

```bash
npx tsx scripts/repairs/awards-window-repull.ts --from 2026-05-04 --to 2026-06-13 --dry
```

Show Eric the printed plan. On his OK, apply with the hash it printed:

```bash
npx tsx scripts/repairs/awards-window-repull.ts --from 2026-05-04 --to 2026-06-13 --apply --plan <hash12>
```

- The pre-state is the window's own rows, txns and with-solicitation-id counts.
- The expected post-state:
  - the window holds at least USAspending's transaction count;
  - the solicitation_identifier fill increased.
- The apply is the existing identity-asserted ingest (`--from --to --apply`, 90-minute poll).

### 2b. The 140 duplicates

```bash
npx tsx scripts/awards-dup-txn-cleanup.ts --dry
```

Show Eric the printed plan, then apply with its hash:

```bash
npx tsx scripts/awards-dup-txn-cleanup.ts --apply --plan <hash12>
```

- The pre-state is the pinned pairs, their row fingerprints, the $38,462,048.71, the classes and the keepers.
- The expected post-state: 140 rows for the pinned ids, and 0 duplicated txn_ids.
- Then rebuild recipients:
  ```bash
  bq query --nouse_legacy_sql < scripts/usaspending-ingest/rebuild-recipients-from-awards.sql
  ```
