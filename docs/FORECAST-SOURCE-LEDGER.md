# Forecast Source Ledger

**Why this exists (Eric, 2026-08-01):** *"We need to keep a ledger of sorts from
where we got all this information so we can refresh when stale. I want to assign
a team to work on this weekly."*

On 2026-08-01 a health sweep found **15 of 17 forecast sources had not synced in
36+ days** — four in 111–117 days. Nothing surfaced it, because the cron reported
`success` while only syncing DHS. Rows in `agency_forecasts` carried a NULL
`source_url`, so there was no record of where they came from or how to refresh
them.

This file is the answer to *"where did this row come from, and how do I get a
fresh one?"* — one row per source, with the exact URL and the exact steps.

**Corpus as of 2026-08-02: 33,075 forecasts · 21 agencies · 388 buying offices ·
19,014 with a POC email · 18,686 mappable.** The per-source counts below are the
rows that survived ingest + dedupe, so they will not always sum to the total.

## How to work this ledger (weekly)

1. Run the staleness check (below). Anything over its **Refresh cadence** is due.
2. Work the **AUTO** sources first — they need no human, just a cron that ran.
3. For **MANUAL** sources, follow the Steps column exactly; each was verified
   by hand on the date shown.
4. After ingesting, re-run the check and confirm `days_stale` reset to 0.
5. If a source has moved or broken, update its row **in the same commit** as the
   fix. A stale ledger is worse than none.

```sql
-- Staleness check. Run weekly; anything past its cadence is due.
SELECT source_agency, source_type, count(*) AS rows,
       max(last_synced_at)::date AS last_synced,
       (CURRENT_DATE - max(last_synced_at)::date) AS days_stale
FROM agency_forecasts
GROUP BY 1,2
ORDER BY days_stale DESC, rows DESC;
```

---

## AUTO — no human needed

These run unattended. If one goes stale, the **cron** is broken, not the source.

| Source | Rows | URL | Cadence | Notes |
|---|---|---|---|---|
| **DHS** | 993 | `apfs-cloud.dhs.gov/api/forecast/` | Daily (cron `sync-forecasts`) | Plain JSON API, ~739 records. The original working source. |
| **HHS (SBCX)** | 3,643 | `osdbu.hhs.gov/api/sbcxopportunities/?filter=` | Weekly | Plain unauthenticated JSON, ~3 MB, no browser needed. Covers IHS 2,231 · CDC 559 · FDA 516 · HRSA 178 · CMS · ACF · NIH. ⚠️ `totalContractRange` is an ENUM ("RANGE_7"), decoded via `HHS_VALUE_RANGES` — pinned from `/api/sbcxforecastchoices/`. |
| **NASA** | 225 | `hq.nasa.gov/office/procurement/forecast/NAF.html` | Quarterly (Oct + Apr) | 14-column grid rendered client-side, **no JSON endpoint** — scrape the table, click "Show All", then walk pagination (50/page × 3). Check the per-center counts in the page's own filter sidebar sum to the scraped total. |
| **EPA** | 50 | `ordspub.epa.gov/ords/forecast/f?p=122:1` | Quarterly | Oracle APEX. Route: page 1 → **Current Opportunities** → **By Record Number**. Session ids are embedded in the hrefs, so the links must be CLICKED in sequence — a hand-built `f?p=` URL returns an empty page. The other "By …" views are the SAME 50 records grouped differently, not extra data. ⚠️ "Place of Performance" is free text mixing state codes with "Region-wide"/"Contractor's Facility" — `epaPopState()` maps the 27 of 50 that name a real state; the rest stay unpinned by design. |
| **DOE (+NNSA)** | 1,301 | `energy.gov/sites/default/files/YYYY-MM/OSBP Acquisition Forecast Public Version for Web.xlsx` | Monthly (cron `sync-forecasts`) | ⚠️ The file lives under a **dated directory** and moves each month. The cron 404s loudly when it does — check `energy.gov/osdbu/small-business-toolbox/acquisition-forecast` for the new URL and update `DOE_FORECAST_URL`. |

---

## MANUAL — a human must download

Every one of these hosts blocks unattended fetching (Akamai/F5 WAF) but serves
normally in a browser. **A 403 here means "download it yourself", not "dead".**

| Source | Rows | Where | Steps | Cadence |
|---|---|---|---|---|
| **Navy LRAE** (all commands) | 8,821 | `secnav.navy.mil/smallbusiness/Pages/lrae.aspx` | Download `Combined LRAE_<MM.YYYY>.xlsx`. Run `ingest-navy-lrae`. Covers NAVFAC (2,344 / $58B), NAVSUP WSS, NAVSEA, NAVAIR, NAVWAR, USMC. | Monthly — filename carries the edition date |
| **GSA Acquisition Gateway** | 6,687 | `acquisitiongateway.gov/forecast` | ⚠️ **Re-checked 2026-12-12: no longer anonymous to scripts.** The page loads, but its data call `ag-dashboard.acquisitiongateway.gov/api/v3.0/token` returns 403 "restful get ag_token permission is required". Treat it as **human export only**; a browser export was not re-tested that day. Click **Export CSV**. ⚠️ Hard cap of **3,000 rows per export** against ~7,650 total — filter by Agency and export in slices. Cross-file dedupe is automatic. | Monthly |
| **USACE ENTERPRISE (DA Format)** ⭐ | 2,124 | The file Eric downloads as `USACE Forecast - DA Format - External - <DD Mon>.xlsx` | **Start here — this ONE file covers ALL of USACE.** 2,124 rows · 43 buying activities · every district plus Huntsville ESC (327 rows), HECSA (103), ERDC, Army Geospatial. Run `ingest-usace-forecast.ts --file <x>` then `--write`. The script detects DA format by its HEADERS, not the filename (which carries a new date each edition). Office comes from the file's own "Buying / Requiring Activity" column via `ACTIVITY_TO_OFFICE` — 43/43 join the DoDAAC directory. ⚠️ `FYXXXX, Q4` is a PLACEHOLDER: quarter real, year unknown (34% of rows). ⚠️ No place-of-performance column, so these rows never geocode. | Monthly |
| **USACE districts** (fallback) ⚠️ | 784 across 12 districts (660 workbook + 124 PDF, post-dedupe) | **DISTRICT** sites — `www.<district>.usace.army.mil`, e.g. `www.mvn.usace.army.mil/Business-With-Us/Small-Business/Acquisition-Forecast/` (New Orleans), `www.nwp.usace.army.mil` (Portland), `www.nad.usace.army.mil` (North Atlantic), `www.spa.usace.army.mil` (Albuquerque), `www.sam.usace.army.mil` (Mobile) | **Eric must download these in a browser — every automated path is blocked.** Most districts publish a PDF (`usace-district-parse.ts` handles it); Great Lakes & Ohio River publishes one XLSX workbook covering 7 districts (`usace-workbook-parse.ts`). Run `ingest-usace-forecast.ts --file <x>` then `--write`. **HAVE (817):** Louisville 150 · Huntington 130 · Sacramento 99 · Walla Walla 82 · Omaha 72 · Detroit 52 · Nashville 51 · Chicago 49 · Seattle 45 · New Orleans 26 · Portland 25 · Pittsburgh 18 · Buffalo 18. ⚠️ **Some districts publish the DA table as a PDF** (New Orleans, Sacramento) — those wrap headers across ~15 lines and spill each record over 2-5 lines, so they go to `usace-da-pdf.ts` (record JOINER), NOT the line-scanner; the script picks it automatically. A district XLSX with ONE sheet (Walla Walla) needs `--district` to NAME the office, since the sheet name is a title. ⚠️ **Some districts publish an HTML TABLE, not a file** (Omaha, Seattle, Portland) — copy the table, save as tab-delimited `.txt`, and pass it to the SAME script: it routes `.txt` to the column mapper. Do NOT paste it as prose; the tabs are what make the columns parse. | Quarterly |
| **ONR + NRL** | 67 | `onr.navy.mil/media/document/onr-and-nrl-long-range-acquisition-estimate` | One of the few navy.mil hosts NOT WAF'd — actually fetchable. Same LRAE layout, existing parser handles it. | Quarterly |
| **Treasury** | 200 | `osdbu.forecast.treasury.gov/forecast` | Salesforce site; data via `webruntime/api/apex/execute?...**asGuest=true**` (unauthenticated). Headless-load the page and capture the payloads. | Monthly |

---

## Map coverage — the formula for "no pin"

**Eric, 2026-08-02: "we need a formula for how we handle no mapping."**

"0% mapped" was being read as ONE condition, so it got one response — usually a
shrug. Measured across 33,076 forecasts it is FIVE conditions, and three of them
are BUGS that were sitting behind an "it's a source limitation" explanation.

Policy + classifier: `src/lib/forecasts/map-coverage.ts`
Weekly audit: `npx tsx scripts/audit-forecast-map-coverage.ts` (read-only)

| Class | Meaning | Response |
|---|---|---|
| `NO_LOCATION_PUBLISHED` | The portal has no place field at all | **Accept.** Record here; never re-litigate. The only honest 0%. |
| `SUPPRESSED_BY_SOURCE` | "Cannot be disclosed" (USDA 1,625 · GSA 53) | **Accept**, and show the label — "withheld" is information, a blank is not. |
| `NOT_A_PLACE` | "TBD" · "Nationwide" · "Headquarters" · "VENDOR'S FACILITY" | **Accept.** Never invent a centroid: a nationwide IDIQ pinned to Kansas lies about scope. |
| `RECOVERABLE_FORMAT` | A real place in the wrong shape — "Washington, DC" in a state column | **Fix the PARSER**, then re-ingest. |
| `CORRUPT_STATE` | Non-state token in a state column — "DI"/"TE"/"NO"/"WE", a NAICS code | **Fix the PARSER.** Never guess the expansion. |

**The order matters — step 1 is the one that catches real bugs:**

1. **Does the SOURCE publish a place field at all?** No → accept forever. Yes →
   *a 0% is a bug until proven otherwise.* EPA and Treasury both sat at 0% while
   publishing locations; from the database side they looked identical to HHS.
2. Real place, wrong shape → fix the parser.
3. Non-state token in a state column → fix the parser, never guess.
4. Explicitly "no single place" → accept.
5. Deliberately withheld → accept, and label it.

**What we NEVER do:** place a pin we cannot defend. No office-address fallback
for forecasts (the buying office is not the place of performance), no state
centroid for "Nationwide", no expanding a truncated code. **An absent pin is a
fact; a wrong pin is a claim.**

### Open, per the audit (802 fixable rows — down from 8,889)

| Source | Fixable | What |
|---|---|---|
| **NAVY** | 257 | Corrected from "3,788". The LRAE publishes a place column, so every blank row read as fixable — but **3,531 of them carry "TBD" (1,810) or "VENDOR'S FACILITY" (1,607) in the source**. The Navy *did* answer; the answer is "there is no single place", and work on a contractor's own premises has no government location. The real 257 are contract-vehicle codes (`ML: CON22 PDC`, `SW: PDCMAR`) and multi-base regions (`MCI West`) — no honest coordinate exists for either, so they are **left unpinned by design**. |
| **USACE** | 235 | Corrected from "2,484": the enterprise DA workbook and the district PDFs have **no place column at all** (2,249 rows), so they are `NO_LOCATION_PUBLISHED`, not a bug. Only the district workbooks carry `Project Location` — and of the 32 unmapped rows that have it, ~20 say "Various"/"TBD"/"Regional". The ~12 real ones are individual bases and counties; **deliberately left** rather than building a second gazetteer for 12 rows. |
| **DOI/GSA/DOT** | ~~670~~ **DONE** | ✅ Fixed 2026-08-02. Cause was one line in `gateway-forecast.ts`: `.slice(0, 2)` on a column holding full state NAMES. **The audit understated it 3x** — truncation also yields VALID-looking codes for the wrong state ("Nevada"→NE→Nebraska, "Alaska"→AL→Alabama, "Virginia"→VI→Virgin Islands), so **1,712 rows were pinned to the wrong state** and never appeared as unmapped. Fixed at the parser (`normalizeGatewayState`) and repaired by re-reading the CSVs on Listing ID, because the truncation is lossy ("NO" = North Carolina **or** North Dakota). 422 rows keep a truncated value — their ids are not in the CSVs on disk (3,000-row export cap) — but 0 of them carry a pin. |
| USDA · DHS · DOJ · others | ~700 | Assorted format issues; run the audit for the current breakdown. |

---

## BLOCKED — checked and closed (do not re-derive)

Each was verified on **2026-08-01**. Re-check only if you have new information.

| Source | Why it is closed |
|---|---|
| **DOJ** | Forecast is a **Power BI embed** (`app.high.powerbigov.us`). Found the report id and the `wabi-us-gov` query API, but detail rows render to CANVAS and only load on interaction; the model/export endpoints 401 without the embed's session token. Summary aggregates are reachable, the row detail is not. |
| **VA** | `vendorportal.ecms.va.gov/evp/fco/EntireVA.aspx` needs a **requested account + email approval** (Eric hit this 2026-08-01). The form itself also resisted automation. Biggest single gap in the table — 15,233 expiring contracts vs 1,390 forecasts — so worth revisiting once access lands. |
| **VA, DOT** (own sites) | **Migrated into GSA Gateway** as of Oct 2025. Their OSDBU pages went dark because the data moved — get them from the Gateway export instead. |
| **Army** (all commands) | No forecast file published. `osbp.army.mil` is a **dead domain** (NXDOMAIN); `army.mil/osbp` lists commands and event PDFs only. |
| **Air Force / AFMC / AFLCMC** | Email-request only. AFMC states it outright: *"To receive a list of contracts expiring in FY27-29, email afmc.sb.workflow@us.af.mil."* AFLCMC has an expiring-contracts XLSX but it 403s even with the exact URL. |
| **DOI/USDA/DOJ/DOL/NASA** (own scrapers) | Puppeteer scrapers **rotted** — they load the page and extract 0 rows. Deliberately unscheduled: a job that "succeeds" while importing nothing is the failure shape that hid this for 36 days. Get these from the Gateway export instead. |

### Probed 2026-12-12 (coverage loop, cycle 2 and DoD probe)

These were read-only checks: one page load per site, an honest User-Agent, no login and no WAF evasion. FY25 $ is
contract spend from the coverage census. **Blocked-to-scripts is an access gap, not "no source"**: record the human
download path. **Check SAM.gov first.** Several agencies post their forecast as a *special notice*
with the file attached (USTRANSCOM, DCSA, MCC). We already sync those notices, and the attachment download is
public, so an agency whose own site blocks scripts can still be automatable.

| Source | FY25 $ | Result (2026-12-12) | Class | Next step |
|---|---|---|---|---|
| **Defense Health Agency (DHA)** | $18.4B | Public one-page Long Range Acquisition Forecast PDF on `dha.mil`. Its URL carries the fiscal year (`…FY2027…`), so expect it to move each edition. | **source, automatable** | Dark adapter in review (#3333). Rediscover the URL from the DHA small-business page before each new fiscal year. |
| **Missile Defense Agency** | $9.5B | Only 2015–16 conference slides exist; no current public forecast. | no publisher | Disposition (#3339). |
| **DISA** | $7.2B | The forecast spreadsheet is published only through Forecast to Industry and GovWin (login required). | access: login | Disposition (#3339). |
| **USTRANSCOM** | $4.9B | The procurement forecast is a structured 18-column XLSX (sheets Transportation and Information Technology Services; columns include contract number, NAICS, incumbent, projected value range, set-aside, release quarter). It is attached to a quarterly SAM.gov **special notice** that we already hold: "USTRANSCOM Procurement Forecast FY27-FY28 Quarter 3 Rev1", workbook dated 18 Nov 2026. | **source, automatable** | Adapter next: find the newest "USTRANSCOM Procurement Forecast" special notice in our SAM data and parse its workbook. |
| **Department of Commerce** | $4.2B | `commerce.gov/osdbu` returns 403 with a Cloudflare challenge, to both curl and headless Chrome. | access: WAF | Human download. |
| **USAID** | $4.1B | Not probed. Agency functions moved to State in 2025. | unproven | Check State before any build. |
| **Department of Education** | $2.5B | The OSDBU page returns 403 "Service unavailable", to both curl and headless Chrome. The data.gov / data.ed.gov copy ("Forecast of ED Contract Opportunities") is reachable but holds only the June 2020 workbooks (checked 2026-12-13), so it is not a current source. | access: WAF | Human download. |
| **DTRA** | $1.1B | Public forecast PDFs exist; `dtra.mil` returns 403 to scripts. | access: WAF | Human download, then disposition (#3339). |
| **DCSA** | $1.0B | `dcsa.mil` returns 403 to scripts, **but the same forecast is on SAM.gov**: special notice "DCSA FY27 Procurement Forecast" (`56f85e5d73274b75a10c63c0fceb770d`), with a public one-page PDF attachment. | **source, automatable** (small) | Not built: the FY27 PDF holds 9 planned buys, and its cells wrap across lines, so a parser would be fragile per edition. Revisit if DCSA demand shows up in the gap log. |
| **SBA** | $0.1B | A guessed path returned 404. Not yet found by following links. | unproven | Follow links from the SBA home page (lesson 2). |
| **Millennium Challenge Corporation** | — | Posts its "FY 2027 Business Forecast" on SAM.gov as an XLSX special-notice attachment (`4839a16a58804daf9bfad23ad5ef89b6`, sheet "Export", one row per plan with value band, award quarter, NAICS, set-aside and incumbent). | **source, automatable** | Small agency; adapter only if demand shows up. |

### Probed 2026-12-13 (coverage loop)

Same rules: read-only, one honest request per site. "Search only" means a web-search snippet, not a page we read.

| Source | FY25 $ | Result (2026-12-13) | Class | Next step |
|---|---|---|---|---|
| **DoDEA** | $0.3B | `dodea.edu` returns 403 to scripts and to the web fetcher. A search snippet of its procurement page says the annual forecast is "available upon request" by email (search only, unverified). | access: WAF / on request | A human confirms the page, then a disposition. |
| **DLA Distribution** | (in DLA) | A "Business Opportunities Forecast V4" PDF exists on `dla.mil`, which returns 403 to scripts. Our DLA identity says there is no DLA forecast feed; this PDF is a partial DLA source. | access: WAF | A human downloads it to judge whether an adapter is worth building. |
| **Smithsonian Institution** | $0.4B | `si.edu/sites/default/files/unit/oeema/fy2024_forecast.pdf` is reachable, but FY2025–FY2027 at the same path return 404. The only file is stale. | stale publisher | Recheck yearly. |
| **DeCA** | $0.5B | No standalone forecast found. The FY2026 OCONUS Europe acquisition-strategy notice on SAM.gov (`DECAWTO2026`) says it "incorporates an in-depth annual forecast" (search only). | unproven | Read the notice's attachment on SAM.gov. |
| **PBGC, NARA, OPM, DFAS** | ≤ $0.4B each | No public forecast found by search. | unproven | Low priority (small dollars). |
| **HUD** | — | `hud.gov/stat/sdb/forecast` links `HUD-Forecast-FY27-28.xlsx`: 167 planned buys keyed by Plan Number, script-readable. | AUTO | Adapter built (dark), #3410. |
| **HUD OIG** | — | Separate `HUD-OIG-Forecast.xlsx` on the same page (about 48 rows), with a different layout: title, NAICS, office, annual cost, COR. | AUTO | Adapter built (dark) in #3410 (`hud-oig-forecast.ts`, 48 rows live). Annual cost is kept as labelled text, never a value. |
| **SEC** | — | `sec.gov/files/fy2027-sec-procurement-forecast.pdf`: "SEC FY2027 and Q1 FY2028 Procurement Forecast", 4 pages, about 110 expiring contracts. Script-readable. pdf-parse text: 103 records anchor on the contract ID and the fixed tail (dollar key, dates, type, PSC, NAICS, size); 81 split cleanly, but on 22 wrapped rows the description and incumbent run together with no separator. The registry note claimed no SEC feed (corrected in #3413). | AUTO (PDF) | Adapter needs column-position parsing (x-coordinates), not text. Do not guess the split. |
| **WHS, DARPA, DMEA** | $2.7B / $1.8B / $1.3B | No public forecast found by search (search only). DARPA publishes BAAs; DMEA posts individual notices on SAM.gov. | unproven | Check for SAM.gov special notices (scout #3349). |

### Probed 2026-12-19 (coverage loop)

Same rules: read-only, one honest request per site. No contact details were sent to any site.

| Source | Result (2026-12-19) | Class | Next step |
|---|---|---|---|
| **SEC** | `sec.gov` now answers the PDF with 403 "Request Rate Threshold Exceeded", both with a browser User-Agent and with a generic declared one. SEC's fair-access policy asks automated clients to declare a company name and a contact email in the User-Agent. | AUTO, blocked on a decision | Choose which contact Mindy declares to sec.gov (an owner decision; never a personal address by default). `pdfjs-dist` 5.4.296 is already installed (via `pdf-parse`), so column-position parsing needs no new download, only a direct dependency entry. |
| **Federal Reserve Board** | `federalreserve.gov/aboutthefed/procurement/procuring-the-future-acquisition-forecast.htm` returns 200: one HTML table, about 24 rows (expiration date, acquisition title, purpose, contact). | AUTO (HTML) | Small, and the Board buys outside the FAR. Build only if customers ask for the Fed. |
| **FCC** | `fcc.gov/about-fcc/contracting` returns 403 to scripts. A search snippet says the page links a "Forecast to Industry". | MANUAL (WAF) | A browser download would show whether the forecast has rows worth holding. |
| **FDIC, Library of Congress, GPO** | No public forecast found by search (search only). | unproven | Low priority. |

### The Army/Air Force gap has a better answer than waiting

We already hold **24,115 Army + Air Force contracts expiring within 3 years**
($362B, 100% incumbent and NAICS coverage) in `recompete_opportunities`. That is
the same thing AFMC would email — a list of expiring contracts — and we have it
now. Prefer surfacing that over chasing the email.

---

## Three lessons that cost real time today

**1. A 403 is not a dead end.** It means blocked-to-the-machine. A browser
downloads it fine. USACE, Navy LRAE and the AFLCMC file are all 403 to `curl`
and all trivially downloadable by a human.

⚠️ **But "blocked-to-the-machine" is not always temporary — don't record a guess
about *why* as if it were a finding.** On 2026-08-01 this row said Akamai's 403s
"look like rate limiting, expected to clear. Retry later." Retried 2026-08-02:
still 403, from **curl, WebFetch, AND a real headless Chrome with a full browser
fingerprint** — every `*.usace.army.mil` host, HTML pages and PDFs alike, all
behind the same Akamai edge (`master-config-usace.dma.mil.edgekey.net`, errors
at `errors.edgesuite.net`). A control fetch of `energy.gov` returned 200, so it
is not the local network. Treat USACE as **permanently human-download**, not as
"retry tomorrow".

The same entry also carried a URL that never worked: `lrd.usace.army.mil` and
every other DIVISION-code host (`swd`, `nwd`, `sad`, `nad`, `spd`, `mvd`) is
**NXDOMAIN**. USACE publishes per **DISTRICT** — `www.mvn`, `www.nwp`,
`www.spa`, `www.sam` — which resolve fine. A URL recorded from memory instead of
from a working fetch sends the next person down a dead end and looks like the
site went away.

**2. Never guess URLs — find the page, then watch what it calls.** GSA Gateway
was written off twice as login-gated (and in December 2026 its data call did become
token-gated; see the Gateway row above). That conclusion came from probing
`ag-dashboard.acquisitiongateway.gov`, a *different* app that bounces to
Login.gov (and to an `identitysandbox.gov` TEST IdP at that). The public tool
needs no auth and has an Export CSV button. Same mistake with Treasury: guessed
URLs returned 404, but the real page — two links deep from `home.treasury.gov`
on a dedicated subdomain — serves 400 records over an unauthenticated API.

**The right method:** search for the agency's actual forecast page → follow its
links → load it headless and watch the network calls. That is how the Navy LRAE
(8,821 rows) and Treasury (200 rows) were both found.

**3. The same mistake, twice, on the same source.** HHS was recorded as closed
TWICE — first from eight guessed URLs returning 403/404, then from seeing a JS
app and calling it "login-gated". It is neither: `osdbu.hhs.gov` is public, and
its forecast is a plain JSON API returning 3,643 records. Applying the method
properly (load the page → click through → watch the network) took ten minutes
and produced the single largest source after the Navy.

**4. Capturing a field is not mapping it.** A parser that stashes the source
record in `raw` looks complete and passes its own tests — but if nothing copies
that column into `pop_state`, the rows land on the map with no location. EPA sat
at **0% mapped while 27 of its 50 rows named a state in plain text**. Treasury
failed the same check for a different reason (a country-spelling guard).

The cheap check after ingesting ANY new source, before calling it done:

```sql
-- Any source at 0% is a mapping bug until proven a source limitation.
SELECT source_agency, count(*) AS rows,
       round(100.0*count(*) FILTER (WHERE map_lat IS NOT NULL)/count(*)) AS pct_mapped
FROM agency_forecasts GROUP BY 1 ORDER BY pct_mapped, rows DESC;
```

A 0% row is only acceptable once you've opened the portal and confirmed it
publishes no location at all — true for HHS, NASA and SSA, and false for EPA
and Treasury, which both looked identical from the database side.

**Vocabulary matters.** The Navy does not publish a "forecast" — it publishes a
**Long Range Acquisition Estimate (LRAE)**. Searching the wrong word returns
nothing. Other terms worth trying on a new agency: *Acquisition Forecast*,
*Procurement Forecast*, *Long Range Acquisition Forecast (LRAF)*, *Advance
Planning Briefing for Industry (APBI)*, *Forecast of Contracting Opportunities
(FCO)*.
