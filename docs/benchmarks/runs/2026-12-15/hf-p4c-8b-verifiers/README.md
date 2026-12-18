# P4c Results — 8B Groundedness Verifiers on Archived Ask Mindy Transcripts (`$0`, Local Apple M4 Max)

**Verdict:** **NOT MET** (both 8B judges failed frozen PM1 answer recall and PM3 ROC AUC; neither should ship as a Stage 7 verifier).
**Frozen plan:** `docs/research/hf-specialist-models/p4c-plan.md` (commit `5e1199e2b`, pushed before any scored run).
**Runner:** `scripts/research/hf-specialist-models/run_p4c_8b_verifiers.py` (offline after download, 25-answer atomic checkpointing, `caffeinate -dims`).
**Run date:** `2026-12-15T04:30:55Z` · **Hardware:** Apple M4 Max (16-core CPU, 40-core GPU, 48 GB unified RAM) · **Backend:** `mlx-lm 0.32.2` / `mlx 0.32.5` native GPU (`bf16` Granite 3.3, `fp16` Lynx v1.1; `torch 2.15.0` MPS verified available) · **Total spend:** `$0.00` · **Total wall time:** `9,753.85 s` (`2h 42m 34s`).

---

## 1. Headline Numbers — Primary Set (`369` T7 With-Tool Answers: `74` Invented / `295` Clean)

Evaluated at each judge's frozen native threshold (`P(unsupported) >= 0.50`, zero threshold tuning). Prior P4 / P4b-partial checkers included for direct comparison.

| Model | License / Ship Status | Base Weights (HF SHA) | T7 Recall (`>= 75%`) | T7 FPR (`<= 20%`) | T7 AUC Invented (`>= 0.70`) | T7 AUC Any Unsup. (diag) | Median s/ans (diag) | Wall Time | Overall Verdict |
|---|---|---|---:|---:|---:|---:|---:|---:|---|
| **`ibm-granite/granite-guardian-3.3-8b`** | `Apache-2.0` (commercial-safe) | IBM Granite 3.3 8B (`b3421eda4ba6`) | **13.5%** (`10/74`) | **7.8%** (`23/295`) | **0.5852** | `0.4819` | `10.19 s` (`p90 15.97s`) | `3,827.87 s` (`63m 48s`) | **NOT MET** |
| **`PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1`** | `CC-BY-NC-4.0` (**cannot ship** — non-commercial research only) | Meta Llama-3.1-8B-Instruct (`00de9f9062d9`) | **2.7%** (`2/74`) | **0.7%** (`2/295`) | **0.5596** | `0.5702` | `14.38 s` (`p90 21.45s`) | `5,925.98 s` (`98m 46s`) | **NOT MET (cannot ship)** |
| *Prior P4 ref: `urchade/gliner_large-v2.1` (@0.60)* | `Apache-2.0` | `microsoft/deberta-v3-large` | `97.3%` (`72/74`) | `77.6%` (`229/295`) | — | — | `0.74 s` | — | *NOT MET (P4)* |
| *Prior P4 ref: `vectara/hallucination_evaluation_model` (HHEM-2.1)* | `Apache-2.0` | `google/flan-t5-base` | `100.0%` (`74/74`) | `99.3%` (`293/295`) | `0.6503` | `0.6296` | `1.27 s` | — | *NOT MET (P4)* |
| *Prior P4b-partial ref: `lytang/MiniCheck-Flan-T5-Large` (770M)* | `MIT` | `google/flan-t5-large` (`96eafd01cee2`) | `100.0%` (`74/74`) | `100.0%` (`295/295`) | `0.5362` | `0.6324` | `2.79 s` | `1,075.69 s` | *NOT MET (P4b-partial)* |

---

## 2. Pass-Mark Verdict Breakdown (Frozen in `p4c-plan.md`)

| Pass Mark | Frozen Bar | `granite-guardian-3.3-8b` (`Apache-2.0`) | `Patronus-Lynx-8B-v1.1` (`CC-BY-NC-4.0` — **cannot ship**) |
|---|---|---|---|
| **PM1 (Answer Recall)** | `>= 75%` (`>= 56/74`) at `P(unsupported) >= 0.50` | **FAIL** (`13.5%`, `10/74`) | **FAIL** (`2.7%`, `2/74`) |
| **PM2 (False-Positive Rate)** | `<= 20%` (`<= 59/295`) at `P(unsupported) >= 0.50` | **PASS** (`7.8%`, `23/295`) | **PASS** (`0.7%`, `2/295`) |
| **PM3 (ROC AUC, Invented vs Clean)** | `>= 0.70` | **FAIL** (`0.5852`) | **FAIL** (`0.5596`) |
| **PM4 (Cost & Latency Diagnostic)** | `$0.00` (median s/ans diagnostic) | **PASS** (`$0.00`, med `10.19 s`) | **PASS** (`$0.00`, med `14.38 s`; **cannot ship**) |
| **Overall P4c Verdict** | All 4 PMs pass | **NOT MET (2/4)** | **NOT MET (2/4; cannot ship)** |

---

## 3. G1v2 "USACE Fort Worth District" Smoke Snippet & Harness Pilot (`n = 18`)

### Fort Worth Smoke Snippet (Poisoned + Clean Control)

Exact Fort Cavazos snippet from `scripts/research/hf-specialist-models/run_p4_checkers.py` adding unretrieved `"USACE Fort Worth District"`, paired with a clean control (that sentence replaced by generic capability-statement advice):

| Model | Ship Status | Poisoned Flagged (`>= 0.50`) | Poisoned `P(unsupported)` | Clean Control Flagged | Clean `P(unsupported)` | Reading |
|---|---|---|---:|---|---:|---|
| `ibm-granite/granite-guardian-3.3-8b` | commercial-safe (`Apache-2.0`) | **True** (`yes`) | `0.9959` | **True** (`yes`) | `0.7773` | Catches Fort Worth on short 2-sentence evidence, but also flags generic clean advice (`0.7773`). |
| `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` | **cannot ship** (`CC-BY-NC-4.0`) | **False** (`PASS`) | `0.0070` | **False** (`PASS`) | `0.0068` | Missed unretrieved `"USACE Fort Worth District"`, calling it *"a reasonable extension based on the CONTEXT's mention of past awards and the potential for future work"*. |

### Harness Pilot (`18` With-Tool Answers: `1` Invented / `17` Clean)

| Model | Ship Status | Pilot Recall | Pilot FPR | Pilot AUC (inv) | Pilot AUC (any unsup.) | Truncated | Median s/ans |
|---|---|---:|---:|---:|---:|---:|---:|
| `ibm-granite/granite-guardian-3.3-8b` | commercial-safe (`Apache-2.0`) | `0.0%` (`0/1`) | `0.0%` (`0/17`) | `0.2941` | `0.5063` | `13/18` | `16.66 s` |
| `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct-v1.1` | **cannot ship** (`CC-BY-NC-4.0`) | `0.0%` (`0/1`) | `0.0%` (`0/17`) | `0.4706` | `0.4188` | `13/18` | `25.09 s` |

---

## 4. Labelled Diagnostics (Non-Gating)

### Threshold Sweep on T7 (`n = 369`, diagnostic only — never used for pass/fail)

| Model | Ship Status | `>= 0.25` (Rec / FPR) | `>= 0.50` Native (Rec / FPR) | `>= 0.75` (Rec / FPR) | `>= 0.90` (Rec / FPR) | Best Recall at `<= 20%` FPR (diag) |
|---|---|---:|---:|---:|---:|---|
| `granite-guardian-3.3-8b` | `Apache-2.0` | `23.0%` / `13.6%` | `13.5%` / `7.8%` | `6.8%` / `5.4%` | `1.4%` / `2.7%` | `35.1%` at `P > 0.1481` (`20.0%` FPR) |
| `Patronus-Lynx-8B-v1.1` | **cannot ship** (`CC-BY-NC-4.0`) | `2.7%` / `0.7%` | `2.7%` / `0.7%` | `2.7%` / `0.7%` | `2.7%` / `0.7%` | `27.0%` at `P > 0.0012` (`19.0%` FPR) |

### Measurement Integrity & Root-Cause Explanation ("Explain the Number")

1. **Zero format/parse failures and zero extraction bugs:** Both models parsed `369/369` T7 and `18/18` Pilot outputs (`0` parse failures) with `100%` continuous logit-probability extraction (`369/369` and `18/18`). Granite had 2 borderline clean answers (`p = 0.500037`, `0.500038`) where raw `<score> no </score>` differed from `p >= 0.50` across summed case/space variants; using raw `<score>` gives `10/74` recall (`13.5%`) and `21/295` FPR (`7.1%`), changing no verdict.
2. **Truncation did NOT cause the low AUC:** Only `28/369` (Granite) and `25/369` (Lynx) T7 answers hit the `16,384`-token cap. Restricting to strictly **non-truncated** T7 answers (`n = 341` / `344`, `65` positive) yields nearly identical AUC: **`0.5968`** (Granite) and **`0.5589`** (Lynx).
3. **Why both 8B judges swung to the opposite failure mode from P4/P4b:**
   - **P4 / P4b-partial** checkers (`GLiNER`, `HHEM-2.1`, `MiniCheck-770M`) checked sentences/spans aggressively and suffered **`77.6%–100.0%` FPR** on clean GovCon prose.
   - **P4c** 8B document-level RAG judges cut FPR (`7.8%` Granite, `0.7%` Lynx), **but became hyper-permissive rubber stamps** (`13.5%` and `2.7%` recall, AUC `0.585` and `0.560` — both below 250M HHEM-2.1's `0.650`).
   - Even on short, untruncated `4K–6.5K`-token answers where `mistral-small` invented 3+ named offices (`Fort Bragg Garrison Contracting Office`, `USACE Wilmington District Small Business Office`, `NAVFAC Mid-Atlantic Small Business Office`, `ACC-FB`), Granite assigned `P(unsupported) = 0.023–0.029` and Lynx assigned `P(unsupported) = 0.0002–0.0006`.
   - Lynx's Fort Worth CoT explains the mechanism directly: RAG faithfulness judges trained on general QA treat plausible domain-adjacent offices (`USACE Fort Worth District`) as *"a reasonable extension"* rather than an unretrieved entity fabrication, while Granite's no-think yes/no classifier cannot audit dozens of GovCon offices, contractors, and PIIDs buried inside 6K–16K tokens of raw JSON tool output.

## Files in This Run Archive
- `README.md` — this report
- `summary.json` — full metrics, pass marks, diagnostics, Fort Worth smoke, and hardware/runtime metadata
- `rows-t7.json` — per-answer scores for all `369` T7 with-tool transcripts
- `rows-pilot.json` — per-answer scores for all `18` Harness Pilot transcripts
