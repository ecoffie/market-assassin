# Codex Local job: study 5 amendment 1, BigQuery solicitation link (READ-ONLY, parked)

Protocol: [`protocol-v2-amendment-1.md`](protocol-v2-amendment-1.md), registered at `1795c948` before any query.
This job is the only step that needs BigQuery. Everything else uses public USAspending.

## Rules for the executor

- Read-only: the SQL is SELECT only. No DDL or DML, no destination table, no writes anywhere in BigQuery.
- No live SAM.gov calls. No production database. Public data only (USAspending warehouse table).
- Run the dry run first and post the bytes billed before the real run.

## Commands (from the PR worktree)

```bash
npx tsx scripts/gao-protest-time/bq-job.mts
```

```bash
bq query --use_legacy_sql=false --dry_run < scripts/gao-protest-time/bq-solicitation-link.sql
```

```bash
bq query --use_legacy_sql=false --format=csv --max_rows=100000 < scripts/gao-protest-time/bq-solicitation-link.sql > docs/research/gao-protest-time/bq-solicitation-link.csv
```

The rest runs without BigQuery (public USAspending, cached):

```bash
npx tsx scripts/gao-protest-time/identify-bq.mts
```

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/history.mts --pass b --max-wait-min 90
```

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/score.mts --pass b
```

## Reach, in principle (counted before any query)

- The second pass covers the **55** protests v2 could not identify.
- **47** of them name a solicitation number, so they can be linked. **8** name none and stay UNDECIDABLE.
- Warehouse coverage: transactions start 2015-10-01.
  - **30** of the 47 have decisions dated 2016 or later.
  - The other 17 link only if their follow-on and incumbent awards had actions after that date.
- To reach 50 decidable in total (first pass 36), the second pass must decide at least **14** more cases. v2 decided 36 of the
  40 it identified, so this needs roughly 16 or more identifications out of 47. That is possible, but not likely to be known
  until the run.

## Cost (estimate, not measured)

- No dry run was possible from the authoring session (no BigQuery credentials there).
- The query reads 8 columns of the transaction-grain `awards` table (about 65M rows), referencing the table twice. A comparable T6
  query over that table scanned 9.05 GB (GovCon-Bench ledger, 2026-12-07).
- Expected: **about 5-20 GB, roughly $0.03-0.13 on demand**. The dry run gives the real figure.

## Result (2026-12-11)

Run by the Claude Local executor: dry run 8,024,666,455 bytes (about 8.0 GB); real run 110 rows. Outputs are committed at
`5df40947`, and the write-up is in `findings.md` under "Second registered pass". To reproduce pass b from the branch, run
`score.mts --pass b`: it reads `identified-v2b.json` and `history-v2b.json`.
