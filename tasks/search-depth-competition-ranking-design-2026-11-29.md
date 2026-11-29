# Search depth: rank by competition across the whole market

Status: **BUILT** (2026-11-29). Owner: Agent 1. Review: Agent 4. Ranking: ecoffie/market-assassin#2671 (merged).
Intent arguments: ecoffie/market-assassin#2677. Stored competition fields: Agent 3, ecoffie/market-assassin#2643 (warehouse
columns) and ecoffie/market-assassin#2669 (`recompete_opportunities` columns + backfill). Those two need Eric's approval and
are not applied. This file is the design record; the replay record is
`tasks/search-depth-replay-section-a-2026-11-29.md`.

## The problem (measured on production, 2026-11-29)

"Where is the least competition for X?" was answered from a **sample chosen by end date**. For `get_expiring_contracts`,
NAICS 238220, national, 18 months: **936** contracts matched, **200** were listed (all ending 2026-11-30 → 2027-01-07),
and **50** were looked up for offers received. #2609 ordered those 50 within the listed rows only. Offer counts came
only from that live per-award lookup: `recompete_opportunities.number_of_offers` was 0% filled and the BigQuery
warehouse did not carry it.

## What was built

1. **Rank every matching contract on stored signals** (#2671). With competition on, `queryExpiringContracts`'
   `competitionPool` reads every row matching the filters, in 1,000-row pages of cheap columns, bounded at 10,000.
   Truncation is measured against the exact count. Ranking (`orderLookupCandidates`):
   1. set-aside fit;
   2. recorded offers (1–2 first; null is never low);
   3. value;
   4. end date.

   The top 50 are fetched in full and looked up. The coverage line opens "Ranked N matching contracts on stored
   signals (…); looked up the top M." An answer rule keeps that sentence and forbids "the N least competitive in the
   market".
2. **Intent arguments** (#2677). Different questions get different candidates:
   - `max_offers` ("one or two offers");
   - `competition: 'not_competed'` ("sole source");
   - `max_value` ("small / under $X");
   - `eligible_set_asides` (a named set-aside, or "small business").

   A row matches only on a known fact. Not reported and not checked are left out and counted in
   `_meta.competition.intent`. The playbook maps phrasing to arguments and never adds one unasked.
3. **Stored facts** (Agent 3, pending approval). `number_of_offers`, `competition_type` and a precomputed
   `competition_class` on `recompete_opportunities`, from the warehouse's per-transaction columns. Once filled, the
   ranking uses them with no code change. Adding `competition_class` to the pool columns is a one-line follow-up after
   the migration is applied.

## Result (Section A replay, C1–C8, recorded production set of 926/936 contracts)

| | Lookups past the first page | Contracts in the top 10 of 6+ of 8 prompts |
|---|---|---|
| Before | 0 of 50 | 6 |
| #2671 | 40–48 of 50 | 8 (identical filters on C1/C3/C4/C8) |
| #2671 + #2677 | 40–48 of 50 | **1** |
| + stored offers (projection) | 40–46 of 50 | 3 |

## Decisions kept from the design

- **SAM.gov Contract Awards API: rejected for ranking.** Shared, unmetered-by-header key quota (CLAUDE.md rule 6).
- **Unknown is never zero.** Offers not reported are counted, never ranked or filtered as low competition.
- **No ranking of places from samples.** Unchanged: places are ranked only from `assess_market_depth` counts.

## Superseded

- The interim "choose the 50 lookups from the whole population" is now the built ranking (#2671).
- The proposed `contract_competition_facts` cache is replaced by Agent 3's stored columns on `recompete_opportunities`
  (#2669), so a row shown and a row ranked read the same record.
- The proposed `rank_by: 'competition'` argument was not needed: ranking is on whenever competition lookups are on.

## Open

1. Eric's approval of #2643 / #2669, then the backfill dry run and apply (Agent 3).
2. After that, add `competition_class` to the pool columns and re-run the replay on stored facts.
3. Byte budget: not applicable today (Supabase reads only). Measure it if the ranking ever moves to the warehouse.
