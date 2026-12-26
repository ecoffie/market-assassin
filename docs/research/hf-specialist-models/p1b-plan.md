# P1b plan: TabPFN-v2 on T4 with structured record fields (frozen 2026-12-14, before any P1b prediction)

Follow-up to P1 (`p1-plan.md`, NOT MET), which gave TabPFN only the five numbers the no-model baseline uses. P1b asks
one question: do the record's categorical fields (buyer, product/service family, industry sector, place, competition
type) help TabPFN rank retention? Zero training, CPU, $0. Same model file, revision, scorer and sets as P1.

## Held-out discipline (read first)
P1 already scored these two sets once. P1b is a second, pre-specified look: **exactly one** feature variant, written
here before running, no thresholds, no choices made from held-out results. Whatever P1b shows, no further variant is
scored on `labels-holdout.json` or `labels-postcutoff-all.json`. A P1c would need fresh labels.
The only number that may inform anything is the leave-one-out check on the 109 dev cases, and it is reported, not used
to pick features.

## Features (fixed)
- The P1 five numbers (`base5`, unchanged).
- Five categoricals, from fields present in all three fact files:
  1. `sub_agency` (the buyer; the hold-out files have no top-level `agency`, so `sub_agency` is used everywhere)
  2. PSC first character (letter = service family, digit = product group)
  3. NAICS first two digits (sector)
  4. `pop_state` (missing -> `UNK`)
  5. `extent_competed`, upper-cased and trimmed
- Encoding: integer codes over the categories seen in the 109 support cases (sorted). A category not seen in the
  support set gets one shared `OTHER` code. TabPFN is told these five columns are categorical
  (`categorical_features_indices`).

## Comparators
- P1 TabPFN-v2 with base5 only (`docs/benchmarks/runs/2026-12-14/hf-p1-tabpfn/results.json`): post-cutoff 0.753,
  hold-out 0.667.
- Same-protocol logistic on base5, fit on the 109: post-cutoff 0.692, hold-out 0.691 (same file).
- Ledger, post-cutoff v3 table (`docs/benchmarks/GOVCON-BENCH-LEDGER.md` lines 853-862): GPT-6 Luna 0.79 (line 853),
  Gemini 4 Neon 0.78 (line 854), no-model LOO baseline 0.63 (line 861).

## Pass marks (same bar as P1)
1. Post-cutoff 58: AUC >= 0.79 (GPT-6 Luna, ledger line 853).
2. Hold-out 47: AUC >= the same-protocol logistic (0.691).
Both needed. Also reported, not pass marks: Brier skill, change versus P1 base5, seeds 1-4, the 109 dev LOO check.

## Scoring
`t4_score.py` (AUC, seeded bootstrap 95% range, 1000 draws; Brier skill against the set's keep rate). Primary = seed 0.
Runner: `scripts/research/hf-specialist-models/run_p1b_tabpfn.py`. Outputs:
`docs/benchmarks/runs/2026-12-14/hf-p1b-tabpfn/`.
