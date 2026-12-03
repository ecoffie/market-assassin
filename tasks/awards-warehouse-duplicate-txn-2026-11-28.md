# Awards warehouse: duplicated transaction row (loader follow-up)

**Status:** open. Found 2026-11-28 by a read-only BigQuery check. No data was written.
**Owner:** the awards loader (`scripts/usaspending-ingest/`, `src/lib/awards-ingest/`).

## What was measured

`market-assasin.usaspending.awards` (`BQ_TABLES.awards`) holds a transaction row twice.

| Recipient | Rows | Distinct `txn_id` | Duplicated `txn_id` | Amount | Action date |
|---|---|---|---|---|---|
| LIM | 170 | 169 | `6920_-NONE-_697DCK25C00043_P00010_-NONE-_0` | −$7,623.76 | 2026-08-05 |

`txn_id` is `contract_transaction_unique_key` (`build-derived.sql`), which USAspending defines as unique per transaction.
Two rows for one key means some load path appended the transaction twice.

## Why it matters

Any query that `SUM`s `obligation_amount` counts that transaction twice. Two things guard reads in the meantime:
- `find_capable_contractors` now counts each `txn_id` once (`QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1`).
- The agency-scoped Contractors path is getting the same guard (#2616).

Pre-aggregated tables built from `awards` (`recipients`, `players_naics_recipients`, `top_contractors_by_dimension`) still inherit any duplicates until they're rebuilt from a de-duplicated source.

## Next steps (loader)

1. **Size it (read-only).** Count how many `txn_id` values repeat across the whole table:
   ```sql
   SELECT COUNT(*) AS dup_keys, SUM(n - 1) AS extra_rows
   FROM (SELECT txn_id, COUNT(*) AS n FROM `market-assasin.usaspending.awards` GROUP BY txn_id HAVING n > 1);
   ```
2. **Find the path.** Compare duplicate rows' load metadata, if any is stored. Check whether an incremental merge re-appends a modification that a full refresh already wrote. The A1 acceptance work in `src/lib/awards-ingest/a1-acceptance.ts` already reasons about `txn_id` windows.
3. **Fix the loader.** Make the merge key on `txn_id` (MERGE / QUALIFY on load), then plan a de-duplication with a dry run and a row count.
   That's a production data write, so it needs Eric's explicit approval and goes through review.
4. **Rebuild derived tables** from the de-duplicated source, under the same approval.
