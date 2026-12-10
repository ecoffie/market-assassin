# DoD blind spot: tested inside Mindy (2026-12-10)

Question: does Mindy itself show the blind spot, and does Mindy show the announced award anyway?
Method: Mindy's customer MCP tools (`get_award_detail`, `search_past_contracts`) on getmindy.ai, 2026-12-10,
for a random sample (seed 11) of single-contract new awards announced 2026-09-01 to 2026-11-07 (complete 30-day
window) from `awards.csv.gz`, split by the warehouse match in `bq-match.csv`. No database was queried directly.

| Group | Contract | Announced | Service | Announced $M | Mindy `get_award_detail` |
|---|---|---|---|---|---|
| no match | W912CH26DA086 | 2026-09-28 | Army | 500.0 | none_found |
| no match | SP470126D0035 | 2026-09-30 | DLA | 903.0 | none_found |
| no match | W912PL26CA027 | 2026-09-28 | Army | 109.9 | none_found |
| no match | SPE60326C5016 | 2026-09-28 | DLA | 9.7 | none_found |
| no match | W912QR26FA317 | 2026-10-01 | Army | 13.0 | none_found |
| no match | W912DQ26CA049 | 2026-09-21 | Army | 13.6 | none_found |
| no match | W912PM26CA021 | 2026-09-18 | Army | 11.5 | none_found |
| no match | N0017426C1009 | 2026-09-30 | Navy | 197.0 | none_found |
| matched (control) | W912DW26FA094 | 2026-09-08 | Army | 12.6 | found (Stantec, PoP start 2026-09-02) |
| matched (control) | W912DR26DA026 | 2026-09-01 | Army | 26.6 | found (Usalco IDIQ) |
| matched (control) | FA852426D0014 | 2026-09-01 | Air Force | 10.4 | found (Arista Aviation IDIQ) |

Result: 8 of 8 unmatched awards are absent from Mindy; 3 of 3 controls are present. A customer search for the
first one (`search_past_contracts`, recipient "Allen Control Systems", Army, since 2026-09-01) returns no awards with
`result_state: partial` and a lag note that DoD data is "only reliably current through about 2026-09-11" and to
"check SAM.gov award notices or the agency announcement". Mindy does not claim no award was made.

Gap: Mindy has the parser and table design for the daily announcements (`src/lib/dod-contracts/ingest.ts`,
`supabase/migrations/20261206_dod_contract_announcements.sql`), but the migration is not applied in production, so no
announcement is stored or served yet. Next build (branch `claude/dod-announced-awards-tool`, own PR): when an award
lookup or a recent DoD search comes back empty, show the matching announced award; load the archive; apply the
migration with Eric's go.
