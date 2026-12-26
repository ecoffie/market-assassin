# P1: TabPFN-v2 on T4 incumbent retention (2026-12-14)

Plan and pass marks frozen first: `docs/research/hf-specialist-models/p1-plan.md` (commit eddecf36, pushed before the run).
Model `Prior-Labs/TabPFN-v2-clf` @ `275f19d2`, file `tabpfn-v2-classifier-finetuned-zk73skhh.ckpt`, `tabpfn` 10.3.0, CPU.
Support = 109 dev cases; scored blind on hold-out 47 and post-cutoff v3 58. Same five record fields as the no-model
baseline. Cost $0; under 1 s per fit and predict on 4 CPU cores.

| Set | System | AUC (95% range) | Brier skill | Accuracy |
|---|---|---|---|---|
| Post-cutoff 58 (44/14) | TabPFN-v2 | 0.75 (0.59-0.90) | 0.153 | 78% |
| | Logistic fit on 109 (same protocol) | 0.69 (0.48-0.88) | 0.026 | 78% |
| | GPT-6 Luna, ledger line 853 | 0.79 (0.64-0.93) | 0.034 (archive) | 83% |
| | Gemini 4 Neon, ledger line 854 | 0.78 (0.64-0.91) | 0.126 (archive) | 78% |
| | No-model LOO on the 58, ledger line 861 | 0.63 (0.43-0.81) | 0.016 (archive) | 72% |
| Hold-out 47 (27/20) | TabPFN-v2 | 0.67 (0.50-0.84) | -0.009 | 62% |
| | Logistic fit on 109 (same protocol) | 0.69 (0.51-0.84) | 0.107 | 66% |

Seeds 0-4 (stability only): AUC 0.659-0.667 on the 47, 0.753-0.756 on the 58; Brier skill -0.028 to -0.009 and 0.150-0.154.
No model row exists for the hold-out 47 (it was built for the follow-on finder), so only the same-protocol logistic compares.

Pass marks: (1) post-cutoff AUC >= 0.79 and Brier skill > 0: **FAIL** (0.75; Brier skill 0.153 passes).
(2) post-cutoff AUC above the same-protocol logistic: pass on the point estimate (0.75 vs 0.69), ranges overlap, not separated.
(3) hold-out AUC above the logistic and Brier skill > 0: **FAIL** (0.67 vs 0.69, -0.009). **P1 NOT MET.**

Reading: on five record fields, TabPFN is no better than a logistic regression at ranking (it wins on one set, loses
on the other, all ranges overlap), but on the post-cutoff set its probabilities are the best calibrated of every
system scored there (Brier skill 0.153; the best LLM, Gemini 4 Neon, 0.126). It does not reach the LLMs' ranking with
these inputs. A TabPFN run with more fields (buyer, PSC family, NAICS sector) would be a new, separately frozen test.

Facts: the T4 parent files are git-ignored, so the 109 and 58 were rebuilt from public USAspending
(`parents-109.json`, `parents-58.json` here, `rebuild_t4_facts.py`). Fidelity: the leave-one-out baseline on the
rebuilt 109 reproduces the archived 2026-12-06 numbers exactly (max difference 2e-16); on the 58 the largest
difference is 0.0002 (`12319821C0004`, a record that changed slightly since 2026-12-10). Files: `results.json`,
`predictions.json`.
