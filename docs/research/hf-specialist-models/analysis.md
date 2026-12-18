# Beyond Generalist Chatbots: Non-Chinese Hugging Face Specialist Models for Mindy's Data Core & Harness

**Prepared:** Dec 14, 2026 · **Scope:** Non-Chinese open-weight Hugging Face models (verified down to base pretraining weights) mapped to Mindy's Data Core, GovCon-Bench (T1–T7), and the Agent Harness.

---

## 1. Executive Thesis: Applying the "Block Dessa" Principle to Mindy

Jack Dorsey's team at Block built **Dessa** by rejecting a default industry assumption: instead of wrapping a giant generalist text LLM around a speech-to-text-to-speech pipeline, they trained a compact model **purely on raw human audio (zero text)** on a single NVIDIA rack—small enough to run locally on a MacBook Pro M4 Max—and got conversational capabilities that text pipelines structurally discard.

Mindy's own benchmark ledger (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`) and Mindy Agent Harness Plan (Dec 11–12, 2026) **already prove the exact same principle for GovCon**:

1. **Artificial Analysis ranks chatbots, not GovCon specialists.** On T3 (Record Errors), AA's rank correlation with Mindy was **-0.8**—Claude Opus 5.5 sat at the top of AA and caught the *fewest* errors, while Haiku sat lowest on AA and caught the *most*.
2. **Narrow structure beats raw frontier scale.**
   - On **T4 (Incumbent Retention, n=109)**, a 5-feature logistic regression (**0.787 AUC**) beat Claude Opus 5.5 (0.753), GPT-6.1 Terra (0.770), GPT-6 Luna (0.747), Sonnet 5.5 (0.728), and Haiku 5.5 (0.623).
   - On **T7 / Harness v2 held-out**, Haiku + Mindy's code-enforced harness extracted **335 decision-critical facts** vs. **93 for Opus alone**, at ~7% of the cost.
3. **Why you do not need Fable 5.1 to achieve Fable-class intelligence.** Paying for Fable 5.1 means paying for a trillion-parameter polymath that knows French poetry and quantum mechanics just to decide whether a DLA subsistence beef award was miscoded under NAICS `311991`, or whether contract B is the follow-on to contract A.

> [!IMPORTANT]
> **The architectural shift:** Stop looking on Hugging Face only for *smaller chatbots* to swap into the Luna/Terra/Haiku slot. The real unlock across Hugging Face's 100,000+ models is **non-generative and single-modality specialist architectures**—tabular transformers, time-series foundation models, cross-encoders, vision-native document parsers, zero-shot entity extractors, and NLI hallucination verifiers—each laser-focused on **one** high-volume job inside Mindy's Data Core.

```mermaid
flowchart LR
    subgraph DC["Mindy Data Core (64.8M BQ Awards · 1M+ Curated Rows)"]
        SAM["SAM RFPs & Amendments"]
        AWD["BigQuery Awards & Mods"]
        REC["Recompetes & Follow-Ons"]
        RAG["SOW Embeddings & RAG"]
    end

    subgraph SPEC["7 Laser-Beam Specialist Models (Non-Chinese HF)"]
        M1["1. Tabular & Time-Series\nTabPFN-v2 · Chronos-2/3 · TimesFM"]
        M2["2. Pairwise Cross-Encoder\nModernBERT · Ettin · DeBERTa-v3"]
        M3["3. NAICS/PSC Taxonomic Auditor\nModernBERT Multi-Head"]
        M4["4. Vision Document Parser\nGranite Docling V2 · SmolDocling"]
        M5["5. GovCon Search & NER\nEmbeddingGemma · ColBERT · GLiNER"]
        M6["6. Groundedness Verifier\nVectara HHEM · Granite Guardian · Lynx"]
        M7["7. Open Reasoning Investigators\nMistral Large 4 · gpt-oss · Nemotron 3 · OLMo 3"]
    end

    subgraph OUT["Ask Mindy Harness & Product Surfaces"]
        H4["Stage 4: Investigate"]
        H7["Stage 7: Verify & Claim-Guard"]
        UI["Recompete Map · Record Checks · Proposals"]
    end

    AWD --> M1 --> UI
    REC --> M2 --> UI
    AWD --> M3 --> UI
    SAM --> M4 --> M5
    RAG --> M5 --> H4
    M7 --> H4 --> H7
    M6 --> H7 --> UI
```

---

## 2. Critical Provenance Warning: The "Western Brand, Chinese Base" Trap

> [!CAUTION]
> Before building the Harness's **maker allowlist** (`src/lib/llm/`), Mindy must audit **base pretraining weights**, not just the Hugging Face organization name. Several of the most recommended "US/European" specialized models on Hugging Face in 2025–2026 are fine-tunes of Chinese base weights (Qwen, BGE-M3, InternLM).

| Model on Hugging Face | Publisher Brand | Actual Base Weights | Verdict for Mindy | Clean Non-Chinese Replacement |
|---|---|---|---|---|
| `mixedbread-ai/mxbai-rerank-large-v2` | Mixedbread (US/DE) | **Qwen2** (Alibaba, CN) | **Exclude** | `nvidia/llama-3.2-nv-rerankqa-1b-v2`, `jhu-clsp/ettin-encoder-400m` |
| `Snowflake/snowflake-arctic-embed-l-v2.0` | Snowflake (US) | **BAAI/bge-m3** (CN) | **Exclude** | `google/embeddinggemma-300m`, `nomic-ai/nomic-embed-text-v1.5`, `nvidia/llama-3.2-nv-embedqa-1b-v2` |
| `allenai/olmOCR-2-7B` | AllenAI (US) | **Qwen-VL** (Alibaba, CN) | **Exclude** | `ibm-granite/granite-docling-v2-500m` / `v2-2b`, `ds4sd/SmolDocling-256M-preview` |
| `lightonai/LightOnOCR-3` | LightOn (FR) | **Qwen3.5** (Alibaba, CN) | **Exclude** | `ibm-granite/granite-docling-v2-2b`, `mistralai/Pixtral-12B-2409` |
| `bespokelabs/Bespoke-MiniCheck-7B` | Bespoke Labs (US) | **InternLM 2.5** (Shanghai AI Lab, CN) | **Exclude** | `vectara/hallucination_evaluation_model`, `ibm-granite/granite-guardian-4.1-8b`, `lytang/MiniCheck-Flan-T5-Large` |
| `numind/NuExtract-1.5` / `2.0` | NuMind (FR) | **Qwen2.5** (Alibaba, CN) | **Exclude** (v1 used Phi-3) | `urchade/gliner_large-v2.1` (DeBERTa-v3), ModernBERT extractors |
| `nvidia/canary-qwen-2.5b` | NVIDIA (US) | **Qwen** decoder (CN) | **Exclude** | `nvidia/parakeet-tdt-0.6b-v2` (FastConformer, US), `openai/whisper-large-v3-turbo` |

Every single model recommended in Section 3 below is **clean-room non-Chinese down to its base weights** (US, France, Germany, or Canada).

---

## 3. Data Core Deep-Dive: 7 Laser-Beam Specialist Domains

Each domain below maps directly to a measured weakness in Mindy's Data Core ([MINDY-DATA-CORE-SOURCES.md](../../MINDY-DATA-CORE-SOURCES.md), [mindy-data-source-control-plane.md](../../mindy-data-source-control-plane.md)) and an existing GovCon-Bench test (`T1`–`T7`).

---

### Domain 1: Pure Tabular & Time-Series Foundation Models (Zero Language)
**Target Mindy jobs:** T4 Incumbent Retention (`P(keep)`), T6 Recompete Timing Drift (`pop_end_date` slip), Agency Spend Forecasting, & GSA CALC+ Price-to-Win.

* **Why this is the purest "Block Dessa" play in Mindy:** Today you serialize contract fields (award value, duration, offers received, modification count, agency, set-aside, NAICS, competition type) into English prose and ask a language model to guess a probability. On T4 post-cutoff v3, **Claude Sonnet and Haiku had negative Brier skill (-0.30 / -0.36)**—meaning they were *less calibrated than guessing the base rate*—while on T6, **63% of follow-ons started >90 days after the 1-year-out end date** (median +154 days slip, driven by incumbent bridges/extensions).
* **Proprietary Data Core fuel you already own:**
  - **64,797,069** historical award/modification rows in BigQuery (`usaspending.awards`)—already verified 172/172 against USAspending for `pop_end_date` history.
  - **172,118** active recompetes (`recompete_opportunities`) and **~240K** GSA CALC+ awarded labor rates.
  - **214 hand-verified T4 labels** (`109` dev + `47` holdout + `58` post-cutoff v3).

| Hugging Face Model | Maker / Origin | Params / Arch | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`Prior-Labs/TabPFN-v2-clf`** & **`TabPFN-v2-reg`** | Prior Labs (Germany) | ~11M Transformer (In-Context Tabular) | Prior Labs License (open weights; check commercial terms) | **Zero-training / in-context tabular predictor** for T4 `P(keep)` and T6 expected days-of-slip. Excels specifically on 50–10,000 row tabular regimes with sharp, calibrated probabilities (Brier skill). |
| **`amazon/chronos-2`** / **`amazon/chronos-3`** | Amazon Science (US) | T5 / Universal Time-Series Transformer | Apache 2.0 | Multivariate + covariate-informed forecasting over **modification history timelines (T6)** and **agency monthly obligation curves** (predicting Q4 spend surges and bridge extensions). |
| **`google/timesfm-2.5-200m-transformers`** | Google Research (US) | 200M Patched Decoder Time-Series | Apache 2.0 | Zero-shot continuous quantile forecasting (P10 / P50 / P90 start windows for the Recompete Map instead of a single brittle end date). |

* **How it beats Fable:** Fable 5.1 cannot run calibrated statistical inference across 50 numeric/categorical contract features plus 10 years of agency modification trajectories. **TabPFN-v2** takes Mindy's structured features + BigQuery aggregates (incumbent win rate at that sub-agency, historical bridge rate for that DoDAAC, offers-received percentile, mod velocity) and outputs calibrated probabilities in **<100ms at near-$0 cost**.
* **Eval to run immediately:** Score `TabPFN-v2-clf` on T4 (`109` dev as in-context support → predict `47` holdout & `58` post-cutoff v3) on AUC + Brier skill vs. Gemini 4 Neon (0.78), Luna (0.79), and the 5-feature logistic regression (0.63).

---

### Domain 2: Pairwise Cross-Encoders for Follow-On Award Matching & Entity Resolution
**Target Mindy jobs:** T4 Follow-On Finder (`src/lib/recompete/find-followon.ts`, `followon-match.ts`), Corporate Family / JV Linking, and Forecast-to-SAM Linking.

* **The measured Data Core bottleneck:**
  - The new heuristic matcher (`followon-match.ts`) scores **55% kept/lost right on held-out** (`49%` exact follow-on award) and leaves **31 of 83 unknown**.
  - The Sonnet 5.5 + web fallback (`followon-web-fallback.ts`) cost ~$1.25 per 16 cases, failed v1 on bridges/stopgaps (`N6274222C3590` POSC III Bridge, `36C24525C0001` $0 stopgap), and on post-cutoff v3 only resolved **2 of 16** because recent awards aren't web-indexed.
  - `GOVCON-BENCH-LEDGER.md` (line 425) explicitly designated this **Mindy's #1 Fine-Tuning Candidate**: you already have **212+ dev parents (~7,000 candidate pairs) + 838 post-cutoff parents** labelled and verifier-checked!

| Hugging Face Model | Maker / Origin | Params / Context | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`answerdotai/ModernBERT-large`** | Answer.AI + LightOn (US / France) | 395M · **8,192 tokens** | Apache 2.0 | **Primary Follow-On Cross-Encoder.** Takes `[Parent Contract Full Record] [SEP] [Candidate Award Record]` and classifies into 4 classes: `FOLLOW_ON`, `BRIDGE`, `STOPGAP_ZERO`, `UNRELATED`. |
| **`jhu-clsp/ettin-encoder-400m`** / **`ettin-encoder-1b`** | Johns Hopkins CLSP (US) | 400M / 1B · 8,192 tokens | Apache 2.0 | Higher-capacity ModernBERT encoder family if 395M hits a ceiling on subtle corporate-family / JV / vehicle-migration transitions (e.g., PAE → Amentum, G4S JV). |
| **`microsoft/deberta-v3-large`** | Microsoft (US) | 435M · 512 tokens | MIT | Fast baseline comparator; disentangled attention is famously strong on pairwise equivalence and hard negatives. |

* **Why this reaches Fable quality:** You train it directly on your **verifier-audited `(parent, candidate)` pairs**, explicitly weighting hard negatives (sole-source bridges, $0 stopgaps, same-vendor different-site Job Corps centers, changed NAICS/PSC, split vehicles). Unlike a web LLM, it operates **directly over BigQuery's full USAspending candidate pool** with zero web-indexing lag, scoring 50 candidates per expiring contract in ~40ms at **$0.00001/contract** across all 172,118 recompetes.
* **Eval to run:** Train on the `109` dev parents' candidate pools (plus synthetic hard-negative bridges mined from BigQuery); freeze and score strictly on the **47 held-out** + **58 post-cutoff v3** sets against `followon-match.ts` (55% held-out) and Sonnet+web.

---

### Domain 3: Self-Supervised Multi-Head Taxonomic Auditor for Record Errors (T3)
**Target Mindy jobs:** T3 Record Error Detection (`record-checks.ts`) — NAICS, PSC, Place-of-Performance, and Set-Aside Anomaly Auditing.

* **The measured Data Core bottleneck:**
  - `record-checks.ts` v3 has **~4% weighted recall (1 in 25 errors)** on the unseen FY2026 `fresh-v3` draw!
  - Look at the exact unflagged misses recorded in `GOVCON-BENCH-LEDGER.md` (lines 149–152):
    > *"Every miss is a wrong code with no telltale word: welding equipment under NAICS 334419, Microsoft 365 support under PSC R607, ambulance service under 622110/Q201, Cisco switch spares under 6350, a radio tester under 4220 (vehicle default), and a river hydro survey under C211."*
  - Hand-written regex rules cannot solve open-vocabulary semantic code mismatches without exploding false alarms.
* **The "Dessa" training insight (no manual labeling needed for pretraining!):**
  - Mindy holds **64.8 million USAspending awards** in BigQuery. Even if ~10% have errors, **~90% of `(description + awarding_office + funding_agency + vendor_top_naics) → (NAICS, PSC)` mappings are clean ground truth.**
  - Train a **Multi-Head ModernBERT Taxonomic Auditor** on 5–10 million FY2018–FY2025 BigQuery awards (keeping FY2026 strictly unseen!) to jointly predict:
    1. `P(NAICS | description, office)` (~1,050 classes)
    2. `P(PSC | description, office)` (~2,500 classes)
    3. `P(Service vs. Product | description)` (catches licenses coded under labor PSCs, truck specs coded as maintenance, etc.)
  - **Inference rule (honoring Mindy's "recorded vs. likely, never overwrite" standard):** Flag a record ONLY when `P(recorded_code) < τ_low` (e.g., `< 0.01`) AND `P(top_predicted_code) > τ_high` (e.g., `> 0.85`) AND `(recorded, predicted)` are not valid sibling/neighbor codes (like DLA beef under 311991).

| Hugging Face Model | Maker / Origin | Params | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`answerdotai/ModernBERT-base`** / **`ModernBERT-large`** | Answer.AI + LightOn (US/FR) | 149M / 395M | Apache 2.0 | Dual-head NAICS + PSC semantic consistency auditor trained on 5M–10M FY2018–FY2025 BigQuery awards. Runs on CPU/ONNX or single GPU at ~500+ awards/sec. |
| **`microsoft/deberta-v3-base`** | Microsoft (US) | 184M | MIT | Fast secondary comparator for short award descriptions (<150 tokens). |

* **Why this crushes Opus & Fable:** Opus+web only caught 14/28 on T3 at $3.67 (and Haiku had a 35% false-alarm rate on held-out!). An encoder trained on **10 million real federal awards** internalizes the exact statistical boundary of every single PSC and NAICS code in the US government—something no general chatbot memorized.
* **Eval to run:** Tune thresholds `(τ_low, τ_high)` on `heldout-labels.json` + `fresh-labels.json`; evaluate completely blind on `fresh-v3-labels.json` (and a fresh FY2026 draw) to verify jumping from **4% recall → 50–75%+ recall** while keeping false alarms near zero.

---

### Domain 4: Vision-Native Document Parsing for SAM.gov RFPs, Amendments & Forecast PDFs
**Target Mindy jobs:** `src/lib/sam/fetch-pursuit-docs.ts`, `src/lib/sam/extraction-quality.ts`, `src/lib/proposal/compliance-matrix.ts`, and `USACE District DA PDF` forecasts.

* **The measured Data Core bottleneck:**
  - `src/lib/sam/extraction-quality.ts` documents real production failures of `pdf-parse` (`pdf.js`):
    - **Font-subset mojibake** (`Updated Amendment 0003.pdf` on DLA `SPE60525R0222` — only 26% readable ASCII, hiding the solicitation's *most recent amendment*!).
    - **Section K checkbox pages / SF1449 forms** mapped to PUA symbol codepoints (`U+F020–U+F0FF`).
    - **274-page priced CLIN schedules** (`Attachment B - Schedule.pdf`, 573,558 chars) where table alignment breaks in plain-text extraction.
    - **Scanned image PDFs** & **124 USACE District DA PDF forecasts**.
  - When text extraction fails or scrambles CLIN tables, downstream LLMs either miss requirements or hallucinate plausible federal boilerplate.

| Hugging Face Model | Maker / Origin | Params / Arch | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`ibm-granite/granite-docling-v2-500m`** & **`granite-docling-v2-2b`** | IBM (US) | 500M / 2B VLM | Apache 2.0 | **Primary Vision-to-Structured-Markup PDF Parser.** Converts rendered PDF pages directly to `DocLang` / Markdown / JSON—preserving multi-page CLIN tables, bounding boxes, SF1449 checkboxes, and reading order, completely immune to font-subset mojibake. |
| **`ds4sd/SmolDocling-256M-preview`** | IBM + Hugging Face (US / FR) | 256M VLM | Apache 2.0 | Ultra-cheap, ultra-fast edge/worker parser for routine solicitation attachments and USACE forecast PDFs. |
| **`mistralai/Pixtral-12B-2409`** (or Mistral Small Vision) | Mistral AI (France) | 12B–24B VLM | Apache 2.0 | Escalation VLM only for dense scanned drawings, handwritten SF30 amendments, or complex multi-column matrices that 500M/2B flags as low-confidence. |

* **Surgical integration (zero wasted compute):** Keep fast `pdf-parse` as Pass 1. Wire `extraction-quality.ts` so that **any page returning `unreadable_encoding`**, **<100 chars on a large PDF (scanned)**, or **containing CLIN/Section L/M pricing tables** automatically routes to `granite-docling-v2-500m` (hosted via vLLM/Modal/Bedrock or local worker).

---

### Domain 5: Domain-Adapted GovCon Embeddings, Late-Interaction Search, & Zero-Shot NER
**Target Mindy jobs:** `hidden-match` (`sow_embedding`, 138,298 opps), `mindy_rag_chunks` (12,382 passages—currently FTS-only!), `match_vault_evidence`, and `proposal/compliance-matrix.ts` bulk extraction.

* **The measured Data Core bottlenecks:**
  1. `sow_embedding` uses off-the-shelf OpenAI `text-embedding-3-small`—unaware of GovCon acronyms, DoDAACs, FAR clauses, or NAICS buyer terms, and single-vector compression blurs exact identifiers (PIIDs, NSNs, certifications).
  2. `mindy_rag_chunks` (743 podcasts + 8-year teaching corpus) is **FTS-only** (no semantic + rerank layer).
  3. `call-llm.ts` runs bulk `extraction` through `groq8b`/`groq70b`/`openai` to pull entities, clauses, deadlines, and SHALL requirements—costly, slow, and prone to formatting drift.

| Hugging Face Model | Maker / Origin | Params / Context | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`google/embeddinggemma-300m`** | Google (US) | 300M · MRL | Gemma | **GovCon-fine-tuned dense embedder** to replace `text-embedding-3-small` on `sow_embedding` + `mindy_rag_chunks`. Contrastively fine-tune on Mindy's own **`naics_vocabulary` (25,252 buyer work-words)** + SOW-to-NAICS pairs + capability-statement-to-award pairs. |
| **`nomic-ai/nomic-embed-text-v1.5`** | Nomic AI (US) | 137M · **8,192 tokens** | Apache 2.0 | Long-context SOW/RFP chunk embedder (custom NomicBERT, Apache 2.0, Matryoshka truncation down to 256/512 dims for compact `pgvector` indexes). |
| **`nvidia/llama-3.2-nv-embedqa-1b-v2`** & **`llama-3.2-nv-rerankqa-1b-v2`** | NVIDIA (US) | 1B (Llama 3.2 base) | NVIDIA Open Model | **High-precision cross-encoder reranker** for `hidden-match` (top-50 → top-10) and Vault/RAG retrieval (top-30 → top-5). |
| **`jhu-clsp/ettin-encoder-150m`** / **`400m`** (or ModernBERT-ColBERT via `PyLate`) | JHU / Answer.AI / LightOn (US/FR) | 150M–400M | Apache 2.0 | **Late-interaction (ColBERT) token-level retrieval**—retains exact token matching for PIIDs, FAR `52.219-14`, CMMC Level 2, and obscure NSNs while still understanding semantics. |
| **`urchade/gliner_large-v2.1`** (or ModernBERT-GLiNER) | Urchade / Fastino (FR/US, DeBERTa-v3 base) | ~435M | Apache 2.0 | **Zero-shot & fine-tuned GovCon NER** running on CPU (~20ms/doc). Extracts `[PIID, DODAAC, UEI, CAGE, NAICS, PSC, SET_ASIDE, CONTRACTING_OFFICER, DEADLINE, FAR_CLAUSE, INCUMBENT, DOLLAR_CEILING]` to replace bulk LLM extraction and feed **Harness Stage 7 entity verification**! |

---

### Domain 6: Dedicated Groundedness & Hallucination Verifiers (Harness Stage 7)
**Target Mindy jobs:** Agent Harness Stage 7 (`claim-guard.ts`, `evidence-checks.ts`, `figure-grounding.ts`, `evaluator.ts`) and Eval Grader cost reduction.

* **The measured Harness bottleneck:**
  - Harness v2 **failed its G1v2 frozen gate by 1 single check** (Dec 12, 2026): Haiku mentioned *"Fort Worth District"*—a real USACE district that was **not in any tool result**.
  - On T7, **Mistral Large 4** matched Claude Opus 5.5 on decision-critical facts (**21.8% vs. 22.8%**) at **1/17th the cost ($0.03 vs. $0.52)** and was the #1 most thorough investigator (**4 of 21 answers researched enough vs. 0 for Opus**)—held back *only* because it invented **10 entities** (and Nemotron 3 Ultra invented **40**).
  - Using frontier LLMs as runtime verifiers or benchmark judges costs as much as answering (`~$37 + $24` in T7 grading).

| Hugging Face Model | Maker / Origin | Params / Base | License | Exact Role in Mindy |
|---|---|---|---|---|
| **`vectara/hallucination_evaluation_model`** (HHEM-2.1-Open) | Vectara (US) | 184M (`DeBERTa-v3-base`) | Apache 2.0 | **20ms sentence-level faithfulness check** in Harness Stage 7: compares every sentence in Mindy's draft answer against the raw Evidence Ledger before streaming to the user. |
| **`lytang/MiniCheck-Flan-T5-Large`** | UPenn / Bespoke (US) | 770M (`google/flan-t5-large`) | Apache 2.0 | Clean-room non-Chinese sentence fact-checker (specifically use the **Flan-T5** variant, *not* the InternLM-based 7B variant). |
| **`ibm-granite/granite-guardian-4.1-8b`** (or `3.3-8b`) | IBM (US) | 8B (IBM Granite) | Apache 2.0 | Dedicated enterprise verifier with native **`groundedness`**, **`context_relevance`**, and **`answer_relevance`** heads—ideal as a fast, cheap Stage 7 verifier and second eval judge. |
| **`PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct`** | Patronus AI (US) | 8B (`Meta-Llama-3-8B`) | Llama 3 Community | Purpose-built RAG hallucination judge trained specifically to catch entity swaps, unsupported numbers, and subtle extrapolations. |

* **The killer combo (Stage 7 Gate):** Pair **GLiNER** (extracts every company, office, installation, contract number, and person from the draft answer → deterministic lookup against raw tool JSON) + **Vectara HHEM / Granite Guardian** (checks every recommendation/claim sentence against the Evidence Ledger). That closes the exact "Fort Worth District" gap **and** lets you run deep, cheap investigators like **Mistral Large 4** or **Haiku 5.5** inside the Harness with **0 invented entities**.

---

### Domain 7: Open-Weight Reasoning & Legal-Domain Investigators (Beyond Luna, Terra, Haiku)
**Target Mindy jobs:** Harness Stage 4 Investigator, T1 GAO Protest Outcome, T5 GAO Incumbent Loss Issues, and Proposal Referee.

* **What T1–T7 already revealed about open-weight LLMs:**
  - **Mistral Large 4** (France) is the **only open-weight model already at Opus-tier on T7** (21.8% vs. 22.8% decision-critical facts, 5.3 tool calls/answer, $0.03/answer)—and it has **never been tested inside the Harness or on T1/T5**!
  - **`gpt-oss-120b`** (OpenAI, US, Apache 2.0) jumped +5–7 pts from low→high reasoning, and **only lost T7 because it averaged 0.8 tool calls** (zero malformed tool arguments!). The Harness forces continuation—directly fixing its exact weakness.
  - **`Gemma 4 26B`** (Google, US) had only **4 invented entities** across 21 answers (nearly tied with Haiku's 3) at `<$0.01/answer`.
  - **`Nemotron 3 Nano 30B`** (NVIDIA, US) hit **15.1% critical facts** at `<$0.01/answer` with **0 failed calls**.

* **Untested Non-Chinese Hugging Face Reasoning/Domain Candidates to Add:**

| Hugging Face Model | Maker / Origin | Size / Arch | License | Why Test It in Mindy |
|---|---|---|---|---|
| **Mistral Large 4** (already in T7) + **`Ministral 3` (8B / 14B)** | Mistral AI (France) | Frontier MoE / 8B–14B | Apache 2.0 / MRL | **Test #1:** Run Mistral Large 4 inside **Harness v2 + Stage 7 entity/HHEM gate**. At $0.03/answer with natural depth (5.3 calls), curbing its invented entities makes it the strongest non-Anthropic challenger to Opus+MCP. |
| **`openai/gpt-oss-120b`** & **`gpt-oss-20b`** | OpenAI (US) | 120B / 20B MoE (MXFP4) | Apache 2.0 | **Test #2:** Run `gpt-oss-120b` (high) inside **Harness v2** (fixes its 0.8 tool-call laziness). Use **`gpt-oss-20b`** as the #1 **LoRA / RLVR fine-tuning target** (fits on 1× 24GB GPU!). |
| **`ibm-granite/granite-4.0-*`** (Tiny / Small / Medium) | IBM (US) | Hybrid Mamba-2 + Transformer | Apache 2.0 | Engineered explicitly for enterprise RAG, structured tool calling, and low hallucination—ultra-fast long-context inference for multi-document RFP reading. |
| **`CohereLabs/c4ai-command-a-03-2025`** (111B) & **`command-r7b`** | Cohere (Canada) | 111B / 7B | CC-BY-NC (Enterprise license available) | Architected natively for **grounded inline citations** and multi-step enterprise tool use—directly aligned with Mindy's Evidence Ledger. |
| **`allenai/OLMo-2` / `OLMo-3` (7B / 13B / 32B)** | AllenAI (US) | Dense 7B–32B | Apache 2.0 (100% open data + weights) | **Best RLVR / GRPO research base** for training a 1-domain **GAO Bid Protest Expert** (T1/T5) using verifiable legal outcomes. |
| **`meta-llama/Llama-4-Scout-17B-16E-Instruct`** | Meta (US) | 17B active / 109B total · **10M context** | Llama 4 | Never tested in T7 (only Maverick was tested). Its massive context window uniquely fits entire multi-attachment SAM RFP packages (e.g., 274-page DLA schedules) without chunking loss. |
| **`Equall/Saul-7B-Instruct-v1`** & **`pile-of-law/legalbert-large-1.7M-2`** | Equall (UK/US, Mistral 7B base) / Stanford (US) | 7B / 340M | Apache 2.0 / MIT | Pretrained on federal regulations (CFR/FAR) and legal decisions—ideal warm start for fine-tuning on the full **GAO Bid Protest corpus (thousands of public decisions)** for T1 & T5. |

---

### Bonus "Exact Block Dessa" Track: Voice & Audio (743 Podcasts + Future Capture Coach)
Mindy owns **743 GovCon podcast interviews** (8 years of Eric's voice and consulting methodology). While not a Data Core priority today, if Mindy ever launches a real-time **Voice Capture Coach / Oral Presentation Sparring Partner** (matching Dorsey's Dessa thesis), the clean non-Chinese Hugging Face stack is:
- **`kyutai/moshiko-pytorch-bf16`** (Moshi — Kyutai Labs, Paris, France; CC-BY-4.0 / Apache 2.0 code): The open-weight full-duplex native speech-to-speech twin of Block's Dessa.
- **`nvidia/parakeet-tdt-0.6b-v2`** (NVIDIA, US; CC-BY-4.0) & **`openai/whisper-large-v3-turbo`** (OpenAI, US; MIT): Best-in-class non-Chinese ASR for ingesting industry-day recordings, agency webinars, and new podcast episodes into the Data Core.

---

## 4. The 4-Rung Playbook: How to Reach Fable Quality in 1 Domain

Following the discipline already codified in `GOVCON-BENCH-LEDGER.md` (*"fine-tune only when high-volume, hand-checked labels + held-out exist, and a gap worth closing is measured"*), climb this ladder **one rung at a time** and stop the moment a domain beats the frontier bar:

| Rung | Engineering / Training Method | Typical Compute & Cost | Best Mindy Applications |
|---|---|---|---|
| **Rung 1: Harness + Zero-Training Specialist** | Combine deterministic Harness v2 + plug-in non-generative HF models (`TabPFN-v2`, `Granite Docling`, `Vectara HHEM`, `GLiNER`) + open investigators (`Mistral Large 4`, `gpt-oss-120b`). | **$0–$30** (API / single GPU inference) | **T7 / Ask Mindy** (Mistral Large 4 + Harness + HHEM/GLiNER), **T4** (TabPFN-v2), **Broken SAM PDFs** (Granite Docling). |
| **Rung 2: Supervised Encoder / Cross-Encoder Fine-Tuning** | Fine-tune 150M–400M encoders (`ModernBERT-large`, `EmbeddingGemma-300m`) on Mindy's own Data Core tables (BigQuery awards, T4 labeled pairs, `naics_vocabulary`). | **1–6 GPU hours (~$5–$30)** on Modal / Lambda / RunPod (US) | **T3 Record Errors** (5M BQ awards → NAICS/PSC auditor), **T4 Follow-On Matching** (ModernBERT cross-encoder), **`hidden-match`** (GovCon-adapted embeddings). |
| **Rung 3: Trajectory Distillation (SFT/LoRA)** | Take winning **Opus/Gemini/Harness v2 verified trajectories** (where every claim passed code checks) and distill via LoRA into a 20B–30B Apache 2.0 model (`gpt-oss-20b`, `Nemotron 3 Nano 30B`, `Gemma 4 26B`). | **~$50–$250** (LoRA on 1–4× H100) | High-volume **Ask Mindy standard/research turns**, **Compliance Matrix extraction**, and **Proposal Referee**. |
| **Rung 4: RLVR / GRPO (Verifiable-Reward RL)** | Train a clean US base (`OLMo-3`, `gpt-oss-20b`, `Gemma 4`) with **verifiable rewards computed by Mindy's own deterministic code**: `+1` for grounded quotes, exact PIID/UEI, right GAO outcome/issue, `-2` for any invented entity or unknown-as-zero. | **~$300–$1,500** | **1-Domain GovCon Savant** (GAO Protest Judge on T1/T5, or GovCon Research Investigator) that genuinely rivals or beats Fable 5.1 on that single task. |

> [!TIP]
> **Why Rung 4 (RLVR) is the real "Fable Killer" for Mindy:** You already built the hardest prerequisite for RLVR—**deterministic programmatic verifiers** (`figure-grounding.ts`, `claim-guard.ts`, `evidence-checks.ts`, `verifyNamedAward`, GAO DIGEST keys, and BigQuery ground truth). Most startups fail at domain RL because they lack verifiable rewards. Mindy's Harness and GovCon-Bench *are* a ready-made RLVR reward engine.

---

## 5. Prioritized 30-Day Evaluation Roadmap (Aligned with Mindy Gates)

Respecting the current Harness Plan's scope guardrail (*no production routing changes, no production GPU ops until evals prove lift on frozen held-out sets*), here are the **6 highest-ROI offline experiments** to run in the Benchmark Session:

| Priority | Experiment | HF Model(s) to Test | Existing Mindy Eval & Bar to Beat | Expected Gain | Est. Cost |
|---|---|---|---|---|---|
| **P1** | **T4 Tabular Savant (Zero-Language)** | `Prior-Labs/TabPFN-v2-clf` + BigQuery features | **T4** (`47` holdout + `58` post-cutoff v3). Beat logistic baseline (0.63) and match/beat Gemini 4 Neon (0.78) & Luna (0.79) on AUC + **positive Brier skill**. | High (replaces uncalibrated LLMs for `P(keep)` at ~$0) | **<$5** |
| **P2** | **T4 Follow-On Cross-Encoder** | `answerdotai/ModernBERT-large` fine-tuned on `109` dev candidate pools | **T4 Finder Holdout (47)** + **Post-Cutoff (58)**. Beat `followon-match.ts` (55% held-out, 31/83 unknown) and Sonnet+web without web-lag. | Very High (fixes Mindy's biggest recompete data gap across 172K contracts) | **~$15** |
| **P3** | **T3 Self-Supervised NAICS/PSC Auditor** | `answerdotai/ModernBERT-large` dual-head trained on 5M FY2018–25 BQ awards | **T3 `fresh-v3` (64 scored)** + fresh FY2026 draw. Beat `record-checks.ts` v3 (**4% recall**) → target **50%+ recall** at `<5%` false alarm rate. | Massive (10×+ recall lift on silent code errors regex can never catch) | **~$25** |
| **P4** | **Harness Stage 7 Micro-Verifier + Open Investigators** | `vectara/hallucination_evaluation_model` + `urchade/gliner_large-v2.1` paired with **Mistral Large 4** & **`gpt-oss-120b` (high)** inside Harness v2 | **T7 / Harness v2 frozen held-out (H1–H8)**. Beat Opus 5.5 + MCP with **0 invented entities** (closing the "Fort Worth District" G1v2 blocker). | Very High (unlocks $0.01–$0.03 Frontier-grade non-Anthropic research) | **~$20** |
| **P5** | **Vision-Native SAM PDF Recovery** | `ibm-granite/granite-docling-v2-500m` / `v2-2b` | Run on the known failing DLA / SF1449 / USACE PDF corpus (`SPE60525R0222` Amendment 0003 + 274pp Schedule + 20 messy SAM RFPs). Measure readable ratio & CLIN table exactness vs. `pdf-parse`. | High (eliminates silent mojibake & table-loss hallucinations in Proposal Assist) | **<$10** |
| **P6** | **T1 / T5 GAO Legal Specialist** | `Equall/Saul-7B-Instruct-v1` & `ModernBERT-large` / `OLMo-3` (LoRA/RLVR on public GAO dataset excluding T1/T5 test splits) | **T1 (300 GAO cases)** & **T5 (100 incumbent losses)**. Beat Haiku (0.761 / 58%) and challenge Terra (0.896) / Opus (67% issue score). | High (proves the 1-domain "Fable-killer" training loop end-to-end) | **~$40** |
| **P7** *(Follow-On)* | **MRR ("Mindy Reverse") Small-Business Discovery & Audit** | `nvidia/llama-3.2-nv-rerankqa-1b-v2`, `google/embeddinggemma-300m`, `ibm-granite/granite-docling-v2-500m`, `urchade/gliner_large-v2.1`, `vectara/hallucination_evaluation_model` | **Real MRR samples** (e.g., `docs/market-research/samples/2026-10-07-vandenberg-saber/Mindy-MRR-Vandenberg-SABER-evidence.json`) vs. `src/lib/mrr/award-relevance.ts` & `section-11-suppliers.ts`. Measure additional genuinely capable small businesses surfaced without raising false positives. | Very High (zero-training government-sales moat for FAR Part 10 / Rule-of-Two MRRs) | **$0** (local) |

**Total estimated compute + eval cost for all 7 experiments:** **~$115** (comparable to the existing $130 Harness experiment budget, with every model 100% non-Chinese and tested on frozen held-out benchmarks).

### Follow-On Track (P7): Government-Facing MRR ("Mindy Reverse")

For selling Mindy directly to federal Contracting Officers, Small Business Specialists, and OSDBUs without building a custom model from scratch, the exact same clean-room Rung 1 plug-ins map directly into `src/lib/mrr/`:

- **Expand the Rule-of-Two pool honestly (`award-relevance.ts` + `section-11-suppliers.ts`):** Semantic reranking (`nvidia/llama-3.2-nv-rerankqa-1b-v2` + `google/embeddinggemma-300m`) scores small businesses by their *actual past award descriptions* against the KO's PWS—catching capable firms performing adjacent work under neighboring NAICS/PSC codes while filtering out registered-only false positives.
- **One-click PWS + Sources-Sought Capability Statement cross-check (`section-5-taxonomy.ts` + `corporate-family.ts`):** `ibm-granite/granite-docling-v2-500m` + `urchade/gliner_large-v2.1` parse uploaded PWS PDFs and vendor capability statements into structured eligibility gates, cross-checked against verified BigQuery award history and corporate-family links.
- **Protest-proof official contract-file exports (`grounding.ts` + `section-12-rule-of-two.ts`):** `vectara/hallucination_evaluation_model` verifies every narrative claim in the MRR memo against the retrieved evidence JSON before `.docx`/PDF export—clean-room US/EU and AWS GovCloud / FedRAMP ready.

---

## 6. Sources & Codebase References

- Benchmark ledger & T1–T7 results: `docs/benchmarks/GOVCON-BENCH-LEDGER.md`
- Agent Harness plan & held-out v2 results: Mindy Agent Harness comprehensive plan (Dec 11–12, 2026)
- Data Core corpus & source inventory: [MINDY-DATA-CORE-SOURCES.md](../../MINDY-DATA-CORE-SOURCES.md), [mindy-data-source-control-plane.md](../../mindy-data-source-control-plane.md)
- SAM PDF extraction failure diagnostics: [extraction-quality.ts](../../../src/lib/sam/extraction-quality.ts)
- LLM routing & sensitive-provider allowlist: [call-llm.ts](../../../src/lib/llm/call-llm.ts)
- Artificial Analysis snapshot vs. Mindy benchmarks: `docs/benchmarks/runs/2026-12-06/aa-snapshot.json`
