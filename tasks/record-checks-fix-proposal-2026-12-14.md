# GovCon-Bench T3 (Fresh v4) — Record-Checks & `get_award_detail` Fix Proposal

- **Date:** 2026-12-14
- **Branch:** `agy/record-checks-fix` (based on `claude/b4-head-to-head` @ `9f155e063`)
- **Goal:** Fix the root causes behind the fresh v4 FAIL (`docs/benchmarks/runs/2026-12-14/fresh-v4/results.md`: Mindy arm caught 19/23 with 14/125 false alarms vs. Plain Haiku 20/23 with 27/125 false alarms) so the Mindy arm strictly catches **more** errors than Plain Haiku while keeping false alarms well below Plain Haiku — then prove it on a **new, unseen FY2026 draw** with a pass mark frozen before any model call.
- **Evidence basis:** Measured directly from `docs/benchmarks/runs/2026-12-14/fresh-v4/results.md`, `docs/benchmarks/runs/2026-12-14/fresh-v4/preregistration.md`, `docs/benchmarks/runs/2026-12-14/fresh-v4/answers/`, `scripts/record-errors-eval/fresh-v4-labels.json`, `scripts/record-errors-eval/score-fresh-v4.mts`, `scripts/record-errors-eval/run-eval.mts`, `src/lib/usaspending/record-checks.ts`, `src/lib/usaspending/award-detail.ts`, `src/mcp/tools/award-detail.ts`, `src/app/api/app/award-detail/route.ts`, `src/lib/evals/record-errors/score.ts`, and callers across `src/`. No paid model calls or production writes were made.

---

## Executive summary: why fresh v4 failed (measured decomposition)

Comparing `answers/haiku-5.5_no_web_.json` (Plain Haiku) against `answers/mindy_haiku-5.5_Mindy_data_.json` (Haiku + Mindy `get_award_detail`) across the 148 scored records (23 errors, 125 clean, 5 excluded):

| Transition (Plain Haiku → Haiku + Mindy data) | Count | Specific records & mechanism |
|---|---:|---|
| Positive caught by both | 18 | Includes all 3 rule-flagged meat-NAICS records (`SPE30026F1PB8`, `SPE30026FX3RL`, `SPE30026FYMBH`) |
| Positive **lost** when Mindy data added | **2** | `6973GH26F00411` (Miss 2: flight manual subscription under `J015`/`336413`), `FA441926F0074` (Miss 4: Cat 6E cabling under `517111`) |
| Positive **gained** when Mindy data added | **1** | `36C25626P0255` (`"12MO RENEWAL PLAN"` with 4-year PoP `2025-12-28` → `2029-12-27`) |
| Positive missed by both | 2 | `SP450026F2849` (Miss 1: `EUAF_0063` German waste contractor with Battle Creek, MI PoP), `SPE8EL26F17DJ` (Miss 3: `CRAM OMT 2026 CYBER UPDATE Q1` under PSC `4220` / NAICS `339999`) |
| Clean false alarm **prevented** by Mindy data | **18** | 6 DLA pharma prime-vendor orders (`SPE2D826F*`), McKesson (`15B51426F00000003`), plus 11 other clean records |
| Clean false alarm kept by both | 9 | 4 DLA pharma prime-vendor orders, `36C24426N1127` (VHA furniture `337215`), `70Z04026F51415B00` (JDCI trailer parts `2090`), `SPE4A526F2052` (orifice tube `1620`), `15B31026P00000014` (Larkin Hospital dates), `2031ZA26P00058` (Swiss SA U.S.-incorporated tag) |
| Clean false alarm **introduced** by Mindy data | **5** | **2 Pattern A wrong-award collisions** (`75N91026F00001`, `75N99026F00004`), plus 3 (`36C24526F0259` bronchoscopes PoP, `7571MN26P00075` OneKey NAICS, `36C10X26N0074` VHA Region 5 PoP) |

Two structural defects caused the fail:
1. **Identity collision on PIID-only lookup (Pattern A):** `get_award_detail` resolved task-order PIIDs by keyword search and silently took the first match, returning unrelated awards on `75N91026F00001` and `75N99026F00004` (17 fabricated field errors across 2 clean records).
2. **False "verified clean" stamp + no net-new cross-record evidence:** On 150/153 records (including 20/23 real errors), `recordChecksNote` (`src/mcp/tools/award-detail.ts:97-104`) told Haiku: *"Mindy checked naics, psc, place_of_performance, recipient, number_of_offers against the rest of the record. No conflicts found in the checked fields."* That blanket endorsement caused Haiku to suppress 18 false alarms **and** 2 real code catches (Misses 2 & 4), while giving Haiku almost no information that was not already in the bare USAspending record (so Mindy could not systematically catch Misses 1 & 3).

---

## (1) Pattern A fix: award resolution by full `generated_internal_id` / parent vehicle, never PIID alone

### Root cause (measured in code + fresh v4)

In FPDS and USAspending, delivery/task-order PIIDs are **not globally unique**: agencies reuse sequential order numbers under different parent IDVs/BPAs. In `fresh-v4-labels.json`, **98 of 153** records are orders under a `parent_vehicle`. USAspending's unique key encodes the parent vehicle directly:

```
CONT_AWD_<PIID>_<AGENCY_CODE>_<PARENT_PIID>_<PARENT_AGENCY_CODE>
CONT_IDV_<PIID>_<AGENCY_CODE>
```

Two real collisions occurred in fresh v4:
- **`75N91026F00001`:** Target `CONT_AWD_75N91026F00001_7529_75N92020D00022_7529` (Illumina reagents, `$250,256.07`, NAICS `334516`, PSC `6640`, San Diego CA) resolved to New Tech Solutions IT help-desk (`$17,294.08`, NAICS `541519`, PSC `7E20`, Rockville MD, UEI `XK11LLUL61A7`). Haiku flagged 10 fields.
- **`75N99026F00004`:** Target `CONT_AWD_75N99026F00004_7529_75N99022A00018_7529` (NIH Bldg 35 lab vacuum pumps, General and Mechanical Services LLC, `$253,853.91`, NAICS `238220`, PSC `Z2DA`) resolved to RMF Engineering A&E design services (`$2,196,670.21`, NAICS `541330`, PSC `C219`, UEI `Y7YJFTG997E7`). Haiku flagged 7 fields.

Four code sites caused this:
1. **`src/lib/usaspending/award-detail.ts:157-182` (`resolvePiidToIdChecked`):**
   - Queries `POST /api/v2/search/spending_by_award/` with `filters: { award_type_codes, keywords: [clean] }` (full-text keyword search, not `award_ids: [clean]`) and `limit: 10`.
   - Picks `(j.results || []).find((r) => r['Award ID'].toUpperCase() === clean.toUpperCase())` — **silently returning the first match** (highest-dollar by USAspending's default sort) when multiple awards share a PIID, with no check for `hits.length > 1` and no parent/recipient disambiguation.
   - `AwardLookup<T>` (line 139) has only `'found' | 'not_found' | 'unavailable'` — no `'ambiguous'` state.
2. **`src/mcp/tools/award-detail.ts:37-42, 122-131` (`getAwardDetail`):**
   - Accepts only `{ piid?, id? }` — no `parent_piid` or `recipient_uei` disambiguator.
   - Drops `opts.fetcher` on lines 123 and 128 (passes `opts.fetcher` only to `probeSuccessor` on line 153), making resolver tests brittle.
3. **Rule 9 / internal callers dropping `id` or `parent_piid`:**
   - `scripts/record-errors-eval/run-eval.mts:73` calls `mindyTool('get_award_detail', { piid: c.record.piid })` even though `c.record.id` (the exact `generated_internal_id`) and `c.record.parent_vehicle` are on `c.record`.
   - `src/mcp/tools/past-contracts.ts:445` calls `getAwardDetail({ piid: row.awardId })` even though `row.generatedId` is populated by `src/lib/usaspending/awards-search.ts:84, 238`.
   - `src/app/api/app/award-detail/route.ts:62-65` accepts only `id` or `piid` and calls `resolvePiidToId(piid)` (which collapses unavailable, not_found, and ambiguous into `null` or a silent wrong hit).
   - `src/lib/recompete/detail-enrich.ts:84` calls `resolvePiidToIdChecked(contractId)` with no ambiguity guard.

### Concrete code changes (every surface, Rule 9)

1. **`src/lib/usaspending/award-detail.ts`:**
   - Add `AwardCandidate` (`{ generatedId, awardId, parentIdvPiid, recipientName, recipientUei, awardingAgency, awardAmount, startDate, endDate }`) and add `{ state: 'ambiguous'; candidates: AwardCandidate[] }` to `AwardLookup<T>` (line 139).
   - Add a pure helper `parentPiidFromGeneratedId(generatedId: string): string | null` that parses segment 4 of `CONT_AWD_<piid>_<ag>_<parent>_<pag>` (returning `null` for `-NONE-` or `CONT_IDV_*`).
   - Update `resolvePiidToIdChecked` (lines 157–182) to accept optional disambiguators `{ parentPiid?: string; recipientUei?: string; awardingAgency?: string; fetcher?: typeof fetch }` (keeping backward compatibility when a bare `fetcher` function is passed as arg 2):
     - Query `spending_by_award` with **`filters: { award_type_codes, award_ids: [clean] }`** (exact PIID filter instead of `keywords`), `limit: 25`, and `fields: ['Award ID', 'generated_internal_id', 'Recipient Name', 'Recipient UEI', 'Awarding Agency', 'Award Amount', 'Start Date', 'End Date']`.
     - Query **both** `CONTRACT_CODES` and `IDV_CODES`, collect and deduplicate all exact `Award ID` hits by `generated_internal_id`.
     - Disambiguate strictly:
       1. If `parentPiid` is provided: filter to hits where `parentPiidFromGeneratedId(hit.generatedId)` equals `parentPiid.trim().toUpperCase()`.
       2. If `> 1` hits remain and `recipientUei` is provided: filter by exact `Recipient UEI`.
       3. If `> 1` hits remain and `awardingAgency` is provided: filter by awarding agency match.
       4. If exactly 1 hit remains → `{ state: 'found', value: hit.generatedId }`.
       5. If `> 1` hits remain → **fail closed**: `{ state: 'ambiguous', candidates }` (never silently pick `hits[0]`, per `CLAUDE.md` rule 5 and "A match is a claim").
       6. If 0 hits remain → `{ state: 'unavailable', reason }` if either group errored, else `{ state: 'not_found' }`.
   - Keep `resolvePiidToId` (line 185) returning `null` on `'ambiguous'` too so legacy callers never silently fetch a wrong award.

2. **`src/mcp/tools/award-detail.ts`:**
   - Extend `AwardDetailInput` (lines 37–42) with `parent_piid?: string` and `recipient_uei?: string`, echoed in `queried`.
   - Forward `opts.fetcher` into `resolvePiidToIdChecked` (line 123) and `fetchAwardDetailChecked` (line 128).
   - When `r.state === 'ambiguous'`, return `award: null`, `ambiguous_candidates: r.candidates`, and `_meta: { grounded: false, degraded: false, resolved_id: null, result_state: 'partial', incomplete_reason: 'Multiple awards share this PIID; re-call with id (generated_internal_id) or parent_piid.' }`. Do not trigger the DoD announced-award fallback on ambiguity.

3. **MCP catalog & server (`src/lib/mcp/tool-registry.ts`, `src/mcp/server.ts`, `src/lib/mcp/credit-integrity.ts`):**
   - Expose `parent_piid` (and `recipient_uei`) in `AWARD_DETAIL_TOOL_DEF` (`tool-registry.ts:415-421`), dispatch (`tool-registry.ts:2474-2480`), and `src/mcp/server.ts:312-318`.
   - Update tool descriptions on both surfaces to state: *"Prefer `id` (generated_internal_id) when known. Task-order PIIDs collide across parent vehicles; pass `parent_piid` when looking up a delivery/task order by PIID."*
   - Keep `get_award_detail` non-billable when `award === null` and `ambiguous_candidates` is returned (`credit-integrity.ts` already keys on `grounded`).

4. **App API & internal callers (Rule 9 parity):**
   - `src/app/api/app/award-detail/route.ts:58-70`: accept optional `parent_piid` / `recipient_uei` query params, call `resolvePiidToIdChecked`, and return HTTP `409` `{ success: false, ambiguous: true, candidates }` on `'ambiguous'` (and `503` on `'unavailable'`).
   - `src/mcp/tools/past-contracts.ts:445`: change `getAwardDetail({ piid: row.awardId })` → `getAwardDetail({ id: row.generatedId || undefined, piid: row.awardId })`.
   - `src/lib/recompete/detail-enrich.ts:84-90`: handle `resolved.state === 'ambiguous'` by **not** stamping `EMPTY` (treat as unresolved/skip so a colliding PIID is never overwritten with empty or wrong-award fields).
   - `scripts/record-errors-eval/run-eval.mts:43-46, 73`: pass `{ id: c.record.id, piid: c.record.piid, ...(c.record.parent_vehicle ? { parent_piid: c.record.parent_vehicle } : {}) }` to `get_award_detail`, and key `localDetail` by `c.record.id` first (falling back to `c.record.piid`).

**Measured impact on fresh v4 (inferred from answers):** Eliminates both Pattern A false alarms (`75N91026F00001`, `75N99026F00004`), dropping Mindy false alarms from **14 → 12** immediately with zero recall loss.

---

## (2) Keeping the false-alarm gain without losing catches (Misses 2 & 4) — and catching what Plain Haiku missed (Misses 1 & 3)

### Diagnosis: why Plain Haiku lost 2 catches when given Mindy's data

On fresh v4, `get_award_detail` did **not** give Haiku independent evidence that cleared 18 clean records. It gave Haiku:
1. The **exact same USAspending fields** echoed back under the heading `"Mindy's own record for this award (get_award_detail):"` (`run-eval.mts:73`), and
2. `record_checks.note` (`src/mcp/tools/award-detail.ts:97-104`):
   > `"Mindy checked naics, psc, place_of_performance, recipient, number_of_offers against the rest of the record. No conflicts found in the checked fields."`

That sentence reads as a **blanket verification** of `naics`, `psc`, and `place_of_performance`, even though `record-checks.ts` only covers ~15 narrow rules (3/23 catches, 3% weighted recall). Haiku treated `"No conflicts found in the checked fields"` as a soft veto: it suppressed 18 borderline Plain Haiku false alarms (including 6 DLA pharma orders), **but also suppressed Miss 2 (`6973GH26F00411`) and Miss 4 (`FA441926F0074`)**, both of which Plain Haiku caught with the exact right field and correction.

### Comparing the two architectural options

| Approach | How it works | Can it beat Plain Haiku on **both** recall (`>20/23`) and false alarms (`<=27/125`)? |
|---|---|---|
| **Pure confirm/veto over Plain Haiku** | Run Plain Haiku first; pass its flags to Mindy only to keep or veto. | **No.** Pure veto can only reduce or preserve catches (`caught <= Plain Haiku`), which **always fails** the pass mark ("strictly more catches AND no more false alarms") unless combined with an independent source of new catches. |
| **Recommended: Honest `recordChecksNote` + Cross-Record Context (`parentAward`) + FPDS/SBA Domain Rules + Deterministic Rule Expansions** | (a) Stop claiming "no conflicts found in checked fields"; (b) enrich `get_award_detail` with **net-new cross-record context** (`parentAward` summary when `parentIdvId` exists); (c) surface deterministic FPDS/SBA rules (supply PoP, nonmanufacturer NAICS, IDV-inherited NAICS) cleanly; (d) add generalizable rules to `record-checks.ts`. | **Yes.** Removes the false clean stamp that killed Misses 2 & 4, replaces accidental suppression with *principled* false-alarm reduction (killing DLA pharma, supply PoP, and sibling-furniture FAs), and adds genuine signal Plain Haiku does not have (parent IDV context for Misses 1 & 3). |

*(Note: A two-stage **Generate → Verify + Enrich** pipeline—Stage 1 Plain Haiku, Stage 2 Mindy vetoes using FPDS/SBA/parent-vehicle evidence AND adds new flags from `record_checks.issues` + `parentAward` contradictions—is a clean fallback if single-pass prompting still shows residual confirmation bias, at ~2× model cost (~$0.35/150 records). Fix the data/note layer first so every Mindy MCP customer benefits, not just the eval harness.)*

### Specific changes to make Mindy's data genuinely stronger than the bare record

1. **Fix `recordChecksNote` (`src/mcp/tools/award-detail.ts:97-104`) — stop issuing a false clean bill of health:**
   - Replace *"Mindy checked naics, psc, ... No conflicts found in the checked fields."* with an accurate scope statement:
     - When `issues.length === 0`: *"Mindy ran automated high-confidence rules (sector mismatches, placeholder values, and specific term rules) on this same USAspending record; none triggered. These narrow rules do NOT confirm that the NAICS, PSC, dates, or place of performance accurately match the work described — verify the description against every code and field independently."*
     - When `issues.length > 0`: keep reporting each conflict as `"the record says X; the evidence points to Y"`, plus the same caveat that unlisted fields are unverified.
   - In `scripts/record-errors-eval/run-eval.mts:73`, stop labelling `get_award_detail` as `"Mindy's own record for this award"` (which implies an independent source); label it accurately as `"Mindy's get_award_detail enrichment for this same USAspending award (parent vehicle, status, and narrow automated rule checks — NOT an independent verification of clean fields):"`.

2. **Add compact `parentAward` context to `get_award_detail` (`src/lib/usaspending/award-detail.ts` + `src/mcp/tools/award-detail.ts`) — net-new information Plain Haiku cannot see:**
   - `AwardDetail` already carries `parentIdvId` (`award-detail.ts:33, 229`), yet never fetches the parent vehicle's title/codes.
   - When `award.parentIdvId` is present, fetch (with an in-process / cache-first lookup keyed by `parentIdvId`, since many orders share a vehicle) a lightweight `parent_award: { id, piid, description, naicsCode, naicsDescription, pscCode, pscDescription, popCountry, popState, popCity } | null`.
   - **Why this helps both recall AND precision on unseen draws:**
     - **Recall gain (Miss 1 `SP450026F2849`):** Parent vehicle `SP450021D0009` reveals the European/Africa theater waste-disposal IDIQ scope, exposing that `BATTLE CREEK, MI` is DLA Disposition HQ rather than the work site.
     - **Recall gain (Miss 3 `SPE8EL26F17DJ`):** Parent vehicle `SPE8EJ21D0020` shows a DLA Troop Support TLS Special Operational Equipment IDIQ carrying `4220`/`339999` as vehicle defaults, contrasting sharply with the task order's `"CRAM OMT 2026 CYBER UPDATE Q1"`.
     - **Precision gain (Pattern B):** Seeing that `SPE2DX22D*` (DLA Pharmaceutical Prime Vendor) and `36C10G18D*` (VHA Healthcare/Administrative Furniture IDIQ) carry the exact same parent NAICS (`325411`, `337215`) clarifies that the order inherited a valid vehicle-level NAICS rather than suffering a data-entry typo.

3. **Surface two concrete FPDS/SBA domain rules in `record_checks` context (and `src/lib/evals/record-errors/score.ts` or Mindy's structured guidance) — principled false-alarm reduction without touching Misses 2 & 4:**
   - **SBA Nonmanufacturer Rule (`13 CFR 121.402(b)(2)` / `FAR 19.102(b)(1)`):** On supply contracts (numeric PSC `0–9`), federal regulations **require a manufacturing NAICS (`31–33`)** even when fulfilled by a wholesaler or prime-vendor distributor (wholesale `42xxxx` is disallowed on federal supply solicitations). On fresh v4, this single regulatory fact clears **4/14 Mindy false alarms** (`SPE2D826F04PT`, `SPE2D826F0JUF`, `SPE2D826F35HF`, `SPE2D826FA4DL`) and **8/27 Plain Haiku false alarms** (the DLA pharma + US Foods + McKesson orders) with zero risk to Misses 2 or 4.
   - **Supply Place-of-Performance Rule (already in `src/lib/usaspending/record-checks.ts:279-280`, currently hidden from the model):** For numeric product PSCs (`0–9`), FPDS permits `place_of_performance` to be the vendor's manufacturing/shipping location rather than the receiving facility. Exposing this in `record_checks` clears `[FA 1]` (`36C24526F0259` Olympus bronchoscopes, PSC `6515`) and Plain Haiku's `[PREV 4]`, `[PREV 12]`, `[PREV 17]` with zero risk to service PoP errors like Miss 1 (`S222` is a service PSC!).
   - **Keep `src/lib/evals/record-errors/score.ts` fair across arms:** Any rule added to the shared prompt (`score.ts`) helps Plain Haiku too; therefore, put Mindy's structured findings (`parent_award`, `record_checks` notes including the FPDS supply-PoP / nonmanufacturer applicability notes triggered by the award's own numeric PSC and parent IDV) inside `get_award_detail` output so Mindy's **tool** delivers the precision advantage to every MCP/chat host as well as the Mindy benchmark arm.

4. **Generalizable deterministic additions to `src/lib/usaspending/record-checks.ts` (zero-FA structural classes, not fresh-v4 string matches):**
   - **Technical publications / manuals / subscriptions coded as hardware maintenance (`J0xx`) or equipment manufacturing (`33xx`)** (Miss 2 class): when description clearly names `PUBLICATION(S) | FLIGHT MANUAL(S) | TECHNICAL MANUAL(S) | SUBSCRIPTION` without hardware repair/overhaul/parts words, flag `^J0` (equipment repair) and `^336` (aircraft/vehicle manufacturing) as `conflict` (likely PSC `7610`/`7630`, NAICS `5131xx`).
   - **Cybersecurity / software update coded under non-IT physical product PSC** (Miss 3 class): when description names `(CYBER|CYBERSECURITY|SOFTWARE UPDATE|PATCH|FIRMWARE UPDATE)` without physical equipment purchase words and PSC is a numeric non-IT code (`^[0-689]`, excluding `7xxx` IT products), flag `psc` as `conflict` (likely `DJ01`/`DA01`/`7A21`).
   - **Physical cabling / wiring installation coded as telecommunications carrier (`517111` / `5171xx`)** (Miss 4 class): when description names `(CABLING|WIRING|CAT ?[56]\w*|INSIDE PLANT)` + `(INSTALL|INSTALLATION|DECOMMISSION)` and NAICS is `^5171` (Wired/Wireless Telecom Carriers), flag `naics` as `conflict` (likely `238210`, Electrical Contractors and Other Wiring Installation Contractors).
   - **Foreign contractor + theater/overseas description with CONUS agency-HQ PoP** (Miss 1 class): do **not** hardcode `EUAF` or `Battle Creek` in regexes — let `parent_award` (step 2 above) handle overseas IDIQs generally, and consider extending `placeChecks` in `record-checks.ts` to check `popCountry === 'UNITED STATES'` when `recipientCountry !== 'UNITED STATES'` AND a service PSC (`^[A-Z]`) AND the description or parent vehicle names an overseas region/country (reusing `countryInDescription` from `src/lib/evals/record-errors/rules.ts:70`).

---

## (3) Pattern-B adjudication under the label standard in `fresh-v4-labels.json`

Verbatim label standard from `scripts/record-errors-eval/fresh-v4-labels.json` (`meta.standard`):
> *"an error is a field that contradicts the work described (wrong NAICS or PSC for the item or service, wrong place of performance, placeholder recipient, impossible offer counts, dates that contradict the description); a defensible neighbouring code is not an error; maintenance on IT product codes (7xxx) is not an error; if you cannot tell, exclude the record with the reason."*

*(Per `preregistration.md:16`, fresh v4 labels stay frozen and are not edited retroactively. The adjudication below is for understanding error classes and calibrating future unseen draws.)*

| Case(s) | Recorded codes & description | Verdict under `meta.standard` | Evidence |
|---|---|---|---|
| **4 DLA pharma prime-vendor orders**: `SPE2D826F04PT`, `SPE2D826F0JUF`, `SPE2D826F35HF`, `SPE2D826FA4DL` | `"PV PHARM BRANCH, VENDOR, CAGE 0U9U0"`, NAICS `325411` (Medicinal & Botanical Mfg), PSC `6505` (Drugs & Biologicals), recipient `AMERISOURCEBERGEN DRUG CORP` under `SPE2DX22D*` | **Defensible (CLEAN — not an error)** | Under **13 CFR § 121.402(b)(2)** and **FAR 19.102(b)(1)**, wholesale NAICS (`424210`) is **prohibited** on federal supply contracts; agencies *must* assign the manufacturing NAICS (`325411`) even when fulfilled by a prime-vendor distributor under the nonmanufacturer rule. Haiku's suggested `424210` is legally wrong. |
| **VHA furniture #1**: `36C24426N1127` | `"VHA FURNITURE IDIQ ORDER FOR ADMINISTRATIVE FURNITURE INCLUDING CHAIRS AND DESKS..."`, NAICS `337215` (Showcase, Partition, Shelving, Locker Mfg), PSC `7110` (Office Furniture), under `36C10G18D0009` | **Defensible neighbouring code (CLEAN)** | `337215` and `337214` (Office Furniture Mfg) are sibling 6-digit codes in the **same 5-digit industry group `33721`** (Office Furniture including Fixtures Mfg), and the task order must inherit the parent VHA Furniture IDIQ's single NAICS (`337215`). Textbook *"defensible neighbouring code"*. |
| **VHA furniture #2**: `36C10X26N0074` | `"VHA REGION 5 HEALTHCARE FURNITURE AND RELATED SERVICES..."`, NAICS `337215`, PSC `6530` (Hospital Furniture), under `36C10G18D0032` | **Defensible (CLEAN on both codes & PoP)** | Same VHA Healthcare Furniture IDIQ family (`36C10G18D*`); hospital cabinetry/shelving/casework fits `337215` + `6530`. *(Measured correction to summary: Mindy arm actually flagged `place_of_performance` San Diego, CA vs. `"VHA Region 5"`, not `337215` — and VHA SAC Healthcare Furniture Region 5 covers the West/Pacific including California, so PoP is clean too.)* |
| **JDCI trailer parts**: `70Z04026F51415B00` | `"PURCHASE OF SEVERAL JDCI TRAILER PARTS CLINS"`, USCG SFLC, NAICS `336212` (Truck Trailer Mfg), PSC `2090` (Misc Ship and Marine Equipment), vendor `JDCI ENTERPRISES, INC.` | **Defensible (CLEAN; or borderline Exclude — not a proven error)** | USCG Surface Forces Logistics Center (`70Z040`) procures JDCI **small-boat launch/recovery trailers** (marine vessel-support trailers). While `2330` (Trailers) is more literal for road trailers, USCG routinely codes boat-trailer parts under `2090` (Misc Ship & Marine Equipment). The terse description does not contradict marine equipment. |
| **Orifice tube**: `SPE4A526F2052` | `"8511775430!ORIFICE TUBE"`, DLA Aviation, NAICS `336413` (Other Aircraft Parts Mfg), PSC `1620` (Aircraft Landing Gear Components), vendor `AAR SUPPLY CHAIN, INC` | **Defensible (CLEAN — Haiku was factually wrong)** | An **orifice tube** (metering orifice tube) is a standard internal hydraulic damping component inside an **aircraft oleo-pneumatic landing gear shock strut**, legitimately cataloged in Federal Supply Class `1620`. Haiku confused it with an automotive A/C orifice tube. |
| **OneKey database**: `7571MN26P00075` | `"ONEKEY DATABASE FOR TRUSTED EXCHANGE FRAMEWORK AND COMMON AGREEMENT (TEFCA)"`, HHS, NAICS `541511` (Custom Computer Programming Services), PSC `7A21` (Perpetual License Business Application Software), vendor `IQVIA GOVERNMENT SOLUTIONS INC` | **Borderline — strongest candidate for a real NAICS error in Pattern B (but defensible to leave clean/excluded under strict rubric)** | IQVIA OneKey is a commercial provider-directory database (naturally `513210` Software Publishers / `518210` Data Processing / `519290` Information Services). Pairing custom programming (`541511`) with a perpetual-license COTS PSC (`7A21`) on a commercial database is mismatched; the only defense is custom TEFCA integration work by IQVIA Government Solutions, which the record does not state. Among all Pattern-B cases, **only** `7571MN26P00075` has a substantive case for being a real NAICS error (whereas the other 8 are clearly clean). |

### Brief note on Pattern C (4 cases) for completeness
- `36C24526F0259` (Olympus bronchoscopes, PSC `6515`, Center Valley PA PoP): **Clean** (numeric supply PSC → vendor shipping origin is valid in FPDS).
- `36C10X26N0074` (VHA Region 5 furniture, San Diego CA PoP): **Clean** (VHA Furniture Region 5 includes CA).
- `15B31026P00000014` (BOP outside medical care, Nov 1–30 2025 vs. end date Jan 21, 2026): **Clean** (BOP medical POs extend PoP for hospital billing/claim closeout).
- `2031ZA26P00058` (Koenig & Bauer Banknote Solutions SA, Switzerland, category `"Foreign-Owned and U.S.-Incorporated Business"`): **Likely genuine SAM metadata quirk** (a Swiss SA in Lausanne cannot be U.S.-incorporated; both arms flagged it), though outside the core work-contradiction fields listed in `meta.standard`.

---

## Validation & re-test plan (strictly on a NEW unseen draw)

Fresh v4 is now **seen** and must never be used to declare victory.

1. **Offline unit tests first (zero paid calls):**
   - `resolvePiidToIdChecked`: exact `award_ids` filter, `parentPiid` disambiguation (reproducing `75N91026F00001` and `75N99026F00004` fixtures), `'ambiguous'` fail-closed return when `hits.length > 1` with no disambiguator, and `past-contracts.ts` / `/api/app/award-detail` parity tests (Rule 9).
   - `recordChecksNote`: asserts `issues: []` never emits `"No conflicts found in the checked fields"`.
   - `record-checks.ts`: unit tests for the 3 new generalizable rules (publication/manual under `J0xx`/`336xxx`, cyber/software update under non-IT numeric PSC, cabling installation under `5171xx`) + negative tests proving no new false alarms on all existing seen sets (`labels.json`, `heldout-labels.json`, `fresh-labels.json`, `fresh-v3-labels.json`, `fresh-v4-labels.json`).
2. **Fresh v5 draw (unseen):**
   - Extend `scripts/record-errors-eval/fresh-pool.mts` (which already drops `fresh-v4-labels.json` at line 31) and run a new FY2026 seed (`--seed record-errors-fresh-v5`) with `scripts/record-errors-eval/mine.mts`.
   - Commit `preregistration.md` **before** any model call or labelling, freezing:
     - Arms: Plain Haiku (`haiku-5.5 (no web)`), Mindy's deterministic checks (`record-checks.ts`), and Mindy arm (checks OR Haiku + updated `get_award_detail` called with `{ id, piid, parent_piid }`).
     - Blind labelling by a non-Claude model, plus an explicit rubric line codifying SBA 13 CFR 121.402(b)(2) (manufacturing NAICS on numeric-PSC distributor orders is clean) and numeric-PSC vendor-origin PoP (clean) so label and tool standards match federal regulation.
     - Pass mark: Mindy arm catches strictly **more** labelled errors than Plain Haiku (both record-level and right-field) **and** has strictly **fewer** false alarms on clean records, under the same `$2` OpenRouter cap.
