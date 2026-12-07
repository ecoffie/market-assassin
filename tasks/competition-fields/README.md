# Competition fields on `usaspending.awards` (⛔ nothing executed)

**What:** 9 nullable, per-transaction FPDS competition columns on the BigQuery awards warehouse, taken from the USAspending `Contracts_PrimeTransactions` CSV the weekly ingest already downloads. There's no new data source.

| Column | Meaning |
|---|---|
| `extent_competed_code` / `extent_competed` | FPDS ExtentCompeted (A, B, C, D, E, F, G, CDO, NDO) and its description |
| `solicitation_procedures_code` | NP, SB, TS, SP1, AE, BR, AS, SSS, MAFO |
| `number_of_offers_received` | INT64. Empty or non-integer gives **NULL (unknown), never 0** |
| `fair_opportunity_limited_sources_code` / `fair_opportunity_limited_sources` | FAR 16.505 fair-opportunity exception (FAIR = given) and its description |
| `other_than_full_and_open_competition_code` | FAR 6.3 authority (UNQ, FOC, ONE, URG, …, SP2, BND) |
| `type_of_set_aside_code` | The set-aside CODE (`set_aside` already holds the description) |
| `fed_biz_opps_code` | Y / N / X: was the FAR 5.2 synopsis requirement observed (the "share not synopsized on SAM" denominator) |

Names and meanings were checked against the USAspending data dictionary on 2026-11-28.

**Why:** least-competition ranking, single-bid rates, sole-source share, and "how much of this market never reaches SAM" are today sampled per award from the live USAspending detail API (a capped lookup of 50 rows, under a time budget). With these columns they're read from the warehouse for every award.

## Order of operations (each step needs Eric's approval; Agent 4 reviews)

The BigQuery infrastructure freeze permits code review and merge with nothing executed. It blocks execution of the DDL and backfill, which Eric alone can authorize after the freeze.

1. **DDL:** `01-ddl-add-columns.sql`. Metadata-only ALTER (no rows rewritten, no bytes billed). Verify with the query in its header (expect 9 rows, `number_of_offers_received` = INT64).
   - From the next weekly ingest on, `resolveCompetitionColumnsMode` sees all 9 columns and the MERGE writes them for its window.
   - A **partial** DDL makes the ingest **refuse** to run.
   - Before the DDL, the MERGE is byte-identical to today's statement (tested).
2. **Backfill dry run:** `02-backfill-from-raw.sql` with `@apply = false`, one fiscal year (one partition) at a time. Read the `rows_that_would_change` / `would_fill_*` counts first. Check the bytes with `bq query --dry_run` before running.
3. **Backfill:** the same file with `@apply = true`, per fiscal year. It only writes NULL → value, inside a transaction, matched on `txn_id = contract_transaction_unique_key` (latest `last_modified_date` per transaction).
4. **Verify:** `05-verify-after-execution.sql` gives fill rates per column per fiscal year, plus spot checks.
5. **Flip `COMPETITION_COLUMNS_REQUIRED = true`** in `src/lib/awards-ingest/awards-schema.ts`, in the commit after verification. From then on the ingest refuses a table missing the columns.
6. **Rollback** (if ever needed): `99-rollback.sql`. Every line ships commented out, and `scripts/audit-awards-schema-writers.mjs` enforces that.

## Code that already knows about these columns (this PR)

- `awards-schema.ts`:
  - `COMPETITION_COLUMNS` (canonical, 67 total columns);
  - `competitionSelectExpr` (typed projection, shared verbatim by the MERGE and the rebuild);
  - `COMPETITION_COLUMNS_REQUIRED = false`;
  - `classifyAwardsSchema`, which knows the competition group (present / absent / partial / type mismatch).
- `merge-sql.ts`: `resolveCompetitionColumnsMode`, and `buildAwardsMergeSql({ competitionColumns })`.
- `scripts/usaspending-ingest/build-derived.sql`: the step-0 guard list and step-1 SELECT include all 67 columns, so a full rebuild can never drop them.
- The ingest runner, the IDV migration control / post-apply verify and `verify-oracles` all accept 58 (before this DDL) or 67 (after), and refuse a partial competition group.

## What this does NOT do

- It doesn't write anything to BigQuery.
- It doesn't change any reader. The recompete / expiring rows and Ask Mindy's ranking start reading these columns in a follow-up (Data Core stores the fields; Agent 1 owns ranking).
