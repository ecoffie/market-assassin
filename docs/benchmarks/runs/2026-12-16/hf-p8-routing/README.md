# P8 Run — Ask Mindy Intent & Tool-Subset Routing (Held-Back, Scored Once)

- **Date:** 2026-12-16 · **Tester:** agy (Antigravity / Gemini 4 Neon) on Mac Studio CPU
- **Frozen Plan:** [`docs/research/hf-specialist-models/ask-mindy-specialists/p8-routing-plan.md`](../../../../research/hf-specialist-models/ask-mindy-specialists/p8-routing-plan.md) (commit `13b68109e`)
- **Anchor:** `claude-haiku-5-5` + Harness v2 (`src/lib/ask-mindy/harness/requirements.ts` + `src/lib/chat/tool-selection.ts`)
- **Wall time:** `5.89 s` · **Cost:** `$0.00` (offline CPU, 0 paid API calls, 0 DB reads)
- **Model (Arm c, ambiguous turns only):** `answerdotai/ModernBERT-base` · **HF SHA:** `8949b909ec900327062f0ebf497f51aef5e6f0c8` · **License:** `Apache-2.0` · **Base:** ModernBERT (from scratch, US/France, 149.6M)
- **Overall Verdict:** **NOT MET (`4/5` pass marks met: PM2, PM3, PM4, PM5 MET; PM1 partially met — Haiku+harness `100.0%` MET, PR #3485 candidates `90.8%` dw < `95.0%` bar, tying Anchor `91.0%` dw / `48/56`).**
- **Small-Model Keep Rule:** **KEEP** (`ModernBERT-base` on `24/128` ambiguous turns lifted PR #3485 candidates held-out from `44/56` [`82.8%` dw] to `48/56` [`90.8%` dw] with `0` regressions and `24.3 ms` p90 CPU).

---

## Pass-Mark Table

| ID | Pass Mark | Frozen Bar | Arm (a) Anchor | Arm (b) Code Alone | Arm (c) Code + ModernBERT | Verdict |
|---|---|---|---|---|---|---|
| **PM1** | Haiku + Harness & PR #3485 Candidates Tool Coverage | Haiku `≥95.0%` (unwt & dw) AND Candidates `≥95.0%` dw | Haiku `100.0%`/`100.0%` (`55/55`); Cand `91.0%` dw (`48/56`) | Haiku `100.0%`/`100.0%` (`55/55`); Cand `82.8%` dw (`44/56`) | Haiku `100.0%`/`100.0%` (`55/55`); Cand `90.8%` dw (`48/56`) | **NOT MET** *(Haiku 100% MET; Cand 90.8% dw ties Anchor 91.0% dw, short of 95%)* |
| **PM2** | `ask-mindy-routing` + `ask-mindy-standard` Zero Regression | `21/21` train, `0` reg on `8/11` held-out (`≥8/11`), `0` reg on std held-out | `21/21` train · `8/11` held-out · `5/6` std | `21/21` train · **`11/11`** held-out (`0` reg) · `5/6` std | `21/21` train · **`11/11`** held-out (`0` reg) · `5/6` std | **MET** |
| **PM3** | Anchor Replay Check (`harness-replay.mts`) | `0` regressions across 55 held-back Haiku+harness traces | `0/55` | `0/55` | `0/55` | **MET** |
| **PM4** | Speed, Cost & Schema-Token Saving | `≤50 ms` CPU med, `$0`, `≥50%` catalog cut (`≥17K` tok/round) | `0.018 ms`, `61/61` tools (`0%`) | `0.022 ms` med (`0.045 ms` p90), **`16/61` tools (`-73.8%`, ~25,778 tok/round)** | `0.024 ms` med (`24.3 ms` p90, 24 calls), **`16/61` tools (`-73.8%`, ~25,778 tok/round)**, `$0` | **MET** |
| **PM5** | Clean-Room Provenance | Non-Chinese base, commercial license, pinned 40-char SHA | N/A | N/A | `ModernBERT-base` (`Apache-2.0`, `8949b909ec90…`, US/FR) | **MET** |

---

## Per-Job Held-Out Breakdown (PR #3485 `candidates.json`, 56 cases, Demand-Weighted by `jobs.json`)

| Job | 30-Day Demand | Arm (a) Anchor | Arm (b) Code Alone | Arm (c) Code + ModernBERT |
|---|---:|---:|---:|---:|
| `open-opportunities` | 30 | 2/2 | 2/2 | 2/2 |
| `solicitation-reading` | 20 | 2/2 | 2/2 | 2/2 |
| `market-report` | 17 | 2/2 | 2/2 | 2/2 |
| `capability-statement` | 13 | 2/2 | 2/2 | 2/2 |
| `teaming` | 11 | 1/2 | 1/2 | 1/2 |
| `company-check` | 11 | 2/2 | 0/2 | **2/2** |
| `forecasts` | 8 | 2/2 | 2/2 | 2/2 |
| `buyers-offices` | 8 | 2/2 | 2/2 | 2/2 |
| `contacts` | 8 | 2/2 | 2/2 | 2/2 |
| `bid-no-bid` | 8 | 2/2 | 2/2 | 2/2 |
| `spend-trends` | 7 | 2/2 | 2/2 | 2/2 |
| `keywords` | 6 | 1/2 | 0/2 | **1/2** |
| `market-fit` | 6 | 2/2 | 2/2 | 2/2 |
| `incumbents-competitors` | 5 | 2/2 | 1/2 | 1/2 |
| `agency-deep-dive` | 5 | 2/2 | 2/2 | 2/2 |
| `outreach-email` | 5 | 2/2 | 2/2 | 2/2 |
| `proposal-support` | 5 | 1/2 | 1/2 | 1/2 |
| `set-asides` | 4 | 2/2 | 2/2 | 2/2 |
| `contract-vehicles` | 4 | 1/2 | **2/2** | **2/2** |
| `sled-boundary` | 4 | 0/2 | 0/2 | 0/2 |
| `pricing-rates` | 3 | 2/2 | 1/2 | **2/2** |
| `award-detail` | 3 | 2/2 | 2/2 | 2/2 |
| `events` | 2 | 2/2 | 2/2 | 2/2 |
| `recompetes` | 1 | 2/2 | 2/2 | 2/2 |
| `competition-level` | 1 | 1/2 | 1/2 | 1/2 |
| `acquisition-change` | 0 | 1/2 | 1/2 | 1/2 |
| `rules-legislation` | 0 | 2/2 | 2/2 | 2/2 |
| `honesty-traps` | 0 | 2/2 | 2/2 | 2/2 |

---

## Misses Listed (Arm c — Code + ModernBERT)

1. **Haiku + harness held-back (55 traces across 10 unique questions):** `0` misses (`55/55` = `100.0%`, `0` PM3 replay regressions).
2. **`ask-mindy-routing.json` (21 train + 11 held-out):** `0` misses (`21/21` train, `11/11` held-out; fixed all 3 Anchor misses: `heldout2-find-clean-offices-government-georgia`, `heldout2-find-janitorial-bids-near-base`, `heldout2-find-air-force-drone-inspection`).
3. **PR #3485 `candidates.json` held-out (8 misses of 56):**
   - **5 shared Anchor `first_value` lock-in misses:** `RC-CL2` (`competition-level`), `RC-K6` (`keywords`), `RC-T6` (`teaming`), `RC-AC5` (`acquisition-change`), `RC-PS7` (`proposal-support`) — all 5 were prematurely locked to `FIRST_VALUE` (`find_opportunities` only) by `requirementsForV2` in the Anchor itself too.
   - **2 `sled-boundary` misses:** `RC-SL3` (routed `LEGISLATION`), `RC-SL4` (**ModernBERT top-1 correctly predicted `NO_TOOL`**, but the top-2 union rule merged the runner-up 3-tool bundle onto `NO_TOOL`!).
   - **1 `incumbents-competitors` miss:** `RC-IC2` (routed `HISTORICAL_LOOKUP` because of a past-contract phrasing).
4. **`ask-mindy-standard.json` held-out (1 miss of 6, same as Anchor's 5/6):** `heldout-thanks` — **ModernBERT top-1 correctly predicted `NO_TOOL`**, but top-2 union merged the runner-up bundle (same root cause as `RC-SL4`: never union a runner-up tool bundle when top-1 is `NO_TOOL`).

## Key Takeaway for Product Porting

Arm (c) already delivers **~25,778 schema tokens saved per round (`−73.8%` catalog)** with **100% tool coverage and `0/55` Anchor Replay regressions on Haiku + harness**, plus **`11/11` on `ask-mindy-routing` held-out** (vs `8/11` today) at **0.024 ms median / 24.3 ms p90 CPU**. Two straightforward product rules (not re-scored here to keep held-back clean) would close the remaining `candidates.json` gap: (1) don't merge a runner-up bundle when top-1 is `NO_TOOL`, and (2) let the job classifier override `requirementsForV2`'s `first_value` single-tool lock on multi-tool jobs.
