# P2 (Rung 2): T4 Follow-On Matching Cross-Encoder (2026-12-14)

Plan and pass marks frozen before training: `docs/research/hf-specialist-models/p2-plan.md`.
Runners:
- Pool dump: `scripts/research/hf-specialist-models/dump_p2_pools.mts` (public USAspending API v2, `$0`, `failed = 0` on all 3 sets)
- Eval/training: `scripts/research/hf-specialist-models/run_p2_followon_matcher.py` (Apple M4 Max 40-core GPU / 48 GB unified RAM, PyTorch 2.15.0 MPS, 100% offline from local HF cache, `$0.00`, 40m51s total wall time)

## Frozen Datasets & Leak-Proof Split

Strict zero parent-PIID overlap asserted in code (`dev109 ∩ holdout47 = 0`, `dev109 ∩ postcutoff58 = 0`, `holdout47 ∩ postcutoff58 = 0`). All training, 5-fold GroupKFold OOF scoring, and threshold calibration (`tau_standalone`, `tau_rescue`) ran strictly on `dev109`; `holdout47` and `postcutoff58` were scored once using frozen thresholds and 5-fold ensemble mean probabilities.

| Set | Role | Parents | Raw Pairs | Screened Pairs | Target in Screened Pool | Baseline `followon-match.ts` | Pool SHA-256 Prefix |
|---|---|---:|---:|---:|---:|---|---|
| `dev109` | Train + 5-fold OOF + threshold calibration ONLY | 109 (72K / 37L) | 29,903 | 13,049 | 98 / 109 (89.9%) | `74/109` (`49K/1FK/25L/2FL/30U/2I/0F`, 67 PIID, Top-1 `75/98 = 76.5%`) | `d2d15b025a827c70` |
| `holdout47` | Eval Set 1 (unseen by HF models; seen by prod rules) | 47 (27K / 20L) | 11,323 | 4,618 | 42 / 47 (89.4%) | `32/47` (`18K/0FK/14L/0FL/14U/1I/0F`, 27 PIID, Top-1 `30/42 = 71.4%`) | `a83ccfed3f391e2d` |
| `postcutoff58` | Primary Eval Set 2 (unseen by both prod & HF) | 58 (44K / 14L) | 5,878 | 2,969 | 57 / 58 (98.3%) | `38/58` (`31K/2FK/7L/1FL/17U/0I/0F`, 38 PIID, Top-1 `48/57 = 84.2%`) | `0e83d151ae1c3977` |

## Clean-Room Models Verified

- `cross-encoder/ms-marco-MiniLM-L12-v2` (33.4M, `Apache-2.0`, US/DE Microsoft MiniLM, HF SHA `7b0235231ca2`)
- `answerdotai/ModernBERT-base` (149.6M, `Apache-2.0`, US/FR ModernBERT from scratch, HF SHA `8949b909ec90`)
- `microsoft/deberta-v3-base` (184.4M, `MIT`, US Microsoft DeBERTa-v3, HF SHA `8ccc9b6f3619`)
- `logistic_structured_idf` (13 structured + lexical IDF features, `BSD-3`, `scikit-learn` non-neural ablation)

Zero Chinese base weights or distillation teachers.

## Results

### 1. Ranking Diagnostics (Screened Candidate Pool)

| System | `dev109` OOF Top-1 (of 98) | `holdout47` Top-1 (of 42) | `holdout47` MRR / AUC | `postcutoff58` Top-1 (of 57) | `postcutoff58` MRR / AUC | Median Pool Latency | Wall Time |
|---|---:|---:|---:|---:|---:|---:|---:|
| `followon-match.ts` (`prod_score`) | 75 (76.5%) | 30 (71.4%) | — | 48 (84.2%) | — | <0.001 s | — |
| `logistic_structured_idf` (5-fold tabular+IDF) | **78 (79.6%)** | **33 (78.6%)** | **0.854 / 0.983** | 48 (84.2%) | 0.898 / 0.977 | 0.001 s | 1.9 s |
| `ms-marco-MiniLM-L12-v2` zero-shot | 26 (26.5%) | 7 (16.7%) | 0.315 / 0.637 | 22 (38.6%) | 0.522 / 0.669 | 0.073 s | 38.0 s |
| `ms-marco-MiniLM-L12-v2` 5-fold FT | 66 (67.3%) | 26 (61.9%) | 0.768 / 0.976 | 47 (82.5%) | 0.902 / 0.978 | 0.048 s | 246.2 s |
| **`answerdotai/ModernBERT-base` 5-fold FT** | 67 (68.4%) | 26 (61.9%) | 0.749 / 0.974 | **51 (89.5%)** | **0.944** / 0.980 | 0.200 s | 837.9 s |
| **`microsoft/deberta-v3-base` 5-fold FT** | 72 (73.5%) | 28 (66.7%) | 0.782 / 0.961 | **50 (87.7%)** | 0.936 / **0.990** | 0.363 s | 1,326.5 s |

### 2. Arm A (Standalone Matcher) & Arm B (Hybrid Unknown Rescue)

Thresholds (`tau_a`, `tau_b`) calibrated strictly on `dev109` 5-fold OOF.

| System (`tau_a` / `tau_b`) | Arm A `holdout47` Correct (KR/FK/LR/FL/UNK, PIID) | Arm A `postcutoff58` Correct (KR/FK/LR/FL/UNK, PIID) | Arm B `holdout47` Unknown Rescue (of 14) | Arm B `postcutoff58` Unknown Rescue (of 17) | Arm B Combined Total (`ho47` / `pc58`) | Verdict |
|---|---|---|---|---|---|---|
| `followon-match.ts` (prod) | `32/47` (`18/0/14/0/14`, 27) | `38/58` (`31/2/7/1/17`, 38) | — | — | `32/47` / `38/58` | Baseline |
| `Sonnet 5.5 + web v2` (ledger ref, ~$1.25) | — | — | — | `+2 right / 0 wrong` (of 16) | — | Ledger Ref |
| `logistic_structured_idf` (`0.800` / `0.750`) | `25/47` (`16/0/9/0/21`, 24) | `29/58` (`23/1/6/0/28`, 29) | **`+4 right / 0 wrong` (FK=0, 4 PIID)** | **`+3 right / 0 wrong` (FK=0, 3 PIID)** | **`36/47` / `41/58`** | **NOT MET** (5/6 Arm B) |
| `ms-marco-MiniLM-L12-v2` zero-shot (`0.950` / `0.950`) | `13/47` (`3/0/10/10/23`, 2) | `23/58` (`15/0/8/15/20`, 16) | `+4 right / 2 wrong` (FK=0, 66.7%) | `+6 right / 6 wrong` (FK=0, 50.0%) | `36/47` / `44/58` | **NOT MET** |
| `ms-marco-MiniLM-L12-v2` 5-fold FT (`0.875` / `0.850`) | `14/47` (`14/0/0/0/32`, 11) | `27/58` (`27/1/0/1/29`, 27) | `+3 right / 0 wrong` (FK=0, 2 PIID) | `+1 right / 1 wrong` (FK=0, 50.0%) | `35/47` / `39/58` | **NOT MET** |
| `ModernBERT-base` 5-fold FT (`0.525` / `0.600`) | `11/47` (`10/0/1/0/35`, 10) | `26/58` (`26/0/0/0/32`, 24) | `+3 right / 0 wrong` (FK=0, 2 PIID) | `+2 right / 0 wrong` (FK=0, 2 PIID) | `35/47` / `40/58` | **NOT MET** (5/6 Arm B) |
| `DeBERTa-v3-base` 5-fold FT (`0.400` / `0.400`) | `17/47` (`16/0/1/0/29`, 16) | `25/58` (`25/1/0/0/32`, 24) | **`+3 right / 0 wrong` (FK=0, 3 PIID)** | **`+3 right / 0 wrong` (FK=0, 3 PIID)** | **`35/47` / `41/58`** | **NOT MET** (5/6 Arm B) |

## Frozen Pass Marks Verdict: **P2 NOT MET**

- **Arm A (Standalone):** **FAIL** on all 5 arms. All fine-tuned models and `LogisticRegression` passed the safety bars (`pc_false_kept <= 2`, `pc_total_wrong <= 4`, `ho_false_kept <= 1`), but fell well short on total accuracy (`25–29/58` vs `>= 43/58`) and `holdout47` non-regression (`11–25/47` vs `>= 32/47`).
- **Arm B (Hybrid Unknown Rescue):** **FAIL** on all 5 arms, though `logistic_structured_idf`, `ModernBERT-base`, and `DeBERTa-v3-base` passed **5 of 6** frozen checks:
  - `pc_zero_false_kept = 0`: **PASS**
  - `ho_zero_false_kept = 0`: **PASS**
  - `pc_decisive_acc >= 80%`: **PASS** (`100%` for all three: `3/3`, `2/2`, `3/3`)
  - `ho_decisive_acc >= 80%`: **PASS** (`100%` for all three: `4/4`, `3/3`, `3/3`)
  - `ho_rescued_right >= 3`: **PASS** (`4`, `3`, `3` of 14)
  - `pc_rescued_right >= 5`: **FAIL** (`3`, `2`, `3` of 17 — matched or beat `Sonnet 5.5 + web v2`'s `2/16` at `$0.00`, but below the frozen `>= 5` bar)

## Honest Diagnosis (Explain the Number)

1. **Neural cross-encoders DO beat production ranking on unseen `postcutoff58`, even without `prod_idf_sim`:** `ModernBERT-base` (`51/57 = 89.5%`, MRR `0.944`, `0.20s/pool`) and `DeBERTa-v3-base` (`50/57 = 87.7%`, MRR `0.936`, Pair AUC `0.990`, `0.36s/pool`) both outperformed `followon-match.ts`'s `prod_score` (`48/57 = 84.2%`).
2. **Why Arm A collapsed on `LOST` coverage (`0–1` `LOST` calls across all 3 fine-tuned neural models):** With only `~78` positive parents per fold and `family=same_uei/name/none` included in the candidate text, pairwise BCE fine-tuning leaned heavily on `family` for high confidence. Under the strict global `false_kept <= 1` threshold on `dev109` OOF (with no top-1 vs. top-2 margin check and no separate `kept`/`lost` calibration), `family=none` (`LOST`) candidates almost never crossed `tau_standalone`.
3. **Subtract Before You Add — the zero-DL ablation won Arm B overall:** The 13-feature `LogisticRegression` (`1.9s` train, `0.001s/pool`, BSD-3, zero GPU) beat every neural model on `holdout47` Top-1 (`78.6%` vs `61.9–66.7%`) and delivered the highest zero-error unknown rescue (`+4/14` on `holdout47` + `+3/17` on `postcutoff58` = `7/31` exact-PIID rescues, `0` wrong, `100%` precision) — beating `Sonnet 5.5 + web v2` (`2/16`, `~$1.25`) at `$0.00` without deploying any neural model.
4. **Recommendation:** Do **not** ship a standalone neural follow-on matcher from 109 training parents. Any follow-on improvement should either (a) scale verified follow-on labels well past ~100 parents and train with listwise softmax + margin abstention (without letting `family` collapse `LOST` logits), or (b) evaluate whether the lightweight structured+IDF calibration signal (`+7/31` exact-PIID unknowns at `0` wrong) earns a clean rule refinement in `followon-match.ts` once a larger unseen set exists.

Files: `results.json`.
