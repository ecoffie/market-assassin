# P7b (Rung 2): Fine-Tuning Pure-US Cross-Encoders on GovCon Relevance (2026-12-14)

Plan and pass marks frozen before training: `docs/research/hf-specialist-models/p7b-plan.md`.
Runner: `scripts/research/hf-specialist-models/run_p7b_finetune_reranker.py` (Apple M5 Pro MPS, 100% offline, `$0.00`, 4m19s total).
Leak-proof split (asserted in code):
- **Train:** `tests/fixtures/anyword-matching-2026-11-14/` (`403` rows) minus `68` rows whose notice ID appears in Set 2 → **`335` rows (`83` pos / `252` neg), `0` overlapping notices**.
- **Blind Test (Primary):** ALL `437` rows of `tests/fixtures/saved-search-relevance-2026-11-14/` (`111` pos / `326` neg).
- **Strictly Unseen-Intent Slice:** `314` rows of Set 2 excluding `hvac`, `novice_ac`, and `novice_nurses` (`85` pos / `229` neg).
Fixed recipe: 3 epochs, `lr=2e-5`, `BCEWithLogitsLoss` with train-only `pos_weight`, batch size `16`, primary seed `42` (+ stability seeds `43, 44`), zero test-set checkpoint selection.

## Results (Primary Seed 42 + 3-Seed Stability)

| System | Set 2 All (`n=437`) AUC | Set 2 All PR-AUC | Set 2 All NDCG@10 | Unseen Intents (`n=314`) AUC | Unseen Intents PR-AUC | Train Time | Inference / 50 MRR |
|---|---:|---:|---:|---:|---:|---:|---:|
| `award-relevance.ts` (prod literal) | 0.618 | 0.330 | 0.546 | — | — | — | 0.00 s |
| `ettin-reranker-400m-v1` (zero-shot ref) | 0.756 | 0.519 | 0.805 | — | — | — | 2.89 s |
| **`ms-marco-MiniLM-L12-v2` (33M) zero-shot** | 0.749 | 0.536 | 0.813 | 0.748 | 0.591 | — | 0.19 s |
| **`ms-marco-MiniLM-L12-v2` (33M) fine-tuned** | **0.754** *(0.754–0.758)* | **0.566** *(0.566–0.570)* | **0.833** *(0.832–0.838)* | 0.747 *(0.747–0.748)* | 0.587 *(0.587–0.589)* | 24 s | **0.19 s** |
| `ms-marco-electra-base` (110M) zero-shot | 0.738 | 0.527 | 0.720 | 0.727 | 0.565 | — | 0.62 s |
| `ms-marco-electra-base` (110M) fine-tuned | 0.683 *(0.664–0.690)* | 0.452 *(0.452–0.479)* | 0.663 *(0.651–0.663)* | 0.650 *(0.646–0.671)* | 0.474 *(0.474–0.525)* | 47 s | 0.62 s |

## Frozen Pass Marks Verdict: **P7b NOT MET**
- **PM1 (+0.03 AUC & +0.05 PR over own zero-shot on Set 2 All):** **FAIL** (`MiniLM-L12` gained `+0.0054` AUC / `+0.0308` PR; `ELECTRA` dropped `-0.0552` AUC / `-0.0749` PR).
- **PM2 (Beats own zero-shot on strictly unseen intents):** **FAIL** (`MiniLM-L12` flat at `-0.0013` AUC / `-0.0040` PR; `ELECTRA` dropped `-0.0763` AUC).
- **PM3 (Beats 400M distilled `ettin-reranker-400m-v1` on all 3 metrics & ≤1.0s/50):** **FAIL** (`MiniLM-L12` fine-tuned beat `ettin-400m` on PR-AUC `0.566 vs 0.519` and NDCG@10 `0.833 vs 0.805` at `0.19s`, but seed 42 AUC `0.754` sat `0.002` below `0.756`; seeds 43/44 hit `0.758`/`0.755`).
- **PM4 (Zero notice overlap):** **PASS** (`68` overlapping rows dropped before training; `0` notice overlap asserted).

## Honest Takeaway
1. **335 labeled rows across 11 intents is too small to teach general GovCon taxonomy:** All of `MiniLM-L12`'s modest gain (`+0.031` PR-AUC, `+0.020` NDCG@10) came strictly from the 3 overlapping intent families (`hvac`, `novice_ac`, `novice_nurses`); on the 9 unseen intents it stayed completely flat (`0.748 → 0.747`), while the larger 110M `ELECTRA` overfit hard (`-0.055` AUC).
2. **Product rule reinforced:** For MRR ("Mindy Reverse") today, use **zero-shot pure-US `ms-marco-MiniLM-L12-v2` (`0.19s` per 50 awards, Apache-2.0)** paired with deterministic NAICS/PSC gating and fixing the upstream `"FIRM FIXED PRICE"` missing-description bug. Reserve Rung-2 fine-tuning strictly for datasets with **thousands to millions of diverse examples** (e.g., **P2** T4 follow-on candidate pools or **P3** 5M-award BigQuery NAICS/PSC auditor).

Files: `results.json`, `predictions.json`.
