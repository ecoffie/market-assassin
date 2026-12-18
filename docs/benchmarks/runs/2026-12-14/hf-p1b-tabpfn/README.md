# P1b: TabPFN-v2 on T4 with structured record fields (2026-12-14)

Plan frozen and pushed before the run: `docs/research/hf-specialist-models/p1b-plan.md` (commit ff962c1b). One fixed
variant: P1's five record numbers plus five categoricals (buyer, PSC first character, NAICS sector, place state,
competition type), coded from the 109 support cases. Same model file, sets and scorer as P1. CPU, under 1 s per fit, $0.
Runner: `scripts/research/hf-specialist-models/run_p1b_tabpfn.py`.

| Set | System | AUC (95% range) | Brier skill |
|---|---|---|---|
| Post-cutoff 58 | TabPFN-v2, base5 + categoricals (P1b) | 0.71 (0.53-0.87) | 0.027 |
| Post-cutoff 58 | TabPFN-v2, base5 (P1) | 0.75 (0.59-0.90) | 0.153 |
| Post-cutoff 58 | Logistic on base5, fit on 109 | 0.69 (0.48-0.88) | 0.026 |
| Hold-out 47 | TabPFN-v2, base5 + categoricals (P1b) | 0.67 (0.49-0.83) | 0.037 |
| Hold-out 47 | TabPFN-v2, base5 (P1) | 0.67 (0.50-0.84) | -0.009 |
| Hold-out 47 | Logistic on base5, fit on 109 | 0.69 (0.51-0.84) | 0.107 |
| Dev 109, leave-one-out | TabPFN base5 / base5 + categoricals | 0.79 / 0.78 | 0.227 / 0.233 |

Seeds 1-4: post-cutoff AUC 0.706-0.713, hold-out 0.672-0.680 (stable).

**Pass marks: NOT MET.** Post-cutoff 0.71 < 0.79 (GPT-6 Luna, ledger line 853); hold-out 0.67 < logistic 0.69.

What it says: the extra fields don't help with 109 examples. The categories are too sparse to learn from in context:
49 buyers in 109 cases, and in the post-cutoff set 18 of 58 buyers and 10 NAICS sectors were never seen in the support
set. The fields add noise: post-cutoff AUC fell 0.04 and calibration fell from 0.153 to 0.027. The leave-one-out check on
the dev cases agrees (0.79 -> 0.78). The ranges overlap everywhere.

Held-out discipline: this was the second and last pre-specified look at these two sets for TabPFN (see the plan).
No more variants will be scored on them.
