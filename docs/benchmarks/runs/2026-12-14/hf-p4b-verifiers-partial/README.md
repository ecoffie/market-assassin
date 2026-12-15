# P4b Partial Run — Stage 7 Groundedness Verifiers (`hf-p4b-verifiers-partial`)

**Status:** Partial run — **Arm 1 only** (`lytang/MiniCheck-Flan-T5-Large`). The session stopped after Arm 1 completed because the Mac shut down before Arms 2–4 (`ibm-granite/granite-guardian-4.1-8b` pre-baked/BYOC and `PatronusAI/Llama-3-Patronus-Lynx-8B-Instruct` v1.0) ran.
**Frozen plan:** `docs/research/hf-specialist-models/p4b-plan.md` (commit `5a0ef4d1a`).
**Run timestamp:** `2026-12-14T21:10:33Z` · **Hardware:** Apple M4 Max (40-core GPU, 48 GB unified RAM, PyTorch 2.15.0 MPS fp32) · **Cost:** `$0.00`.

## Arm 1 Result (`lytang/MiniCheck-Flan-T5-Large`)

- **Model:** `lytang/MiniCheck-Flan-T5-Large` (770M, HF SHA `96eafd01cee2`, license `MIT`, base weights `google/flan-t5-large`, US)
- **Wall time:** `1075.69 s` (`17m 56s`), median `2.79 s/answer` (`p90` `3.55 s`)
- **Primary scored set (`369` T7 with-tool answers: `74` invented / `295` clean):**
  - **ROC AUC (invented):** `0.5362` (bar `>= 0.80` → **FAIL**)
  - **ROC AUC (any unsupported, diagnostic):** `0.6324`
  - **Native Recall (`min_support_prob < 0.50`):** `100.0%` (`74/74`, bar `>= 70%` → **PASS**)
  - **Native FPR (`min_support_prob < 0.50`):** `100.0%` (`295/295`, bar `<= 25%` → **FAIL**)
  - **Diagnostic TPR at `<= 20%` FPR (`risk > 0.99`):** `25.7%` (`actual FPR 20.0%`)
- **Harness Pilot (`18` with-tool answers: `1` invented / `17` clean):**
  - AUC `1.000`, Native Recall `100%` (`1/1`), Native FPR `100%` (`17/17`), median `3.09 s/answer`
- **PM5 G1v2 "USACE Fort Worth District" Smoke + Clean Control:**
  - Poisoned flagged: `True` (`risk 0.9904`) · Clean control flagged: `True` (`risk 0.9869`) → **FAIL** (always-flag)
- **Verdict:** **NOT MET** (2/5 pass marks passed: PM2 recall, PM4 latency/cost/license; failed PM1 AUC, PM3 FPR, PM5 clean control).

## Why This Folder Is Kept As Partial

Preserved per recovery protocol so Arm 1's completed `$0` measurement (`summary.json`) is on the record without re-running or deleting it. Arms 2–4 of `p4b-plan.md` did not run before the Mac shut down.
