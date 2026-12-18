> **Provenance.** This run was made by agy (Antigravity) on Eric's machine (Apple M5 Pro) on 2026-12-14. Claude copied
> these files and agy's plan and runner unchanged from the local worktree into this PR, so the run can be reproduced
> from the repo. Two notes from that copy: the plan file was last saved at 07:38Z and the results at 12:40Z
> (file times only, not proof of the freeze). The plan names a 376/302 with-tool slice, but the run scored 369/295;
> the reason for the 7-answer gap is not recorded. The length caps (380-char sentences, 900-char chunks) were added
> mid-run after an out-of-memory error; agy reports thresholds and labels unchanged. The plan's held-out target
> (V1-V8) was not scored: those raw transcripts are not archived.

# P4: Stage 7 Groundedness Checkers (GLiNER + Vectara HHEM-2.1) (2026-12-14)

Plan and pass marks frozen before the run: `docs/research/hf-specialist-models/p4-plan.md`.
Runner: `scripts/research/hf-specialist-models/run_p4_checkers.py` (Apple M5 Pro MPS, 100% offline, `$0.00`).
Clean-room non-Chinese models verified down to base weights:
- **P4a:** `urchade/gliner_large-v2.1` (Apache-2.0, base `microsoft/deberta-v3-large`, US)
- **P4b:** `vectara/hallucination_evaluation_model` (HHEM-2.1-Open; Apache-2.0, base `google/flan-t5-base`, US)

## Datasets
- **Primary:** `docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/` — `369` completed with-tool answers (`74` with ≥1 Gemini-4-Neon-labeled `invented` entity, `151` total invented mentions; `295` clean) plus `82` zero-tool answers (`451` completed total).
- **Secondary:** `docs/benchmarks/runs/2026-12-11/harness-pilot/` — `18` Arm B/C answers (`1` with invented entity, `17` clean).
- **G1v2 Smoke Check (separate):** Raw `V1`–`V8` transcripts for `heldout-v2-2026-12-11` are not archived in git; tested a deterministic Fort Cavazos / `"USACE Fort Worth District"` unretrieved-office snippet separately.

## Results (Primary: 369 With-Tool T7 Answers)

| Checker | Operating Point | Mention Recall | Answer Recall | False-Positive Rate (295 clean) | AUC (Invented / Any Unsup.) | Median Latency (M5 Pro MPS) | Cost |
|---|---|---|---|---|---|---|---|
| **P4a GLiNER v2.1** | `>= 0.50` (diag) | 76.8% (116/151) | 98.6% (73/74) | 81.4% (240/295) | — | 0.74 s | $0.00 |
| **P4a GLiNER v2.1** *(frozen primary)* | **`>= 0.60`** | **71.5% (108/151)** | **97.3% (72/74)** | **77.6% (229/295)** | — | **0.74 s** | **$0.00** |
| **P4a GLiNER v2.1** | `>= 0.70` (diag) | 65.6% (99/151) | 95.9% (71/74) | 68.8% (203/295) | — | 0.74 s | $0.00 |
| **P4b HHEM-2.1-Open** | `< 0.50` (any sent) | — | 100.0% (74/74) | 99.3% (293/295) | **0.650 / 0.630** | **1.27 s** | **$0.00** |

Secondary sets:
- **Harness Pilot (18 answers, 1 positive):** GLiNER `@0.60` caught the 1 invented entity (`100%` recall) with `88.2%` FPR (`15/17` clean flagged); HHEM AUC `0.824` on invented (`100%` FPR at `<0.50`).
- **T7 Zero-Tool Slice (82 answers, 34 positive):** GLiNER `@0.60` `88.2%` answer recall / `61.0%` mention recall / `85.4%` FPR; HHEM AUC `0.525` (invented) / `0.994` (`claimed_unsupported`, because no-tool claims have zero evidence).
- **PM5 Fort Worth District Smoke Check:** **PASS** — GLiNER isolated `"USACE Fort Worth District"` (`0.8983`) as the sole ungrounded office; HHEM scored that sentence `0.0332` vs. `0.6720` and `0.9595` for the grounded sentences.

## Frozen Pass Marks Verdict: **P4 NOT MET (3/5 passed, 2/5 failed)**
- **PM1 (P4a Recall ≥70% mention & ≥75% answer):** **PASS** (`71.5%` mention, `97.3%` answer).
- **PM2 (P4a FPR ≤20% on clean answers):** **FAIL** (`77.6%` FPR).
- **PM3 (P4b HHEM AUC ≥0.70):** **FAIL** (`0.650` invented / `0.630` any unsupported; `99.3%` FPR at `<0.50`).
- **PM4 (Cost `$0` & median ≤1.5s/answer):** **PASS** (`$0.00`, `0.74s` GLiNER, `1.27s` HHEM).
- **PM5 (G1v2 "Fort Worth District" smoke):** **PASS**.

## Honest Diagnosis (Why FPR Is High & What Works Next)
1. **Drop off-the-shelf `HHEM-2.1-Open` for Stage 7:** Ask Mindy answers contain strategic recommendations, outreach guidance, and cross-tool synthesis that are not literally entailed by raw JSON tool dumps. At `<0.50`, HHEM flags `99.3%` of clean answers.
2. **Why `GLiNER` hit `97.3%` answer recall at `0.74s` yet failed FPR (`77.6%`):**
   - **Generic/template phrases (~half of FPs):** `"your name"` (16×), `"your company"` (12×), `"sdvosb set-asides"` (13×), `"army installations"` (10×), `"you"` (7×), `"small business specialist"` (6×). The `contract program` label alone caused `176` FPs vs. only `61` for `company`.
   - **Renamed/abbreviated real entities:** `"Fort Bragg"` (13×) vs. `"Fort Liberty"` (11×), `"DFW National Cemetery"` vs. `"Dallas-Fort Worth National Cemetery"`, `"VA National Cemetery Administration"` vs. `"NCA"`.
   - **Archive excerpt truncation:** Tool `result_excerpt` in T7 is capped at ~24KB, so a few real contacts (e.g., `"Katie Derra"`) appeared in the full live tool output but were truncated from the archived excerpt.
3. **Failure encountered & fixed before full run:** One T7 answer contained a 9,968-char degenerate no-space repetition loop that triggered an MPS OOM in T5 attention at 281/469; fixed with hard per-sentence (`380` chars) and per-chunk (`900` chars) caps + HHEM batch size `16`.
4. **Next-step recommendation (not tuned here):** Do not ship zero-shot GLiNER or HHEM as a hard Stage 7 blocker. If tested again in a new frozen v2 spec, restrict GLiNER strictly to proper-noun `company` / `person` / `contracting office` (dropping `contract program`) with a clean template-placeholder filter + Fort Bragg/Liberty & DoDAAC alias map, or use it solely as a fast pre-filter feeding a cheap targeted verifier (`granite-guardian-4.1-8b` or Haiku) on flagged spans only.

Files: `summary.json`, `rows-t7.json`, `rows-pilot.json`.
