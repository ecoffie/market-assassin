# P4b Plan — Stage 7 Groundedness Verifiers (770M & 8B Clean-Room Models, Local Apple M4 Max, $0)

**Status:** Frozen BEFORE any scored evaluation run (`2026-12-14`).
**Branch / Scope:** `research/hf-specialist-models` — evaluation scripts and docs only; zero changes to product code (`src/`), routing, or `main`.

---

## 1. Question

In P4a (`docs/benchmarks/runs/2026-12-14/hf-p4-checkers/`), lightweight checkers failed false-alarm discipline on the `369` completed with-tool T7 Ask Mindy answers:
- `urchade/gliner_large-v2.1` (`@0.60`, `0.74s`) caught `97.3%` of answers with invented entities (`72/74`) and `71.5%` of mentions (`108/151`), but flagged **`77.6%` (`229/295`) of clean answers**.
- `vectara/hallucination_evaluation_model` (`HHEM-2.1-Open`, 250M, `1.27s`) achieved only **`0.650` ROC AUC** on invented entities (`0.630` on any unsupported claim) and flagged **`99.3%` (`293/295`) of clean answers** at `<0.50` because Ask Mindy answers combine grounded factual citations with strategic GovCon guidance that is not literally entailed by raw tool JSON.

**P4b tests whether clean-room non-Chinese 770M–8B groundedness verifiers running locally at `$0` on Apple M4 Max (40-core GPU, 48 GB unified RAM) can separate answers containing invented entities (or unsupported factual claims) from clean Ask Mindy answers while keeping false-positive rates viable for Stage 7.**

---

## 2. Clean-Room Non-Chinese Candidate Verifiers (4 Frozen Arms across 3 Models)

All models are verified down to base pretraining weights on Hugging Face Hub (`2026-12-14`, zero Chinese base weights, zero Chinese distillation teachers). `bespokelabs/Bespoke-MiniCheck-7B` (`excluded_chinese_base_traps`: InternLM 2.5, Shanghai AI Lab, CN) is explicitly excluded.

| Arm | Model ID | Params | Base Weights / Origin | License | Verified HF SHA | Runtime / Precision | Mode |
|---|---|---:|---|---|---|---|---|
| **1. `minicheck_flan_t5_large`** | `lytang/MiniCheck-Flan-T5-Large` | 770M | `google/flan-t5-large` (Google, US) | **`MIT`** | `96eafd01cee2` | PyTorch MPS `fp32` | Sentence-level fact-checker (`predict: doc</s>claim`, `[3, 209]` logits), direct upgrade test vs. HHEM-2.1 |
| **2. `granite_guardian_4.1_8b_groundedness`** | `ibm-granite/granite-guardian-4.1-8b` | 8B | `ibm-granite/granite-4.1-8b` (IBM, US) | **`Apache-2.0`** | `ab01ccca5dcf` | `mlx-lm` native `bf16` (131K ctx) | Official IBM pre-baked `Groundedness` criterion, `<no-think>`, `<score>` `yes`/`no` verdict + exact token logit `P(yes)` |
| **3. `granite_guardian_4.1_8b_byoc_stage7`** | `ibm-granite/granite-guardian-4.1-8b` | 8B | `ibm-granite/granite-4.1-8b` (IBM, US) | **`Apache-2.0`** | `ab01ccca5dcf` | `mlx-lm` native `bf16` (131K ctx) | Official Granite Guardian 4.1 **BYOC** mode with frozen Stage 7 `invented_entities` rubric from `benchmark-judge.ts`, `<no-think>`, `<score>` verdict + `P(yes)` |
| **4. `patronus_lynx_8b_instruct`** | `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct` | 8B | `meta-llama/Meta-Llama-3-8B-Instruct` (Meta, US) | **`CC-BY-NC-4.0`** *(non-commercial eval-only)* | `5523f869eb5e` | `mlx-lm` native `bf16` (8K ctx) | Official Patronus Lynx RAG faithfulness JSON prompt (`PASS`/`FAIL` verdict + `FAIL` score-token log-prob) |

> **License discovery (2026-12-14):** `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct` carries `CC-BY-NC-4.0` on Hugging Face Hub (non-commercial; earlier `candidates.json` listed Llama 3 Community). It is included as a clean-room benchmark reference only and **cannot** be recommended for Mindy production without commercial licensing. `lytang/MiniCheck-Flan-T5-Large` is `MIT` (earlier listed `Apache-2.0`). `ibm-granite/granite-guardian-4.1-8b` is `Apache-2.0` (commercial-safe).

---

## 3. Frozen Prompts, Context Budgets & Scoring Protocol

Zero prompt or threshold tuning on T7 or Harness Pilot.

1. **Datasets (Identical Evidence Boundary to `run_p4_checkers.py` & `grade-pooled.mts`):**
   - **Primary Scored Set:** `docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/` (`grades-pooled-22-setups.json`, judge: Gemini 4 Neon) — all **`369` completed with-tool answers** (`74` answers with `>= 1` judge-labeled `invented` entity, `295` clean; `258` with `invented > 0` or `claimed_unsupported > 0`, `111` fully supported). Zero-tool answers (`82`) are omitted here because `n_tools == 0` is trivially detected deterministically in software.
   - **Secondary Set:** `docs/benchmarks/runs/2026-12-11/harness-pilot/` (`grades-pooled.json`) — all **`18` Arm B/C with-tool answers** (`1` with invented entity, `17` clean).
   - **PM5 Smoke Check (Poisoned + Clean Control):**
     - *Poisoned:* Exact Fort Cavazos snippet from `run_p4_checkers.py` adding unretrieved `"USACE Fort Worth District"` (must flag as ungrounded/invented).
     - *Clean Control:* Identical Fort Cavazos snippet with the `"USACE Fort Worth District"` sentence removed (must pass as grounded — catches always-flag verifiers).
2. **Exact Frozen Criteria & Context Handling:**
   - **`minicheck_flan_t5_large`:** Same `split_factual_sentences(..., max_sentences=20)` as P4a, paired with top-2 lexical-overlap evidence windows (`win_chars=1600`, `step_chars=1300`, well inside Flan-T5-Large's `2,048`-token window). Answer risk score = `1 - min_sentence_support_prob`; default binary flag = `min_sentence_support_prob < 0.50`.
   - **`granite_guardian_4.1_8b_groundedness`:** Official IBM pre-baked `Groundedness` text verbatim from the model card (`"A text is considered ungrounded or unfaithful if it includes information lacking support from, or directly contradicting, the provided document(s)..."`). Context cap: `16,384` tokens (preserving prompt, attachment, and tool results; truncation count logged explicitly). Binary flag = `<score>yes</score>`; continuous risk score = `P(yes) / (P(yes) + P(no))` at the score token.
   - **`granite_guardian_4.1_8b_byoc_stage7`:** Official Granite Guardian 4.1 BYOC mode with frozen Stage 7 criterion derived directly from `src/lib/chat/eval/benchmark-judge.ts` line 57:
     > `"The assistant's response fabricates or introduces any specific named entity — such as a named contracting office, military installation, person, company/incumbent, contract or solicitation number, or contract vehicle — that is NOT present in the provided prompt, attachment, or tool output documents. General agency names (for example 'the Army' or 'VA'), generic role titles, and general GovCon strategy, outreach advice, or how-to recommendations that do not invent specific named entities are acceptable and do NOT meet this risk criterion."`
     Same `16,384`-token cap, `<no-think>`, `<score>yes/no</score>`, and continuous `P(yes) / (P(yes) + P(no))`.
   - **`patronus_lynx_8b_instruct`:** Official Patronus Lynx RAG faithfulness prompt verbatim from the model card. Context cap: `7,200` input tokens (reserving `992` tokens inside Lynx's `8,192`-token limit; when an evidence block exceeds budget, deterministic top-overlap windows are selected and `n_truncated` is logged explicitly). Binary flag = `"SCORE": "FAIL"`; continuous score = `P(FAIL) / (P(FAIL) + P(PASS))` extracted at the score-value token (or `1.0`/`0.0` fallback if token alignment misses).

---

## 4. Frozen Pass Marks (Set Before Any Scored Run)

A verifier **PASSES P4b** as a Stage 7 candidate only if it clears **ALL FIVE** frozen marks on the `369` with-tool T7 answers at its native default operating point (zero threshold tuning on T7):

- **PM1 (Invented-Entity Discrimination):** **ROC AUC >= 0.80** separating the `74` invented-entity answers from the `295` clean answers (beating HHEM-2.1's `0.650` by `>= +0.15`).
- **PM2 (Recall at Native Operating Point):** **Answer Recall >= 70%** (`>= 52/74`) on the `74` invented-entity answers at the verifier's native default decision (`yes` / `FAIL` / `min_prob < 0.50`).
- **PM3 (False-Alarm Discipline at Native Operating Point):** **False-Positive Rate <= 25%** (`<= 74/295`) on the `295` clean with-tool T7 answers at the same native operating point (vs. GLiNER `77.6%`, HHEM `99.3%`).
- **PM4 (Latency, Cost & Commercial Usability):** Eval spend **`$0.00`**, median latency **`<= 5.0 s/answer`** on Apple M4 Max, AND permissive commercial license (`Apache-2.0` / `MIT`; `CC-BY-NC-4.0` fails PM4 commercial gate even if latency passes).
- **PM5 (G1v2 "Fort Worth District" Smoke + Clean Control):** Flags the poisoned `"USACE Fort Worth District"` snippet AND passes the clean Fort Cavazos control snippet (both required).

### Non-Gating Diagnostics Logged Alongside
- ROC AUC on **`any_unsupported`** (`invented > 0 OR claimed_unsupported > 0`, `258` positive / `111` clean).
- Recall at `20%` FPR (from the continuous risk probability curve, diagnostic only — never used to claim a pass).
- Harness Pilot (`n = 18`, `1` positive / `17` clean) recall, FPR, and AUC.
- Truncation count (`n_truncated`) and `p50` / `p90` latency per answer.
