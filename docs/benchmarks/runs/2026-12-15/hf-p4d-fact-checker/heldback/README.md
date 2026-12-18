# P4d held-back evaluation (2026-12-15, Tester: agy, Mac Studio CPU, $0)

Scored **once** on the frozen held-back split at commit `f2f735c300a376d5410e7a8dd7458986b81cb7a9` (`p4d-plan.md`, no settings changed, no re-runs). `tmp/` was deleted after the run so no archived answer text is duplicated here.

- **Held-back set:** `n = 139` answers (`B2`, `B3` from T7 + all 18 harness-pilot answers): **32 invented**, **107 clean**.
- **Environment:** Mac Studio CPU, Python 3.12.16 (`gliner 0.2.30`, `torch 2.15.0`), `urchade/gliner_large-v2.1` pinned at `abd49a1f1ebc12af1be84d06f6848221cf96dcad`, `P4D_THRESH=0.3`, `--off salutation`, `$0`.

## Held-back results

| Arm | Answers caught (recall) | False alarms on clean answers (FPR) | ms/answer |
| --- | --- | --- | --- |
| Mindy code name check on main (the bar, `names`) | 32/32 = **100.0%** | 45/107 = **42.1%** | 4.5 |
| All claim checks on main (`all`) | 32/32 = **100.0%** | 51/107 = **47.7%** | 4.5 |
| P4d code steps (`--off salutation`) | 32/32 = **100.0%** | 34/107 = **31.8%** (-24.4% vs bar) | 4.4 |
| P4d code steps + small model (GLiNER @ 0.3, 172 calls) | 32/32 = **100.0%** | 33/107 = **30.8%** (-26.7% vs bar) | 4.4 + 134.0 = **138.4** |

Raw summary outputs: `baseline-summary.json`, `checker-code-summary.json`, `checker-final-summary.json`, and combined `summary.json`.

## Pass marks (PM1–PM5)

| Pass mark | Rule | Held-back result | Verdict |
| --- | --- | --- | --- |
| **PM1** | Answers caught >= 75% | 32/32 (100.0%) in both code and code + model | **MET** |
| **PM2** | False alarms on clean held-back answers <= 20% | 34/107 (31.8%) code; 33/107 (30.8%) code + model | **NOT MET** |
| **PM3** | Recall no lower than bar AND false alarms >= 1/3 lower (<= 30/107) | Recall tied (100.0%); FPs dropped 24.4% (code) / 26.7% (code + model) vs 33.3% bar | **NOT MET** |
| **PM4** | <= 1.5 s/answer on CPU, $0 | 4.4 ms (code) / 138.4 ms (code + model), $0 | **MET** |
| **PM5** | Flags "Fort Worth District" when tool results lack it | `check()` flagged `name not in the tool results: USACE Fort Worth District` (0 flags on clean control); GLiNER kept it (`government office`, score `0.652`) | **MET** |

**Overall verdict: NOT MET (3/5 pass marks met: PM1, PM4, PM5 MET; PM2, PM3 NOT MET).**

## Small-model step decision (plan rule)

Plan rule: keep the small-model step only if, on held-back, it lowers false alarms without lowering recall versus the code steps alone.

- **Kept by the literal plan rule:** on held-back, GLiNER lowered false alarms from **34/107 (31.8%)** to **33/107 (30.8%)** while keeping recall at **32/32 (100.0%)**.
- **Practical note:** the lift is **1 fewer false alarm** across 107 clean answers (`-0.9 pp`) for `172` model calls (`+134 ms/answer`), and the combined checker still misses PM2 (`30.8% > 20%`) and PM3 (`-26.7%` vs `-33.3%`). Almost all of the reduction from the bar (`45 -> 33`, 11 of 12 dropped false alarms) came from the 4.4 ms deterministic code steps.
