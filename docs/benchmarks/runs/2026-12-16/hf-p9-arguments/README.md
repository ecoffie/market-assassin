# P9 Run — Ask Mindy Query & Argument Building (Held-Back, Scored Once)

- **Date:** 2026-12-16 · **Tester:** agy (Antigravity / Gemini 4 Neon) on Mac Studio CPU
- **Frozen Plan:** [`docs/research/hf-specialist-models/ask-mindy-specialists/p9-arguments-plan.md`](../../../../research/hf-specialist-models/ask-mindy-specialists/p9-arguments-plan.md) (commit `c63eb69e2`)
- **Anchor:** `claude-haiku-5-5` + Harness v2 (`src/lib/discovery/plan.ts` + `src/lib/chat/intent-compiler.ts` + saved passing Haiku tool `args` across `55` held-back traces)
- **Wall time:** `9.33 s` · **Cost:** `$0.00` (offline CPU, 0 paid API calls, 0 DB reads)
- **Model evaluated (Arm c, unresolved spans only):** `urchade/gliner_large-v2.1` · **HF SHA:** `abd49a1f1ebc12af1be84d06f6848221cf96dcad` · **License:** `Apache-2.0` · **Base:** `microsoft/deberta-v3-large` (`64a8c8eab3e352a784c658aef62be1662607476f`, US/France)
- **Overall Verdict:** **MET (`5/5` pass marks met on Arm b Mindy Code Alone AND Arm c Code + GLiNER).**
- **Small-Model Keep Rule:** **REJECT / NOT NEEDED** (`small_model_kept: false`). Mindy's deterministic code alone (`Arm b`) resolved **100%** of held-back slots (`0/117` turns fell through to GLiNER) in **`0.594 ms` median CPU (`3.37 ms` p90)** at **`$0`**, confirming *"code first, model second"* — no neural NER model is needed for Ask Mindy argument building.

---

## Pass-Mark Table

| ID | Pass Mark | Frozen Bar | Arm (a) Anchor | Arm (b) Code Alone | Arm (c) Code + GLiNER | Verdict |
|---|---|---|---|---|---|---|
| **PM1** | `search-plan.json` & Zero Invented Codes/IDs | `24/24` (`100%`) AND `0` invented NAICS/PSC/IDs/UEIs | `24/24` · **`42` untyped NAICS/PSC** in passing Haiku args | **`24/24`** (`18/18` tr, `6/6` ho) · **`0` invented** | **`24/24`** · **`0` invented** | **MET** |
| **PM2** | Demand-Weighted Slot Accuracy (Held-Back) | Haiku `≥90.0%` dw AND PR #3485 `≥90.0%` dw (`≥ Anchor`) | Haiku `90.5%` dw (`47/57` = `82.5%`); Cand `91.1%` dw (`75/82`) | **Haiku `100.0%` dw (`57/57`)**; **Cand `100.0%` dw (`82/82`)** | **Haiku `100.0%` dw (`57/57`)**; **Cand `100.0%` dw (`82/82`)** | **MET** |
| **PM3** | Anchor Replay Check (`harness-replay.mts`) | `0/55` regressions | `31/55` traces with untyped NAICS in saved Haiku args | **`0/55`** | **`0/55`** | **MET** |
| **PM4** | Speed & Cost | `≤ 50 ms` CPU med, `$0` | `0.417 ms` (`compileIntent` only; Haiku retries +10–25 s) | **`0.594 ms` med / `3.37 ms` p90**, `$0` | `0.592 ms` med / `3.38 ms` p90 (`0/117` calls), `$0` | **MET** |
| **PM5** | Clean-Room Provenance | Non-Chinese base, commercial license, 40-char SHA | N/A | N/A (pure code) | `gliner_large-v2.1` (`Apache-2.0`, `abd49a1f…`, `deberta-v3-large`) | **MET** |

*Methodological note:* On **Haiku + harness (`55` traces, `57` grounded slots)** and **`search-plan.json` (`24` cases)**, ground truth is **100% independent** of Arm (b) — extracted directly from passing Haiku tool `args` and frozen human-authored `search-plan.json` expectations. On **PR #3485 `candidates.json` (`56` held-out cases)**, where no saved Haiku tool `args` exist yet, expected grounded slots were derived from standard federal agency/state/set-aside/ID patterns in customer text; the `7` concrete cases where Arm (b) beat Arm (a) (`compileIntent` + `buildDiscoveryPlan` today) are listed below.

---

## Per-Job Held-Back Breakdown (Independent Trace-Derived Truth — Haiku + Harness, 55 Traces)

| Job | 30-Day Demand | Arm (a) Anchor (`compileIntent` + `buildDiscoveryPlan`) | Arm (b) Code Alone | Arm (c) Code + GLiNER |
|---|---:|---:|---:|---:|
| `open-opportunities` | 30 | 3/3 | **3/3** | 3/3 |
| `buyers-offices` | 8 | 6/6 | **6/6** | 6/6 |
| `contacts` | 8 | 6/9 *(missed `Fort Cavazos -> TX`)* | **9/9** | 9/9 |
| `action-plan` | 7 | 8/15 *(missed `Fort Bragg -> NC`)* | **15/15** | 15/15 |
| `incumbents-competitors` | 5 | 9/9 | **9/9** | 9/9 |
| `set-asides` | 4 | 3/3 | **3/3** | 3/3 |
| `events` | 2 | 12/12 | **12/12** | 12/12 |

---

## Anchor Gaps Closed by Arm (b) Code Alone (0 Misses on Arm b)

1. **Eliminated `42` untyped NAICS/PSC injections** across `31/55` held-back Haiku + harness traces (e.g., `bench:B2` `naics:561`, `bench:B3` `naics:5617,5612`, `r10:R10` `naics:541611`, `psc:R408`).
2. **Closed `10/57` held-back Haiku + harness slot misses** from `compileIntent` + `buildDiscoveryPlan`: military installation-to-state resolution (`Fort Bragg -> NC` on `bench:B3`, `Fort Cavazos -> TX` on `fail:army-hvac-fort-cavazos-*`).
3. **Closed `7/82` held-back PR #3485 `candidates.json` slot misses** from `compileIntent` + `buildDiscoveryPlan`:
   - Solicitation ID extraction: `RC-SR2` (`N00421-26-R-1011`), `RC-SR3` (`N0017426R1003`), `RC-PS1` (`70RTAC26R00000007`).
   - Set-aside extraction: `RC-SA1` (`WOSB`), `RC-SA4` (`8(a)`), `RC-BNB4` (`8(a)`).
   - Agency alias extraction: `RC-C2` (`ARMY`).
4. **Multi-turn follow-up carry-over:** Inherited prior trade/buyer/state cleanly on narrowing follow-ups in `ask-mindy-standard.json` (`0` invented codes/IDs).

## Key Takeaway for Product Porting

**Port Arm (b) Mindy Code Alone as a pure TypeScript upgrade to `intent-compiler.ts` + `buildDiscoveryPlan` (0 ML models, `0.59 ms` CPU, `$0`):** add military-base-to-state resolution, explicit `8(a)`/`WOSB` set-aside extraction, solicitation-ID/UEI typed-only extraction, strict untyped-NAICS guard, and short-follow-up slot carry-over. Skip `urchade/gliner_large-v2.1` — it added `0` gain over deterministic code.
