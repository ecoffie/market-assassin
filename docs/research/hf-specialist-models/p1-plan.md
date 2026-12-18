# P1 plan: TabPFN-v2 on T4 incumbent retention (frozen 2026-12-14, before any TabPFN prediction)

Zero training, free, local CPU. Runner: `scripts/research/hf-specialist-models/run_p1_tabpfn.py`.

## Model and license
- `Prior-Labs/TabPFN-v2-clf`, revision `275f19d2add9c2c0de38f9ebaded3856599fa2e7`, file
  `tabpfn-v2-classifier-finetuned-zk73skhh.ckpt` (the `tabpfn` package's default v2 classifier),
  sha256 `cf8c519c01eaf1613ee91239006d57b1c806ff5f23ac1aeb1315ba1015210e49`. Python package `tabpfn` 10.3.0, CPU.
- Maker Prior Labs (Freiburg, Germany). Custom tabular transformer trained from scratch on synthetic data: no
  language-model base weights, so no Chinese base. License: Prior Labs License 1.1 = Apache-2.0 plus paragraph 10
  (anyone who ships it, or a product containing it, must show "Built with PriorLabs-TabPFN"; a model trained from its
  outputs must start its name with "TabPFN"). Internal benchmarking is exempt. Production use would trigger the
  attribution clause.

## Data
- Support (in-context training): the 109 scored T4 cases, `scripts/incumbent-eval/labels.json` (72 kept / 37 lost).
- Scored blind: hold-out 47 (`labels-holdout.json`, 27/20) and post-cutoff v3 58 (`labels-postcutoff-all.json`, 44/14).
  Their labels are read only to score. The runner stops if any scored PIID is in the support set. Nothing is tuned.
- Facts: the T4 parent files are git-ignored and not in the repo, so the 109 and 58 are rebuilt from the public
  USAspending API (`rebuild_t4_facts.py`, same fields as `build-cases.mts`); the 47 use the frozen
  `docs/benchmarks/runs/2026-12-08/finder-holdout/parents-{a,b}.json`. Fidelity check: the leave-one-out logistic
  baseline refit on the rebuilt 109 must reproduce the archived per-case numbers (2026-12-06 `baseline.json`).
  Any drift is reported, never hidden.
- Features (one variant, fixed): exactly the five record numbers the T4 no-model baseline uses
  (`run-eval.mts` `features()`): log(1+offers), set-aside flag, exclusion/SAP flag, log10 potential value, length.
  Same inputs as the baseline, so the comparison is about the learner, not about extra fields.

## Comparators
- Same protocol, computed here: the T4 logistic baseline fit on the 109 and applied to each set.
- From the ledger (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`): post-cutoff v3 rows, lines 853-862 (Luna 0.79 line 853,
  Gemini 4 Neon 0.78 line 854, no-model LOO baseline 0.63 line 861); original T4 baseline 0.787 line 440.
  The v3 table has no Brier column; Brier skill for those rows is read from the archived summaries in
  `docs/benchmarks/runs/2026-12-10/incumbent-postcutoff-v3/runs/facts/` (Luna 0.034, Gemini 0.126).
- Hold-out 47: no model has ever been scored on retention here (it was built for the follow-on finder), so only the
  same-protocol logistic is available.

## Scoring
Python port of `retention.ts` `summarize()` (`t4_score.py`): AUC, seeded bootstrap 95% range (1000 draws), Brier skill
against the set's own keep rate. The port reproduces the archived summaries exactly (109 baseline, 58 baseline, Luna).
Primary number: seed 0. Seeds 1-4 reported as a stability check only.

## Pass marks (all must hold, point estimates; overlapping 95% ranges are reported as "not separated")
1. Post-cutoff 58: AUC >= 0.79 (Luna, ledger line 853) and Brier skill > 0.
2. Post-cutoff 58: AUC above the same-protocol logistic.
3. Hold-out 47: AUC above the same-protocol logistic and Brier skill > 0.

Cost: $0 (CPU in the cloud container).
