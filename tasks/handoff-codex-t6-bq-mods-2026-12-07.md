# Handoff to Codex Local: T6 modification history from BigQuery (read-only)

**From:** the GovCon-Bench session (Claude). **Authorized by:** Eric, 2026-12-07, read-only benchmark investigation.
**Scope:** ONE read-only query against `market-assasin.usaspending.awards`. No writes, no DDL, no other tables.
Use the existing impersonated read-only service account; do not create or request credentials.

## Why
GovCon-Bench T6 asks whether a contract's end date *as it stood* 90/180/365 days before its follow-on started
predicts the follow-on start. 43 of the 82 test contracts were scored from public USAspending files
(ledger `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, "T6 proper"). The warehouse holds the same per-modification
`pop_end_date`, so one query replaces the slow download and proves the warehouse history for fleet use.

## Input
`docs/benchmarks/runs/2026-12-07/timing-history/contracts.json`: 82 objects `{piid, award_id}`.
`award_id` is USAspending's `contract_award_unique_key` (= `awards.award_id`), e.g.
`CONT_AWD_HHSF223201710133C_7524_-NONE-_-NONE-`.

**Update 2026-12-07 (issue #3143):** Eric authorized the public branch; Q1+Q2 are replaced by one query (Q3, below the cap). See the issue comment.

## Query (parameterized; pass the 82 values as ARRAY<STRING> parameters)

```sql
-- Q1: every transaction of the 82 awards, by exact award key.
SELECT award_id, piid, txn_id, mod_number, action_date, pop_end_date, ordering_period_end_date,
       awarding_agency_code, fiscal_year
FROM `market-assasin.usaspending.awards`
WHERE award_id IN UNNEST(@award_ids)
ORDER BY award_id, action_date, mod_number;

-- Q2 (diagnostic, same scan): any award key the warehouse holds for these PIIDs that is NOT in @award_ids,
-- so a key-format mismatch is visible instead of silently returning fewer rows.
SELECT piid, award_id, COUNT(*) AS txns
FROM `market-assasin.usaspending.awards`
WHERE piid IN UNNEST(@piids) AND award_id NOT IN UNNEST(@award_ids)
GROUP BY piid, award_id
ORDER BY piid;
```

## Guards (Codex enforces)
1. Verify the active identity is the read-only impersonated service account; print it.
2. Dry-run each query first and report `totalBytesProcessed`. Expected: a few GB (column scan of a ~65M-row
   table; the table is partitioned by `fiscal_year` and clustered by recipient, so the key filter does not prune).
3. Run with `maximum_bytes_billed = 10 GB` (10,737,418,240). If the dry run exceeds it, stop and report.
4. Do not modify anything. Do not run any other query.

## Output
- `docs/benchmarks/runs/2026-12-07/timing-history/bq-mods.csv`: Q1 rows, header exactly
  `award_id,piid,txn_id,mod_number,action_date,pop_end_date,ordering_period_end_date,awarding_agency_code,fiscal_year`,
  dates as `YYYY-MM-DD`, NULL as empty.
- `docs/benchmarks/runs/2026-12-07/timing-history/bq-mods-diagnostic.csv`: Q2 rows (may be empty; keep the header).
- `docs/benchmarks/runs/2026-12-07/timing-history/bq-run.json`:
  `{identity, run_at, q1:{bytes_processed, bytes_billed, rows, job_id}, q2:{...}, awards_found, awards_missing:[award_id...]}`.
  An award with zero rows is listed in `awards_missing`, never dropped.

Commit those three files to branch `codex/t6-bq-mods` (from `claude/recompete-defense-eval`), push through the
pre-push gate (no `--no-verify`), and reply on the coordination issue with the commit SHA, row count, awards
found/missing and bytes billed. No PR, no merge. The data is public USAspending data; no customer data is involved.

## Then (Claude)
Claude adds a `--bq <csv>` input to `scripts/incumbent-eval/timing-history.mts`, scores all 82, and compares the 43
overlapping contracts against the USAspending files (same end date per as-of date = warehouse history verified).
