# P6 Plan: Open Legal & General Specialist Models on GAO Bid Protests — T1 & T5 (Rung 1 Zero-Shot, Frozen 2026-12-15)

## Objective
Test whether a small open legal or general model, run locally on the Mac Studio at `$0` (Rung 1 zero-shot, no training), can judge GAO bid protests as well as the hosted models already scored on T1 (300 GAO protest outcomes) and T5 (100 incumbent GAO loss reasons). If one meets P6 at `$0`, it is the base for a later Rung 2 fine-tune; if none does, P6 closes. (Rung 2 fine-tuning is NOT approved and is not started here.)

## Models, Provenance & Quantization (Verified Before Download)
Every candidate is verified clean-room non-Chinese (US/FR base weights; none on `excluded_chinese_base_traps`). Served locally via `Ollama 0.40.22` behind a local per-request atomic caching proxy (`scripts/research/hf-specialist-models/p6_cache_proxy.py`, `http://127.0.0.1:18080/v1`, `$0`, no paid API calls, no production reads).

| Model ID (local spec) | Source HF Repo & Pinned SHA | License | Base Weights (Origin) | Served Conversion & Pinned SHA | Quantization & Context |
|---|---|---|---|---|---|
| `equall/saul-7b-instruct-v1-q8` | `Equall/Saul-7B-Instruct-v1` @ `2133ba7923533934e78f73848045299dd74f08d2` | `MIT` | `mistralai/Mistral-7B-Instruct-v0.1` (Mistral AI, France — allowed) | `mradermacher/Saul-7B-Instruct-v1-GGUF` @ `d29201363c90e5c2caf4e01a6f315db1956f45c5` (`Saul-7B-Instruct-v1.Q8_0.gguf`, `7.70 GB`) | **8-bit (`Q8_0`)**, `num_ctx=8192`, `num_predict=1024`, `json_mode=true`, system merged into user (Mistral-v0.1 template) |
| `allenai/olmo-2-1124-13b-instruct-q8` | `allenai/OLMo-2-1124-13B-Instruct` @ `3a5c85baefbb1896a54d56fe2e76c0395627ddf4` | `Apache-2.0` | AllenAI OLMo-2 13B (US, 100% open data + weights) | `allenai/OLMo-2-1124-13B-Instruct-GGUF` @ `02bfa6da698648c2472c57727cd0098049fe3ec8` (`olmo-2-1124-13B-instruct-Q8_0.gguf`, `14.58 GB`, official AllenAI repo) | **8-bit (`Q8_0`)**, `num_ctx=4096` (model architectural `max_position_embeddings`), `num_predict=1024`, `json_mode=true` |
| `openai/gpt-oss-20b-mxfp4` | `openai/gpt-oss-20b` @ `6cee5e81ee83917806bbde320786a8fb61efebee` | `Apache-2.0` | OpenAI `gpt-oss-20b` (US, 20.9B MoE / 3.6B active) | `ggml-org/gpt-oss-20b-GGUF` @ `41e8a94d15d62070b36cf4553a0250717ecf46b8` (`gpt-oss-20b-MXFP4.gguf`, `12.11 GB`) + `Modelfile.p6-gpt-oss-20b-mxfp4` (fixes broken `tart|>` template typo in upstream GGUF metadata; sets standard Harmony `Reasoning: medium`) | **Native `MXFP4`** (matches original HF repo `quant_method: mxfp4`, no additional down-quantization), `num_ctx=16384`, `num_predict=4096`, `json_mode=false` |

## Tests (Unmodified Existing Code, Prompts, Labels & Graders)
Dataset: public `KMisener90/GAO-Bid-Protest-Dataset` (CC BY 4.0) pinned at commit `fc0791030c6bcc2d4c4368a777ab58df4f198f6d`.
1. **T1 — GAO protest outcome (`scripts/gao-protest-eval/run-eval.mts`):**
   - `300` decisions (`100` sustained / `100` denied / `100` dismissed; seed `gao-protest-v1`, prompt version `gao-protest-v1`, `max_chars=12000`).
   - Both variants: **`facts`** (judgment) and **`name_only`** (memory check).
   - Metric: AUC for ranking sustained higher (unanswered counts as wrong / chance `0.5` per grader).
2. **T5 — Incumbent GAO losses (`scripts/gao-incumbent-eval/run-eval.mts`):**
   - `100` hand-verified incumbent-protester cases in `scripts/gao-incumbent-eval/labels.json` (`85` denied / `11` sustained / `4` dismissed; prompt version `gao-incumbent-v1`).
   - Both arms: **`facts`** and **`--memory`** (memory-only check).
   - Metric: issue score (exact = `1.0`, partial = `0.5`, unanswered = `0.0`).

## Baselines (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`)
- **T1 facts AUC (lines 39–46):** GPT-6.1 Terra (low) `0.896` (line 43), Claude Haiku 5.5 (medium) `0.761` (line 44), Muse Glimmer 30B (high) `0.741` (line 46).
- **T5 issue score (lines 31, 510, 519, 628, 631, 634):** Always-`OWN_PROPOSAL` baseline `43%` (lines 31, 519, 634); GLM 5.3 `59.5%` (line 628, best open-weight); `gpt-oss-120b` `47.5%` (line 631); Claude Opus 5.5 `67%` (lines 31, 510).

## Frozen Pass Marks (Per Model; ALL 3 Required to MEET P6)
- **PM1 (T1 Judgment, Not Recall):** T1 `facts` AUC **`>= 0.761`** (Haiku 5.5 medium) **AND** T1 `name_only` (memory-only) AUC **`<= 0.60`**.
- **PM2 (T5 Issue Score & Coverage):** T5 `facts` issue score **`>= 59.5%`** (GLM 5.3, best open-weight) **AND** **`>= 90` of `100` answered**.
- **PM3 (Speed & Cost):** Median **`<= 60 s`** per case on the Mac Studio (Apple M4 Max), cost **`$0`**.
- **Scoring rules:** Unanswered counts as wrong, matching the ledger. Zero edits to `run-eval.mts`, prompts, labels, or graders.

## 3-Case Format Smoke Run Disclosure (Before Freezing; Not Counted)
Before freezing this plan, a non-cached (`--no-cache`) 3-case format smoke check (`--limit 3 --variant facts` on T1 and `--limit 3` on T5, `--concurrency 1`) was run per model to verify JSON parsing, template formatting, and local throughput:
- `equall/saul-7b-instruct-v1-q8`: `3/3` answered on T1 (`p50 2.9 s`), `3/3` answered on T5.
- `allenai/olmo-2-1124-13b-instruct-q8`: `3/3` answered on T1 (`p50 8.5 s`), `3/3` answered on T5.
- `openai/gpt-oss-20b-mxfp4`: Initial smoke returned `0/3` empty responses because upstream `ggml-org/gpt-oss-20b-GGUF:MXFP4` had a truncated `tart|>` template typo and forced `<|channel|>final` before `<|channel|>analysis`; fixed via thin `Modelfile.p6-gpt-oss-20b-mxfp4` referencing the exact same GGUF layer with the standard Harmony template (`Reasoning: medium`), after which smoke returned `3/3` answered on T1 (`p50 11.9 s`) and `3/3` answered on T5.
All smoke run files were deleted before starting the scored runs; smoke calls were not cached and are not counted.

## Checkpointing & Execution
- Local caching proxy (`scripts/research/hf-specialist-models/p6_cache_proxy.py`) persists every response atomically in `$HOME/.cache/mindy-hf-p6/proxy-cache/` so an interrupted run resumes seamlessly without re-computing finished cases.
- Runs execute under `caffeinate -dims` with `--concurrency 1` (single-stream M4 Max Metal GPU, clean uncontended per-case latency).
- Outputs archived in `docs/benchmarks/runs/2026-12-15/hf-p6-gao-legal/` (`README.md`, `summary.json`, and per-case JSON rows from T1 & T5).
