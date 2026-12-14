# P2 Plan — T4 Follow-On Matching Cross-Encoder (Rung 2, Local M5 Pro, $0)

**Status:** Frozen BEFORE any training or scored evaluation run (`2026-12-14`).
**Branch / Scope:** `research/hf-specialist-models` — evaluation scripts and docs only; zero changes to product code (`src/`), routing, or `scripts/incumbent-eval/`.

---

## 1. Question

Mindy's production follow-on matcher (`src/lib/recompete/followon-match.ts` + `find-followon-any.ts`) matches an expiring parent contract to its follow-on award using IDF-weighted description overlap plus hand-crafted location/office/timing/size rules. It solved the old UEI-anchored finder's blindness to losses, **but still leaves ~28–32% of cases `unknown`** (`14/47` on Holdout 47; `17/58` on Post-Cutoff v3) even though the true follow-on award is already sitting inside the screened USAspending candidate pool on **`89.4%` (`42/47`) of Holdout 47** and **`98.3%` (`57/58`) of Post-Cutoff v3**.

A web-search LLM fallback (`Sonnet 5.5 + web v2`, `docs/benchmarks/GOVCON-BENCH-LEDGER.md` lines 587–609) cost ~$1.25 and resolved only **`2` of `16` (`12.5%`)** post-cutoff unknowns (0 wrong).

**P2 tests whether a 100% clean-room non-Chinese Hugging Face Cross-Encoder fine-tuned strictly on `dev109` (`13,049` screened pairs across `109` parents) can:**
1. **Arm A (Standalone Matcher):** Replace `followon-match.ts`'s heuristic scoring on the exact same screened USAspending candidate pools and beat production accuracy & exact-PIID recall without raising `false_kept`.
2. **Arm B (Hybrid Unknown-Recovery Fallback):** Leave all production `followon-match.ts` decisive calls untouched and resolve production's **`unknown`** cases at **`$0.00`** and **`<0.5s`**, beating `Sonnet 5.5 + web v2` (`2/16`) at `0` new `false_kept` and `>= 80%` decisive accuracy.

---

## 2. Frozen Datasets, Pool Snapshots & Baselines

All three label sets are **strictly disjoint** (`0` parent PIID overlap across all three pairs of sets, asserted in code). Candidate pools were fetched once via `scripts/research/hf-specialist-models/dump_p2_pools.mts` calling production `findFollowOnAnyWinner` against public USAspending API v2 (`$0`, no API key, `failed = 0` on all 3 sets) and frozen locally under `/tmp/mindy-hf-p2-pools/`.

| Set | Labels File | Role in P2 | Parents | Raw Pairs | Screened Pairs | True Follow-On in Screened Pool | Frozen Pool SHA-256 Prefix |
|---|---|---|---:|---:|---:|---:|---|
| **`dev109`** | `scripts/incumbent-eval/followon-labels-109.json` | **Train + 5-fold GroupKFold OOF + threshold calibration ONLY** | 109 (72K / 37L) | 29,903 | 13,049 | 98 / 109 (89.9%) | `a5cdd9cbb76bc181` |
| **`holdout47`** | `scripts/incumbent-eval/labels-holdout.json` | **Eval Set 1 (never seen by HF models; production rules were previously refined on it)** | 47 (27K / 20L) | 11,323 | 4,618 | 42 / 47 (89.4%) | `89380d176e065161` |
| **`postcutoff58`** | `scripts/incumbent-eval/labels-postcutoff-all.json` | **Primary Eval Set 2 (never tuned on by either production `followon-match.ts` or HF models)** | 58 (44K / 14L) | 5,878 | 2,969 | 57 / 58 (98.3%) | `4aba3cd0182601c1` |

### Ledger & Exact Frozen-Pool Baselines

- **Ledger baselines (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`):**
  - Line 485–491: Old UEI-anchored finder vs. initial `followon-match.ts` on 109 (`52%` → `61%` right; `18` → `3` false kept; `21%` → `55%` exact PIID).
  - Line 542–543: Finder replay after `#3216`: `holdout47` had `15 unknown + 1 incomplete = 16 undecided`; `dev109` had `29 unknown + 2 incomplete = 31 undecided`.
  - Line 603: Finder replay after `#3216` on `postcutoff58`: `32 kept right, 2 false kept, 7 lost right, 1 false lost, 16 unknown` (`39/58 = 67.2%`).
  - Line 604–609: `Sonnet 5.5 + web v2` fallback on `postcutoff58` unknowns: **`2 right, 0 wrong, 14 still unknown, 0 wrong kept`** (~`$1.25`).
  - `docs/benchmarks/runs/2026-12-08/finder-holdout/README.md` line 23: Live USAspending `#3164` head on `holdout47`: `32/47`.
- **Exact production `followon-match.ts` baselines on the frozen 2026-12-14 pools (identical inputs handed to all P2 models):**

| Set | Kept Right | False Kept | Lost Right | False Lost | Unknown | Incomplete | Failed | Exact PIID | Total Correct | Raw `prod_score` Top-1 Recall (when in screened pool) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `dev109` | 49 | 1 | 25 | 2 | 30 | 2 | 0 | 67 | **74 / 109 (67.9%)** | 75 / 98 (76.5%) |
| `holdout47` | 18 | 0 | 14 | 0 | 14 | 1 | 0 | 27 | **32 / 47 (68.1%)** | 30 / 42 (71.4%) |
| `postcutoff58` | 31 | 2 | 7 | 1 | 17 | 0 | 0 | 38 | **38 / 58 (65.5%)** | 48 / 57 (84.2%) |

---

## 3. Clean-Room Non-Chinese Candidate Models & Baselines

All neural models are **100% clean-room Western base weights** (zero Chinese pretraining weights, zero Chinese distillation teachers), ungated, permissive licenses, verified directly against Hugging Face Hub on `2026-12-14`:

| Model / Baseline | Type | Params | Origin / Base Weights | License | Verified HF SHA | Mode |
|---|---|---:|---|---|---|---|
| `followon-match.ts` (prod) | Heuristic | 0 | Repo `HEAD` | Internal | — | Production baseline |
| `LogisticRegression` (structured + IDF) | No-DL Tabular | 12 features | `scikit-learn` (5-fold OOF on `dev109`) | BSD-3 | — | Non-neural ablation |
| `cross-encoder/ms-marco-MiniLM-L12-v2` | Cross-Encoder | 33.4M | US/DE — Microsoft `MiniLM-L12-H384-uncased` | `Apache-2.0` | cached (`p7`) | Zero-shot + 5-fold Fine-Tuned |
| `answerdotai/ModernBERT-base` | Cross-Encoder | 149.6M | US/FR — `ModernBERT` (from scratch) | `Apache-2.0` | `8949b909ec90` | 5-fold Fine-Tuned |
| `microsoft/deberta-v3-base` | Cross-Encoder | 184.4M | US — Microsoft `DeBERTa-v3` | `MIT` | `8ccc9b6f3619` | 5-fold Fine-Tuned |

---

## 4. Frozen Training, Calibration & Inference Protocol

No hyperparameters, architectures, or thresholds may be tuned on `holdout47` or `postcutoff58`.

1. **Pair Text Representation (pure public inputs, zero label leakage, `max_length = 256`):**
   - **Text A (Parent):** `PARENT | Sub-agency: {sub_agency} | Office: {office} | State: {state} | NAICS: {naics} | PSC: {psc} | Incumbent: {incumbent_name} | Period: {start}..{end} ({dur_mo}mo) | Value: ${amount} (${yearly}/yr) | Desc: {description}`
   - **Text B (Candidate):** `CANDIDATE | Sub-agency: {sub_agency} | Office: {office} | State: {state} | NAICS: {naics} | PSC: {psc} | Recipient: {recipient_name} | Period: {start}..{end} ({dur_mo}mo) | Value: ${amount} | MatchSignals: family={family} same_state={s} same_office={o} same_naics={n} same_psc={p} gap_mo={g} val_ratio={r}x short_bridge={b} | Desc: {description}`
   - Notice `prod_idf_sim` and `prod_score` are **excluded** from the neural cross-encoder text so Arm A measures true independent cross-encoder performance.
2. **5-Fold GroupKFold on `dev109` (grouped by parent PIID, fixed seed `42`):**
   - For each training parent `p`:
     - If `target_in_screened_pool`: `1` positive (`y = 1`) + up to `3` same-family non-target hard negatives + up to `7` top-`prod_score` non-target hard negatives + `4` deterministic random negatives (`y = 0`).
     - If `target` is NOT in screened pool: top `6` highest-`prod_score` candidates as `y = 0` abstention calibration negatives.
   - Loss: `BCEWithLogitsLoss(pos_weight=4.0)`, AdamW (`weight_decay=0.01`), cosine schedule with 10% warmup, gradient clip `1.0`, batch size `16` (grad accum `2` → effective batch `32`).
   - Fixed epochs & learning rates (no early stopping on holdout):
     - `ms-marco-MiniLM-L12-v2`: `5` epochs, `lr = 3e-5`
     - `ModernBERT-base`: `4` epochs, `lr = 2e-5`
     - `deberta-v3-base`: `4` epochs, `lr = 2e-5`
   - Inference on `holdout47` and `postcutoff58` uses the **mean predicted probability across all 5 `dev109` fold models** (5-fold ensemble; zero threshold shift vs. OOF).
3. **Production-Faithful Decision Rules (`familyMatch` + Narrowed Guard):**
   - Incomplete/failed pools stay `incomplete`/`failed` (never ranked).
   - For non-empty screened pools, let `best = argmax prob(c)`.
   - `family = best.family_with_site if best.prod_has_unique else best.family_no_site` (computed by production `followon-match.ts` in `dump_p2_pools.mts`).
   - If `p.narrowed` and `family is None`: outcome is downgraded from `lost` to `unknown` (matching `find-followon-any.ts` line 187).
4. **Frozen Threshold Calibration (strictly on `dev109` 5-fold OOF, BEFORE scoring eval sets):**
   - **`τ_standalone` (Arm A):** grid search `τ ∈ [0.10, 0.95]` (step `0.025`) on `dev109` OOF maximizing `kept_right + lost_right` subject to `false_kept <= 1` (production `dev109` baseline) and `false_kept + false_lost <= 3` (production `dev109` baseline).
   - **`τ_rescue` (Arm B):** on the `30` `dev109` cases where production returned `unknown`, grid search `τ ∈ [0.10, 0.95]` (step `0.025`) maximizing rescued correct calls subject to **`0` new `false_kept`** and **`>= 80%` decisive accuracy** on rescued calls (tie-break: higher `τ` for safety).

---

## 5. Frozen Pass Marks (Set Before Any Scored Run)

A model **PASSES P2** if it clears **either Arm A OR Arm B** (each evaluated independently and reported honestly):

### Arm A — Standalone Cross-Encoder Matcher (All 3 required)
1. **`postcutoff58` accuracy & exact-PIID lift:** `kept_right + lost_right >= 43 / 58` (`>= 74.1%`, at least `+5` over production `38/58`) AND `exact_piid >= 42 / 58` (vs. production `38/58`).
2. **`postcutoff58` safety:** `false_kept <= 2` (no rise over production `2`) AND `false_kept + false_lost <= 4` (production `3`).
3. **`holdout47` non-regression:** `kept_right + lost_right >= 32 / 47` (matches/beats production `32/47`) AND `false_kept <= 1` (production `0`).

### Arm B — Hybrid Unknown-Recovery Fallback (All 3 required)
1. **Zero new false keeps:** **`0`** new `false_kept` on `postcutoff58` unknowns (`17` cases) AND **`0`** new `false_kept` on `holdout47` unknowns (`14` cases).
2. **High decisive precision:** `>= 80%` decisive accuracy on rescued calls on `postcutoff58` AND `>= 80%` on `holdout47`.
3. **Meaningful coverage lift (beating Sonnet 5.5 + web v2's `2/16`):** **`>= 5` of `17`** unknowns resolved right on `postcutoff58` AND **`>= 3` of `14`** unknowns resolved right on `holdout47`.

### Diagnostics Reported Alongside (Non-Gating)
- Raw **Top-1 Pool Recall** (`argmax` == exact labelled follow-on PIID, when in screened pool) and **MRR** vs. production `prod_score` and vs. the `LogisticRegression` tabular baseline.
- **Pairwise ROC-AUC & Average Precision** across screened pairs.
- **Median latency per parent pool** on local Apple M5 Pro MPS and total wall-clock cost (`$0.00`).
