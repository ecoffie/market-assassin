# Off-SAM and state & local opportunities: design refresh (2026-11-29)

**Status: DESIGN ONLY.** Eric said "revisit off-SAM sources" and "state and local is always a big deal for people if
it can be done" (relayed by Release Bay, 2026-11-29). That un-parks the *design*, not a build: no new cron, no new
table, no Apify spend, and no outreach until Eric approves this document. The CLAUDE.md specialty-feeds park still
applies to building.

**Supersedes in part:** `tasks/offsam-ingestion-scope-2026-07-18.md` (DIBBS revive and the Ariba Discovery spike). That
record stays as history. Two of its conclusions change here (§2).

**Evidence base:** public pages and web search only, 2026-11-29. No accounts, logins or form submissions. robots.txt
was read with an honest client string, and any site that blocked us was recorded as "unknown", never worked around.
"Vendor claim" = a figure the company publishes about itself; "estimate" = ours; "unverified" = not confirmed from a
primary source. Every row below links its source in the research notes appended at the end (§10).

---

## 1. What we are actually deciding

Customers keep asking for opportunities that are not on SAM.gov. On 2026-11-28 a customer asked for **eMaryland
Marketplace Advantage (eMMA)**, Maryland's state portal. Two different markets sit behind that request:

| Market | What it is | Why it matters |
|---|---|---|
| **State & local (SLED)** | 50 state portals, counties, cities, school districts, transit and utility authorities | Far more buyers than federal; small businesses often start here; competitors (GovSpend, Deltek GovWin, HigherGov, GovTribe) all sell it |
| **Off-SAM federal** | DLA DIBBS, national-lab subcontracts (LANL on Ariba Discovery, Sandia, LLNL, ORNL) | Differentiated, but small in count |

The decision is not "scrape more sites". It is **which route reaches the most agencies honestly**: an official feed,
a platform adapter where the terms allow it, or a licensed aggregator.

## 2. Two findings that change the July plan

1. **Ariba Discovery is not "ready to build".** `service.ariba.com/robots.txt` is `User-agent: * Disallow: /`, with
   explicit Allow lines only for named search and AI crawlers. SAP's website terms prohibit automated extraction
   without permission. The July spike checked access, not policy. **Ariba needs SAP's permission or a partnership; we
   do not crawl it.**
2. **Many of the biggest state portals forbid crawling.** Texas ESBD, Pennsylvania eMarketplace, Ohio OhioBuys and
   Maryland eMMA all publish `Disallow: /`. New York Contract Reporter's terms ban bulk scripted access. For those
   states the honest routes are an official data request, a public-records feed, or a licensed aggregator.

Related, for the reviewers: the parked DIBBS pipeline reached DIBBS through a paid residential proxy because Vercel's
egress was firewall-blocked (`tasks/dibbs-proxy-spike-2026-10-10.md`). Under the standard this design uses (never
route around a block), that approach needs an explicit decision before DIBBS is ever revived. DIBBS stays parked.

## 3. The landscape, ranked by agencies reached per adapter

### 3a. Platforms (one adapter can unlock many agencies)

| Rank | Route | Agencies reached (published) | Public listing without login | Terms / robots | Route we would use |
|---|---|---|---|---|---|
| 1 | **Licensed SLED aggregator** (GovSpend first; Deltek GovWin IQ as the alternative) | GovSpend: 291K tracked agencies, 1,400+ bid sources, all 50 states (vendor claim). Deltek: 100K+ agencies (vendor claim) | n/a (licensed data) | Redistribution terms must be negotiated; GovSpend's ToS bans automated access outside authorized integrations | **Licence** |
| 2 | **SOVRA** (BidNet Direct + Periscope S2G/BuySpeed, owned by KKR) | BidNet: 1,600+ local governments; SOVRA network 6,500+ buying agencies (2022); BuySpeed runs statewide portals (IL BidBuy, NV, OR, HI, AR) | BidNet: listing yes, documents need a free account | BidNet robots.txt allows public pages; its ToS returned 403 (unknown). SOVRA announced an "API-first approach" in April 2025 | **Partnership / data agreement** |
| 3 | **Bonfire + Ionwave** (Euna) | About 2,200 agencies together (2023); PennBid alone 1,500+ | Bonfire: listing yes, documents need an account. Ionwave: mostly login | Agency subdomains could not be checked; Euna's sister brand DemandStar explicitly bans scraping | **Confirm Euna's terms, or partner** |
| 4 | **OpenGov Procurement** | Up to ~1,900 OpenGov customers; procurement-only count unknown | Varies by agency | No robots file served; ToS not found | Ask, then adapter only if permitted |
| 5 | **Official open data + permissive state portals** | Per source: NYC City Record (Socrata API), Montgomery County MD (daily dataset), SF, LA, Austin; GA Procurement Registry (also carries local bids), NC eVP, IL BidBuy | Yes | Official feeds are published for reuse; GA/NC/IL show no blocking rule (NC's ToS has no automation clause) | **Direct fetch** |

**Excluded:** Public Purchase (listings behind login), DemandStar and Vendor Registry (ToS ban automated copying), Bid
Express (44 state DOTs but construction only; a separate licensing ask to Infotech if construction demand appears),
Negometrix/Mercell (no meaningful US footprint).

### 3b. The ten largest states plus Maryland

| State | Portal (platform) | Public listing | robots / ToS | Honest route |
|---|---|---|---|---|
| CA | Cal eProcure (FI$Cal / PeopleSoft, unverified) | Public event search (unverified) | robots.txt returned 403: unknown | Aggregator, or ask DGS |
| TX | ESBD (Comptroller) | Yes, no login | `Disallow: /` | Aggregator, or a data request to the Comptroller |
| NY | NYS Contract Reporter | Ad search public | ToS bans bulk scripted access | Aggregator; NYC City Record open data for the city |
| FL | MyFloridaMarketPlace Next Gen (Ariba, unverified) | Appears public (unverified) | robots 404; ToS not found | Aggregator |
| IL | BidBuy (Periscope BuySpeed) | Yes | Periscope robots allows | SOVRA agreement, or direct if permitted |
| PA | eMarketplace | Yes | `Disallow: /` | Aggregator; PennBid (Bonfire) for locals via Euna |
| OH | OhioBuys (Ivalua) | Yes | `Disallow: /` | Aggregator |
| GA | Georgia Procurement Registry | Yes, includes local bids | robots returned 503: unknown | Direct, after confirming terms |
| NC | eVP | Yes | No automation clause in ToS | Direct |
| VA | eVA (CGI) | Yes (mvendor postings page) | robots 404 | Direct, after confirming terms |
| **MD** | **eMMA (Ivalua)** | Public Solicitations link (current behaviour unverified) | **`Disallow: /`** | **Data request to Maryland DGS, or aggregator; Montgomery County's official daily dataset covers part of the state now** |

No official statewide open-bid dataset was found for any of the eleven.

### 3c. Off-SAM federal

| Source | Listing | Policy | Route |
|---|---|---|---|
| Ariba Discovery (LANL `AN01460290704`) | Public, no login | robots disallows generic crawlers; SAP terms ban automated extraction without permission | SAP permission or partnership only |
| Sandia | Public, listed by NAICS | Permissive robots | Direct |
| LLNL | Upcoming subcontracts page | Permissive | Direct |
| ORNL | Own page; responses via Ariba | Permissive (Crawl-delay 10) | Direct, at the crawl delay |
| Argonne, NREL | No public list found / unreachable | Unknown | None |
| DLA DIBBS | Already ingested (parked since 2026-11-02 for cost) | See §2 on the proxy | Stays parked |

## 4. Cost per source per month (assumptions marked)

| Route | Monthly cost | Assumptions |
|---|---|---|
| Official open data (Socrata etc.) | **~$0** plus compute already paid for | Daily pull, a few MB; runs on the existing dispatcher |
| Direct fetch of a permissive portal (plain HTTP) | **~$0–$20** | Server-rendered pages, daily, under 1K requests per run (estimate) |
| Headless fetch via Apify for a JS-only portal | **~$50–$300 per portal** | Estimate from Apify's compute-unit pricing for daily runs of a few hundred pages, without residential proxy; DIBBS showed costs climb with residential proxies, which this design does not use |
| Licensed aggregator data feed | **Unknown: must be priced** | GovSpend's end-user subscriptions are reported at $11K–$42K/year (unverified, third party); a redistribution licence for an app like Mindy is usually priced separately and higher. No outreach without Eric's OK |
| SOVRA / Euna partnership | **Unknown** | Could range from free (they gain distribution) to a revenue share |

The cost decision is really **licence vs. coverage**: official feeds and permissive portals are cheap but cover a
minority of agencies; a licence covers most of the market in one contract.

## 5. Product honesty (non-negotiable for any source)

1. **Source label on every row:** "State of Maryland · eMMA", "Montgomery County, MD · open data", "Sandia National
   Laboratories". Never blended into "SAM" or an unlabelled list.
2. **Coverage is shown per jurisdiction.** A coverage page and an inline line in results: "State & local: covering
   NYC, Montgomery County MD, Georgia (state + local), North Carolina. Not yet: Texas, New York State, …". A state we
   do not cover reads **"not covered"**, never "0 opportunities" or "no bids". Unknown ≠ zero (CLAUDE.md rule 5).
3. **Per-source advancement monitoring from day one.** The research/lab feeds record showed a healthy source hiding
   dead ones while the crons logged success. Every source gets its own clock (newest row it wrote, rows added per run,
   upstream count where available) and its own stale threshold in `check-data-freshness`, routed through the incident
   policy (#2728). A source with no advancement is a finding, not a quiet success.
4. **Licensed data carries its licence.** Attribution and redistribution limits shown and enforced (e.g. no bulk
   export if the licence forbids it).
5. **No login, no proxy, no evasion.** If a source blocks us, it is "not covered" until there is permission.

## 6. Mapping into our search (Canonical Discovery)

State & local results flow into the **same FIND horizons** (`src/lib/discovery/`), with a clear source label, not
into a separate search brain:

- **Open now:** current state/local solicitations join the Open horizon as a separate, labelled source (like DIBBS on
  the map), counted separately in `query_summary` so a user sees "SAM 41 · State & local 12".
- **Coming soon:** state forecast/planned-procurement lists, where states publish them (later phase).
- **Classification:** most portals use **NIGP** (TX, IL, GA, VA) or **UNSPSC** (CA, FL), not NAICS. Matching uses the
  same keyword-first intent as federal (title + description text), and codes are crosswalked to NAICS only as a
  *labelled* secondary signal (NIGP→NAICS and UNSPSC→NAICS crosswalks are many-to-many; a crosswalk match is never a
  DIRECT_MATCH). The cross-surface plan gate (`cross-surface-plan.unit.test.ts`) registers the new surface so CI
  enforces MCP-equal meaning.
- **Location:** state/local rows carry the buying jurisdiction; `states: []` filters apply to them directly.
- **MCP:** the same rows appear in `find_opportunities` with the source label (one fix = every surface).
- **Alerts:** opt-in per source until quality is proven; never folded unlabelled into the federal daily alert.

Storage: one table for all non-SAM opportunities (`offsam_opportunities`, as the July design proposed) with
`source`, `jurisdiction`, `source_posting_id`, dates, codes and a deep link; dedupe by `(source, source_posting_id)`;
change tracking (due dates, amendments, cancellations) from day one, because tracking change is the moat.

## 7. Phased plan (top states by customer demand first)

| Phase | Scope | Route | Why |
|---|---|---|---|
| **0 — decide** | Eric picks: licence or not; which states first | — | Everything after depends on it |
| **1 — pilot** (≈1–2 weeks of build after approval) | **Maryland:** Montgomery County open data (daily) + an eMMA data request to Maryland DGS. **Federal:** Sandia + LLNL public pages | Official feed + direct fetch of permissive pages; zero Apify | The customer asked for Maryland; these are the honest routes available today |
| **2 — permissive states** | GA Procurement Registry (state + local), NC eVP, VA eVA, IL BidBuy, NYC City Record | Direct / open data, after confirming each site's terms | Large, permissive, no licence needed |
| **3 — platforms** | SOVRA (BidNet/BuySpeed) and Euna (Bonfire) | Partnership or written permission first | ~1,600 + ~2,200 agencies per adapter |
| **4 — the rest of the top states** | TX, NY State, PA, OH, CA, FL, MD eMMA if no data agreement | Licensed aggregator | Their portals forbid crawling |

Demand evidence beyond Maryland is thin today. Before phase 2, size it from what customers already tell us: saved
searches and profiles with a state filter, Ask Mindy questions that name a state or city portal, and support/sales
requests. That is a read-only query, not a survey.

## 8. Pilot proposal

- **Scope:** Montgomery County, MD solicitations (official daily dataset) + an eMMA data request + Sandia and LLNL
  subcontract pages.
- **Owner:** Agent 3 (Data Core) for ingestion and monitoring; Agent 1 for FIND/Ask Mindy surfacing; Agent 2 for the
  map; Agent 4 review. The eMMA data request is outreach: Eric's decision and Eric's name.
- **Acceptance gate (all must hold):**
  1. Row counts match the source's own count for the same day (oracle), and new rows advance daily for 7 days.
  2. Every row carries its source label and deep link; dedupe holds across runs (no duplicate `source_posting_id`).
  3. FIND shows them in Open with a separate source count; a non-covered state reads "not covered" (test-pinned).
  4. Per-source advancement alerts fire on a forced stale source (test), through the incident policy.
  5. The customer who asked can find a current Montgomery County solicitation for their keywords.
  6. Zero Apify spend, zero logins, zero robots/ToS exceptions.

## 9. Open decisions for Eric

1. **Licence?** Ask GovSpend (or Deltek, or SOVRA) for a redistribution-licence quote. That means outreach in Eric's
   name. Without a licence, TX, NY State, PA, OH, CA and FL stay "not covered".
2. **Partnerships:** approach SOVRA (API-first) and Euna (Bonfire) for a data agreement? Same outreach rule.
3. **Maryland:** send an eMMA data request to Maryland DGS (Eric's name)?
4. **Spend:** confirm zero Apify for the pilot; set a ceiling before any headless source.
5. **Ariba Discovery:** ask SAP for permission, or drop it in favour of the labs' own pages (Sandia, LLNL, ORNL)?
6. **DIBBS:** stays parked; if revived, decide on the residential-proxy approach first (§2).
7. **First states after Maryland:** default proposal GA, NC, VA, IL and NYC (permissive), pending the demand sizing.

## 10. Research notes (sources)

Full fact tables with a source link per claim were produced for this design on 2026-11-29 (platforms, state portals,
aggregators, off-SAM federal, official open data). Key sources:

- Bonfire + Ionwave scale (citybiz, 2023); PennBid (BusinessWire, 2023-09-14); Euna help on public portals.
- DemandStar ToS automation ban (network.demandstar.com/terms-of-use); Vendor Registry terms (vendorregistry.com/terms).
- SOVRA rebrand (GlobeNewswire, 2024-08-25) and API-first roadmap (sovra.com press releases, 2025); BidNet scale (PRWeb).
- OpenGov customer count (Sacra, 2024).
- Texas ESBD public search (comptroller.texas.gov purchasing outreach); robots.txt for txsmartbuy.gov,
  emarketplace.state.pa.us, ohiobuys.ohio.gov, emma.maryland.gov (`Disallow: /`, read 2026-11-29).
- NYSCR terms (nyscr.ny.gov); eMMA on Ivalua (PYMNTS 2019; Maryland procurement reform FAQ).
- GA Procurement Registry (doas.ga.gov); NC eVP ToS (eprocurement.nc.gov); IL BidBuy FAQ (cpo-general.illinois.gov).
- GovSpend coverage (support.govspend.com; govspend.com) and ToS; Deltek GovWin SLED (deltek.com).
- Ariba robots.txt (service.ariba.com, read 2026-11-29) and SAP terms of use; Sandia business opportunities
  (sandia.gov); LLNL subcontract opportunities (supplychain.llnl.gov).
- Open data: NYC City Record Online, Montgomery County MD Solicitations, SF Open Bid Opportunities, LA RAMP, Austin bid
  items (catalog.data.gov).
