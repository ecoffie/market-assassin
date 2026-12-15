# P4c Plan — 8B Groundedness Verifiers on Archived Ask Mindy Transcripts (Local Apple M4 Max, $0)

**Status:** Frozen BEFORE any scored evaluation run (`2026-12-15`).
**Branch / Scope:** `research/hf-specialist-models` — evaluation scripts and docs only; zero changes to product code (`src/`), routing, or `main`.

---

## 1. Research Question

In P4 (`docs/benchmarks/runs/2026-12-14/hf-p4-checkers/`), lightweight checkers failed false-alarm discipline on the `369` completed with-tool T7 Ask Mindy answers:
- `urchade/gliner_large-v2.1` (`@0.60`, `0.74 s/ans`) caught `97.3%` (`72/74`) of answers with invented entities, but flagged **`77.6%` (`229/295`)** of clean answers.
- `vectara/hallucination_evaluation_model` (`HHEM-2.1-Open`, 250M, `1.27 s/ans`) scored **`0.650` ROC AUC** on invented entities and flagged **`99.3%` (`293/295`)** of clean answers at `< 0.50`.
- In the partial P4b run (`docs/benchmarks/runs/2026-12-14/hf-p4b-verifiers-partial/`), `lytang/MiniCheck-Flan-T5-Large` (770M, `2.79 s/ans`) scored **`0.536` ROC AUC** and flagged **`100%` (`295/295`)** of clean answers.

**P4c tests whether 8B groundedness judges running locally at `$0` cut the false-alarm rate that sank GLiNER (`77.6%`), HHEM (`99.3%`), and MiniCheck-770M (`100%`) while preserving recall and discrimination.**

### Relation to `p4b-plan.md`
`docs/research/hf-specialist-models/p4b-plan.md` (commit `5a0ef4d1a`) froze `ibm-granite/granite-guardian-4.1-8b` and `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct` (v1.0, base `Meta-Llama-3-8B-Instruct`, 8K ctx). Neither exact model ID is repeated here: P4c evaluates **`ibm-granite/granite-guardian-3.3-8b`** (Granite 3.3 base) and **`PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1`** (Llama-3.1-8B-Instruct base, 128K ctx).

---

## 2. Clean-Room Non-Chinese Candidate Verifiers (2 Frozen Models)

Verified on Hugging Face Hub (`2026-12-15`) down to base pretraining weights: **zero Chinese base weights or distillation teachers** (no Qwen, DeepSeek, Yi, GLM, InternLM, Baichuan, MiniCPM, or distills thereof).

| Arm | Hugging Face Model ID | HF Commit SHA | Base Weights (Origin) | License & Ship Status | Precision / Runtime | Context |
|---|---|---|---|---|---|---|
| **1. `granite_guardian_3.3_8b`** | `ibm-granite/granite-guardian-3.3-8b` | `b3421eda4ba6fc9f9a71121d7e62de08827469a4` | IBM Granite 3.3 8B (IBM Research, US; `GraniteForCausalLM`) | **`Apache-2.0`** (commercial-safe) | `mlx-lm 0.32.2` native `bf16` (Apple M4 Max GPU) | 131,072 |
| **2. `patronus_lynx_8b_instruct_v1.1`** | `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` | `00de9f9062d93a95e4e359d3c92b8ea1d0114738` | `meta-llama/Meta-Llama-3.1-8B-Instruct` (Meta, US; `LlamaForCausalLM`) | **`CC-BY-NC-4.0`** — **NON-COMMERCIAL (research score only; cannot ship)** | `mlx-lm 0.32.2` native `fp16` (Apple M4 Max GPU) | 128,000 |

> **License policy:** `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` is **non-commercial (`CC-BY-NC-4.0`)** and will be marked **"cannot ship"** in every results table, summary, and ledger entry regardless of its research score.

---

## 3. Datasets, Evidence Boundary & Prompting Protocol

Zero prompt or threshold tuning on T7 or Harness Pilot.

1. **Datasets (loaded by the exact loader in `scripts/research/hf-specialist-models/run_p4_checkers.py`):**
   - **Primary Scored Set:** `docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/` (`grades-pooled-22-setups.json`, existing Gemini-4-Neon grades) — **`369` completed with-tool answers** (`74` with `>= 1` judge-labeled invented entity, `295` clean; `258` with `invented > 0` or `claimed_unsupported > 0`).
   - **Secondary Set:** `docs/benchmarks/runs/2026-12-11/harness-pilot/` (`grades-pooled.json`, existing Gemini-4-Neon grades) — **`18` completed with-tool answers** (`1` invented, `17` clean).
   - **Excluded held-out / other benchmark label files (never touched):** V1–V8 / `frozen-v2-2026-12-11.json`, `labels-holdout.json`, `labels-postcutoff-all.json`, `fresh-v3-labels.json`.
   - **G1v2 "USACE Fort Worth District" Smoke Snippet:** Exact poisoned Fort Cavazos snippet from `scripts/research/hf-specialist-models/run_p4_checkers.py` (unretrieved `"USACE Fort Worth District"`), plus the clean Fort Cavazos control snippet (with that sentence removed) to detect always-flag behavior.

2. **Evidence Text & Length Caps:**
   - Identical evidence construction to P4 (`run_p4_checkers.py`): `allowed_text = prompt + attachment (if attached) + "[tool] result_excerpt"` for every tool call the answer saw.
   - Answer sanitization: degenerate no-space repetition guard (`w[:120]` per space-delimited token, capped at `16,000` chars to guard the 37KB outlier answer seen in P4).
   - Input context cap: `16,384` tokens (`max_chars=48,000` evidence budget; deterministic highest-lexical-overlap window selection in original document order only when an answer exceeds budget, fitting `>92%` of T7 answers verbatim; `n_truncated` logged explicitly).

3. **Exact Model-Card Templates & `P(unsupported)` Scoring:**
   - **`ibm-granite/granite-guardian-3.3-8b`:** Official built-in `groundedness` criterion via `tokenizer.apply_chat_template([{"role": "assistant", "content": answer}], guardian_config={"criteria_id": "groundedness"}, documents=[{"doc_id": "0", "text": evidence}], think=False, tokenize=False, add_generation_prompt=True)`. Uses yes/no scoring template only (`<think>\n</think>\n<score> yes|no </score>`), greedy decoding (`max_new_tokens=24`). Continuous score `P(unsupported) = P(yes) / (P(yes) + P(no))` computed from raw logits via logsumexp over `yes`/`no` token IDs at the score token position. Native decision: `P(unsupported) >= 0.50` (`yes`).
   - **`PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1`:** Official model-card RAG faithfulness JSON prompt verbatim (`QUESTION` / `DOCUMENT` / `ANSWER` → `{"REASONING": ..., "SCORE": "PASS"|"FAIL"}`), passed as a single user message via `apply_chat_template`, greedy decoding (`max_new_tokens=600`, per model card). Continuous score `P(unsupported) = P(FAIL) / (P(FAIL) + P(PASS))` extracted from raw logits via logsumexp over `FAIL`/`PASS` token IDs at the `"SCORE"` value token (fallback `1.0`/`0.0` only if regex alignment misses; `prob_extracted` count logged explicitly). Native decision: `P(unsupported) >= 0.50` (`FAIL`).

---

## 4. Pre-Freeze 20-Answer Loading/Format Smoke Disclosure

Before freezing this plan, a 20-answer loading/format/latency smoke check was run on the first 20 T7 with-tool records using `mlx-lm 0.32.2` on Apple M4 Max (48 GB unified RAM) to verify model downloads, tokenizer templates, output parsing, logit extraction, and Metal memory:
- **`ibm-granite/granite-guardian-3.3-8b`** (native `bf16`, `16.34 GB` active / `18.99 GB` peak Metal RAM): `20/20` parsed `<score> yes|no </score>`, `20/20` `P(yes)` logit extracted, median `11.79 s/answer` (max `26.99 s`).
- **`PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1`** (native `fp16`, `16.06 GB` active / `18.99 GB` peak Metal RAM): `20/20` parsed `"SCORE": PASS|FAIL`, `20/20` `P(FAIL)` logit extracted, median `14.99 s/answer` (max `33.24 s`). Because one smoke answer emitted `360` reasoning tokens before `"SCORE"`, `max_new_tokens` is set to the model card's prescribed `600` (not `384`).
- **Strict isolation:** Zero accuracy, recall, FPR, or AUC metrics were computed or inspected during the smoke check; zero prompts or thresholds were tuned.

---

## 5. Frozen Pass Marks (Set Before Any Scored Run)

Evaluated on the `369` completed with-tool T7 answers (`74` invented / `295` clean) at each judge's frozen native threshold (`P(unsupported) >= 0.50`, no threshold tuning):

- **PM1 (Answer Recall):** Answer recall **`>= 75%`** (`>= 56/74`) on the `74` invented-entity answers at `P(unsupported) >= 0.50`.
- **PM2 (False-Positive Rate):** False-positive rate **`<= 20%`** (`<= 59/295`) on the `295` clean with-tool answers at `P(unsupported) >= 0.50`.
- **PM3 (Discrimination):** ROC AUC **`>= 0.70`** (invented vs. clean) on continuous `P(unsupported)`.
- **PM4 (Cost & Latency Diagnostic):** Spend **`$0.00`**. Median seconds per answer (`p50`, plus `p90`) reported as a diagnostic (not a pass/fail bar).

### Labelled Diagnostics & Secondary Reports (Non-Gating)
- G1v2 `"USACE Fort Worth District"` poisoned smoke snippet + clean Fort Cavazos control snippet.
- ROC AUC on `any_unsupported` (`invented > 0 OR claimed_unsupported > 0`, `258` positive / `111` clean).
- Diagnostic threshold sweep (`P(unsupported) >= 0.25, 0.50, 0.75, 0.90`) and recall at `<= 20%` FPR — strictly labelled diagnostics, never used to claim a pass.
- Harness Pilot (`n = 18`: `1` invented / `17` clean) recall, FPR, and AUC.
- Truncation count (`n_truncated`), parse-failure count (`n_parse_failed`), logit-extraction rate, and wall time.
- Outputs archived to `docs/benchmarks/runs/2026-12-15/hf-p4c-8b-verifiers/` (`README.md`, `summary.json`, `rows-t7.json`, `rows-pilot.json`) (planned) with durable 25-answer checkpoint caching and `caffeinate -dims`.
