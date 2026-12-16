# P8 Plan — Ask Mindy Intent & Tool-Subset Routing (Haiku + Harness Anchor)

**Status:** FROZEN (pushed before any held-back inspection or scored run) · **Date:** 2026-12-16  
**Branch:** `research/hf-specialist-models` · **Rank:** #1 in [turn-map.md](./turn-map.md)  
**Anchor (Eric, 2026-12-16):** `claude-haiku-5-5` + Harness v2 (`src/lib/ask-mindy/harness/`).

---

## 1. Why This Step Matters (Measured on Haiku + Harness)

- In `gate-harness-2026-12-13-rerun3` (63 traces), Haiku + harness sends **57,205 prompt tokens** on Round 1 whenever `onlyTools` is unset (`54/63 = 85.7%` of turns), vs **22,838 tokens** when `onlyTools: ['find_opportunities']` fires (`first_value`). Those **34,370 extra schema tokens/round** consume **80%** of Haiku 5.5's headroom below the **100K-token 5× pricing cliff** (which drives **83.1%–88.1%** of total Haiku + harness spend!).
- Across all 198 passing Haiku + harness traces, only **33 distinct tools** are ever used (median **3–4 tools/turn**).
- Today's deterministic rules (`src/lib/chat/tool-selection.ts` + `src/lib/ask-mindy/harness/requirements.ts` `TEMPLATES_V2`) miss **3/11 (27.3%)** held-out cases in `evals/cases/ask-mindy-routing.json` and lack a follow-up no-tool gate (`follow-ups` = **71/281 = 25.3%** of 30-day production job demand; 65.4% of all customer messages are later turns). In standard chat (`std-chat-timed`), the Planner LLM adds **1,248 ms** median TTFT (**2.5–3.6 s** on zero-tool turns) and **66.0%** of standard-chat cost.

---

## 2. Task Output Schema

Given `(customer_message, prior_customer_message?)`, the P8 router outputs:
1. `find_intent`: `'CURRENT_FIND' | 'KNOWN_ID' | 'HISTORICAL' | 'OTHER'` plus `{ openOnly, marketResearch, federalMarketProfile }` (drop-in compatible with `filterToolsForTurn` / `evals/cases/ask-mindy-routing.json`).
2. `job_route`: one of the canonical Mindy route families covering all 31 jobs in PR #3485 `jobs.json` plus `no_tool` (`greeting`, `off_topic`, `sled_boundary`, `followup_explain`).
3. `harness_type`: the `requirementsForV2` template type (`first_value`, `known_solicitation`, `keywords`, `event_plan`, `contact`, `recompete`, `competitor_landscape`, `competition`, `eligibility_goal`, `buyers`, `company_market`, `open_search`, `general`).
4. `offered_tools`: a compact subset of the ~60 MCP tools (plus `no_tool` = `[]`) intended to cover 100% of tools a passing Haiku + harness turn needs while dropping ≥50% of unused tool schemas.
5. `confident`: boolean indicating whether Mindy's code rules decided cleanly (when `false`, Arm (c) invokes the small clean-room model).

---

## 3. Labels & Leak-Free Question-Level Splits

Every split is strictly **by unique question (prompt hash)** — shared-prompt `case_id`s never cross splits. Held-back prompts were **not** inspected prior to freezing and pushing this plan.

| Source | Ground-Truth Label | Train / Dev Split | Held-Back Split (Sealed) |
|---|---|---|---|
| **A. Haiku + Harness Passing Traces** (`gate-harness-2026-12-13-*`, 198 passing traces, 30 unique prompt hashes across 35 `case_id`s) | Union of tools actually called in passing Haiku + harness answers for each question + anchor `harness-replay.mts` verdict/violations | **20 unique prompts (22 `case_id`s):** `bench:B1`, `bench:B4`+`B4S`, `bench:B5`, `bench:B6`, `bench:B7`, `r10:R1`–`R9`, `traj:find-i-sell-to-buyer`, `traj:find-wheres-the-money`, `traj:find-cyber-socom-no-clearance-ask`, `traj:historical-lookup-first`, `traj:known-id-goes-to-lookup`, `fail:i-sell-find-before-sam-search`, `fail:scope-summary-document-paging-repeat` | **10 unique prompts (13 `case_id`s):** `bench:B2`, `bench:B3`, `r10:R10`, `traj:find-who-buys`, `fail:army-hvac-fort-cavazos-*` (2), `fail:doe-remediation-*` (2), `fail:hubzone-texas-missed-incumbent-and-end-date`, `fail:nasa-fire-protection-*` (3), `fail:va-medical-staffing-missed-incumbent` |
| **B. `evals/cases/ask-mindy-routing.json`** (32 cases) | Frozen `expect` (`intent`, `openOnly`, `marketResearch`, `federalMarketProfile`, `offered`, `not_offered`, `removed`) | **21 non-held-out cases** | **11 `held_out: true` cases** (today's baseline: 8/11) |
| **C. PR #3485 `candidates.json`** (175 real-ask prompts across 28 jobs) | Job label from `jobs.json` → required job tool-family coverage, **demand-weighted by `jobs.json`** | **119 `practice` prompts** | **56 `heldout` prompts** (2 per job across all 28 jobs) |
| **D. `evals/cases/ask-mindy-standard.json`** (25 cases, incl. multi-turn follow-ups & conversation) | Frozen routing expectations (`first_tool`, `not_called`, `no_tools`, `max_calls`) | **19 train cases** (incl. `follow-up-state`, `follow-up-set-asides`, `follow-up-why-first`, `greeting`, `off-topic-weather`) | **6 `heldout-*` cases** |

*Demand weighting:* Every per-job metric is weighted by `demand.first + demand.later` from PR #3485 `docs/benchmarks/research-coverage/jobs.json` (total 281 across 31 jobs). Unweighted totals are also reported alongside demand-weighted totals.

---

## 4. Arms (Cheapest First)

- **Arm (a) — Haiku + Harness Anchor Today:**
  - `filterToolsForTurn` (`src/lib/chat/tool-selection.ts`) + `requirementsForV2` (`src/lib/ask-mindy/harness/requirements.ts`).
  - Offers `['find_opportunities']` on `first_value` only; offers all ~60 MCP tools on all other turns.
- **Arm (b) — Mindy Code Alone (Rules + Compact Job Tool-Bundles + Follow-Up No-Tool Gate):**
  - Deterministic, domain-structured upgrades built strictly on Train Splits A/B/C/D:
    1. **No-tool gate** for greetings, off-topic asks, SLED-only boundary asks, and explanation/meta follow-ups (`"why did you..."`, `"explain..."`, `"summarize..."` on a prior answer) → `offered_tools = []`.
    2. **Expanded structural `CURRENT_FIND` rules** (e.g., capability + federal/agency/base/state/buying verb without `OTHER_ASK_SIGNAL`, generalizable across trades without memorizing held-out phrasing).
    3. **Job-to-tool-bundle router:** Maps each detected job/template to a compact, high-recall bundle (1–22 tools out of ~60, combining core + supporting tools observed in train passing Haiku + harness traces plus deterministic job dependencies). Marks `confident = false` when no specific job rule fires (`general` fallback) or when `CURRENT_FIND` vs `OTHER` is ambiguous.
- **Arm (c) — Mindy Code + Small Clean-Room Model on Ambiguous Turns Only:**
  - Invoked **only** when Arm (b) returns `confident = false` (never slows down or alters high-confidence code decisions).
  - Clean-room model (verified non-Chinese base weights in `candidates.json`):
    - **`answerdotai/ModernBERT-base`** (`Apache-2.0`, 149.6M, US/France, trained from scratch, HF SHA `8949b909ec900327062f0ebf497f51aef5e6f0c8`, cached locally).
    - **Sub-arm (c1) Frozen-encoder kNN / Logistic head on CPU:** Mean-pooled ModernBERT-base embeddings + L2-regularized multinomial logistic / cosine-kNN classifier fit on Train Splits (A+B+C+D) for (i) `job_route` (selecting the union of top-2 predicted job bundles on ambiguous turns for high recall) and (ii) `CURRENT_FIND` vs `OTHER` binary disambiguation.
    - **Sub-arm (c2) Fine-tuned ModernBERT-base head (only if c1 leaves headroom on train CV):** Light 3-epoch fine-tune on Train Splits only, evaluated on CPU (`max_length=96`) to verify latency ≤ 50 ms.
  - Small-model keep rule: Arm (c) earns its place only if it improves held-back quality over Arm (b) with 0 regressions and stays within the ≤ 50 ms CPU latency bar.

---

## 5. Frozen Pass Marks (Scored Once on Held-Back)

| ID | Pass Mark | Frozen Bar |
|---|---|---|
| **PM1** | **Haiku + Harness Passing-Turn Tool Coverage** | Predicted `offered_tools` covers **≥ 95.0%** of tool calls used by passing Haiku + harness answers on the held-back Haiku split (both demand-weighted and unweighted), AND **≥ 95.0%** demand-weighted job tool-family coverage on `candidates.json` held-out (56 cases). |
| **PM2** | **Routing & Standard-Chat Zero Regression** | **21/21 (100%)** on non-held-out `ask-mindy-routing.json`; **0 regressions** on the 8/11 passing `ask-mindy-routing` held-out cases (overall **≥ 8/11**); **0 regressions** on `ask-mindy-standard.json` held-out routing assertions (6 cases). |
| **PM3** | **Anchor Replay Check (Eric, 2026-12-16)** | Replay every held-back Haiku + harness trace through `scripts/eval/harness-replay.mts` (`claimViolations` + `requirementsForV2` / `loop`) with P8's `harness_type` and `offered_tools` swapped in (saved tool results, $0, 0 paid calls). **0 regressions** on harness checks or grader verdicts on any turn. |
| **PM4** | **Speed, Cost & Schema-Token Savings** | Median latency **≤ 50 ms/call on CPU**, **$0/call**, AND reduces median offered tool catalog on non-`first_value` held-back Haiku + harness turns by **≥ 50%** (from ~60 tools to ≤ 30 tools, saving **≥ 17,000 prompt tokens/round** off the 57.2K Round 1 base prompt). |
| **PM5** | **Clean-Room Supply-Chain Provenance** | 100% non-Chinese base weights verified to pretraining, commercial-safe license, pinned 40-char HF SHA. |

---

## 6. Recording & Artifacts

- Scored outputs will be written once to `docs/benchmarks/runs/2026-12-16/hf-p8-routing/` (`README.md` + `summary.json`), logged in `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, and recorded as `P8` in `docs/research/hf-specialist-models/candidates.json`.
- Zero production code or feature flags are modified in this research branch.
