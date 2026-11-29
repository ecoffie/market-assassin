# Runbook: awards re-pulls (DoD catch-up interim + solicitation_identifier backfill)

**Every step here is a production BigQuery write. Run nothing without Eric's explicit OK for that step.**

Each step is: dry run → read the planned window and request → Eric's go → apply → read-only check.

**Background:**
- `tasks/awards-dod-publication-lag-2026-11-29.md`
- `tasks/awards-solicitation-identifier-gap-2026-11-29.md`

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
