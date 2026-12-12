# Data gap census: preview, 2026-12-12

*A first look at where Mindy's data has gaps. The forecast section is **measured**. The other sections list gaps **already documented** in this repo and are not re-measured here. This session has no production database access, which is why. Companion to `docs/BRIEF-forecast-coverage-loop.md`.*

## How the forecast part was measured

1. **Buyers.** Took the federal buyers ranked by **FY2025 contract obligations** (award types A–D) from USAspending's public API (`/api/v2/search/spending_by_category/awarding_agency` and `/awarding_subagency`, Oct 1 2024 – Sep 30 2025). That gives the top 40 agencies, $780.1B in total, and the top 60 sub-agencies, $766.7B.
2. **Classification.** Classified each buyer with Mindy's own rule, `forecastAgencyCoverage()` in `src/mcp/tools/forecasts.ts`. This is the function MCP `get_agency_forecasts` uses, and it shares the registry in `src/lib/forecasts/agency-identity.ts` with the forecasts page and Maps. Each buyer was asked for by its full name, then by its abbreviation.
3. **Limits.** Nothing was read from production. A buyer marked "covered" here means Mindy resolves it to a publisher, not that rows exist today.

## Headline

| Level | Contract $ (FY25) | Resolves to a forecast publisher | Gap |
|---|---:|---:|---:|
| Department / independent agency (top 40) | $780.1B | $766.6B (98%) | **$13.5B** |
| Sub-agency (top 60) | $766.7B | $501.0B (65%) | **$265.7B (35%)** |

**The department-level number flatters us. Customers ask about buyers like "Air Force", "DLA" or "IRS", and a third of the money at that level is a gap.**

**"Covered" also overstates.** Army ($107.5B) and DoD resolve as "ok" because USACE (Army) and the Navy publishers count toward them. The registry itself marks Army and DoD `coverage: 'partial'` (Army → USACE only), but the ok/unestablished gap signal drops that nuance. A gap logger should record `partial` separately.

## Forecast gaps: top 60 sub-agencies by FY25 contract dollars

There are two different kinds of gap, and the fix for each is different:
- **Source gap:** no forecast publisher exists for the buyer. The fix is a new adapter, or a recorded "no public source".
- **Identity gap?** The parent department publishes, so the rows may already be held under the parent, but the buyer's name doesn't resolve (for example ICE under DHS). The fix might be only a child identity, alias or anchor in the registry, with no new source. *Spot-checked, then measured (below): confirmed for ICE, IRS, FDA, USCIS **and CDC**.*

| Sub-agency | FY25 contract $B | Gap reason | Parent publisher we hold | Likely kind |
|---|---:|---|---|---|
| Department of the Air Force (USAF) | 98.38 | `unresolved_publisher` |  | source gap (no publisher) |
| Defense Logistics Agency (DLA) | 55.95 | `publisher_without_forecasts` |  | source gap (identity known, no feed) |
| Defense Health Agency (DHA) | 18.44 | `unresolved_publisher` |  | source gap (no publisher) |
| Missile Defense Agency (MDA) | 9.49 | `unresolved_publisher` |  | source gap (no publisher) |
| Defense Information Systems Agency (DISA) | 7.16 | `unresolved_publisher` |  | source gap (no publisher) |
| Federal Aviation Administration (FAA) | 6.03 | `publisher_without_forecasts` |  | source gap (identity known, no feed) |
| USTRANSCOM | 4.87 | `unresolved_publisher` |  | source gap (no publisher) |
| U.S. Special Operations Command (USSOCOM) | 4.30 | `publisher_without_forecasts` |  | source gap (identity known, no feed) |
| Agency for International Development (USAID) | 4.15 | `unresolved_publisher` |  | source gap (no publisher) |
| U.S. Immigration and Customs Enforcement (ICE) | 3.99 | `unresolved_publisher` | DHS | identity gap? (parent publishes; rows may already be held) |
| Internal Revenue Service (IRS) | 3.93 | `unresolved_publisher` | Treasury | identity gap? (parent publishes; rows may already be held) |
| Office of Procurement Operations (OPO) | 3.86 | `unresolved_publisher` | DHS | identity gap? (parent publishes; rows may already be held) |
| Agricultural Marketing Service (AMS) | 3.67 | `unresolved_publisher` | USDA | identity gap? (parent publishes; rows may already be held) |
| Washington Headquarters Services (WHS) | 2.66 | `unresolved_publisher` |  | source gap (no publisher) |
| United States Mint (USMINT) | 2.51 | `unresolved_publisher` | Treasury | identity gap? (parent publishes; rows may already be held) |
| Department of Education (ED) | 2.50 | `unresolved_publisher` |  | source gap (no publisher) |
| Departmental Offices | 2.19 | `unresolved_publisher` | Treasury | identity gap? (parent publishes; rows may already be held) |
| National Oceanic and Atmospheric Administration (NOAA) | 2.08 | `unresolved_publisher` |  | source gap (no publisher) |
| Federal Bureau of Investigation (FBI) | 2.06 | `publisher_without_forecasts` |  | source gap (identity known, no feed) |
| Federal Prison System / Bureau of Prisons | 2.05 | `unresolved_publisher` | DOJ | identity gap? (parent publishes; rows may already be held) |
| Offices, Boards and Divisions | 1.89 | `unresolved_publisher` | DOJ | identity gap? (parent publishes; rows may already be held) |
| Defense Advanced Research Projects Agency (DARPA) | 1.82 | `unresolved_publisher` |  | source gap (no publisher) |
| Office of the Assistant Secretary for Administration and Management | 1.75 | `unresolved_publisher` | DOL | identity gap? (parent publishes; rows may already be held) |
| Centers for Disease Control and Prevention (CDC) | 1.58 | `unresolved_publisher` | HHS | identity gap? (parent publishes; rows may already be held) |
| Indian Health Service (IHS) | 1.44 | `unresolved_publisher` | HHS | identity gap? (parent publishes; rows may already be held) |
| U.S. Citizenship and Immigration Services (USCIS) | 1.40 | `unresolved_publisher` | DHS | identity gap? (parent publishes; rows may already be held) |
| Office of the Chief Financial Officer (OCFO) | 1.40 | `unresolved_publisher` |  | source gap (no publisher) |
| Office of Assistant Secretary for Preparedness and Response | 1.38 | `unresolved_publisher` | HHS | identity gap? (parent publishes; rows may already be held) |
| Food and Drug Administration (FDA) | 1.36 | `unresolved_publisher` | HHS | identity gap? (parent publishes; rows may already be held) |
| U.S. Marshals Service | 1.30 | `unresolved_publisher` | DOJ | identity gap? (parent publishes; rows may already be held) |
| Defense Microelectronics Activity (DMEA) | 1.27 | `unresolved_publisher` |  | source gap (no publisher) |
| Federal Highway Administration (FHWA) | 1.21 | `unresolved_publisher` | DOT | identity gap? (parent publishes; rows may already be held) |
| Defense Threat Reduction Agency (DTRA) | 1.13 | `unresolved_publisher` |  | source gap (no publisher) |
| Bureau of Reclamation (BOR) | 1.07 | `unresolved_publisher` | DOI | identity gap? (parent publishes; rows may already be held) |
| Defense Counterintelligence and Security Agency (DCSA) | 1.00 | `unresolved_publisher` |  | source gap (no publisher) |
| Maritime Administration (MARAD) | 0.91 | `unresolved_publisher` | DOT | identity gap? (parent publishes; rows may already be held) |
| U.S. Patent and Trademark Office (USPTO) | 0.86 | `unresolved_publisher` |  | source gap (no publisher) |
| Office of the Secretary (OS) | 0.69 | `unresolved_publisher` |  | source gap (no publisher) |
| Bureau of Land Management (BLM) | 0.68 | `unresolved_publisher` | DOI | identity gap? (parent publishes; rows may already be held) |
| Bureau of Engraving and Printing (BEP) | 0.67 | `unresolved_publisher` | Treasury | identity gap? (parent publishes; rows may already be held) |
| Departmental Offices (DO) | 0.66 | `unresolved_publisher` | Treasury | identity gap? (parent publishes; rows may already be held) |

Notes:
- **Air Force ($98.4B)** is the largest gap. `docs/FORECAST-SOURCE-LEDGER.md` lists Army and Air Force under **BLOCKED**, so it may stay a recorded "no public source".
- **DLA ($56B), FAA, SOCOM and FBI** already have identities with `codes: []`. Mindy knows they're gaps and says so.
- **Department-level gaps** (all `unresolved_publisher` except SEC): Commerce ($4.2B), USAID ($4.2B), Education ($2.5B), SEC, Smithsonian, PBGC, NARA, OPM, GAO, CFPB, SBA, FTC, DFC, USAGM, Peace Corps, CFTC, FCC, DC Courts, EOP, National Gallery, EXIM and EEOC. Together they're $13.5B; Commerce, USAID and Education make up most of it.

## Spot check: are the "identity gap?" rows already held? (2026-12-12)

I probed with MCP `get_agency_forecasts`, which reads production `agency_forecasts`: the parent publisher plus a keyword (`keyword` searches title and description only, not `office`).

| Buyer | Result | Evidence |
|---|---|---|
| ICE | **Held under DHS. This is an identity gap.** | DHS rows with `office` `ICE/ERO`, `ICE/HSI`, `ICE/M&A/CFO`, `ICE/OD/OFTP` (11 keyword matches) |
| IRS | **Held under Treasury. This is an identity gap.** | Treasury rows with `office: INTERNAL REVENUE SERVICE` (6 keyword matches for "IRS"; "Internal Revenue Service" matched 0 because it only appears in `office`) |
| FDA | **Held under HHS. This is an identity gap.** | HHS rows with `office: FDA` |
| USCIS | Held under DHS (seen incidentally) | DHS row with `office: USCIS` |
| CDC | **Unproven by this probe; later measured as held (560 rows)** | The keyword probe only hit FDA rows that mention CDC; the DB measurement below settles it. |

Keyword counts are lower bounds, not totals.

**So the cheapest lane exists.** These buyers need a child identity keyed on `office` (like the existing CBP, USCG and CMS children), not a new source.

**Freshness gaps found in the same probe:**
- HHS forecasts were last synced 2026-10-03 (70 days old).
- Treasury was last synced 2026-08-01 (132 days old).
- Both are flagged `stale` by the tool. DHS was synced today.

## Measured follow-up (2026-12-12T16:05:40Z) and fix

**Measurement.** A read-only query on `agency_forecasts` (Eric's local session, `BEGIN TRANSACTION READ ONLY`, rolled back) confirmed all five identity gaps, **CDC included**:

| Child | Parent | `bureau` | Rows |
|---|---|---|---:|
| ICE | DHS | `ICE` + 10 `ICE/…` paths | 166 |
| USCIS | DHS | `USCIS` | 116 |
| FDA | HHS | `HHS FDA` | 1,033 |
| CDC | HHS | `HHS CDC` | 560 |
| IRS | Treasury | `INTERNAL REVENUE SERVICE` | 71 |

**Fix.** ecoffie/market-assassin#3281 adds these as child identities. That's 1,946 rows and $12.3B of FY2025 contract dollars that stop reading as a gap, with no new source.

**Drift.** The same measurement showed that audited child counts drift as the corpus grows (CMS 80 → 144, NIH 34 → 290). ecoffie/market-assassin#3284 re-audits those two and makes `verify:forecast-agency` treat audited rows as a floor.

### Remaining identity-gap candidates (measurement requested 2026-12-12, pending)

These top-60 sub-agencies read as `unresolved_publisher`, but their parent department publishes forecasts, so their rows may already be held under the parent. Each needs the same read-only measurement before any registry change: exact `bureau` / `contracting_office` strings and counts. Until then they are **unproven**, not covered and not confirmed gaps.

| Sub-agency | Parent | FY25 contract $B | Early hint from the 16:05:40Z measurement |
|---|---|---:|---|
| Office of Procurement Operations (OPO) | DHS | 3.86 | — |
| Agricultural Marketing Service (AMS) | USDA | 3.67 | — |
| United States Mint | Treasury | 2.51 | — |
| Departmental Offices | Treasury | 2.19 + 0.66 | — |
| Federal Prison System / Bureau of Prisons | DOJ | 2.05 | — |
| Offices, Boards and Divisions | DOJ | 1.89 | — |
| Office of the Asst. Secretary for Administration and Management | DOL | 1.75 | — |
| Indian Health Service (IHS) | HHS | 1.44 | `IHS` listed with **4,059** rows (exact bureau string not yet confirmed) |
| Asst. Secretary for Preparedness and Response (ASPR) | HHS | 1.38 | — |
| U.S. Marshals Service | DOJ | 1.30 | — |
| Federal Highway Administration (FHWA) | DOT | 1.21 | — |
| Bureau of Reclamation | DOI | 1.07 | — |
| Maritime Administration (MARAD) | DOT | 0.91 | — |
| Bureau of Land Management (BLM) | DOI | 0.68 | — |
| Bureau of Engraving and Printing (BEP) | Treasury | 0.67 | `BEP` listed with **23** rows (exact string not yet confirmed) |

Together these come to about **$27B** of FY2025 contract dollars.

**Other bureaus already seen under covered parents** in the same measurement are not in the top-60 table, but they are candidates for the same treatment:
- HHS: HRSA 178, ASA 36, ACF 34, OMAS 5, AHRQ 3, ASPE 1.
- Treasury: FinCEN 53, Fiscal Service 31, TTB 18, TIGTA 3, CDFI 1.
- DHS: FLETC, DHS HQ, plus one stray `DHS HQ/FEMA` row next to FEMA's 160.

**Measurement requested:** every `bureau` under DHS, USDA, DOI, DOT, DOJ, DOL, Treasury and HHS; the `contracting_office` breakdown where `bureau` is flat; and a targeted check for each candidate above. Held candidates become child identities in one PR (the #3281 pattern). Any not held move to the source-gap list.


## Other data gaps already documented in the repo (not re-measured here)

| Area | Gap | Where documented |
|---|---|---|
| Recompetes (Coming back) | `recompete_opportunities.naics_description` is **0% filled** | `CLAUDE.md` (IMI FIND, Workstream A) |
| Recompetes | Follow-on outcome (kept/lost) is dark: source `usaspending_followon_v2` is not yet verified (`VERIFIED_FOLLOW_ON_SOURCES = []`) | `src/lib/recompete/unverified-follow-on.ts` |
| Open | `notice_type_code` is NULL fleet-wide, so stage is derived from `notice_type` and titles | `CLAUDE.md` (Workstream C) |
| Open / Maps | About 477 open rows are permanently location-less (APO/FPO and foreign place of performance), so they're never mappable | `src/app/api/app/opportunity-map/route.ts` (map-truth contract) |
| SBIR | Coverage gap: rows from **1 of ~11** SBIR agencies; SBIR.gov has written 0 rows (parked) | `docs/data-core-reliability-dibbs-grants-sbir.md` |
| Research / lab funding | `darpa_baa` and the `grants_gov` slice have gone quiet; `nsf_sbir` has never written a row (parked) | same |
| DIBBS | The sync is disabled (parked) | same |
| Decision makers | No person identity yet (about 21K people behind 247K rows; 2,321 emails with conflicting names); vendor-POC provenance is debt | `docs/runbooks/decision-makers-sam-contacts.md` |
| Semantic index | About 55K rows have `embedding_source='none'` (an empty-array sentinel, not a vector) | `CLAUDE.md` (data inventory) |
| Forecasts (sources) | Blocked sources: DOJ Power BI, VA (login), Army/Air Force | `docs/FORECAST-SOURCE-LEDGER.md` |

**These differ in kind.** Some are *source* gaps (no feed), some are *field* gaps (a column empty), some are *freshness* gaps (a feed went quiet), some are *identity* gaps (a name doesn't resolve), and some are *structural* (data that can never be mapped). A general gap loop needs that classification.

## What a real census needs (not possible from this session)

- **Production reads** to confirm or refute the identity-gap hypothesis: `agency_forecasts` rows grouped by `source_agency` and `bureau` for DHS, Treasury, HHS, USDA, DOI, DOT and DOJ.
- **The current `/admin/data-inventory` numbers** (it needs admin access), which hold the measured freshness and coverage for every dataset.
- **Demand:** which of these gaps customers actually hit. That is the missing gap log, the first outcome in the brief.
