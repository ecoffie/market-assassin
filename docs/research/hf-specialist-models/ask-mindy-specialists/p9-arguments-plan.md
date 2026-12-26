# P9 Plan — Ask Mindy Query & Argument Building (Haiku + Harness Anchor)

**Status:** FROZEN (pushed before any held-back inspection or scored run) · **Date:** 2026-12-16  
**Branch:** `research/hf-specialist-models` · **Rank:** #3 in [turn-map.md](./turn-map.md)  
**Anchor (Eric, 2026-12-16):** `claude-haiku-5-5` + Harness v2 (`src/lib/ask-mindy/harness/` + `src/lib/discovery/plan.ts` + `src/lib/chat/intent-compiler.ts`).

---

## 1. Why This Step Matters (Measured on Haiku + Harness)

- Across 252 Haiku + harness traces (`1,167` tool calls), **18.4% (`215/1,167`)** of tool calls return **empty / zero results**, hitting **39.7% (`25/63`)** of `rerun3` turns and **37.5% (`9/24`)** of `confirm4` turns. **66/215** empty calls passed narrow NAICS/PSC filters, and Haiku injected untyped NAICS/PSC codes on **31.3% (`164/524`)** of passing train tool calls and **18.6% (`66/355`)** of passing held-back tool calls (plus `7` `r10:R6` keyword-narrowing failures caught by `keywordsNarrowedByCaller`).
- Every empty-hit retry adds +10–25 s latency and pushes Haiku + harness closer to the **100K-token 5× pricing cliff** (middle investigation rounds 2..N-1 = **72.1%–80.6%** of total spend).
- In standard chat (`std-chat-timed`), argument building is coupled inside the 31K-token Planner LLM (**1,248 ms** median TTFT, **66.0%** cost share); `find_args_enforced` fires on **80% (`12/15`)** of `find_opportunities` calls and Luna invents `untyped_naics` on **33.3%** of calls.

---

## 2. Task Output Schema

Given `(customer_message, prior_customer_message?)`, the P9 argument builder extracts structured tool arguments strictly grounded in customer text (or inherited from `prior_customer_message` on follow-up refinements):
1. `query`: clean capability/trade keywords (no customer framing filler like `"I sell"`, `"help me"`, `"where's the money"`).
2. `buyers` / `agency` & `office`: resolved federal agencies/commands/offices (`VA`, `SOCOM`, `NAVY`, `USACE Memphis District`, etc.).
3. `states`: normalized 2-letter US state codes (explicit names, abbreviations, named regions).
4. `set_asides`: explicit set-aside statuses (`SDVOSB`, `8(a)`, `HUBZone`, `WOSB`, `EDWOSB`, `SB`).
5. `solicitation_ids` / `naics` / `psc` / `ueis`: **strictly customer-typed codes/IDs only** — **0 invented codes or IDs ever**.
6. `window_months` / `since_year`: explicit time windows (`next 18 months` → `18`, `since 2019` → `2019`).
7. `companies`: named contractor / company spans when the customer asks about a specific firm.
8. `unresolved`: boolean flagging whether Mindy's deterministic code extractors left an expected entity slot empty (triggering Arm (c) `urchade/gliner_large-v2.1` on unresolved turns only).

---

## 3. Labels & Leak-Free Question-Level Splits

Strict question-level splits (identical Haiku + harness split to P8 & P10; zero inspection of held-back prompts prior to freezing this plan):

| Source | Ground-Truth Label | Train / Dev Split | Held-Back Split (Sealed) |
|---|---|---|---|
| **A. `evals/cases/search-plan.json`** (24 cases) | Frozen `gradeSearchPlan` assertions (`status`, `buyers`, `states`, `set_asides`, `horizon_hint`, `exclusions`, `required`, `not_required`, `alternatives`) | **18 non-held-out cases** | **6 `held_out: true` cases** (today's baseline: 24/24 = 100%) |
| **B. Haiku + Harness Passing Traces** (`gate-harness-2026-12-13-*`, 30 unique prompt hashes) | Grounded structured slots actually extracted & passed to passing Haiku + harness first-turn/core tools (`agency`, `state`, `set_aside`, `solicitation_id`, `typed_naics_psc`, `window_months`), plus **0 invented codes/IDs** and **PM3 Anchor Replay** | **20 unique train prompts (22 `case_id`s, 143 passing traces)** | **10 unique held-back prompts (13 `case_id`s, 55 passing traces)** |
| **C. PR #3485 `candidates.json`** (175 real-ask prompts across 28 jobs, demand-weighted by `jobs.json`) | Grounded slot extraction (explicit agency/state/set-aside/solicitation-ID/typed-NAICS-PSC/company extraction + **0 invented codes or IDs** + non-empty clean `query` for search jobs) | **119 `practice` prompts** | **56 `heldout` prompts** (2 per job across 28 jobs, demand-weighted by `jobs.json`) |
| **D. `evals/cases/ask-mindy-standard.json`** (25 cases, incl. multi-turn follow-ups) | Multi-turn slot carry-over (`follow-up-state`, `follow-up-set-asides`) & 0 invented codes/IDs | **19 train cases** | **6 `heldout-*` cases** |

---

## 4. Arms (Cheapest First)

- **Arm (a) — Haiku + Harness Anchor Today:**
  - `buildDiscoveryPlan` (`src/lib/discovery/plan.ts`, via real TS bridge) + `compileIntent` (`src/lib/chat/intent-compiler.ts`) + Haiku's saved tool arguments from the anchor traces (which inject untyped NAICS/PSC codes on `18.6%` of held-back passing calls and `31.3%` of train calls!).
- **Arm (b) — Mindy Code Alone (`buildDiscoveryPlan` + `compileIntent` + Deterministic Entity/ID/Code Extractors + Follow-Up Carry-Over):**
  - Combines Mindy's real TypeScript `buildDiscoveryPlan` (`24/24` on `search-plan.json`) and `compileIntent` with:
    1. Strict typed-only NAICS (6-digit) / PSC / solicitation-ID / UEI extractors (guaranteed **0 invented codes or IDs**).
    2. Expanded federal agency/sub-agency/military-base lookup table (e.g., `Fort Bragg`, `Fort Cavazos`, `BOP`, `Forest Service`, `State Department`, `Department of Labor`, `Department of Education`, `Treasury`) + full 50-state & region normalization.
    3. Multi-turn follow-up slot carry-over (inherits `query`, `agency`, `states` from `prior_customer_message` when the follow-up is a narrowing refinement like `"What about in Georgia?"` or `"Only show me the small business set-asides"`).
    4. Flags `unresolved = True` ONLY when deterministic code finds no agency/office/company/location in an ask that contains capitalized proper-noun spans (not sentence-initial words).
- **Arm (c) — Mindy Code + `urchade/gliner_large-v2.1` on Unresolved Spans Only:**
  - Clean-room model (verified non-Chinese base weights in `candidates.json`):
    - **`urchade/gliner_large-v2.1`** · **HF SHA:** `abd49a1f1ebc12af1be84d06f6848221cf96dcad` · **License:** `Apache-2.0` · **Base:** `microsoft/deberta-v3-large` (US/France, SHA `64a8c8eab3e352a784c658aef62be1662607476f`).
  - Invoked on CPU **only** when Arm (b) marks `unresolved = True` to recover missed `federal agency`, `government office`, `company`, or `us state or location` spans (and NEVER allowed to invent NAICS/PSC codes or solicitation IDs — code boundary guarantees 0 invented codes!).
  - Small-model keep rule: Arm (c) is kept only if it improves held-back slot extraction over Arm (b) with 0 invented codes/IDs, 0 regressions, and median latency ≤ 50 ms CPU.

---

## 5. Frozen Pass Marks (Scored Once on Held-Back)

| ID | Pass Mark | Frozen Bar |
|---|---|---|
| **PM1** | **`search-plan.json` Score & Zero Invented Codes/IDs** | `search-plan.json` score **24/24 (100%)** (`18/18` train + `6/6` held-out, ≥ today's 24/24 with 0 regressions) **AND** **0 invented NAICS/PSC codes, solicitation IDs, or UEIs** across all held-back turns (vs Anchor Haiku's `66` untyped NAICS/PSC injections on held-back traces!). |
| **PM2** | **Demand-Weighted Slot Extraction Quality (Held-Back)** | Demand-weighted slot accuracy **≥ 90.0%** across held-back Haiku + harness passing turns (`agency`, `state`, `set_aside`, `solicitation_id`, `typed_naics_psc`, `window_months`) AND **≥ 90.0%** demand-weighted slot/query quality on PR #3485 `candidates.json` held-out (`56` cases), matching or beating Arm (a) `compileIntent`+`buildDiscoveryPlan` alone. |
| **PM3** | **Anchor Replay Check (Eric, 2026-12-16)** | Replay all 55 held-back Haiku + harness traces through `scripts/eval/harness-replay.mts` (`claimViolations` + `requirementsForV2` + `keywordsNarrowedByCaller`) verifying P9's extracted args produce **0 regressions** (and **0** `keywordsNarrowedByCaller` untyped-NAICS flags!). |
| **PM4** | **Speed & Cost** | Median latency **≤ 50 ms per call on CPU**, **$0 per call** (vs ~1,248 ms Planner LLM in std chat and +10–25 s empty-hit retry rounds in Haiku + harness). |
| **PM5** | **Clean-Room Provenance** | 100% non-Chinese base weights verified to pretraining, commercial-safe license, pinned 40-char HF SHA. |

---

## 6. Recording & Artifacts

- Scored outputs will be written once to `docs/benchmarks/runs/2026-12-16/hf-p9-arguments/` (planned: `README.md` + `summary.json`), logged in `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, and recorded as `P9` in `docs/research/hf-specialist-models/candidates.json`.
