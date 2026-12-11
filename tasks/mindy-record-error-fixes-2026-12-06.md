# Mindy record-error fixes: make Mindy check USAspending, not repeat it (2026-12-06)

**For:** fixing locally. **Proof it works:** the record-error test (below) must show the Mindy arm catching more
errors than the same model with no Mindy data, with no more false alarms.

## Why

On 48 real USAspending contract records with a hand-made answer key (28 with a confirmed error, 20 clean):

| System | Errors caught | False alarms on clean records |
|---|---|---|
| Haiku 5.5 alone, record only | 17 of 28 | 1 of 20 |
| Haiku 5.5 + Mindy's `get_award_detail` | **8 of 28** | 1 of 20 |

Giving the model Mindy's record made it catch **fewer** errors. `get_award_detail` returns the same codes, place
and recipient as USAspending, presented as "the record", so the model trusts them. Today Mindy is a wrapper on
these fields. In the code reviewed by hand, about 1 record in 10 had a wrong NAICS or PSC.

## What to build (in order)

1. **Code-vs-work check.** For each award, compare NAICS and PSC with each other and with the description.
   Return a `record_checks` block, e.g. `{ field: "psc", status: "conflict", recorded: "8945 OILS AND FATS",
   likely: "8910 DAIRY FOODS", evidence: "description: MILK REQUIREMENT", confidence }`. Start from the
   PSC-family / NAICS-sector exclusions in `src/lib/evals/record-errors/rules.ts` (`codesConflict`), then add a
   description check. Never overwrite the recorded value: show recorded vs likely, side by side.
2. **Place of performance vs the buyer.** Flag when the place of performance equals the recipient's own city
   and the description or contracting office names another place (FCI Pekin, IL recorded as Mansfield, TX).
   Exception: supplies, where place of performance is legitimately the ship-from site (McKesson in Irving, TX).
3. **Placeholder recipients.** "MISCELLANEOUS FOREIGN AWARDEES", "GPC FOREIGN CONTRACTOR CONSOLIDATED REPORTING"
   and similar are not companies. Label them `masked` and never treat them as an incumbent or a competitor.
4. **Implausible counts.** `number_of_offers` of 999 (or ≥ 500) is a placeholder: return null with a note.
5. **Tell the model what was checked.** The tool text should say which fields Mindy verified and which it
   only passes through, so a host never treats a pass-through field as confirmed.

Each fix lands in the shared lib and every surface that shows the field (rule 9: app + MCP + catalog gate).

## Where the code is

- `src/lib/usaspending/award-detail.ts`: builds the award record (`popPotentialEnd`, `ceilingSource`, competition).
- `src/mcp/tools/award-detail.ts`: the MCP tool output.
- `src/lib/usaspending/award-status.ts`: status and successor logic (the model of a check that already exists).

## How to prove it locally

```bash
# answer key is committed: scripts/record-errors-eval/labels.json (public USAspending data, hand-labelled)
npx tsx --env-file=.env.local scripts/record-errors-eval/run-eval.mts --only "haiku-5.5 (no web)"
npx tsx --env-file=.env.local scripts/record-errors-eval/run-eval.mts --only "mindy (haiku-5.5 + Mindy data)"
```

`.env.local` needs `OPENROUTER_API_KEY` and `MINDY_API_KEY` (the Mindy arm calls `https://mcp.getmindy.ai/mcp`;
point it at a local or preview server to test unshipped fixes). Flags on clean records are written to
`scripts/record-errors-eval/out/adjudicate.md`: check each by hand, relabel real errors in `labels.json`, then
`npx tsx scripts/record-errors-eval/regrade.mts` re-scores with no new model calls. Do not tune the checks on
these 48 records alone: hold some out, or mine fresh ones with `scripts/record-errors-eval/mine.mts`.

**Done when:** the Mindy arm catches at least the 17 of 28 the bare model catches, names the wrong field, and
adds no false alarms on the 20 clean records.

## The 28 confirmed errors

| PIID | Agency | Description | Field / wrong part | Why it is wrong | Should be |
|---|---|---|---|---|---|
| 1202SC25M0480 | Agriculture | HOUSTON'S TOO LC IDNCF000181 E10 | codes / psc | A food service contractor (NAICS 722310) is coded PSC F003 forest-range fire suppression; the work is food service. | PSC S203 food services |
| 12569R25M1752 | Agriculture | MEAN GENE'S GAS, INC. CASRF000715 E242 | codes / psc | A gas station supplying fuel is coded PSC F003 fire suppression and NAICS 324110 petroleum refineries; it is a fuel purchase from a dealer. | PSC 9130/9140 fuels; NAICS 424720 or 457210 |
| 12639525C0055 | Agriculture | 1 YEAR SERVICE PLAN COVERAGE FOR ORBITRAP SYSTEM G | codes / psc | A one-year service plan for a lab instrument is coded as the instrument (PSC 6640, NAICS 334516 manufacturing); it is maintenance. | PSC J066 maintenance of lab equipment |
| 12318724F0259 | Agriculture | DASP - INTERNATIONAL RESPONSE SYSTEMS SPECIALIST  | codes / naics | Specialist services for Forest Service international response are coded as R&D (NAICS 541715, PSC AB11); nothing in the work is research. | NAICS 541990 / PSC R499 |
| 1305M225F0076 | Commerce | THE NOS WORKFORCE MANAGEMENT DIVERSITY AND INCLUSI | codes / naics | Diversity and inclusion workforce support is coded NAICS 541620 environmental consulting. | NAICS 541611 or 611430 |
| 1331L524F0111 | Commerce | OHCS DELL LAPTOPS AND HEADSETS | codes / psc | Dell laptops and headsets are coded PSC 7B20 high-performance computing. | PSC 7B21 end-user computing |
| 1331L524F13230022 | Commerce | GIGAMON MAINTENANCE SUPPORT | codes / psc | Gigamon hardware maintenance is coded PSC R799 management support. | PSC J070 or DG01 IT maintenance |
| 1331L524F13230158 | Commerce | MAINTENANCE FOR BACKUP/RECOVERY HARDWARE | codes / psc | Backup and recovery hardware maintenance is coded PSC R799 management support. | PSC J070 or DG01 IT maintenance |
| 140A2325F0024 | Interior | NATURAL GAS SERVICES FOR TUBA CITY BOARDING SCHOOL | codes / naics | Natural gas service is coded NAICS 221122 electric power distribution (the PSC S111 gas is right). | NAICS 221210 natural gas distribution |
| 140G0124P0133 | Interior | NASEM REVIEW OF DRAFT CHAPTERS OF THE NATIONAL BIO | codes / psc | A National Academies review of assessment chapters is coded PSC R707 contract/procurement support. | PSC B599 / R408 study or program support |
| 140P1524F0051 | Interior | GLCA REPLACE SEWER LATERAL LINES | codes / psc | Replacing sewer lateral lines is coded PSC Y1AA construction of office buildings. | PSC Y1NE/Z2NE sewage facilities |
| 15B12025P00000040 | Justice | FY25 - MCCREARY CO AMBULANCE SERVICES | codes / psc | Ambulance services are coded PSC R497 personal services (the NAICS 621910 ambulance is right). | PSC V225 ambulance |
| 15BBR025P00000010 | Justice | MDC BROOKLYN FY25 MILK (OCTOBER -APRIL) REQUIREMEN | codes / psc | A milk requirement is coded PSC 8945 oils and fats (the NAICS 311511 fluid milk is right). | PSC 8910 dairy foods |
| 15B50825F00000158 | Justice | MCKESSON MEDICATION $170,000 | codes / psc | A McKesson medication purchase is coded PSC Q201 managed healthcare. | PSC 6505 drugs and biologicals |
| 36C24625N0040 | Veterans Affairs | HTME CONTRACT FOR GE PREVENTATIVE MAINTENANCE | codes / psc | GE preventive maintenance on imaging equipment is coded PSC Q522 radiology (a clinical service) with NAICS 334517 manufacturing. | PSC J065 maintenance of medical equipment; NAICS 811210 |
| W91SMC25CA001 | Defense | IL. ARMY NATIONAL GUARD CATERED MEALS FOR STATE/TR | codes / psc | Catered meals are coded PSC 8940 special dietary foods (NAICS 722320 caterers is right). | PSC S203 food services |
| 47QMCA24F0LY1 | General Services Administration | NON-STANDARD | offers / number_of_offers | 999 offers on one order is a placeholder, not a count. | unknown; the real count is not in the record |
| 19FR6324F0550 | State | HOTEL SERVICES. | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| 19UK5625F1021 | State | ACCOMMODATION | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| 33312924P00497701 | Smithsonian Institution | GARDEN MAINTENANCE CONTRACT IN STRI FACILITIES | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| FA491124P0001 | Defense | T-WALLS AND BUNKERS - CENTCOM | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| W56PFY24P0010 | Defense | LODGING ACCOMMODATIONS | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| W564KV25PV005 | Defense | CONSOLIDATED REPORT FOR GPC PURCHASES VALUED BETWE | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| W91QVN24PV042 | Defense | CONSOLIDATED GPC ACTIONS EXCEEDING MICRO-PURCHASE  | recipient / recipient | The recipient is a reporting placeholder (miscellaneous foreign awardees or a consolidated card report), not a company; who was paid cannot be established from the record. | not identifiable from the record |
| 1240BD24F0035 | Agriculture | TREE PLANTING, CEDAR CREEK OKANOGAN-WENATCHEE NATI | codes / psc | Tree planting is coded PSC F014 tree thinning. | PSC F005 forest tree planting |
| 15BFTD25F00000071 | Justice | CONTRACTOR TO PROVIDE UNARMED GUARD SERVICES FOR F | place_of_performance / pop_city | Guard services for inmates at FCI Fort Dix (office FCI FORT DIX) are recorded as performed in Red Bank, NJ, the vendor's own town. | Fort Dix / Joint Base McGuire-Dix-Lakehurst, NJ |
| 15B41125F00000045 | Justice | COMPREHENSIVE MEDICAL SERVICES FCI PEKIN, ILLINOIS | place_of_performance / pop_state | Comprehensive medical services for FCI Pekin, Illinois are recorded as performed in Mansfield, TX, the vendor's home. | Pekin, IL |
| 140P5424F0001 | Interior | HID ENVIRONMENTAL MONITORING & ANALYSIS - FY24 MONI | dates / current_end_date | The award's only transaction (no modifications) states the period as 10/31/2023 - 10/29/2024, yet both end dates read 2025-09-22. A check worth adding: when an award has no modifications, compare the period stated in the description with the end dates. | 2024-10-29 |
