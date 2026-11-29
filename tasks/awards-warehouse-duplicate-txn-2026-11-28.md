# Awards warehouse: duplicated transaction row (loader follow-up)

**Status:** loader guard proposed in a draft PR (2026-11-29). Sizing (§A) is read-only and waits for Claude Local. Cleanup (§C) needs Eric's approval. Found 2026-11-28 by a read-only BigQuery check. No data was written.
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

---

## Update 2026-11-29: the paths that can write a duplicate, and the fix

There are two writers of `awards`. One is already guarded; the other isn't.

| Writer | Dedupe before this PR | Result |
|---|---|---|
| Weekly incremental (`scripts/ingest-usaspending-awards.ts` → `buildAwardsMergeScript`) | `planMergeIdentity` **refuses** when staging holds a key twice. The MERGE matches on `txn_id` alone (the A1 date bound is gone). A transaction `ASSERT` holds the row count. | Can't **add** a duplicate. It also can't **remove** one: an existing pair matches the MERGE twice, both copies are updated, and the ASSERT passes because it expects `located_rows`. |
| Full rebuild (`load-to-bq.sh` → `build-derived.sql` step 1) | **None.** `bq load` takes every `csv.gz` under `gs://…/csv-gz/**`. Step 1 is a plain `SELECT … FROM awards_raw`. | Two overlapping archive files (a re-pulled FY, a delta beside a full file) land the same transaction twice, and the rebuild keeps both. |

Pre-guard history: before A1b (2026-10-04), the date-bounded MERGE inserted 126 stale copies of re-dated transactions. A1b removed those pinned rows only. Any copy outside that pinned list survived.

### The fix in the draft PR (code only; nothing runs)

1. **`build-derived.sql` 0c (new, before the CREATE):** refuse the rebuild when `awards_raw` holds two **different** versions of one key, meaning action date, modification number or obligation differ.
   - The archive has no load time, so we can't tell which version is current.
   - It's a 5-column scan of `awards_raw`, a fraction of the 137 GB table.
2. **Step 1 `QUALIFY`:** keep one row per non-blank `contract_transaction_unique_key`.
   - Blank or NULL keys are never collapsed; those rows are kept as before.
   - The copies are equal on the compared fields, since 0c already refused conflicts.
3. **1b (new, after the CREATE):** `ASSERT` that the rebuilt table has no duplicated `txn_id`.
4. **Weekly MERGE:** log a `WARNING` when the staged keys already own duplicate rows (`located_rows > located_keys`).
   - This is not a refusal; refusing would stop every weekly load until the cleanup lands.
5. **Tests:** structural assertions in `awards-schema-parity.unit.test.ts` cover the QUALIFY with the blank-key escape, the guard's position and population, and the post-CREATE assert.
   - BigQuery `QUALIFY` can't run in the pglite harness. The behavioural proof is the sizing in §A plus the 1b assert at the next rebuild.

## A. Sizing for Claude Local (read-only)

**Measured (Claude Local, 2026-11-29, relayed by Agent 4):** **140 `txn_id`s, each exactly twice** (140 extra rows).

"Exactly twice" fits the archive-overlap class: one transaction landed by two files. A re-dated MERGE copy would also be a pair, so A2 below still decides each pair's class before any cleanup. A1 (the obligation double-counted) and A2 are still to run.

```sql
-- A1. How many keys repeat, how many extra rows, and how much obligation they double-count
SELECT COUNT(*) AS dup_keys, SUM(n - 1) AS extra_rows, SUM(extra_obligation) AS extra_obligation
FROM (
  SELECT txn_id, COUNT(*) AS n,
         SUM(obligation_amount) - ANY_VALUE(obligation_amount) AS extra_obligation
  FROM `market-assasin.usaspending.awards`
  WHERE txn_id IS NOT NULL AND txn_id != ''
  GROUP BY txn_id HAVING n > 1
);

-- A2. Class of each duplicate: identical copies (archive overlap) vs re-dated or changed versions
SELECT class, spans_fy, COUNT(*) AS dup_keys
FROM (
  SELECT txn_id,
    CASE
      WHEN COUNT(DISTINCT FORMAT('%t|%t|%t', action_date, mod_number, obligation_amount)) = 1 THEN 'identical_core'
      WHEN COUNT(DISTINCT action_date) > 1 THEN 'redated'
      ELSE 'changed_same_date'
    END AS class,
    COUNT(DISTINCT fiscal_year) > 1 AS spans_fy
  FROM `market-assasin.usaspending.awards`
  WHERE txn_id IN (SELECT txn_id FROM `market-assasin.usaspending.awards`
                   WHERE txn_id IS NOT NULL AND txn_id != '' GROUP BY txn_id HAVING COUNT(*) > 1)
  GROUP BY txn_id
)
GROUP BY 1, 2 ORDER BY 1, 2;

-- A3. Where they sit: by fiscal year and by IDV-identity fill (NULL award_or_idv_flag = pre-A1 load)
SELECT fiscal_year, award_or_idv_flag IS NULL AS pre_a1_load, COUNT(*) AS rows_in_dup_keys
FROM `market-assasin.usaspending.awards`
WHERE txn_id IN (SELECT txn_id FROM `market-assasin.usaspending.awards`
                 WHERE txn_id IS NOT NULL AND txn_id != '' GROUP BY txn_id HAVING COUNT(*) > 1)
GROUP BY 1, 2 ORDER BY 1, 2;

-- A4. Blank keys (the QUALIFY leaves them alone; size them so that choice is visible)
SELECT COUNTIF(txn_id IS NULL OR txn_id = '') AS blank_key_rows FROM `market-assasin.usaspending.awards`;
```

How to read the result:
- **identical_core** points at the rebuild path. The draft PR prevents it next time; §C removes the existing rows.
- **redated** points at the pre-A1 MERGE bound; A1b fixed the cause. Each row needs a source check, like A1b's F1b.
- **changed_same_date** is unexplained. Stop and look before any cleanup.

## C. Cleanup plan (proposal; needs Eric's approval, not built)

Reuse the A1b pattern (`src/lib/awards-ingest/a1b-cleanup.ts`); don't write a generic dedupe:
1. Pin every row to remove (txn_id + fiscal_year + action_date + obligation) in a JSON file, from the §A results.
   - **identical_core:** keep one copy.
   - **redated:** keep the copy that matches api.usaspending.gov, which is a read-only per-key check.
2. A read-only selection must reproduce the pinned list exactly before anything runs.
3. Run one transaction.
   - BigQuery can't `DELETE` one of two byte-identical rows by predicate. For identical pairs, use a partition-scoped `CREATE OR REPLACE … QUALIFY` on a clone, or `MERGE … WHEN NOT MATCHED BY SOURCE` driven by a ROW_NUMBER-tagged copy.
   - `ASSERT @@row_count = <n>` after each step.
   - The transaction rolls back on any mismatch.
4. Rebuild the derived tables (`recipients*`, `players_naics_recipients`, `top_contractors_by_dimension`) under the same approval.
