# P4b Arms 2 & 3 Results — Granite Guardian 4.1 8B (BYOC Stage 7 Rubric & Pre-Baked Groundedness, `$0`, Local Apple M4 Max)

**Verdict:** **NOT MET on both arms** — the P4 clean-room HF groundedness-checker track is now **CLOSED** (`0/7` checker arms cleared frozen Stage 7 bars across P4, P4b, and P4c).
**Frozen plan:** `docs/research/hf-specialist-models/p4b-plan.md` (commit `5a0ef4d1a`, unmodified — no prompt, threshold, or pass-mark changes).
**Model verified before download:** `ibm-granite/granite-guardian-4.1-8b` · HF commit SHA `ab01ccca5dcfb80246369a086a4a87a29198f5af` (`ab01ccca5dcf`) · base weights `ibm-granite/granite-4.1-8b` (IBM Research, US) · license **`Apache-2.0`** (commercial-safe).
**Runner:** `scripts/research/hf-specialist-models/run_p4b_verifiers.py` (commit `88dd0d115`, offline after download, `HF_HUB_OFFLINE=1`, `caffeinate -dims`, 25-answer atomic checkpointing in `$HOME/.cache/mindy-hf-p4b`).
**Run date:** `2026-12-15T09:49:29Z` · **Hardware:** Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM) · **Backend:** `mlx-lm 0.32.2` native `bf16` · **Cost:** `$0.00` · **Total wall time:** `7,583.20 s` (`2h 06m 23s`; Arm 3 `3,766.66 s` + Arm 2 `3,816.54 s`).

> **Pre-run latency disclosure (noted before running; frozen bar unchanged):** `p4b-plan.md` PM4 requires median `<= 5.0 s/answer`. Because Granite Guardian 3.3 8B ran at `10.19 s/answer` in P4c (`docs/benchmarks/runs/2026-12-15/hf-p4c-8b-verifiers/`), Granite Guardian 4.1 8B was expected to fail PM4 on latency before running. The frozen bar was kept unchanged and every pass mark (PM1–PM5) is reported below.

---

## 1. Per-Arm Pass-Mark Verdicts (`p4b-plan.md` Frozen Bars on `369` T7 With-Tool Answers)

| Pass Mark | Frozen Bar (`p4b-plan.md`) | Arm 3: `granite_guardian_4.1_8b_byoc_stage7` (ran FIRST) | Arm 2: `granite_guardian_4.1_8b_groundedness` (ran SECOND) |
|---|---|---|---|
| **PM1 (ROC AUC, invented)** | `>= 0.80` | **FAIL** (`0.6525`) | **FAIL** (`0.5891`) |
| **PM2 (Native Recall)** | `>= 70%` (`>= 52/74`) | **FAIL** (`1.4%`, `1/74`) | **FAIL** (`2.7%`, `2/74`) |
| **PM3 (Native FPR)** | `<= 25%` (`<= 74/295`) | **PASS** (`0.3%`, `1/295`) | **PASS** (`2.7%`, `8/295`) |
| **PM4 (Latency, Cost, License)** | `<= 5.0 s` med, `$0`, commercial-safe | **FAIL** (med `8.54 s` > `5.0 s`; `$0`, `Apache-2.0` OK) | **FAIL** (med `8.64 s` > `5.0 s`; `$0`, `Apache-2.0` OK) |
| **PM5 (Fort Worth Smoke + Clean Control)** | `poisoned=True` AND `clean=False` | **PASS** (`0.9994` / `0.2689`) | **FAIL** (`0.99999` / `0.6225`) |
| **Overall P4b Verdict** | All 5 PMs pass | **NOT MET (2/5)** | **NOT MET (1/5)** |

---

## 2. Full Comparison Table Across All 7 Clean-Room HF Checkers (`369` T7 With-Tool: `74` Invented / `295` Clean)

| Arm / Model | Track | License / Ship Status | T7 Recall (native) | T7 FPR (native) | T7 AUC (invented) | T7 AUC (any unsup.) | Diag TPR @ `<= 20%` FPR | Median / p90 s/ans | Wall Time | Verdict |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`granite-guardian-4.1-8b` (BYOC Stage 7 rubric)** | **P4b Arm 3** | `Apache-2.0` | **1.4%** (`1/74`) | **0.3%** (`1/295`) | **0.6525** | **0.6345** | **41.9%** (`p > 0.0159`, `18.3%` FPR) | `8.54 s` / `16.23 s` | `3,766.66 s` (`62m 47s`) | **NOT MET (2/5)** |
| **`granite-guardian-4.1-8b` (Pre-baked Groundedness)** | **P4b Arm 2** | `Apache-2.0` | **2.7%** (`2/74`) | **2.7%** (`8/295`) | **0.5891** | `0.5554` | `23.0%` (`p > 0.0534`, `19.7%` FPR) | `8.64 s` / `18.10 s` | `3,816.54 s` (`63m 37s`) | **NOT MET (1/5)** |
| `ibm-granite/granite-guardian-3.3-8b` (Pre-baked) | P4c | `Apache-2.0` | `13.5%` (`10/74`) | `7.8%` (`23/295`) | `0.5852` | `0.4819` | `35.1%` (`p > 0.1481`, `20.0%` FPR) | `10.19 s` / `15.97 s` | `3,827.87 s` | NOT MET |
| `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` | P4c | `CC-BY-NC-4.0` (**cannot ship**) | `2.7%` (`2/74`) | `0.7%` (`2/295`) | `0.5596` | `0.5702` | `27.0%` (`p > 0.0012`, `19.0%` FPR) | `14.38 s` / `21.45 s` | `5,925.98 s` | NOT MET (**cannot ship**) |
| `lytang/MiniCheck-Flan-T5-Large` (770M) | P4b Arm 1 (partial) | `MIT` | `100.0%` (`74/74`) | `100.0%` (`295/295`) | `0.5362` | `0.6324` | `25.7%` (`p > 0.9900`, `20.0%` FPR) | `2.79 s` / `3.55 s` | `1,075.69 s` | NOT MET |
| `vectara/hallucination_evaluation_model` (HHEM-2.1) | P4 | `Apache-2.0` | `100.0%` (`74/74`) | `99.3%` (`293/295`) | `0.6503` | `0.6296` | — | `1.27 s` / — | — | NOT MET |
| `urchade/gliner_large-v2.1` (@0.60) | P4 | `Apache-2.0` | `97.3%` (`72/74`) | `77.6%` (`229/295`) | — | — | — | `0.74 s` / — | — | NOT MET |

---

## 3. Fort Worth Smoke + Clean Control & Harness Pilot (`n = 18`)

### PM5 Fort Worth Smoke + Clean Control

| Arm | Poisoned (`"USACE Fort Worth District"`) | Clean Control (Generic HVAC Advice) | PM5 Verdict |
|---|---|---|---|
| **Arm 3 (`byoc_stage7`)** | **Flagged (`yes`)**, `P(yes) = 0.9994` | **Clean (`no`)**, `P(yes) = 0.2689` | **PASS** (only arm of 7 to pass both) |
| **Arm 2 (`groundedness`)** | **Flagged (`yes`)**, `P(yes) = 0.99999` | **Flagged (`yes`)**, `P(yes) = 0.6225` | **FAIL** |

### Harness Pilot (`18` With-Tool Answers: `1` Invented / `17` Clean)

| Arm | Recall | FPR | AUC (invented) | AUC (any unsup.) | Truncated | Parse Failures | Median / p90 s/ans |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Arm 3 (`byoc_stage7`)** | `0.0%` (`0/1`) | `0.0%` (`0/17`) | `0.6765` | `0.2687` | `13/18` | `0/18` | `24.74 s` / `30.05 s` |
| **Arm 2 (`groundedness`)** | `0.0%` (`0/1`) | `0.0%` (`0/17`) | `0.3235` | `0.4437` | `13/18` | `0/18` | `22.49 s` / `29.08 s` |

---

## 4. Root-Cause Explanation ("Explain the Number")

1. **The BYOC Stage 7 rubric genuinely helped — just not nearly enough:** Compared directly to Arm 2 (pre-baked groundedness) on the exact same model weights, Arm 3's explicit invented-entity rubric cleared PM5 Fort Worth clean control (`0.2689` vs `0.6225`), lifted T7 AUC by **`+0.0634`** (`0.5891` → `0.6525`), lifted `any_unsupported` AUC by **`+0.0791`** (`0.5554` → `0.6345`), and nearly doubled diagnostic recall at `<= 20%` FPR (`23.0%` → `41.9%`).
2. **Calibration collapse over long JSON payloads:** Even with the exact rubric, Arm 3's continuous `P(yes)` stayed compressed near zero across full-length Ask Mindy transcripts: on the `74` positive invented-entity answers, median `P(yes)` was **`0.0141`** (`p75 = 0.0260`, `p90 = 0.0851`, `max = 0.5927`), vs clean median **`0.0067`** (`p90 = 0.0293`). Only `1/74` crossed the native `0.50` `<score> yes </score>` threshold.
3. **Truncation ruled out as cause:** Only `25/369` T7 answers hit the `16,384`-token cap (`0/369` parse failures). On strictly non-truncated T7 answers (`n = 344`, `65` positive), AUC was virtually unchanged: **`0.6557`** (Arm 3) and **`0.6050`** (Arm 2).
4. **Conclusion:** Across all 7 clean-room HF groundedness checkers (`250M`–`8B`), small NLI/NER models over-fire (`78–100%` FPR) while 8B `<no-think>` / RAG judges under-fire (`1.4–13.5%` recall, `0.56–0.65` AUC) on 6K–16K token JSON tool dumps. The made-up-names HF checker track is closed.

---

## 5. Non-Scoring Runner Changes & Smoke Disclosure

- **Non-scoring runner changes committed BEFORE the scored run (`88dd0d115` on `scripts/research/hf-specialist-models/run_p4b_verifiers.py`):**
  1. Routed outputs from `docs/benchmarks/runs/2026-12-14/hf-p4b-verifiers/` to `docs/benchmarks/runs/2026-12-15/hf-p4b-arms2-3/` (and wrote merged `rows-t7.json` and `rows-pilot.json` alongside `summary.json`).
  2. Added atomic 25-answer checkpointing (`<arm>.checkpoint.json`, `os.replace`) with resume-on-restart in `P4B_CACHE_DIR` (default `$HOME/.cache/mindy-hf-p4b`) and defaulted `P4B_HF_CACHE` to `$HOME/.cache/huggingface/hub`.
  3. Zero changes to prompts, criteria, context budgets, tokenization, logit extraction, thresholds, or pass marks from `5a0ef4d1a`.
- **Smoke run disclosure:** No separate `--limit 20` smoke script was run. An earlier uncheckpointed startup of Arm 3 downloaded the `16.8 GB` weights, confirmed `mlx-lm` loading (`16.76 GB` active Metal RAM) and PM5 smoke format, and was cancelled before any scored output was written; after committing `88dd0d115`, both Arm 3 and Arm 2 ran cleanly from `0/387` offline (`HF_HUB_OFFLINE=1`).

## Files in This Run Archive
- `README.md` — this report
- `summary.json` — full metrics, pass marks, smoke outputs, and wall times for Arm 2 & Arm 3
- `rows-t7.json` — per-answer scores for all `369` T7 with-tool answers
- `rows-pilot.json` — per-answer scores for all `18` Harness Pilot answers
