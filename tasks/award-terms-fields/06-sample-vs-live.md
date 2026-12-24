# 06: Sample comparison, warehouse vs live USAspending, on the six fields (design; ⛔ not run)

Eric 2026-12-24: "Do not make the warehouse the first source until a sample matches live USAspending on those six fields."
Runs only after the competition and award-terms columns are loaded and verified (competition-fields 01–05, award-terms 01–05).

## Sample
- **Population:** contract awards (`award_id LIKE 'CONT_AWD_%'`) in `usaspending.awards` with an action in FY2019–FY2026. IDVs are excluded: the panel shows awards.
- **Strata (8):** DoD vs civilian (awarding_agency) × action-date band (FY19–20, FY21–22, FY23–24, FY25–26). Recent awards are where customers look and where USAspending changes most.
- **Size:** 25 per stratum = **200 awards**. If a field truly mismatched on 2% of awards, a sample of 200 would show at least one mismatch with 98% probability (1 − 0.98^200).
- **Draw:** reproducible, with no RAND(): order each stratum by `FARM_FINGERPRINT(CONCAT(award_id, ':award-terms-sample-v1'))` and take the first 25. The seed string and the drawn ids are saved with the results.
- Not usable for this purpose: awards where live USAspending returns 404 (recorded as `live_missing`, never a match) or 503 (retried up to 3 times, then `live_unavailable`; the draw is not replaced, so the sample keeps its shape).

## Fields and match rules (warehouse side is per award, computed from transactions)
| # | Field | Warehouse | Live (award API unless noted) | Match |
|---|---|---|---|---|
| 1 | Ceiling | `awardCeilingSql(true)`: SUM(base_and_all_options_value), NULL if any action lacks it | `base_and_all_options` | |diff| ≤ max($1, 0.01%) |
| 2 | Option end date | pop_potential_end_date on the newest action | `period_of_performance.potential_end_date` (date part) | same date |
| 3 | Offers | number_of_offers_received on the newest action | `latest_transaction_contract_data.number_of_offers_received` | same integer |
| 4 | Competed method | extent_competed_code on the newest action | `latest_transaction_contract_data.extent_competed` | same code |
| 5 | District | recipient_congressional_district on the newest action | `recipient.location.congressional_code` (+ state) | same state + district; a differing district in the same state is still a mismatch, labelled "possible redistricting" |
| 6 | Funding account | set of codes in federal_accounts_funding_this_award over all actions | `POST /api/v2/awards/accounts/` → `federal_account` codes | same set of codes (the panel's account name is not compared; the CSV has codes) |

The live field names were checked on 2026-12-24 against one award (CONT_AWD_77344421F0104_7700_47QSHA21D002K_4732): base_and_all_options 1273288.57, potential_end_date "2027-03-31 00:00:00", extent_competed "A", number_of_offers_received "3" (a string), congressional_code "01" with state_code "RI", federal_account "077-4483".

## Unknown is never zero
- If either side is NULL, empty or missing, the pair is **unknown**. It is never a match, never a mismatch, and never 0.
- Unknowns are counted and reported per field, side and stratum.
- A field passes only on its comparable pairs.

## Pass mark (per field, all six must pass)
- ≥ 98% of comparable pairs match, **and**
- ≥ 90% of the 200 are comparable. If more than 10% are unknown, the field cannot be called a pass.
- Every mismatch is listed with both values and the award id, and classified as a warehouse load gap, a later live revision, or a rule issue.
- The result is an exact-SHA artifact: query text, job ids, bytes billed, raw live JSON per award.

## Cost (estimates; dry-run first)
- **BigQuery:** one SELECT over `awards` reading award_id, awarding_agency, action_date, fiscal_year, mod_number and the 7 fields, over FY2019–2026 partitions. Unmeasured. Expect a few GB, under $0.10 at $6.25/TiB. Cap `--maximum_bytes_billed=21474836480` (20 GiB) and skip if the dry run is over it.
- **Live USAspending:** 400 public requests (award + accounts per award), no key and $0. Space them about 1 per second.
