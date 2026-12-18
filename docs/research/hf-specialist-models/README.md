# Hugging Face Specialist Models — Mindy R&D & Eval Workspace

**Created:** 2026-12-14 · **Policy:** Clean-room non-Chinese weights only (verified down to base pretraining weights for FedRAMP / ATO / defense-prime AIBOM readiness).

## Contents

- **[report.html](./report.html)** — Interactive visual executive dashboard (open in any browser: `open docs/research/hf-specialist-models/report.html`).
- **[analysis.md](./analysis.md)** — Full technical & architectural strategy memo mapped to Mindy's Data Core, GovCon-Bench (`T1`–`T7`), and the Agent Harness.
- **[candidates.json](./candidates.json)** — Machine-readable registry of approved clean-room Hugging Face models, priority experiments (`P1`–`P6`), and the `excluded_chinese_base_traps` blocklist for benchmark runners and the maker allowlist.

## Why Base-Weight Provenance Matters (FedRAMP / AIBOM)

Self-hosting open weights inside a US VPC or AWS GovCloud prevents API data leakage, **but it does not remove base-model lineage from an AI Bill of Materials (AIBOM)**:

1. A fine-tune (e.g., `mxbai-rerank-large-v2` on Qwen2 or `olmOCR-2` on Qwen-VL) retains the underlying pretrained weights, tokenizer, and corpus lineage.
2. Federal agencies, defense primes, and FedRAMP 3PAO assessments increasingly screen for PRC-origin foundation models across the entire dependency tree—even when self-hosted.
3. Re-embedding 138K+ SOWs or re-training a 5M-award T3/T4 encoder later is expensive; starting with clean US/EU/CA base weights avoids future rip-and-replace work at essentially zero quality penalty.

## Starting Evaluation Queue (`P1`–`P6`)

| Priority | Experiment | Primary HF Model | Target Mindy Eval | Rung | Est. Cost |
|---|---|---|---|---|---:|
| **P1** | T4 Tabular Savant (zero language) | `Prior-Labs/TabPFN-v2-clf` | T4 Holdout (47) + Post-Cutoff (58) | Rung 1 | $5 |
| **P2** | T4 Follow-On Cross-Encoder | `answerdotai/ModernBERT-large` | T4 Finder Holdout (47) + Post-Cutoff (58) | Rung 2 | $15 |
| **P3** | T3 5M-Award NAICS/PSC Auditor | `answerdotai/ModernBERT-large` | T3 `fresh-v3` (64 scored) | Rung 2 | $25 |
| **P4** | Stage 7 Micro-Verifier + Open Investigators | `vectara/hallucination_evaluation_model` + `urchade/gliner_large-v2.1` + Mistral Large 4 / `openai/gpt-oss-120b` | T7 / Harness v2 Held-Out (`H1`–`H8`) | Rung 1 | $20 |
| **P5** | Vision-Native SAM PDF Recovery | `ibm-granite/granite-docling-v2-500m` / `v2-2b` | DLA `SPE60525R0222` + 20 messy SAM RFPs | Rung 1 | $10 |
| **P6** | T1 / T5 GAO Legal Specialist | `Equall/Saul-7B-Instruct-v1` & `allenai/OLMo-2` / `OLMo-3` | T1 (300 GAO) + T5 (100 incumbent losses) | Rung 2–4 | $40 |
| **P7** *(Follow-On)* | **MRR ("Mindy Reverse") Small-Business Discovery & Audit** | `nvidia/llama-3.2-nv-rerankqa-1b-v2`, `google/embeddinggemma-300m`, `ibm-granite/granite-docling-v2-500m`, `urchade/gliner_large-v2.1`, `vectara/hallucination_evaluation_model` | Vandenberg SABER & MRR samples (`award-relevance.ts`, `section-11-suppliers.ts`, `section-12-rule-of-two.ts`, `grounding.ts`) | Rung 1 (Zero-Training) | $0 (local) |

## Results So Far (2026-12-16)

Every run was local and cost $0. Full numbers, licenses and run notes are in `docs/benchmarks/GOVCON-BENCH-LEDGER.md`.
"agy" = run by Antigravity on Eric's Macs, copied unchanged.

| Run | What was tried | Verdict | Best result |
|---|---|---|---|
| P1 / P1b | TabPFN-v2 predicts incumbent retention (T4), with and without 5 category fields | NOT MET | Post-cutoff AUC 0.75 (best calibrated); hold-out 0.67 vs logistic 0.69 |
| P2 (agy) | Cross-encoders match a contract to its follow-on (T4) | NOT MET | Fine-tuned ModernBERT-base ranks the right follow-on first 51/57 vs production 48; rescues 3/17 unknowns (bar 5) |
| P4 / P4b / P4c (agy) | 5 off-the-shelf groundedness checkers on 369 archived answers | NOT MET | Small checkers flag 78-100% of clean answers; 8B judges miss 86-97% of invented ones |
| P5 part A | Granite-Docling vs pdf-parse on a DLA amendment + CLIN schedule | 500m MET (narrowly), 2b NOT MET | 500m read 11/12 amendment fields vs pdf-parse 0/12; both 74/74 on the schedule |
| P3 (agy) | Self-supervised NAICS/PSC auditor trained on 42.4M FY2018-25 awards (pair counts, TF-IDF linear, ModernBERT-base) | NOT MET (0/4 arms) | ModernBERT-base 685k: 17/54 code errors, 41/293 false alarms vs today's checks 29/54, 2/293; checks OR model 38/54 but 43/293 |
| P5 part B (agy) | Granite-Docling 500m on 20 public SAM PDFs that pdf-parse can't read (73 pages) | MET, narrowly (3/3) | 73/79 fields (92.4%) vs pdf-parse 0/79; 0 invented ids in the named classes, 4 one-character slips in dense part-number tables; 3.9 s/page |
| P6 (agy) | GAO bid protests, zero-shot: Saul-7B (MIT), OLMo-2-13B (Apache-2.0), gpt-oss-20b (Apache-2.0) on T1 (300 outcomes) and T5 (100 incumbent loss reasons) | NOT MET (0/3); P6 closed at rung 1 | Best T1 AUC 0.646 (OLMo-2) vs Haiku 0.761; best T5 57.0% (gpt-oss-20b) vs GLM 5.3 59.5%; legal fine-tune Saul-7B last on both (0.476, 42.5%); all under 10 s/case |
| P7 / P7b (agy) | Rerankers score award relevance for MRR | NOT MET (bar AUC 0.85) | Clean MiniLM-L12 AUC 0.77/0.75 vs literal matcher 0.62 |
| P8 (agy) | Ask Mindy tool routing: code + ModernBERT-base picks which tools to offer (anchor = Haiku 5.5 + harness) | NOT MET (4/5) | Offered catalog 61 -> 16 tools (-73.8%, ~25.8K schema tokens per round); Haiku traces 55/55 covered, 0 anchor-replay regressions; misses the 95% bar on the PR #3485 cases (90.8% demand-weighted, ties the anchor's 91.0%) |
| P9 (agy) | Ask Mindy argument building: code only (arm b) vs code + GLiNER (arm c) | MET (5/5, both arms) | Code only: search-plan 24/24, slot accuracy 100% on Haiku traces and PR #3485 cases vs anchor 90.5%/91.2%, 0 invented NAICS/PSC/ids vs anchor 42, 0.59 ms; GLiNER adds nothing |
| P10 (agy) | Ask Mindy result relevance: code vs MiniLM-L12 reranker, plus list pruning | NOT MET (3/5) | No arm beats the literal matcher (NDCG@10 0.776 dw); pruning keeps only 62-63% of cited records (bar 85%). MiniLM helps only on search_past_contracts (+0.042) |

P6 numbers were re-computed here for T1 from its per-case rows (all six AUCs match). Its summary cites ledger lines from agy's branch; on this branch the T5 GLM 5.3 and gpt-oss-120b rows are lines 675 and 678.

What is still open: P4 cannot be scored on the V1-V8
held-out answers (raw transcripts are not archived). Ask Mindy track: P9 code-only argument building and the code part
of P8 (offer fewer tools) go to separate product PRs, each replayed against the Haiku + harness anchor. P10 per-tool
note for later: don't hard-prune result lists; a reranker is only worth trying on search_past_contracts, and the
literal matcher stays ahead on get_buying_offices (+0.179).

Cost note (checked 2026-12-16 against Anthropic's Haiku 5.5 price list and `src/lib/llm/usage-cost.ts`): Haiku 5.5
is $0.10/$0.50 per million tokens up to 100K prompt tokens and $0.50/$2.50 beyond, billed on the whole request, a
5x step. agy's traces put 33-35% of Haiku + harness turns over 100K and 83-88% of spend there, mostly unused tool
schemas and uncited tool results, which is why P8's smaller tool catalog matters for cost.

## Follow-On Track: Government-Facing MRR ("Mindy Reverse")

Designed for Contracting Officers, Small Business Specialists, and OSDBUs conducting FAR Part 10 / Rule-of-Two market research—using **zero custom model training** and **100% FedRAMP/GovCloud-ready non-Chinese weights**:

1. **Discover hidden capable small businesses (`award-relevance.ts`, `section-11-suppliers.ts`):** Semantically rerank past award descriptions against the buyer's PWS (`nvidia/llama-3.2-nv-rerankqa-1b-v2` + `google/embeddinggemma-300m`) to surface capable Active/Emerging small businesses operating under neighboring NAICS/PSC codes or different phrasing.
2. **PWS & Sources-Sought capability-statement ingestion (`section-5-taxonomy.ts`, `supplier-funnel.ts`):** Parse messy draft PWS PDFs and vendor capability statements (`ibm-granite/granite-docling-v2-500m`) + extract hard eligibility gates on CPU (`urchade/gliner_large-v2.1`), then cross-check vendor claims against BigQuery award history and `corporate-family.ts`.
3. **Protest-proof Rule-of-Two exports (`grounding.ts`, `section-12-rule-of-two.ts`, `section-16-conclusions.ts`):** Run `vectara/hallucination_evaluation_model` (20ms, Apache 2.0) before `.docx`/PDF export so every supplier capability claim traces strictly to the MRR evidence bundle.
