# Independent Non-Claude Label Audit — GovCon-Bench T3 (`fresh` & `fresh-v3`)

- **Audit date:** 2026-12-14
- **Auditor:** Antigravity (non-Claude independent reviewer)
- **Base commit:** `origin/main` @ `f87a97909`
- **Audited files:** `scripts/record-errors-eval/fresh-labels.json` (87 cases) and `scripts/record-errors-eval/fresh-v3-labels.json` (66 cases); background in `docs/benchmarks/GOVCON-BENCH-LEDGER.md` ("T3 fresh sample" and "T3 third draw").
- **Protocol:** Strict blind labeling from stripped `"record"` objects alone (`errors` and `excluded` removed before reading). All 153 blind labels were saved before unblinding and were not modified after comparison. No existing files were edited, no production reads/writes were performed, and no paid model calls were made.
- **Standard applied:** An error is a field that contradicts the work described (including placeholder recipients such as `MISCELLANEOUS FOREIGN AWARDEES` and the `999` offer filler); a defensible neighbouring code is not an error; maintenance on IT product codes (`7xxx`) is not an error; uncertain records are excluded.

---

## 1. Agreement Counts per File

| File | Total | Agree (3-way) | Disagree (3-way) | Audit Excluded (`uncertain`) | Existing Excluded | Scored-by-Both Agreement | Same-Verdict (`error`) Field Diffs |
|---|---:|---:|---:|---:|---:|---|---|
| `fresh-labels.json` | 87 | **75** (25 error, 48 clean, 2 excl.) | **12** (1 error/clean, 7 orig-excl, 4 audit-excl) | **6** | 9 | **73 / 74 (98.6%)** | 2 (`#25`, `#34`) |
| `fresh-v3-labels.json` | 66 | **62** (10 error, 51 clean, 1 excl.) | **4** (3 clean→error, 1 orig-excl→clean) | **1** | 2 | **61 / 64 (95.3%)** | 1 (`#39`) |

Full case-by-case blind labels and comparisons are saved in `docs/benchmarks/runs/2026-12-14/record-label-audit/audit-fresh.json` and `docs/benchmarks/runs/2026-12-14/record-label-audit/audit-fresh-v3.json`.

---

## 2. Open Question: DLA Beef (Ribeye, Strip Loin) Coded NAICS `311991`

**Decision: ERROR (`naics`) — not a defensible neighbour.**

- **NAICS definitions used (U.S. Census Bureau, 2022 NAICS):**
  - **NAICS `311991` — Perishable Prepared Food Manufacturing:** *"This U.S. industry comprises establishments primarily engaged in manufacturing perishable prepared foods, such as salads, sandwiches, prepared meals, fresh pizza, fresh pasta, and peeled or cut vegetables."* (Fresh, refrigerated, short-shelf-life ready-to-eat/ready-to-heat prepared foods.)
  - **NAICS `311612` — Meat Processed from Carcasses:** *"This U.S. industry comprises establishments primarily engaged in processing or preserving meat and meat byproducts (except poultry and small game) from purchased meats. This industry includes establishments primarily engaged in assembly cutting and packing of meats (i.e., boxed meats) from purchased meats."* (Slaughtering is `311611`; meat wholesale is `424470` / packaged frozen food wholesale `424420`.)
- **Reason:** The DLA subsistence orders (`CONT_AWD_SPE30026F1XBU_9700_SPE30024DA050_9700` `"BEEF RIBEYE ROLL STK, BNLS, FZN"` and `CONT_AWD_SPE30026FXGZM_9700_SPE30024DA054_9700` `"BEEF LOIN, STRIP STK, BNLS, CC, FZN"`) contradict `311991` on two axes: the product is (1) **frozen (`FZN`)**, not fresh/perishable short-shelf-life food, and (2) **raw boxed/cut beef steaks**, not prepared meals/salads/sandwiches. Census 2022 explicitly places assembly cutting and packing of boxed beef cuts in `311612` (a different 4-digit Industry Group: `3116` Animal Slaughtering and Processing vs. `3119` Other Food Manufacturing). Like `311812` (Commercial Bakeries) on `SPE30022DA001`, `311991` is a DLA Subsistence Prime Vendor IDV vehicle default stamped onto raw frozen meat orders.
- **Cross-file consistency & score impact:** `fresh-labels.json` already labeled the exact same DLA frozen beef + `311991` pattern as `error` (`#53` `SPE30026F0JQV` and `#69` `SPE30026FZ9SR`). Applying this consistently to `fresh-v3` eliminates the 2 reported false alarms in `docs/benchmarks/GOVCON-BENCH-LEDGER.md` ("T3 third draw"), moving v2/v3 from `4/10 · 2/54` to `6/12 · 0/52` (or `6/13` if `#1` below is also counted as a `start_date` error).

---

## 3. Disagreements — `fresh-labels.json` (87 cases)

### Verdict disagreements (12 cases)

| # | Record ID | Existing Label (Claude) | Audit Blind Label (Non-Claude) | Reason |
|---|---|---|---|---|
| 1 | `CONT_AWD_80JSC026FA092_8000_80JSC024DA028_8000` | `excluded` ("NAICS 541713 nanotech vs biotech R&D: unclear") | `clean` | Mesenchymal stem cell secretomes (exosomes/extracellular vesicles, ~30–150 nm) under `541713` (Nanotech R&D) vs. `541714` (Biotech R&D) is a defensible R&D neighbour. |
| 7 | `CONT_AWD_HC105026F0007_9700_HC105023D0003_9700` | `clean` | `excluded` (`uncertain`) | Opaque codename `"GOLDEN FORGE"` gives no work description; cannot verify `518210`/`DB10` from the record alone. |
| 11 | `CONT_AWD_70Z03826PW0000002_7008_-NONE-_-NONE-` | `excluded` ("description truncated") | `error` (`naics`, `psc`) | Description is complete (`"PURCHASE OF TECHNICAL PUBLICATIONS FOR THE HC-27J AIRCRAFT."`); aircraft manuals contradict Custom Computer Programming (`541511`) and Business Application Software (`7A21`). |
| 31 | `CONT_AWD_HT001126FE003_9700_HT001123G0001_9700` | `error` (`psc`: "Blood products coded 6515 surgical instruments; blood products are 6506.") | `clean` | Blind audit treated `6515` (Medical and Surgical Instruments, Equipment, and Supplies) as a defensible neighbour to `6505`/`6506` for Red Cross blood products. *(Post-unblinding check: `src/data/psc-codes.json` confirms `6506` is dedicated `"BLOOD AND BLOOD PRODUCTS"`, making the existing error call defensible; blind label kept unchanged.)* |
| 45 | `CONT_AWD_SPE4A626P9147_9700_-NONE-_-NONE-` | `excluded` ("diaphragm housing for a valve maker under 6350: unclear") | `error` (`naics`) | While `6350` is ambiguous (Leslie Controls makes both valves and Tyfon shipboard horns), NAICS `335311` (Power, Distribution, and Specialty Transformer Manufacturing) clearly contradicts a mechanical diaphragm housing. |
| 49 | `CONT_AWD_N0017426P1114_9700_-NONE-_-NONE-` | `clean` | `excluded` (`uncertain`) | Opaque description `"MK46"` does not identify the component enough to verify `334220`/`1260`. |
| 74 | `CONT_AWD_N0018926FL048_9700_N0018925D0017_9700` | `excluded` ("post-doc R&D support under R405: unclear") | `clean` | `"PRECISE TIME CLOCK DEVELOPMENT POST-DOC"` (Washington, DC / USNO) under `541715` and `R405` (Operations Research/Quantitative Analysis) is a defensible scientific-support neighbour. |
| 76 | `CONT_AWD_SPE8EL26FW0CZ_9700_SPE8EJ21D0022_9700` | `excluded` ("PLRF25C may be a personal locator beacon (lifesaving): unclear") | `error` (`psc`) | `PLRF25C` is a Safran Vectronix pocket laser rangefinder (optical/rangefinding equipment), not Marine Lifesaving and Diving Equipment (`4220`, DLA SOE TLS vehicle default). |
| 77 | `CONT_AWD_HE125426FE164_9700_HE125424D0006_9700` | `error` (`psc`: "heart rate monitor system (a product) coded U009 general education/training services") | `excluded` (`uncertain`) | Borderline because Interactive Health Technologies bundles PE curriculum/training software with heart rate monitors for DoDEA schools. |
| 80 | `CONT_AWD_SPE8EM26F10C9_9700_SPE8EJ21D0026_9700` | `excluded` ("MIRCS processing area: item unknown") | `error` (`psc`) | MIRCS is the Mobile Integrated Remains Collection System (deployable mortuary affairs shelter), not Marine Lifesaving and Diving Equipment (`4220`, DLA SOE TLS vehicle default). |
| 83 | `CONT_AWD_75N98026F00054_7529_75N95021D00011_7529` | `clean` | `excluded` (`uncertain`) | Opaque description `"SOAR TO #438"` does not describe the task order work. |
| 84 | `CONT_AWD_SPE2D326F0171_9700_SPE2D124D0018_9700` | `excluded` ("ventilator assembly under 6525: unclear") | `error` (`psc`) | ZOLL Model 330 (`ASMB VNT ASP M330`) is a portable suction aspirator/ventilator (`6515`), contradicting Medical Imaging Equipment (`6525`). |

### Both labeled `error`, field-level differences (2 cases)

- `#25` `CONT_AWD_SPE8E326FBCMH_9700_SPE8E326D0010_9700` (`4572756963!COMPRESSORS`): existing flagged `psc` (`5680`); audit flagged both `psc` (`5680`) and `naics` (`423610` Electrical Apparatus Wholesalers — vehicle default).
- `#34` `CONT_AWD_70B04C26F00000822_7014_47QTCA25D00C1_4732` (`PROCURE COMMERCIALLY AVAILABLE SAFETY EQUIPMENT AND ASSOCIATED TRAINING...`): existing flagged `psc` (`H242`); audit flagged both `psc` (`H242`) and `naics` (`334111` Electronic Computer Manufacturing — IT vehicle default).

---

## 4. Disagreements — `fresh-v3-labels.json` (66 cases)

### Verdict disagreements (4 cases)

| # | Record ID | Existing Label (Claude Opus) | Audit Blind Label (Non-Claude) | Reason |
|---|---|---|---|---|
| 1 | `CONT_AWD_15B31026P00000105_1540_-NONE-_-NONE-` | `clean` | `error` (`start_date`) | FY26 purchase order (`26P`) explicitly for `"APRIL 1-30, 2026"` records `start_date: 2025-04-01` (one full year earlier than the stated period and FY26 award). |
| 27 | `CONT_AWD_SPE30026F1XBU_9700_SPE30024DA050_9700` | `clean` | `error` (`naics`) | Frozen raw boneless beef ribeye roll steaks coded NAICS `311991` (Perishable Prepared Food Manufacturing); see Section 2 above. |
| 37 | `CONT_AWD_FA568226F0001_9700_FA568226A0002_9700` | `excluded` ("Jump training could be performed at the vendor's Arizona site or at the unit's base in Italy; cannot tell which POP is right.") | `clean` | `57 RQS` and awarding office `FA5682 31 CONS` are stationed at Aviano Air Base, Italy, matching `pop_country: ITALY` (no contradiction). |
| 55 | `CONT_AWD_SPE30026FXGZM_9700_SPE30024DA054_9700` | `clean` | `error` (`naics`) | Frozen raw boneless beef strip steaks coded NAICS `311991` (Perishable Prepared Food Manufacturing); see Section 2 above. |

### Both labeled `error`, field-level differences (1 case)

- `#39` `CONT_AWD_15B50826P00000095_1540_-NONE-_-NONE-` (`EMERGENCY AMBULANCE SERVICES FOR INMATES FOR A SERVICE PERIOD OCTOBER 1, 2025-SEPTEMBER 30, 2026.`): existing flagged `naics` (`622110`) and `psc` (`Q201`); audit flagged `naics`, `psc`, and additionally `dates` (`start_date` / `current_end_date` / `final_end_date` are all `2026-03-11`, contradicting the stated Oct 1, 2025 – Sep 30, 2026 service period).
