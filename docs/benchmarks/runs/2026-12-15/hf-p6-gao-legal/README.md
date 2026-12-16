# P6 Results: Open Legal & General Specialist Models on GAO Bid Protests — T1 & T5 (Rung 1 Zero-Shot, 2026-12-15)

**Verdict:** **NOT MET (`0/3` models passed frozen PM1 + PM2 + PM3) — P6 CLOSES at Rung 1.** Do not start the unapproved Rung 2 fine-tune (`$40`).
**Frozen plan commit:** `d15e1cbce0100d733c745678c867d4fdf5d2f586` (`docs/research/hf-specialist-models/p6-plan.md`, pushed before any scored run; zero changes to existing `run-eval.mts`, prompts `gao-protest-v1` / `gao-incumbent-v1`, labels, or graders).
**Hardware & Cost:** Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM), `Ollama 0.40.22` behind atomic per-request caching proxy (`scripts/research/hf-specialist-models/p6_cache_proxy.py`), `caffeinate -dims`, **`$0.00`**, `14,762.2 s` total model inference (`4h 13m 23s` wall time across `2,400` total cases: `3` models × `[300 T1 facts + 300 T1 name_only + 100 T5 facts + 100 T5 memory]`).

---

## 1. Summary Table vs Frozen Pass Marks & Ledger Baselines

Baselines quoted from `docs/benchmarks/GOVCON-BENCH-LEDGER.md`:
- **T1 facts AUC:** GPT-6.1 Terra (low) `0.896` (memory `0.631`, **line 43**); Claude Haiku 5.5 (medium) `0.761` (memory `0.529`, **line 44**, PM1 bar); Muse Glimmer 30B (high) `0.741` (memory `0.561`, **line 46**).
- **T5 issue score:** Always-`OWN_PROPOSAL` no-model baseline `43%` (**lines 31, 519, 634**); GLM 5.3 `59.5%` (memory `19%`, **line 628**, PM2 bar); `gpt-oss-120b` `47.5%` (memory `28.5%`, **line 631**); Claude Opus 5.5 `67%` (**lines 31, 510**).

| Model | License & Base (Clean-Room) | Quantization & SHA | T1 Facts AUC (`>=0.761`) | T1 Memory AUC (`<=0.60`) | T1 Ans | T5 Facts Issue (`>=59.5%`) | T5 Memory Issue | T5 Ans (`>=90`) | p50 s/case (`<=60s`) | Verdict |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`Equall/Saul-7B-Instruct-v1`** | `MIT` · Mistral-7B (FR) | `Q8_0` (`7.70 GB`) · src `2133ba79` / gguf `d2920136` | `0.476` (0.43–0.52) **FAIL** | `0.500` PASS | `297/300` | `42.5%` (exact `35.0%`) **FAIL** | `42.5%` | `95/100` | `2.51s` T1 / `2.73s` T5 **PASS** | **NOT MET (1/3)** |
| **`allenai/OLMo-2-1124-13B-Instruct`** | `Apache-2.0` · AllenAI OLMo-2 (US) | `Q8_0` (`14.58 GB`) · src `3a5c85ba` / gguf `02bfa6da` | **`0.646`** (0.58–0.71) **FAIL** | `0.513` PASS | `300/300` | `52.5%` (exact `48.0%`) **FAIL** | `44.5%` | `91/100` | `4.92s` T1 / `5.59s` T5 **PASS** | **NOT MET (1/3)** |
| **`openai/gpt-oss-20b`** | `Apache-2.0` · OpenAI MoE (US) | Native `MXFP4` (`12.11 GB`) · src `6cee5e81` / gguf `41e8a94d` | `0.593` (0.53–0.66) **FAIL** | `0.514` PASS | `276/300` | **`57.0%`** (exact `46.0%`) **FAIL** | `33.0%` | `99/100` | `9.40s` T1 / `3.19s` T5 **PASS** | **NOT MET (1/3)** |
| *Hosted reference: Claude Haiku 5.5 (med)* | *Commercial* | *Ledger line 44* | *0.761 (PM1 bar)* | *0.529* | — | *58.0% (line 907)* | *43.5%* | — | — | *Bar* |
| *Hosted reference: GLM 5.3* | *Open-weight (CN)* | *Ledger line 628* | — | — | — | *59.5% (PM2 bar)* | *19.0%* | *90/100* | — | *Bar* |
| *Hosted reference: gpt-oss-120b* | *Apache-2.0* | *Ledger line 631* | — | — | — | *47.5%* | *28.5%* | *98/100* | — | *Ref* |
| *No-model baseline: Always OWN_PROPOSAL* | *—* | *Ledger lines 31, 519, 634* | *0.500* | *0.500* | — | *43.0%* | *43.0%* | — | — | *Floor* |

---

## 2. Per-Model Pass-Mark Detail

### A. `Equall/Saul-7B-Instruct-v1` (`Q8_0`, MIT, Mistral-7B base) — **NOT MET (1/3)**
- **PM1 (T1):** **FAIL** — `facts` AUC **`0.4761`** (`95% CI 0.43–0.52`, Brier skill `-0.210`, accuracy `34.7%`, macro F1 `0.292`, `297/300` answered, `3` parse nulls) vs `>= 0.761` bar. Memory-only `name_only` AUC `0.5000` (`300/300`, `<= 0.60` PASS).
- **PM2 (T5):** **FAIL** — `facts` issue score **`42.5%`** (exact `35.0%`, outcome acc `35.0%`, sustained found `36.4%`, `95/100` answered) vs `>= 59.5%` bar. Memory-only `42.5%` (`100/100`).
- **PM3 (Speed & Cost):** **PASS** — T1 facts `p50 2.51 s` (`p90 4.28 s`), T5 facts `p50 2.73 s` (`p90 4.18 s`), pooled facts `p50 2.57 s`, total inference `1,633.5 s` (`27m 14s`), `$0`.

### B. `allenai/OLMo-2-1124-13B-Instruct` (`Q8_0`, Apache-2.0, AllenAI) — **NOT MET (1/3)**
- **PM1 (T1):** **FAIL** — `facts` AUC **`0.6456`** (`95% CI 0.58–0.71`, Brier skill `+0.010`, accuracy `42.7%`, macro F1 `0.344`, `300/300` answered) vs `>= 0.761` bar (`-0.115` short). Memory-only `name_only` AUC `0.5130` (`300/300`, `<= 0.60` PASS).
- **PM2 (T5):** **FAIL** — `facts` issue score **`52.5%`** (exact `48.0%`, outcome acc `17.0%`, sustained found `72.7%`, `91/100` answered, `9` parse nulls) vs `>= 59.5%` bar (`-7.0 pp` short). Memory-only `44.5%` (`100/100`).
- **PM3 (Speed & Cost):** **PASS** — T1 facts `p50 4.92 s` (`p90 8.90 s`), T5 facts `p50 5.59 s` (`p90 8.48 s`), pooled facts `p50 5.18 s`, total inference `2,833.5 s` (`47m 14s`), `$0`.

### C. `openai/gpt-oss-20b` (Native `MXFP4`, Apache-2.0, OpenAI) — **NOT MET (1/3)**
- **PM1 (T1):** **FAIL** — `facts` AUC **`0.5928`** (`95% CI 0.53–0.66`, Brier skill `-0.045`, accuracy `37.0%`, macro F1 `0.286`, `276/300` answered) vs `>= 0.761` bar (`-0.168` short). Memory-only `name_only` AUC `0.5145` (`284/300`, `<= 0.60` PASS).
- **PM2 (T5):** **FAIL** — `facts` issue score **`57.0%`** (exact `46.0%`, outcome acc `83.0%`, sustained found `9.1%`, `99/100` answered) vs `>= 59.5%` bar (`-2.5 pp` short). Memory-only `33.0%` (`95/100`).
- **PM3 (Speed & Cost):** **PASS** — T1 facts `p50 9.40 s` (`p90 29.96 s`), T5 facts `p50 3.19 s` (`p90 6.14 s`), pooled facts `p50 7.82 s`, total inference `10,295.2 s` (`2h 51m 35s`), `$0`.

---

## 3. "Explain the Number" — Root-Cause Analysis

1. **Legal-domain pretraining on a 7B base did not transfer (`Saul-7B` was last on both tests):** Despite being marketed as a legal specialist, `Equall/Saul-7B-Instruct-v1` scored below random chance on T1 (`0.476` AUC) and below the constant `OWN_PROPOSAL` floor on T5 (`42.5%` vs `43.0%`), with zero lift over its own memory-only arm (`42.5%` facts vs `42.5%` memory). General legal-corpus fine-tuning on Mistral-7B-v0.1 does not produce calibrated federal-procurement protest reasoning.
2. **Answered-only check rules out token-cap truncation as the cause of `gpt-oss-20b`'s T1 miss:** `gpt-oss-20b` returned `23/300` empty responses on T1 facts (where Harmony `<|channel|>analysis` exhausted the `4096`-token cap before emitting `<|channel|>final`). Recomputing AUC strictly on the `276` answered cases gives **`0.5914`** (vs `0.5928` overall) — confirming the `-0.168` gap below Haiku is genuine outcome-ranking weakness, not unanswered-penalty distortion.
3. **Interesting T5 strength vs T1 weakness:** `gpt-oss-20b` (`MXFP4`, local `$0`) reached **`57.0%`** on T5 (`99/100` answered, `83.0%` outcome accuracy) — outperforming hosted `gpt-oss-120b` (`47.5%`, ledger line 631) by `+9.5 pp` and trailing GLM 5.3 (`59.5%`) by only `2.5 pp`, while scoring `33.0%` on memory-only (`+24 pp` judgment lift). Categorizing the main protest issue from the protester's written arguments is materially easier for a 20B reasoning model than predicting whether GAO will sustain or deny (`0.593` T1 AUC).
4. **Why `OLMo-2-13B` led T1 (`0.646`) yet had `17.0%` T5 outcome accuracy:** OLMo-2 ranked sustained protests meaningfully above chance (`0.646`, only model with positive Brier skill `+0.010`), and beat `gpt-oss-120b` on T5 issue classification (`52.5%` vs `47.5%`), but systematically over-predicted `sustained` on the heavily denied (`85/100`) T5 incumbent set (`72.7%` sustained found, `17.0%` outcome accuracy).
5. **Judgment vs recall confirmed cleanly across all 3 models:** Every model scored at chance (`0.500–0.514`) on T1 `name_only` and at or below the `43%` floor (`33.0–44.5%`) on T5 memory-only.
6. **Conclusion:** None of the 3 clean-room local 7B–20B models reached Haiku (`0.761`) on T1 or GLM 5.3 (`59.5%`) on T5 at Rung 1. **P6 closes** without spending `$40` on Rung 2 fine-tuning.

---

## 4. Smoke Run Disclosure
Before freezing `p6-plan.md`, non-cached 3-case format smoke tests (`--limit 3`) were run per model (deleted and uncounted). `Saul-7B` (`3/3`, `p50 2.9s`) and `OLMo-2-13B` (`3/3`, `p50 8.5s`) parsed cleanly immediately; `ggml-org/gpt-oss-20b-GGUF:MXFP4` returned `0/3` empty responses due to an upstream truncated `tart|>` template typo in the GGUF metadata, fixed before freezing via `scripts/research/hf-specialist-models/Modelfile.p6-gpt-oss-20b-mxfp4` referencing the identical GGUF weight layer with the standard Harmony `Reasoning: medium` template (`3/3`, `p50 11.9s`).

## Files in This Run Folder
- `README.md` — this report
- `summary.json` — machine-readable pass-mark verdicts, provenance, and per-arm metrics
- `t1/facts/*.json`, `t1/name_only/*.json` — full `300`-case T1 output rows for all 3 models (`6` files)
- `t5/facts/*.json`, `t5/memory/*.json` — full `100`-case T5 output rows for all 3 models (`6` files)
