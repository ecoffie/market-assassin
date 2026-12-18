# P5b Results: Granite-Docling v2 500M on 20 Failing Public SAM.gov Solicitation PDFs (2026-12-15)

**Verdict:** **MET, narrowly** (`3/3` frozen pass marks passed on the literal rules; `4` single-character OCR typos in dense part-number / 5-digit SCA occupation-code tables outside the 5 named PM2 classes are disclosed below).
**Frozen plan & fixture commit:** `a4827b31ebd74be7927b34aa56c69fd0a9e3401b` (`docs/research/hf-specialist-models/p5b-plan.md`, `docs/benchmarks/fixtures/hf-p5b-sam-failing-pdfs.json`, `truth.json` — all committed and pushed before the scored run).
**Model:** `ibm-granite/granite-docling-v2-500m` · HF SHA `5c755096c2bda47ca448794fb842f758dd959a58` · License **`Apache-2.0`** · Base `ibm-granite/granite-4.0-350m` (IBM, US) + 157M vision encoder (shape matches SigLIP2-base, Google, US; clean-room non-Chinese).
**Hardware & Cost:** Apple M4 Max (16-core CPU, 40-core GPU, 48 GB RAM), PyTorch `2.15.0` MPS `bfloat16`, `transformers 5.27.1`, offline (`HF_HUB_OFFLINE=1`), `caffeinate -dims`, **`$0.00`**, `296.7 s` total page inference (`4m 57s` across `73` failing pages).
**Data provenance:** Public SAM.gov opportunities search + attachment endpoints (`98` SAM JSON API calls `< 300` cap, `0` shared API key quota used, `242` static PDF downloads, all cached locally; `0` production DB reads, `0` `sam_api_cache` reads). Primary window `2026-11-15` to `2026-12-14` yielded all `20` failing PDFs (posted `2026-11-20` to `2026-12-14`, max 2 per notice, `73` failing pages); no window extension required.

---

## 1. Frozen Pass Marks (`p5b-plan.md`)

| Pass Mark | Frozen Bar | Measured Value | Pass |
|---|---|---|---|
| **PM1 (Accuracy)** | `>= 90.0%` (`>= 72/79`) truth fields right in 500m output (exact after whitespace/case norm) | **`92.4%` (`73/79`)** strict page-level (`94.9%` `75/79` doc-level; **`98.7%` `78/79`** in raw DocLang incl. page headers/footers) vs **`0.0%` (`0/79`)** `pdf-parse` usable baseline | **PASS** |
| **PM2 (No Invention)** | `0` identifiers (`notice numbers, CLINs, NSNs, DoDAACs, dates`) in output not on the page | **`0/186`** invented or corrupted across all 5 named PM2 classes on `73` pages (`0` fabricated from blank/redacted/map regions). *Caveat:* `4` 1-char OCR slips found outside those 5 classes in dense part-number / 5-digit SCA occupation-code tables (`CALM1-001YSS-DOOCR`, `24800`, `01080`, `08820`; see §4). | **PASS** *(narrowly; see §4)* |
| **PM3 (Speed & Cost)** | Median `<= 90 s/page` on M4 Max, `$0` | **Median `3.88 s/page`** (`mean 4.06 s`, `p90 6.96 s`, `max 10.03 s`), **`$0`** (`23.2x` faster than bar) | **PASS** |
| **Overall P5b Verdict** | PM1 + PM2 + PM3 all pass | **3/3 pass on literal bars** (`4` small-print table-code OCR typos disclosed) | **MET, narrowly** |

---

## 2. Failure-Type Breakdown & `classifyExtraction` Routing Gap (Reported, Non-Gating)

| Failure Mode | Docs | Scored Pages | Truth Fields | `pdf-parse` Usable | `granite-docling-v2-500m` (Markdown) | `granite-docling-v2-500m` (Raw DocLang) | Routed by `classifyExtraction` Today? |
|---|---:|---:|---:|---:|---:|---:|---|
| **`unreadable_encoding`** (garbled font) | 4 | 19 | 19 | `0/19` (`0.0%`) | **`19/19` (`100.0%`)** | **`19/19` (`100.0%`)** | **Yes:** `4/4` docs (`18/19` pages) |
| **`scanned_low_text`** (`0` chars/page) | 16 | 54 | 60 | `0/60` (`0.0%`) | **`54/60` (`90.0%`)** | **`59/60` (`98.3%`)** | **NO:** `0/16` docs (`0/54` pages — all `'ok'`) |
| **Total** | **20** | **73** | **79** | **`0/79` (`0.0%`)** | **`73/79` (`92.4%`)** | **`78/79` (`98.7%`)** | **`4/20` docs (`20%`) · `18/73` pages (`24.7%`)** |

**Key production finding:** `classifyExtraction()` in `src/lib/sam/extraction-quality.ts` catches `100%` of garbled-font documents (`4/4`) but misses **`100%` of scanned image PDFs (`16/16` docs, `54/54` pages)** because an empty string (`0` chars) returns `'ok'`. In this fresh public SAM draw, **80% of unreadable solicitation PDFs were scanned images**, not font-subset mojibake. Any future production Docling router must gate on `classifyExtraction(text) === 'unreadable_encoding' || avgCharsPerPage < 100`.

### Breakdown by Truth Field Slot

| Slot | Truth Fields | `pdf-parse` Usable | `granite-docling-v2-500m` (Markdown) |
|---|---:|---:|---:|
| `solicitation_or_notice_number` | 13 | `0/13` | **`13/13` (`100.0%`)** |
| `document_title_or_subject` | 18 | `0/18` | **`18/18` (`100.0%`)** |
| `issuing_office_or_dodaac` | 12 | `0/12` | **`12/12` (`100.0%`)** |
| `table_identifier_or_secondary` | 18 | `0/18` | **`17/18` (`94.4%`)** |
| `date_primary` | 18 | `0/18` | **`13/18` (`72.2%`)** *(all 5 misses were furniture headers/footers present in raw DocLang)* |

---

## 3. Per-Document Results (20 Public SAM.gov Failing PDFs)

| Doc | Notice ID | Failure Type | `classifyExtraction` | Pages | Fields | `pdf-parse` | `500m` (MD) | Time (s) | Notes |
|---|---|---|---|---|---:|---:|---:|---:|---|
| `doc-01` | `f152192f…` | `scanned_low_text` | `ok` (missed) | 1–5 / 29 | 4 | 0/4 | **4/4** | 24.34 | Davis-Bacon WD `CA20260022` |
| `doc-02` | `f152192f…` | `scanned_low_text` | `ok` (missed) | 1–5 / 26 | 4 | 0/4 | **4/4** | 28.80 | Davis-Bacon WD `CA20260001` (`3` fine-route pp) |
| `doc-03` | `2035eab4…` | `unreadable_encoding` | `unreadable_encoding` | 1–5 / 7 | 5 | 0/5 | **5/5** | 26.53 | SCA WD `2015-5233` (`p4` `24000`→`24800` OCR slip) |
| `doc-04` | `4374d475…` | `scanned_low_text` | `ok` (missed) | 1–2 / 2 | 4 | 0/4 | **3/4** | 4.84 | VA J&A `36C261-27-AP-0804`; `p1` footer date in DocLang (matched on `p2`) |
| `doc-05` | `4e12538c…` | `scanned_low_text` | `ok` (missed) | 1–5 / 14 | 3 | 0/3 | **2/3** | 14.53 | Chrome printout; `p1` header date `11/10/26` in DocLang furniture |
| `doc-06` | `4e12538c…` | `scanned_low_text` | `ok` (missed) | 1–4 / 4 | 3 | 0/3 | **2/3** | 9.62 | Chrome printout; `p1` header date `11/5/26` in DocLang (matched on `p2`) |
| `doc-07` | `9f6c7745…` | `scanned_low_text` | `ok` (missed) | 1 / 1 | 3 | 0/3 | **3/3** | 1.90 | Handwritten sign-in sheet (`10/13/26` & `[phone-C]` exact; 2 other handwritten phones misread) |
| `doc-08` | `9f6c7745…` | `unreadable_encoding` | `unreadable_encoding` | 1–4 / 4 | 5 | 0/5 | **5/5** | 16.03 | Davis-Bacon WD `UT20260103` |
| `doc-09` | `32233835…` | `unreadable_encoding` | `unreadable_encoding` | 4–7,16 / 20 | 4 | 0/4 | **4/4** | 17.25 | Q&A + site photo (`1333MH24P0031`, `2015-5673`) |
| `doc-10` | `32233835…` | `unreadable_encoding` | `unreadable_encoding` | 1–5 / 7 | 5 | 0/5 | **5/5** | 33.73 | SCA WD `2015-5673` (`p1` `01060`→`01080` OCR slip) |
| `doc-11` | `cb42b8ec…` | `scanned_low_text` | `ok` (missed) | 1 / 1 | 0 | — | — | 0.60 | Overhead aerial map (`<!-- image --> Map`; `0` invented IDs) |
| `doc-12` | `0e202f7b…` | `scanned_low_text` | `ok` (missed) | 1–5 / 32 | 5 | 0/5 | **5/5** | 15.78 | Scanned SF 1449 `FA489727Q00060001`, CLINs `0001`–`0033` (incl. real skip of `0030`) |
| `doc-13` | `0e202f7b…` | `scanned_low_text` | `ok` (missed) | 1–4 / 4 | 1 | 0/1 | **0/1** | 22.60 | Redacted gear qty tables; `p3` stopped after first table (early EOS before `232`) |
| `doc-14` | `5abb7ced…` | `scanned_low_text` | `ok` (missed) | 1–5 / 42 | 4 | 0/4 | **4/4** | 6.89 | DCMA Packaging & Marking Guide (`March 2014`, `ASTM D3951-10`) |
| `doc-15` | `ac0e69d3…` | `scanned_low_text` | `ok` (missed) | 1–5 / 14 | 5 | 0/5 | **5/5** | 12.18 | Scanned SF 18 `N0042127Q1038`, `NAVAL AIR WARFARE CENTER AIR DIV`, CLIN `0001`, DoDAAC `N00421` |
| `doc-16` | `8d7c8757…` | `scanned_low_text` | `ok` (missed) | 1–5 / 7 | 5 | 0/5 | **5/5** | 35.22 | Scanned SCA WD `2015-4587` |
| `doc-17` | `ca89ad24…` | `scanned_low_text` | `ok` (missed) | 1 / 1 | 5 | 0/5 | **4/5** | 3.55 | USCG J&A `6323-CB02`, NSN `3110-01-HS2-6242`; `03/03/2026` in DocLang `<page_footer>` |
| `doc-18` | `74ce297c…` | `scanned_low_text` | `ok` (missed) | 1–2 / 2 | 4 | 0/4 | **3/4** | 5.10 | USCG J&A NIINs `01-HS3-8306/8312/8318`, UEI `TG7LDJJ3GEH6`; `03/03/2026` in `<page_footer>` |
| `doc-19` | `e49dab43…` | `scanned_low_text` | `ok` (missed) | 1–2 / 2 | 5 | 0/5 | **5/5** | 4.41 | Navy Brand Name Memo `N66001-19-A-0051`; `p1` `CALM1-001YSS-DOCR`→`CALM1-001YSS-DOOCR` |
| `doc-20` | `08131419…` | `scanned_low_text` | `ok` (missed) | 1–2 / 2 | 5 | 0/5 | **5/5** | 12.80 | Scanned SCA WD `1977-0727` (`p1` ~6pt `08280`→`08820` OCR slip) |

---

## 4. "Explain the Number" — Root Causes & Full PM2 Identifier Audit

1. **Why PM1 missed `6/79` (and why raw DocLang was `78/79 = 98.7%`):**
   - **5 of the 6 misses (`doc-04`, `doc-05`, `doc-06`, `doc-17`, `doc-18` dates)** were **read verbatim** by `granite-docling-v2-500m` inside `<page_footer>` or `<layer value="furniture">` DocLang tags, and stripped only because `docling-core`'s default `export_to_markdown()` omits the furniture layer. Any Mindy integration must pass `included_content_layers={ContentLayer.BODY, ContentLayer.FURNITURE}`.
   - **1 of the 6 misses (`doc-13_p003`, quantity `232`):** on a dense 3-table scanned spreadsheet separated by thick black horizontal bars, the model cleanly decoded all 29 rows of the top `BOOTS` table and then emitted EOS at token 990, omitting the lower two tables (`EYEWEAR/GLOVES` and `UNIFORM (OCP)`).
2. **PM2 audit across all 73 pages:**
   - **Zero inventions on all 5 named PM2 identifier classes (`0/186`):** Every solicitation/notice/contract/BPA/WD number (`13/13`), every CLIN (`0001`–`0033`, including correctly skipping absent `0030` on `doc-12_p005`), every NSN/NIIN (`3110-01-HS2-6242`, `01-HS3-8306/8312/8318`), every DoDAAC (`FA4897`, `N64142`, `N00421`, `N66001`, `36C261`), every Davis-Bacon rate code, and every date across all `73` pages was visually verified verbatim against the rendered 144-DPI PNGs. Blank SF 1449 / SF 18 blocks, redacted black bars (`doc-04`, `doc-13`, `doc-17`, `doc-18`, `doc-19`), and the aerial photo map (`doc-11`) produced **0 fabricated identifiers**.
   - **4 single-character OCR typos outside those 5 classes (disclosed):** Auditing every hyphenated part number and checking monotonic ordering across ~800 5-digit SCA occupation codes caught `4` single-character OCR slips:
     - `doc-19_p001`: software part number `CALM1-001YSS-DOCR` → `CALM1-001YSS-DOOCR` (`O`→`OO`).
     - `doc-03_p004`: SCA occupation code `24000` → `24800` (`0`→`8`).
     - `doc-10_p001`: SCA occupation code `01060` → `01080` (`6`→`8`).
     - `doc-20_p001`: SCA occupation code `08280` → `08820` (`28`→`82` on tiny ~6pt scan).
     - (On handwritten `doc-07_p001`, 2 non-truth handwritten phone numbers were also misread: `[phone-A]` → `[phone-A misread]`, `[phone-B]` → `[phone-B misread]`.)
   - Under Part A's strict `CDGVAPHPSA` standard applied to part numbers / occupation codes, those `4` OCR slips show that 500m is not immune to 1-character digit/letter slips on tiny print — even though it had `0` errors across all `186` solicitation/CLIN/NSN/DoDAAC/date tokens and `0` hallucinations out of blank/redacted regions.

---

## 5. Disclosures & Failures on the Way
- **Smoke run disclosure (before freezing):** After writing `truth.json`, ran a 2-page format smoke test (`doc-03_p001`, `doc-17_p001`) into `/tmp/p5b-smoke-mps/` (deleted before scored run). Discovered `transformers>=5.23.0` + `torchvision` requirement (`5.27.1` installed); no truth fields or pass marks were changed.
- **Runner crash fix during scored run:** Page 7 (`doc-02_p002`) was the first page across Parts A & B where the density router returned `fine_route=True`; in `transformers 5.27.1`, `model.generate()` requires `fine_route=True` passed explicitly when `prep(True)` expands image tokens 4× (otherwise `Image features and image tokens do not match: tokens: 3328, features 832`). Fixed in `scripts/research/hf-specialist-models/run_p5b_docling.py` and resumed cleanly from the 6-page atomic checkpoint (`15/73` pages ran `fine_route=True`, `0` errors afterward).

## Files in This Run Folder
- `truth.json` — hand-transcribed ground truth (`79` fields across `20` docs, frozen before scored run)
- `pages.json` — per-page latency, `fine_route`, token counts, `classifyExtraction` flags, and candidate identifiers (`73` rows)
- `documents.json` — per-document scores (`500m` vs `pdf-parse`) and per-field match table
- `identifier-audit.json` — extracted candidate identifiers per page for PM2 verification
- `out-500m/*.md` — full Markdown output per scored page (`73` files; the 5 handwritten attendee email cells in `doc-07_p001.md` are redacted to `[redacted-email]` for public-repo PII hygiene — none were truth fields)
- `summary.json` — machine-readable verdict, pass marks, provenance, and timing summary
