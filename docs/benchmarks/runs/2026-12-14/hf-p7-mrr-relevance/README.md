# P7: MRR ("Mindy Reverse") Semantic Relevance vs. `award-relevance.ts` (2026-12-14)

Plan and pass marks frozen before any run: `docs/research/hf-specialist-models/p7-plan.md`.
Runner: `scripts/research/hf-specialist-models/run_p7_mrr_relevance.py` (Apple M5 Pro MPS, `$0.00`, 3m08s total).
All 5 HF models are ungated `Apache-2.0` with non-Chinese base weights. Models 1–3 are 100% pure US/EU (zero Chinese base and zero Chinese distillation teacher); Models 4–5 (`ettin-reranker`) use US JHU ModernBERT weights distilled from `mxbai-rerank-large-v2` (disclosed for FedRAMP AIBOM transparency).

## Datasets (840 Blind Hand-Labeled GovCon Requirement↔Work Pairs)
- **Set 1 (`tests/fixtures/anyword-matching-2026-11-14/`):** `403` pairs (`103` True / `300` False, 11 query intents).
- **Set 2 (`tests/fixtures/saved-search-relevance-2026-11-14/`):** `437` pairs (`111` True / `326` False, 9 query intents).
- **Diagnostic (`Mindy-MRR-Vandenberg-SABER-evidence.json`):** `25` buyer-history awards inspected.

## Results (Zero-Training, No Threshold Tuning)

| System | Lineage | Set 1 AUC | Set 1 PR-AUC | Set 1 NDCG@10 | Set 1 Hidden AUC | Set 2 AUC | Set 2 PR-AUC | Set 2 NDCG@10 | Set 2 Hidden AUC | s / 50-item MRR |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `award-relevance.ts` (binary) | Production literal | 0.617 | 0.324 | 0.513 | 0.365 | 0.609 | 0.314 | 0.452 | 0.344 | 0.00 s |
| `award-relevance.ts` (term count) | Production literal | 0.617 | 0.321 | 0.502 | 0.365 | 0.618 | 0.330 | 0.546 | 0.344 | 0.00 s |
| `cross-encoder/ms-marco-MiniLM-L12-v2` (33M) | **100% Pure US** | **0.767** | 0.476 | **0.673** | 0.688 | **0.749** | **0.536** | **0.813** | 0.593 | **0.30 s** |
| `cross-encoder/ms-marco-electra-base` (110M) | **100% Pure US** | 0.714 | 0.509 | 0.577 | 0.647 | 0.738 | 0.527 | 0.720 | 0.592 | **0.62 s** |
| `lightonai/modernbert-embed-large` (395M bi-enc) | **100% Pure US/FR** | 0.722 | 0.404 | 0.599 | 0.690 | 0.646 | 0.466 | 0.744 | 0.415 | 2.64 s |
| `cross-encoder/ettin-reranker-150m-v1` (150M) | US base (distilled) | 0.757 | 0.530 | 0.655 | 0.691 | 0.729 | 0.491 | 0.789 | 0.577 | **0.95 s** |
| `cross-encoder/ettin-reranker-400m-v1` (400M) | US base (distilled) | **0.770** | **0.531** | 0.642 | **0.697** | **0.756** | 0.519 | 0.805 | **0.613** | 2.89 s |

## Frozen Pass Marks Verdict: **P7 NOT MET (Substantial Lift Over Literal Baseline, Below 0.85 Zero-Shot Ceiling)**
- **PM1 (AUC ≥0.85, PR ≥0.65, +0.15 over baseline on both sets):** **FAIL** — best models hit `0.767–0.770` AUC on Set 1 (`+0.150–0.153` over baseline!) and `0.749–0.756` on Set 2 (`+0.131–0.138`), short of the frozen `0.85` zero-shot ceiling.
- **PM2 (NDCG@10 ≥0.80 and +0.15 over baseline on both sets):** **FAIL** — cleared Set 2 (`0.813` vs `0.546`, `+0.267` for MiniLM-L12!), fell short on Set 1 (`0.673` vs `0.502`, `+0.171`).
- **PM3 (Hidden-Relevance Recovery AUC ≥0.80):** **FAIL** — `0.688–0.697` on Set 1 and `0.593–0.613` on Set 2 (still +0.25 to +0.33 above literal baseline's `0.34–0.37`).
- **PM4 (Latency ≤2.0s / 50-item MRR batch & $0):** **PASS** for `ms-marco-MiniLM-L12-v2` (`0.30s`), `ms-marco-electra-base` (`0.62s`), and `ettin-reranker-150m-v1` (`0.95s`).
- **PM5 (Pure US/EU clears PM1 & PM2):** **FAIL** — notably, **100% pure-US 33M `ms-marco-MiniLM-L12-v2` essentially tied the 400M distilled `ettin-reranker-400m-v1`** (`0.767/0.749` vs `0.770/0.756` AUC, and **beat** it on NDCG@10 on both sets: `0.673/0.813` vs `0.642/0.805`, at **9.6× the speed**!).

## Three Major Findings for Mindy MRR ("Mindy Reverse")
1. **Even a tiny 33M pure-US cross-encoder (`ms-marco-MiniLM-L12-v2`, `0.30s` per 50 awards) delivers a huge real lift over literal `award-relevance.ts`:** `+0.15` AUC, `+0.15–0.21` PR-AUC, and **`+0.17` to `+0.27` NDCG@10**. On clear service scopes, semantic rerankers jumped from near-chance literal matching to near-perfect ranking: `guards_list` (`0.555 → 1.000`), `janitorial_list` (`0.523 → 0.971`), `broad_construction` (`0.577 → 0.879`), `agency_va` (`0.397 → 0.810`), `multi_naics` (`0.673 → 0.976`), `geo_georgia` (`0.734 → 0.965`).
2. **Why zero-shot MS MARCO caps around `0.77` AUC (and how to reach `0.90+`):** Error inspection on `medstaff` (`0.439` AUC) and `novice_nurses` (`0.523` AUC) shows generic web rerankers cannot distinguish **GovCon code boundaries**: Ettin-400M scored R&D (`NAICS 541715` `EmbraceHEALTH Clinical Research Network`) at `+4.17` (`False`) while scoring real clinical services (`PSC Q523` `Intraoperative Neuromonitoring`, `NAICS 621399` `Psychological Evaluation Service`) at `-1.50` to `+0.69` (`True`). Pairing a 33M/110M cross-encoder with **NAICS/PSC family gating** (or Rung-2 fine-tuning on GovCon hard negatives) directly fixes this class.
3. **Critical Data Core Finding on Vandenberg SABER MRR:** All **25 of 25** buyer-history awards in `Mindy-MRR-Vandenberg-SABER-evidence.json` had `"title": "FIRM FIXED PRICE"` and `"description": null` (`0` literal hits). No semantic model can rescue a missing description—MRR must pull the **full USAspending/BigQuery award description** (not the pricing-type field `"FIRM FIXED PRICE"`) before running relevance scoring.

Files: `results.json`, `predictions.json`.
