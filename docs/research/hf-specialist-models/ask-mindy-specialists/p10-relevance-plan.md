# P10 Plan — Ask Mindy Result Relevance Ranking & Record Pruning (Haiku + Harness Anchor)

**Status:** FROZEN (pushed before any held-back inspection or scored run) · **Date:** 2026-12-16  
**Branch:** `research/hf-specialist-models` · **Rank:** #2 in [turn-map.md](./turn-map.md)  
**Anchor (Eric, 2026-12-16):** `claude-haiku-5-5` + Harness v2 (`src/lib/ask-mindy/harness/`).

---

## 1. Why This Step Matters (Measured on Haiku + Harness)

- Across 252 Haiku + harness traces (`gate-harness-2026-12-13-*`), **60.0% (4,870 / 8,120)** of all records returned by MCP tools are **never cited** in the final answer (`search_idv_contracts` 93–99.7% unused, `find_capable_contractors` 73–82%, `get_expiring_contracts` 62–72%, `get_buying_offices` 64–74%, `search_past_contracts` 44–64%; median rank of cited records = **6.0**, up to 12–21 on IDVs/awards).
- Raw tool JSON adds **+20,536 to +145,000 tokens** per turn (`48,232` median / `132,293` p90 chars/turn), pushing **33.3%–34.9%** of Haiku + harness turns across Haiku 5.5's **100K-token 5× pricing cliff** — which accounts for **83.1%–88.1% of total Haiku + harness spend** (`rerun3`: `$1.90 / $2.28`, `confirm4`: `$1.04 / $1.18`).
- In standard chat (`std-chat-timed`), `search_past_contracts` returns median **100 rows (83,474 chars)** with cited records buried at median rank **38.0/100**, and `gpt-4o` `get_expiring_contracts` hit **200,000-char truncation 3/3 times**.

---

## 2. Labels & Leak-Free Question-Level Splits

Labels come strictly from **passing Haiku + harness answers** (`gate-harness-2026-12-13-*`). For every tool call returning `N >= 4` records where at least one record was cited and at least one was uncited (`0 < cited < N`), each record `i` gets binary relevance `y_i = 1` if cited in the passing Haiku + harness final answer (matched by solicitation number, notice ID, PIID, award ID, UEI, contact email/phone, office code, title, or company/office name) else `y_i = 0`.

Split is strictly **by unique question (prompt hash)** — identical to P8, zero overlap, zero inspection of held-back records prior to freezing this plan:

| Split | Unique Questions (`case_id`s) | Scorable Lists (`N >= 4`, mixed) | Candidate Records | Cited (`y=1`) |
|---|---:|---:|---:|---:|
| **Train / Dev** (`TRAIN_HAIKU_IDS`) | 16 (22 `case_id`s) | **158** | **2,652** | 997 (37.6%) |
| **Held-Back (Sealed)** (`HELDBACK_HAIKU_IDS`) | 10 (13 `case_id`s, 12 with lists) | **85** | **1,779** | 588 (33.1%) |

*Demand weighting:* Every per-list metric is weighted by the question's `jobs.json` 30-day demand (`demand.first + demand.later`). Both demand-weighted and unweighted metrics are reported.

---

## 3. Arms (Cheapest First)

- **Arm (a) — Haiku + Harness Anchor Today:**
  - **Arm (a1) Native tool order:** Exact record order returned by Mindy's MCP tools today (`rank = 0..N-1`), unpruned.
  - **Arm (a2) Literal `award-relevance.ts` matcher:** Mindy's `requirementTerms` + stemmed substring match (`src/lib/mrr/award-relevance.ts`) over record title/description/agency/office/vendor fields, ties broken by native order.
- **Arm (b) — Mindy Code Alone (Structured Domain Feature Ranker):**
  - Deterministic, <1 ms CPU linear/feature scorer fit strictly on Train (158 lists) using:
    1. Native tool rank prior (`1 / (1 + rank)` and log-rank).
    2. Lexical query-term overlap (IDF/BM25-weighted match on title/description, agency/sub-agency, office, state/city, set-aside, NAICS/PSC, contractor name).
    3. Structured substance features (log dollar obligation/award value, presence of named entity/ID/description, recency/window signals).
  - Flags a list as `ambiguous = True` when `N >= 8` and lexical score variance/separation is weak (where semantic phrasing may differ from literal query tokens).
- **Arm (c) — Mindy Code + `cross-encoder/ms-marco-MiniLM-L12-v2` on Ambiguous Lists Only:**
  - Clean-room model (verified non-Chinese base weights in `candidates.json`):
    - **`cross-encoder/ms-marco-MiniLM-L12-v2`** · **HF SHA:** `7b0235231ca2674cb8ca8f022859a6eba2b1c968` · **License:** `Apache-2.0` · **Base:** `Microsoft MiniLM-L12-H384-uncased` (US/Germany, 33M params).
    - Measured CPU latency on Apple M4 Max: **44.2 ms** per 15-record batch (`2.95 ms/record`, `max_length=96`).
  - Runs on CPU **only** on lists where Arm (b) marks `ambiguous = True` (scoring up to top-25 code-shortlisted candidates per list so latency stays ≤ 50 ms), blending cross-encoder logit with Arm (b)'s structured score (blend weight tuned strictly on Train 158 lists!).
  - Small-model keep rule: Arm (c) is kept only if it beats Arm (b) on held-back demand-weighted NDCG@10 with 0 Anchor Replay regressions and median latency ≤ 50 ms CPU.

---

## 4. Frozen Pass Marks (Scored Once on Held-Back)

| ID | Pass Mark | Frozen Bar |
|---|---|---|
| **PM1** | **Ranking Quality (P7 NDCG@10 Bar & Beat Anchor)** | Demand-weighted **NDCG@10 ≥ 0.673** (P7's `MiniLM-L12-v2` bar) **AND** beats both Arm (a1) native order and Arm (a2) literal `award-relevance.ts` on held-back demand-weighted NDCG@10 (with unweighted NDCG@10 ≥ Anchor). |
| **PM2** | **Top-K Recall & Payload Pruning** | Pruning long lists (`N > 10`) to `K = min(15, max(10, ceil(0.6 * N)))` preserves **≥ 85.0%** of cited records on pruned lists while cutting serialized record characters by **≥ 25%** (reducing prompt bloat toward Haiku's 100K 5× cliff). |
| **PM3** | **Anchor Replay Check (Eric, 2026-12-16)** | Replay all 55 held-back Haiku + harness traces through `scripts/eval/harness-replay.mts` (`claimViolations` + `requirementsForV2` / `loop`) with P10's re-ranked tool records swapped into `result_excerpt` (saved tool results, $0, 0 paid calls). **0 regressions** on harness checks or grader verdicts on any turn. *(Also report pruned-top-K `claimViolations` replay diagnostically so Builder knows exact pruning safety margin.)* |
| **PM4** | **Speed & Cost** | Median latency **≤ 50 ms per tool-call list on CPU**, **$0 per call**. |
| **PM5** | **Clean-Room Supply-Chain Provenance** | 100% non-Chinese base weights verified to pretraining, commercial-safe license, pinned 40-char HF SHA. |

---

## 5. Recording & Artifacts

- Scored outputs will be written once to `docs/benchmarks/runs/2026-12-16/hf-p10-relevance/` (planned: `README.md` + `summary.json`), logged in `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, and recorded as `P10` in `docs/research/hf-specialist-models/candidates.json`.
