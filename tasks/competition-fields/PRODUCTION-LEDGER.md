# Production ledger: competition fields

| Step | File | Status | Who / when | Evidence |
|---|---|---|---|---|
| 1 | `01-ddl-add-columns.sql` | ⛔ NOT EXECUTED | n/a | n/a |
| 2 | `02-backfill-from-raw.sql` (`@apply=false` dry run) | ⛔ NOT EXECUTED | n/a | n/a |
| 3 | `02-backfill-from-raw.sql` (`@apply=true`) | ⛔ NOT EXECUTED | n/a | n/a |
| 4 | `05-verify-after-execution.sql` | ⛔ NOT EXECUTED | n/a | n/a |
| 5 | Flip `COMPETITION_COLUMNS_REQUIRED` | ⛔ NOT DONE | n/a | n/a |

Record each step here when it runs: the exact command, job id, bytes billed, row counts before/after, and the verify output.
