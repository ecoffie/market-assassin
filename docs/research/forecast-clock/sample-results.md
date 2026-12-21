# Mindy Institute Study 4: Agency Forecast Sample — Query Results

## Run Metadata
- **Origin Commit:** `a9c80552827e4a0f9e8b23ec216dbcce68eaab2c`
- **SQL File:** `docs/research/forecast-clock/forecast-sample.sql` (commit `831108a570c85964b4c4b86aec7f18b46d4d2919`, run unmodified)
- **Run Timestamp (UTC):** 2026-12-19T19:36:13.074Z
- **Database Target:** Production Supabase (`krpyelfrbicmvsmwovti`)
- **Transaction Mode:** `BEGIN READ ONLY; ... ROLLBACK;`
- **Errors:** None

## Query 2: Population Totals (5 rows)

| source_agency | forecasts_with_quarter | contracts | quarter_ended |
| :--- | :--- | :--- | :--- |
| NAVY | 1959 | 1728 | 332 |
| HHS | 1660 | 1197 | 698 |
| DOJ | 435 | 353 | 117 |
| ONR | 47 | 46 | 5 |
| NRL | 7 | 6 | 1 |

## Query 1: Sample Summary (400 rows)

Full 400-row sample saved to `docs/research/forecast-clock/sample.csv` (columns: `publisher, contract_number, fiscal_year, anticipated_quarter, planned_quarter_end, forecast_first_seen`).
