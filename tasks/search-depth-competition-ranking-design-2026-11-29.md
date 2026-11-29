# Search depth: rank by competition across the whole market (design, not built)

Status: DESIGN ONLY (2026-11-29). Owner: Agent 1. Review: Agent 4. Any migration or new ingest column needs Agent 4
and the coordinator (CLAUDE.md release control); nothing here is applied.

## The problem

"Where is the least competition for X?" is answered from a **sample chosen by end date**, not from the market.

What happens today (`src/mcp/tools/expiring-contracts.ts`, `src/lib/recompete/query.ts`):

1. `get_expiring_contracts` reads `recompete_opportunities` with the customer's filters, ordered by
   `period_of_performance_current_end` ascending, and keeps `limit` rows: default 50, maximum 200
   (`query.ts`: `order(...).limit(limit + DEDUPE_HEADROOM)`).
2. Of those rows, at most `COMPETITION_LOOKUP_CAP = 50` get a live per-award USAspending lookup for offers received,
   extent competed and set-aside. `orderLookupCandidates` (2026-11-28) picks which 50: the query's set-aside group
   first, then larger value, then sooner end date.
3. Offers received exist **only** through that live lookup. `recompete_opportunities.number_of_offers` is not synced
   (`usaspending-sync.unit.test.ts`), the USAspending search endpoint returns it NULL, and the BigQuery `awards`
   warehouse does not carry it (`scripts/ingest-usaspending-awards.ts` header).
4. The answer ranks those ≤50 rows and quotes `_meta.competition.coverage_line` ("Competition checked on X of Y
   contracts …"), where Y is the rows returned, not the market.

So a national question ranks the first 40–60 contracts to end. A small set-aside award ending in month 14 is never
looked at, even when it drew one offer. The coverage line is honest about the rows but silent about the market.

## Goal

Rank contracts by competition across **every** contract that matches the question (filters + window), and state
coverage against that whole population: "offers reported on X of Y matching contracts in the market".

Non-goals: changing the answer rules (COMPETITION_ANSWER_RULES stay; they get better inputs), ranking places (states,
cities) from samples (still forbidden: `assess_market_depth` counts only), and live SAM calls in the ranking path.

## Options

| | Where competition facts come from | Market-wide? | Cost / risk |
|---|---|---|---|
| **A. Persist lookups** | Every live per-award lookup (today's path) is written to a `contract_competition_facts` table keyed by award id; later queries read it first | Grows over time; never complete on its own | Small. One table + a write on the existing path. Coverage is honest but partial |
| **B. Warehouse columns** | Add `number_of_offers_received` and `extent_competed` to the BigQuery `awards` ingest from the USAspending **bulk** award download (contract transaction files carry both; to verify on one file before building), roll up to award level | Yes, the whole corpus | Ingest change + backfill over 65M transaction rows; byte budget per query must be measured (dry run) like `buying-offices.ts` |
| **C. SAM.gov Contract Awards API** | Server-side filter on offers (`docs/sam-apis.md` lists `number_of_offers_received_to`; to verify) | Yes, per query | Shared, unmetered-by-header SAM key quota (CLAUDE.md rule 6: cache first). Not acceptable as the ranking path |

**Recommendation: B for the population, A as the serving cache, C rejected for ranking.**

- B is the only option that makes "across the whole market" true. A alone keeps the ranking a sample, just a larger
  one.
- A remains useful: the recompete rows the customer sees get their facts from the same award record the live lookup
  reads today, so a fact shown on a row and the fact used for ranking never disagree.

## Design (B + A)

### Data

1. **Warehouse (B).** The awards ingest keeps two more columns per transaction: `number_of_offers_received` (INT64,
   NULL when not reported) and `extent_competed` (STRING code). A view or rollup gives one row per award: the base
   award's values (offers are reported on the award action, not on every mod), `award_id`, `piid`, `naics`, `psc`,
   `awarding_agency/sub/office`, `pop_state`, `set_aside`, value, period of performance.
   - NULL stays NULL. Never 0, never 1 ("unknown is never zero", data-integrity rule 5).
   - IDVs and simplified acquisitions often carry no offers count: they are counted as `offers_not_reported`, not
     dropped (the `competition-depth.ts` honesty rule).
2. **Facts cache (A).** `contract_competition_facts(award_key PK, extent_competed, number_of_offers, set_aside,
   source ∈ {usaspending_award, usaspending_parent_idv, warehouse}, observed_at)`. Written by the existing live lookup
   (cache-first: read before the live call). Migration is idempotent (`IF NOT EXISTS`), applied only with
   `--only <file>` after approval.

### Ranking

A new read path, server-side, over the whole population for the filters and window:

1. **Population** = every in-window contract that matches the filters (exact count, not a fetched page, so PostgREST's
   1,000-row cap and the `limit` never shape it).
2. **Join** competition facts: cache (A) first, then the warehouse rollup (B).
3. **Score** (deterministic, documented, no model):
   - eligibility first: the row's set-aside is in the customer's group (same rule as `orderLookupCandidates`);
   - then fewest offers reported (1 before 2 before 3…); `not competed` is its own class, never "1 bidder" (rule
     already in COMPETITION_ANSWER_RULES);
   - then value, then sooner end date, then contract id (stable).
   Rows with offers not reported are **not ranked** as low competition; they are counted.
4. **Return** the top N rows (default 20) with their facts and `competition_fields_source`, plus:
   - `coverage_line`: "Offers reported on X of Y matching contracts (Z not reported); ranked from all Y." Y is the
     population, not the rows returned.
   - `population_total`, `offers_reported`, `offers_not_reported`, `ranked_from: 'population'`.

### Surfaces (one fix = every surface)

- `get_expiring_contracts` gains `rank_by: 'competition'` (default unchanged: end date). With it, rows come from the
  ranking path and `_meta.competition` carries the population coverage. Hosted MCP and chat share it through
  `runMcpTool`; catalog gate updated in the same PR.
- COMPETITION_AND_START_PLAYBOOK step A calls `get_expiring_contracts(rank_by = 'competition', …)` instead of relying
  on end-date order.
- The Map's Recompete horizon is not changed by this track.

## Interim (no new data, small PR)

Before B lands, pick the 50 live lookups from the **whole population** instead of from the first `limit` rows by end
date: query the population's ids and set-aside/value columns only (cheap), run `orderLookupCandidates` over all of
them, look up the top 50, and say so in the coverage line ("Competition checked on 50 of 1,240 matching contracts,
chosen by set-aside fit and value"). Still a sample, stated as one; better choice of sample. No migration.

## Acceptance (before any release)

1. **Oracle rows.** Two national least-competition questions whose winning rows sat past the end-date cut
   (`36C24823P1069`, `36C25024P1895`, from the 2026-11-28 lookup-order fix) rank in the top N from the population.
2. **Coverage truth.** `population_total` equals an exact SQL count for the same filters (oracle query in the PR).
3. **Unknown is never zero.** A fixture with offers NULL is counted in `offers_not_reported` and never ranked as
   single-bid. Unit test.
4. **Byte budget.** BigQuery dry-run bytes for the ranking query at national scope, recorded in the PR, under the
   budget the warehouse tools already use.
5. **Benchmark.** B4 (least competition, `tests/fixtures/claude-mcp-baseline`) is no `worse` on any HARD dimension.
6. **Replay.** `scripts/mcp-find-replay.ts`-style replay on 10 recorded competition prompts: every changed answer is
   classified.

## Open questions for Agent 4 / Eric

1. Confirm the bulk download columns (one contract transaction file) before the ingest change is scoped.
2. Approve the `contract_competition_facts` migration (A) separately from the ingest change (B)?
3. Default N for `rank_by: 'competition'` (20 proposed).
4. Ship the interim lookup-choice change first (recommended: small, no migration)?
