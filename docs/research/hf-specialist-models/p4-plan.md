# P4 Plan: Stage 7 Groundedness Checkers (GLiNER + Vectara HHEM-2.1)

**Frozen:** 2026-12-14 (before any scored run) · **Owner:** Local M5 Pro Benchmark Run · **Estimated Spend:** `$0.00` (100% local CPU/MPS)

## Coordination Note (GitHub State Checked 2026-12-14)
Checked `origin/claude/project-thread-k55jxs` before starting:
- **P1** (`TabPFN-v2` on T4): already completed (`32bb6d1dc`, P1 NOT MET; best post-cutoff Brier skill `0.153`).
- **P5 Part A** (`Granite-Docling` on DLA `SPE60525R0222`): frozen & owned by Claude (`106b48b4d`).
- **P4** (Stage 7 checkers only — no new LLM runs inside the harness): untouched; running locally on Apple M5 Pro (24GB RAM) with zero overlap.

## Clean-Room Non-Chinese Models (Verified Base Weights & Licenses)
1. **P4a — Entity-vs-Evidence Gate:** `urchade/gliner_large-v2.1`
   - Base weights: `microsoft/deberta-v3-large` (Microsoft, US — verified clean-room non-Chinese).
   - License: `Apache-2.0` (ungated).
   - Fixed entity labels (never tuned on test set): `["company", "government agency", "contracting office", "military installation", "person", "contract program"]`.
   - Primary threshold: `0.60` (diagnostic sensitivity logged at `0.50` and `0.70`, not used to select pass/fail).
   - Matching rule: an extracted entity span is **grounded** if its normalized text (case-folded, punctuation/corporate-suffix stripped, acronym/substring checked) appears in `prompt + attachment + tool_calls[].result_excerpt`; otherwise flagged **ungrounded**.
2. **P4b — Sentence Faithfulness Gate:** `vectara/hallucination_evaluation_model` (HHEM-2.1-Open)
   - Base weights: `google/flan-t5-base` (Google, US — verified clean-room non-Chinese; corrected from DeBERTa which was HHEM v1).
   - License: `Apache-2.0` (ungated).
   - Primary rule: split each answer into factual sentences (excluding headers, markdown dividers, and pure process/transition lines), score each sentence against the retrieved evidence chunks (`max` score across evidence windows so long tool outputs are not truncated out), and compute `min_sentence_score` and `ungrounded_sentence_count` (`score < 0.50`, Vectara's official default).

## Datasets & Coverage Disclosure
1. **Primary Scored Set — T7 22-Setups Archived Transcripts** (`docs/benchmarks/runs/2026-12-11/ask-mindy-mcp-arm/`):
   - Ground truth: `grades-pooled-22-setups.json` (judge: Gemini 4 Neon).
   - **Primary slice (with-tool completed answers):** `376` answers (`74` answers with ≥1 judge-labeled `invented` entity; `302` clean answers with `0` invented entities).
   - **Secondary diagnostic slice:** all `451` completed answers (including the `75` zero-tool answers, where `34` have invented entities).
   - Evidence boundary matches `scripts/eval/mcp-arm/grade-pooled.mts` lines 27–38 & 52–54 byte-for-byte (`prompts.json` + `larkspur-capability-statement.txt` when attached + `tool_calls[].result_excerpt`).
2. **Secondary Set — Harness Pilot Archived Transcripts** (`docs/benchmarks/runs/2026-12-11/harness-pilot/`):
   - `18` newly generated Arm B/C answers (`1` answer with an invented entity, `17` clean).
3. **G1v2 "Fort Worth District" Smoke Check (reported separately):**
   - Raw `V1`–`V8` transcripts for `docs/benchmarks/harness/heldout-v2-2026-12-11/` are not archived in git (only `grades-pooled.json` and `thoroughness.json` exist). We run a deterministic unit check verifying whether P4a/P4b catches `"Fort Worth District"` / `"USACE Fort Worth District"` when absent from tool JSON, and explicitly note the missing raw V1–V8 archive.

## Frozen Pass Marks (Set Before Any Run)
- **PM1 (P4a Recall):** On the `376` with-tool T7 answers, P4a (`gliner_large-v2.1` @ `0.60`) catches **≥ 70%** of judge-labeled invented entity mentions AND flags **≥ 75%** of positive answers.
- **PM2 (P4a False-Alarm Discipline):** Answer-level false-positive rate on the `302` clean with-tool T7 answers is **≤ 20%**.
- **PM3 (P4b Faithfulness Discrimination):** On the `376` with-tool T7 answers, P4b (`HHEM-2.1-Open` `min_sentence_score`) achieves **ROC AUC ≥ 0.70** separating answers with invented entities (or `claimed_unsupported > 0`) from clean answers.
- **PM4 (Real-Time Viability & Cost):** Total spend **$0.00**; median latency **≤ 1.5 s/answer** on Apple M5 Pro.
- **PM5 (G1v2 Smoke Check):** P4a extracts and flags `"Fort Worth District"` when absent from tool JSON.

A checker earns a Stage 7 recommendation only if it clears its frozen pass marks honestly—no threshold tuning on the scored set.
