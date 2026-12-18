# P7b Plan: Rung 2 Fine-Tuning Pure-US Cross-Encoders for GovCon / MRR Relevance

**Frozen:** 2026-12-14 (before any training run) · **Owner:** Local M5 Pro MPS Run · **Estimated Spend:** `$0.00` (100% offline local Metal GPU)

## Objective
P7 (zero-training Rung 1) showed that 100% pure-US `cross-encoder/ms-marco-MiniLM-L12-v2` (33M, `0.30s` per 50-item MRR) lifted AUC from `0.618 → 0.749` and NDCG@10 from `0.546 → 0.813` on Set 2, but stumbled on GovCon-specific hard negatives (e.g., R&D NAICS `541715` vs. clinical staffing `621*/Q*`).

**P7b tests Rung 2 directly:** Can fine-tuning a tiny, 100% pure-US Apache-2.0 cross-encoder (`33M MiniLM-L12` and `110M ELECTRA-base`) on **~340 GovCon labeled pairs** beat both its own zero-shot base AND the 12× larger 400M distilled `ettin-reranker-400m-v1` on a **strictly blind held-out set** (with zero overlapping notice IDs and a strictly unseen-intent slice)?

## Clean-Room Non-Chinese Models (100% Pure US Weights & Training, Apache-2.0)
1. **`cross-encoder/ms-marco-MiniLM-L12-v2`** (33M · base: `microsoft/MiniLM-L12-H384-uncased`, US · Apache-2.0)
2. **`cross-encoder/ms-marco-electra-base`** (110M · base: `google/electra-base-discriminator`, US · Apache-2.0)

## Leak-Proof Train / Blind Test Split (Enforced by Assert in Code)
- **Train Set:** `tests/fixtures/anyword-matching-2026-11-14/` (`403` pairs) **MINUS every row whose notice ID appears anywhere in Set 2** (`58` overlapping notice IDs removed → **zero notice overlap**, asserted programmatically before training starts).
- **Blind Test Set (Primary):** ALL `437` pairs of `tests/fixtures/saved-search-relevance-2026-11-14/` (`111` True / `326` False). Never touched during training, validation, or hyperparameter selection.
- **Strictly Unseen-Intent Test Slice (Generalization Check):** Subset of Set 2 excluding the 3 intent families that also have a counterpart in Set 1 (`hvac`, `novice_ac`, `novice_nurses`) — testing generalization to brand-new GovCon intents (`agency_va`, `broad_construction`, `geo_georgia`, `geo_guard_tx`, `janitorial`, `medstaff`, `multi_naics`, `novice_clean`, `setaside_8a`) on brand-new notices.

## Fixed Training Recipe (No Hyperparameter Search on Test Set)
- Loss: `BCEWithLogitsLoss` with positive-class weight (`n_neg / n_pos` computed on train split only) to handle the ~1:3 class balance.
- Optimizer: `AdamW`, `lr = 2e-5`, linear warmup 10%, weight decay `0.01`, batch size `16`, **fixed `3` epochs**, seed `42` (plus secondary seed `43` & `44` stability check on the best model, never used to cherry-pick).
- No early stopping or checkpoint selection against Set 2; the final epoch-3 checkpoint is scored once, blind.

## Frozen Pass Marks (Set Before Any Run)
- **PM1 (Beats Own Zero-Shot Base on Blind Set 2, n=437):** Fine-tuned model beats its own zero-shot base by **≥ +0.03 ROC AUC AND ≥ +0.05 PR-AUC** on Set 2 (`437` pairs).
- **PM2 (Generalizes to Strictly Unseen Intents + Notices):** On the unseen-intent slice of Set 2, fine-tuned model beats its own zero-shot base on **both ROC AUC AND PR-AUC**.
- **PM3 (Beats 12× Larger 400M Zero-Shot Reranker):** Fine-tuned pure-US model beats zero-shot `cross-encoder/ettin-reranker-400m-v1` (`0.756` ROC AUC, `0.519` PR-AUC, `0.805` NDCG@10 on Set 2) at **≤ 1.0s per 50-item MRR batch** and **`$0.00`** spend.
- **PM4 (Zero Leakage Assert):** Programmatically verified `len(train_notice_ids & test_notice_ids) == 0`.
