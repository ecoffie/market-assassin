# Award-terms fields on `usaspending.awards` (⛔ nothing executed)

**What:** 5 nullable, per-transaction columns on the BigQuery awards warehouse. They come from the USAspending `Contracts_PrimeTransactions` CSV that the weekly ingest already downloads, so there's no new data source. CSV names were checked against the USAspending data dictionary on 2026-12-24.

| Column | CSV column | Meaning |
|---|---|---|
| `base_and_all_options_value` | `base_and_all_options_value` | FLOAT64. This action's change to base + all options. **Award ceiling = SUM over the award's actions**, and only when every action reports one; otherwise it is unknown (NULL), never 0. |
| `pop_potential_end_date` | `period_of_performance_potential_end_date` | End date if every option is exercised |
| `recipient_congressional_district` | `recipient_congressional_district` | As reported (district lines change with redistricting) |
| `federal_accounts_funding_this_award` | `federal_accounts_funding_this_award` | Federal account codes, `;`-separated |
| `treasury_accounts_funding_this_award` | `treasury_accounts_funding_this_award` | Treasury account symbols, `;`-separated |

Eric asked (2026-12-24) for ceiling, option end date, offers, competed method, district and funding account in the weekly load. **Offers and competed method** are `number_of_offers_received` and `extent_competed_code`. They are already in code from `tasks/competition-fields/`, whose DDL and backfill have also not been executed. The two DDLs together give all six.

**The stale ceiling this replaces:** `potential_award_value` (CSV `potential_total_value_of_award`) is an award-level snapshot that differs row to row. Readers took the newest row's value:
- `src/lib/mrr/office-awards.ts`
- `src/lib/capstat-rebuild/firm-awards.ts`

On H9240421F0077 that gave $76.2M against $93.4M live. Summing the per-action `base_and_all_options_value` matched the live award API exactly (`tasks/diligence-register-halvik-scorecard-2026-10-07.md`). Both readers now call `awardCeilingSql()`:
- With `AWARD_TERMS_COLUMNS_REQUIRED = false` (today) it emits the old expression byte-for-byte, so nothing changes until the columns are loaded and verified.
- After the flip it emits the sum.

## Order of operations (each step needs Eric's approval; HIGH: two reviews + Eric)

1. **DDL:** `01-ddl-add-columns.sql`. Metadata-only ALTER: no rows rewritten, no bytes billed.
   - From the next weekly ingest on, `resolveAwardTermsColumnsMode` sees the 5 columns and the MERGE writes them for its window.
   - A partial DDL makes the ingest refuse to run.
   - Before the DDL, the MERGE is byte-identical to today's (tested).
2. **Load `awards_raw`** with `scripts/usaspending-ingest/load-to-bq.sh` (~137 GB production write). The competition backfill needs the same load, so one load serves both.
3. **Backfill dry run:** `02-backfill-from-raw.sql` with `@apply=false`, one fiscal year at a time. Price it first with its §D SELECTs and `bq query --dry_run`.
4. **Backfill:** the same file with `@apply=true`. It writes NULL → value only, in a transaction.
5. **Verify:** `05-verify-after-execution.sql` gives fill rates, ceiling known vs unknown per FY, and the Halvik spot check.
6. **Sample vs live:** `06-sample-vs-live.md`. Per Eric, the warehouse is not the first source until a sample matches live USAspending on the six fields.
7. **Flip `AWARD_TERMS_COLUMNS_REQUIRED = true`** in the commit after 5 and 6 pass. That flip also turns on the summed ceiling in every reader.
8. **Rollback:** `99-rollback.sql`. Every line is commented out, which `scripts/audit-awards-schema-writers.mjs` enforces.

## What this does NOT do

- It writes nothing to BigQuery and changes no production setting.
- It doesn't make the warehouse the first source for the award panel. That waits for step 6.
- It doesn't add the six fields to `award_detail_lookup` or the award panel's backup card. Those follow once the columns are loaded.
