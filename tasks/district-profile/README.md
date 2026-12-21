# Congressional district contracting profile (⛔ nothing executed)

**What:** a profile of federal **contract** money for any congressional district: obligations per fiscal year (default FY2021 to FY2025), small business, 8(a), minority-owned and Black American-owned participation (plus woman-owned, SDVOSB and HUBZone), top agencies, sub-agencies, recipients (parent rollup), NAICS codes and set-aside types, rank within the state, and the coverage of the data behind every number. Place of performance and recipient location are kept apart. Today's district boundaries are applied to every year by default; the boundaries in force at award are available as `basis: original`.

Eric, 2026-12-20: approved in principle, subject to reviewing this production database change. It belongs in Data Core and Ask Mindy, independent of the Opportunity Map. The CBC scorecard is a validating use case, not a design limit.

## Why a new table, not new `awards` columns

`awards` is rebuilt from its own column list (`scripts/usaspending-ingest/build-derived.sql`), so each column group added to it (IDV, competition) has to be threaded through the MERGE, the rebuild, the schema classifier and the parity tests, and a missed thread silently drops data on the next rebuild. `award_district_facts` is a separate table keyed by `txn_id` (the key `awards` uses). Nothing in this change can alter an `awards` row, and an `awards` rebuild cannot drop the facts.

## Source

The USAspending bulk `Contracts_PrimeTransactions` CSV the weekly ingest already loads into `awards_ingest_staging` (the full archive is `awards_raw`). No new data source. 16 CSV columns are read (`src/lib/district-profile/facts-schema.ts`, `FACTS_SOURCE_COLUMNS`). Three were checked against the USAspending data dictionary on 2026-12-20 (`c8a_program_participant`, `black_american_owned_business`, `contracting_officers_determination_of_business_size_code`). The district and other ownership column names come from the bulk file layout and **must be confirmed by the preflight in 01 before anything runs**.

## Tables

| Table | Kind | Grain | Written by |
|---|---|---|---|
| `award_district_facts` | new, additive | one row per contract transaction (`txn_id`) | 02 backfill (once per FY), then the weekly ingest MERGE |
| `district_annual` | derived, replaceable | side × basis × state × district × fiscal year | 03 |
| `district_top` | derived, replaceable | side × basis × state × district × fiscal year × dimension, top 200 per year | 03 |

District values are normalized to two digits whether the CSV writes `6`, `06`, `6.0`, `NC-06` or at-large `AL` / `NC-AL` / `00` (`98` delegate); anything else, including numbers above 53, is NULL = not reported. 01's step 0b samples the real values before the table is created. The join key `txn_id` is projected exactly as the awards MERGE projects it, so every facts row joins its `awards` row. Ownership flags are TRUE / FALSE only when the CSV says so; anything else is NULL = unknown. In the rollups, money with no district is kept under `__NOT_REPORTED__` and money whose transaction has no facts row yet under `__NOT_LOADED__`, so a state's total always reconciles (05 query d) and coverage is measurable.

## Order of operations (each step needs Eric's approval)

1. **Preflight + DDL:** `01-ddl-create-facts-table.sql`. Run the preflight query in its header first; all 16 source columns must be present in `awards_ingest_staging`. Then the CREATE (one new empty table, metadata only).
2. **Backfill:** `02-backfill-facts-from-raw.sql`, one fiscal year per run, `@apply = false` first (read the would-insert counts and `--dry_run` bytes), then `@apply = true`. Needs `awards_raw`; the header gives the alternative (a past-window re-run of the weekly ingest).
3. **Rollups:** `03-build-rollups.sql` (CREATE OR REPLACE of two derived tables).
4. **Verify:** `05-verify-after-execution.sql` (fill rates, no duplicate keys, district format, rollups reconcile to state totals, NC-06 spot check).
5. **Rollback** if ever needed: `99-rollback.sql` (every line commented).

Until step 3 has run, `get_district_contracting_profile` answers `unavailable` with the reason. It never shows zeros for data that was not loaded.

## Code in this PR

- `src/lib/district-profile/facts-schema.ts`: the canonical column list, typed projections, the shared source SELECT, the weekly MERGE and the DDL.
- `src/lib/district-profile/facts-ingest.ts` + one call in `scripts/ingest-usaspending-awards.ts`: after the awards MERGE, MERGE the same staged rows into the facts table. Skips itself while the table does not exist. A failure is logged and never fails or undoes the awards MERGE.
- `src/lib/district-profile/rollup-sql.ts`: the two rollup statements.
- `src/lib/district-profile/profile.ts`: reads the rollups (clustered on state, district; about a MB per request, capped at 1 GiB billed) and composes the profile.
- MCP tool `get_district_contracting_profile` (Ask Mindy reaches it through the MCP catalog).

## Not in this PR

- A schedule for 03 after each weekly ingest (a cron row is a production change; decide after the first manual run).
- National rank across all districts (rank within the state is included).
