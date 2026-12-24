# Production ledger: award-terms fields

| Step | File | Status | Who / when | Evidence |
|---|---|---|---|---|
| 1 | `01-ddl-add-columns.sql` | ⛔ NOT EXECUTED | n/a | n/a |
| 2 | load `awards_raw` (`scripts/usaspending-ingest/load-to-bq.sh`) | ⛔ NOT EXECUTED | n/a | n/a |
| 3 | `02-backfill-from-raw.sql` (`@apply=false` dry run) | ⛔ NOT EXECUTED | n/a | n/a |
| 4 | `02-backfill-from-raw.sql` (`@apply=true`) | ⛔ NOT EXECUTED | n/a | n/a |
| 5 | `05-verify-after-execution.sql` | ⛔ NOT EXECUTED | n/a | n/a |
| 6 | `06-sample-vs-live.md` comparison (design only) | ⛔ NOT RUN | n/a | n/a |
| 7 | Flip `AWARD_TERMS_COLUMNS_REQUIRED` | ⛔ NOT DONE | n/a | n/a |

Record each step here when it runs: the exact command, job id, bytes billed, row counts before and after, and the verify output.
