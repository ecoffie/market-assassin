# GSA Schedule (MAS) holders: source, coverage, ingest and tool spec

**Status:** a draft for Agent 4 / Eric.
- The loader is built with a **dry run only**; `--go` has never run.
- The migration is written and **not applied**.
- The tool isn't built yet; it's specified in §5.

## 1. Sources compared (checked 2026-11-29; URLs loaded)

| Source | Access | What it has | Verdict |
|---|---|---|---|
| **GSA eLibrary bulk file** `https://gsaelibrary.gsa.gov/elib_contracts/schedule_MAS.csv` (also `.xlsx`), linked from eLibrary's MAS page as "Download Contractors" | Static HTTPS download, **no login, no key**, ETag + Last-Modified (conditional GET) | One row per contract × SIN. Vendor, contract #, SIN, large/sub category, **SAM UEI**, address, URL, **current option period end, ultimate contract end**, "closed for new award", **socio-economic flags** (s, o, WOSB, EDWOSB, v, SDVO, SBA-certified VOSB/SDVOSB, SDB, 8(a), 8(a) sole-source pool + exit date, HUBZone, tribal/ANC/NHO, JV eligibility), price-list link. **No award/start date.** | **Primary.** The only current, complete roster with SINs and option dates |
| CALC+ Ceiling Rates API `https://api.gsa.gov/acquisition/calc/v3/api/ceilingrates/` | No key needed; `x-ratelimit-limit: 1000`; nightly refresh; `&export=y` gives CSV | vendor, contract (idv_piid), SIN, business size S/O, **contract_start / contract_end**, labor categories + rates. Services only. No UEI or location. | Enrichment (start date, labor rates) |
| USAspending IDV_C (Federal Supply Schedules) | Public API | contract #, recipient, UEI, start date, **last date to order**, obligations | Enrichment / cross-check. Not a current roster (it lists contracts with actions in a window) |
| data.gov MAS datasets | Download | Stale (2011–2016) | Don't use |
| SSQ+ (d2d.gsa.gov) | Tableau | MAS **sales** by contract/SIN, quarterly | Possible later sales enrichment (export not verified) |
| open.gsa.gov API index | n/a | **No MAS-contract / eLibrary API exists** | n/a |

**Terms / robots:**
- eLibrary's `robots.txt` disallows `/ElibMain/` except the home page. The bulk files live under `/elib_contracts/`, which it doesn't cover, and eLibrary links to them directly.
- We download the one file and **never crawl** the per-SIN pages.
- gsa.gov's policy says most material is free of copyright. No eLibrary-specific terms were found; see open question 1.

## 2. Coverage, measured on the real file (2026-11-28 build)

| Measure | Value |
|---|---|
| Rows (contract × SIN) | **50,010**, plus 991 footer/blank rows dropped |
| Contracts | **13,197** |
| SINs | 277 |
| Contracts without a UEI | 0 |
| Closed for new award on every SIN | 155 |
| Contracts flagged small business (`s`) | 11,146 |
| Completeness check | SIN 541611 = 3,124 rows = eLibrary's own "3124 contractors" for that SIN |

## 3. Ingest (built in this PR)

- **`src/lib/gsa/mas-parse.ts`** (pure, tested):
  - header normalization (the real headers carry embedded newlines and doubled spaces);
  - latin-1 decoding;
  - footer rows dropped and counted;
  - dates as text ("Jul 31, 2029") converted to ISO, otherwise null;
  - `contract_key` = letters and digits only, which matches the USAspending/CALC PIID form (`GS-07F-177AA` → `GS07F177AA`);
  - socio flags as codes;
  - a contract roll-up: SIN union, "closed" only when every SIN is closed, latest dates.
  - **Vendor email and phone are dropped at parse time** (often a named person; see open question 2).
  - A renamed or missing required column **fails closed** (no rows, the missing columns named).
- **`scripts/gsa-mas-load.ts`:**
  - **dry run by default** (download or `--file`, parse, print counts and a sample);
  - `--go` upserts `gsa_mas_contracts` and `gsa_mas_contract_sins` in batches of 500, counting with `count: 'exact'`;
  - it never deletes: `last_seen_at` older than the latest load is the "dropped out of the file" signal.
- **`supabase/migrations/20261129_gsa_mas_holders.sql`:** the two tables plus indexes on UEI, state and SIN. Idempotent. **Not applied.**
- **Cadence (after approval):** a daily conditional GET (ETag). It's a single ~30 MB file and ~50K rows, so it can run as a cron route. Per CLAUDE.md, deploy the route and see a 200 on prod **before** inserting the `cron_jobs` row. The data inventory gets a `source_corpus` row with a `last_seen_at` clock.

## 4. Diff signals the daily load gives for free

- **New holder:** a `contract_key` seen for the first time (`first_seen_at`).
- **Closed for new award:** the flag flips on a SIN.
- **Dropped out:** `last_seen_at` < the latest load, so the contract is no longer listed (expired or cancelled).
- **Option-period rollover:** `current_option_period_end` changes.

## 5. Tool spec: `get_gsa_schedule_holders` (Ask Mindy + MCP, shared lib; catalog change needs Eric)

- **Input:** at least one of `sin`, `naics` (mapped to SINs through eLibrary's SIN reference), `uei`, `contract_number`, `vendor`; optional `state`, `socio` (e.g. `8a`, `sdvo`, `wosb`, `hubzone`), `open_only` (default true: excludes contracts closed on every SIN).
- **Output per holder:**
  - vendor, UEI, contract number, SINs, city/state;
  - current option end, ultimate end;
  - socio flags labelled **"as listed on the GSA contract"**, with JV flags labelled self-certified;
  - the eLibrary link;
  - `last_seen_at`.
- **`_meta`:**
  - total count;
  - source and file date ("GSA eLibrary schedule_MAS.csv, generated <date>");
  - coverage: "MAS only. Other schedules (VA FSS) are not included".
- **Rules:**
  - never "not on a GSA Schedule" from absence alone; the wording is "not found in the MAS file as of <date>";
  - a socio flag here is GSA's contract record, not a current SBA certification (that stays `lookup_sam_entity.certification_status`);
  - vendor contact details aren't served.

## 6. Open questions for Eric

1. eLibrary publishes no refresh schedule or terms for `/elib_contracts/*.csv`. Should we ask GSA eLibrary support before relying on it in production?
2. Vendor email and phone are in the file and dropped by default. Do we ever store or show them? (Recommendation: no. Point to the eLibrary or SAM record.)
3. Add the VA FSS and other non-MAS schedules? Their equivalent files aren't checked yet.
4. Enrichment order: CALC+ (start date, labor rates) first, or USAspending IDV_C (obligations, last date to order)?
