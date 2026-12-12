# Forecast expansion: rank buyers by customer demand × thinness, then pick the first 5 scrapers

**Status:** a proposal for Agent 4 / Eric (2026-11-29).
- No scraper is built, nothing is written, and no live source is called.
- The ranking inputs (§2) are read-only queries for Claude Local. This container has no production credentials.
- The provisional pick (§4) is a hypothesis until §2 runs. Re-rank with the measured numbers before building anything.

## 1. What we hold today (from the code and the closeout record)

There are 20 publisher codes (`FORECAST_SOURCE_AGENCY_CODES`, `src/lib/forecasts/agency-identity.ts`) and 12 canonical upstream instances (`docs/forecast-phase-ii-final-disposition.md`).

| Covered | How |
|---|---|
| DHS, DOE, HHS, NASA, DOJ, EPA, SSA, NRC, Treasury, STATE | own feed |
| DOI, USDA, VA, DOT, GSA, DOL, NSF | GSA Acquisition Gateway CSV (one instance) |
| Navy (LRAE), USACE | Navy LRAE; USACE manual (controlled) |
| ONR, NRL | historical only (no current producer) |

Known gaps the identity model already reports honestly (`coverage: 'none'` or `unresolved_publisher`, never a zero):

- **DoD, outside Navy and USACE:**
  - Army (all but USACE)
  - Air Force / Space Force
  - DLA
  - SOCOM
  - DISA, DHA, MDA, DARPA
- **DOT / DOJ children with no feed of their own:** FAA, FBI, DEA, ATF.
- **No publisher identity at all:** Commerce (NOAA, NIST, Census), HUD, SBA, Education, OPM (`tasks/discovery-forecast-coverage-2026-09-23.md`).

## 2. The two inputs (read-only, Claude Local)

### 2a. Customer demand: which buyers our customers ask about

Paying and active customers count more than everyone else. Each signal is counted **per distinct user**, so one heavy user can't dominate.

```sql
-- D1. Saved searches: the agency multi-select (pipe-separated) per distinct user
SELECT TRIM(a) AS agency, COUNT(DISTINCT s.user_email) AS users
FROM saved_searches s, UNNEST(string_to_array(s.filters->>'agency', '|')) AS a
WHERE COALESCE(s.filters->>'agency', '') != ''
GROUP BY 1 ORDER BY users DESC LIMIT 40;

-- D2. Pipeline: the agency on tracked pursuits, per distinct user
SELECT agency, COUNT(DISTINCT user_email) AS users
FROM user_pipeline WHERE COALESCE(agency, '') != ''
GROUP BY 1 ORDER BY users DESC LIMIT 40;

-- D3. Paying subset: repeat D1 and D2 joined to purchases_canonical (active paid) — the weighting input.
```

Normalize the raw agency strings to identities with `resolveForecastAgencies()` / `resolveForecastAgencyIdentity()` in `src/lib/forecasts/agency-identity.ts` (the same resolver Discovery uses), so "DEPT OF THE ARMY", "ARMY" and "W9…" offices land on one row. **Report the unresolved strings as a separate list, never as zero.**

If Claude Local can read the Ask Mindy logs, add one more input: the count of `find_opportunities` / `get_agency_forecasts` calls whose agency argument resolves to a gap identity.

### 2b. Thinness: how much buying each gap represents, with no forecast coverage

```sql
-- T1. Net contract obligations by awarding agency / sub-agency, last complete FY (BigQuery).
--     Dedupe txn_id in a subquery first (tasks/awards-warehouse-duplicate-txn-2026-11-28.md).
SELECT awarding_agency, awarding_sub_agency, SUM(obligation_amount) AS net_obligated, COUNT(DISTINCT award_id) AS awards
FROM (
  SELECT * FROM `market-assasin.usaspending.awards`
  WHERE fiscal_year = 2025
  QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id) = 1
)
GROUP BY 1, 2 ORDER BY net_obligated DESC LIMIT 60;
```

```sql
-- T2. Forecast rows we hold per publisher (Supabase)
SELECT source_agency, COUNT(*) AS rows FROM agency_forecasts GROUP BY 1 ORDER BY 2 DESC;
```

Thinness for a buyer = obligations with **no** publisher code, i.e. coverage `none` / `unresolved`. A `partial` identity (Army via USACE) counts its uncovered share.

## 3. Score

`score = demand_users_weighted × log10(uncovered_obligations)`, where `demand_users_weighted` = all distinct users + 2 × paying users.

- **Log on dollars:** DoD's dollars would otherwise swamp every civilian gap, whatever customers ask for.
- **Feasibility filter (applied after scoring, not inside it):** each candidate needs a public, machine-readable forecast published by the agency itself.
  - A login wall (Login.gov / CAC), an Akamai block or a PDF-only source drops the candidate to "controlled / manual" (the USACE precedent). It doesn't block it outright.

## 4. Provisional first 5 (a hypothesis until §2 runs)

The order is driven by public spend size, the gap's width, and what customers ask Ask Mindy about in the records already in this repo. Source URLs are **not** listed here because none were verified in this pass. Verify each one at build time, as `docs/PRD-dod-forecast-scrapers.md` already requires.

| # | Buyer | Why it ranks | Known source shape (unverified) | Risk |
|---|---|---|---|---|
| 1 | **Army** (non-USACE) | Largest DoD buyer; today only USACE (`partial`) | per-command forecast pages / spreadsheets | fragmented across commands |
| 2 | **Air Force / Space Force** | Second-largest gap; `none` | AF small business forecast (web / Excel) | may require CAC for detail |
| 3 | **DLA** | Goods-heavy; many small-business customers; `none` | Long Range Acquisition Estimates (Excel) | large file; NSN-level items |
| 4 | **Commerce** (NOAA / NIST / Census) | Largest civilian buyer with **no publisher identity at all** (`unresolved_publisher`) | check Acquisition Gateway first: if Commerce is in the Gateway CSV, it's a config change, not a scraper | possibly zero work |
| 5 | **SOCOM** or **DISA** (whichever §2 ranks higher) | High customer interest in prior Ask Mindy cases (SOCOM cyber); `none` | per-agency forecast page | small row counts |

Before any new scraper, **check the Gateway CSV first** for every candidate. One Gateway instance already serves 7 agencies. A buyer already in that file is a mapping change, not a build. The NSF case showed this: 33 of 37 ids matched the Gateway.

## 5. Build rules each scraper inherits (already in the codebase)

- Write through `src/lib/forecasts/writer.ts` and register a canonical instance in `data_source_instances` / `data_source_pair_bindings`.
- New publishers start **suspended** with a proposed floor (`scripts/forecast-publisher-floor.ts`). Alerts stay off until an explicit activation.
- Bulk loads go through `runPublisherBackfill` (the `agency_forecasts_floor_guard` trigger refuses them otherwise). Only the 5 daily crons may declare `forecastWriterClient('daily_sync')`.
- Add the identity to `agency-identity.ts`, moving it from `none` to `represented`. The cross-surface discovery gate must stay green.
- Ship the route first and curl it for a 200 on prod. Insert the `cron_jobs` row **after** that, never in the same push. Add the data-inventory row.

## 6. Asks

1. **Claude Local:** run D1–D3 and T1–T2 and return the tables. I'll re-rank with them, and also confirm or rule out Commerce in the Gateway CSV.
2. **Eric:** approve building the top 2 after the re-rank (each is its own draft PR with fixtures, dry run only, publisher suspended).
