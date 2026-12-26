# P7 Plan: MRR ("Mindy Reverse") Semantic Relevance & Small-Business Capability Discovery

**Frozen:** 2026-12-14 (before any scored run) · **Owner:** Local M5 Pro Benchmark Run · **Estimated Spend:** `$0.00` (100% local MPS/CPU, ungated Apache-2.0 models)

## Objective
Test whether zero-training, clean-room non-Chinese Hugging Face rerankers and bi-encoders can upgrade Mindy's government-buyer Market Research Report (`src/lib/mrr/award-relevance.ts` and `section-11-suppliers.ts`)—finding genuinely relevant past performance and capable small businesses that Mindy's literal word-stemmer misses, while cutting false positives that hurt Contracting Officer trust under FAR Part 10 / Rule of Two.

## Production Baseline (Ported Faithfully from `src/lib/mrr/award-relevance.ts`)
- Exact Python port of `requirementTerms()`, `stem()`, and `mentions()` from `src/lib/mrr/award-relevance.ts` lines 28–61.
- Scores every `(requirement_intent, title + description)` pair on binary `basis === 'description'` and `len(matchedTerms)`.
- On Set 1 (`anyword`), also reports Mindy's archived `baseline-text-admitted.json` lexical baseline for reference.

## Clean-Room Non-Chinese Models (All Ungated `Apache-2.0`)
1. **`cross-encoder/ms-marco-MiniLM-L12-v2`** (33M · base: `microsoft/MiniLM-L12-H384-uncased`, US · Apache-2.0 · 100% pure US training on MS MARCO).
2. **`cross-encoder/ms-marco-electra-base`** (110M · base: `google/electra-base-discriminator`, US · Apache-2.0 · 100% pure US training on MS MARCO).
3. **`lightonai/modernbert-embed-large`** (395M · base: `answerdotai/ModernBERT-large`, US/France · Apache-2.0 · 8,192-token bi-encoder, zero Chinese base or teacher).
4. **`cross-encoder/ettin-reranker-150m-v1`** (150M · base: `jhu-clsp/ettin-encoder-150m` ModernBERT, US · Apache-2.0 · 8,192-token cross-encoder; *AIBOM disclosure: MSE-distilled from `mxbai-rerank-large-v2` teacher — tracked separately from 100% pure-lineage models 1–3*).
5. **`cross-encoder/ettin-reranker-400m-v1`** (400M · base: `jhu-clsp/ettin-encoder-400m` ModernBERT, US · Apache-2.0 · 8,192-token cross-encoder; *same teacher-distillation disclosure*).

## Frozen Blind Hand-Labeled Benchmarks (840 GovCon Pairs Total, Zero Tuning)
- **Set 1 — `tests/fixtures/anyword-matching-2026-11-14/`:** `403` hand-labeled GovCon pairs (`103` relevant `True`, `300` irrelevant `False`) across intents (`novice_ac`, `hvac_list`, `battery_list`, `construction_modern`, `construction_list`, `janitorial_list`, etc.).
- **Set 2 — `tests/fixtures/saved-search-relevance-2026-11-14/`:** `437` hand-labeled GovCon pairs (`111` relevant `True`, `326` irrelevant `False`) across intents (`geo_georgia`, `hvac`, `medstaff`, `agency_va`, `novice_nurses`, `novice_ac`, etc.).
- **Qualitative MRR Reverse Check (diagnostic, not scored):** Also inspects the 25 buyer-history awards in `docs/market-research/samples/2026-10-07-vandenberg-saber/Mindy-MRR-Vandenberg-SABER-evidence.json` to verify data-quality findings (e.g., blank/generic `"FIRM FIXED PRICE"` descriptions where USAspending gives no scope text for *any* text model to read).

## Frozen Pass Marks (Set Before Any Run)
- **PM1 (Global Discrimination):** Top clean-room HF model achieves **ROC AUC ≥ 0.85** AND **PR-AUC ≥ 0.65** on **both** Set 1 (`n=403`) and Set 2 (`n=437`), beating `awardRelevance()` by **≥ +0.15 ROC AUC** on both sets.
- **PM2 (Per-Query Ranking Quality — MRR Supplier Discovery):** Top clean-room HF model achieves **mean per-query NDCG@10 ≥ 0.80** on both sets, improving over `awardRelevance()` by **≥ +0.15 NDCG@10**.
- **PM3 (Hidden-Relevance Recovery):** On `True` relevant items that `awardRelevance()` missed (`basis !== 'description'`), the top HF model achieves **ROC AUC ≥ 0.80** separating lexically-missed `True` items from `False` items on both sets.
- **PM4 (Real-Time MRR Latency & Cost):** **`$0.00`** spend and **≤ 2.0 seconds per 50-item MRR batch** on Apple M5 Pro.
- **PM5 (Zero-Chinese-Lineage Pure Check):** At least one **100% pure US/EU model** (zero Chinese base AND zero Chinese distillation teacher: `ms-marco-electra-base`, `ms-marco-MiniLM-L12-v2`, or `lightonai/modernbert-embed-large`) also clears **PM1** and **PM2** so FedRAMP AIBOM remains spotless under strictest scrutiny.
