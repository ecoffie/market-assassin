# P10 Run — Ask Mindy Result Relevance Ranking & Record Pruning (Held-Back, Scored Once)

- **Date:** 2026-12-16 · **Tester:** agy (Antigravity / Gemini 4 Neon) on Mac Studio CPU
- **Frozen Plan:** [`docs/research/hf-specialist-models/ask-mindy-specialists/p10-relevance-plan.md`](../../../../research/hf-specialist-models/ask-mindy-specialists/p10-relevance-plan.md) (commit `5838edcd0`)
- **Anchor:** `claude-haiku-5-5` + Harness v2 (`85` held-back tool-result lists, `1,779` records, `588` cited across `55` passing Haiku + harness traces)
- **Wall time:** `22.4 s` · **Cost:** `$0.00` (offline CPU, 0 paid API calls, 0 DB reads)
- **Model (Arm c, ambiguous lists only):** `cross-encoder/ms-marco-MiniLM-L12-v2` · **HF SHA:** `7b0235231ca2674cb8ca8f022859a6eba2b1c968` · **License:** `Apache-2.0` · **Base:** `Microsoft MiniLM-L12-H384-uncased` (US/Germany, 33M)
- **Overall Verdict:** **NOT MET (`3/5` pass marks met: PM3, PM4, PM5 MET; PM1 and PM2 NOT MET).**
- **Small-Model Keep Rule:** **REJECT** for blanket multi-tool reranking (Arm c `0.7285` dw NDCG@10 < Arm b `0.7445` < Arm a1 native `0.7438` < Arm a2 literal `0.7761`), with a clear per-tool split: `MiniLM-L12-v2` **won on prose award descriptions (`search_past_contracts`: `0.7207 → 0.7630`, `+0.0423`)** while **exact lexical matching (`award-relevance.ts`) dominated structured office lists (`get_buying_offices`: `0.7622 → 0.9410`, `+0.1788`)**.

---

## Pass-Mark Table

| ID | Pass Mark | Frozen Bar | Arm (a1) Native | Arm (a2) Literal | Arm (b) Code | Arm (c) Code + MiniLM | Verdict |
|---|---|---|---|---|---|---|---|
| **PM1** | Demand-Weighted NDCG@10 & Beat Anchors | `dw ≥ 0.673` AND beats `a1` & `a2` (`unwt ≥ a1`) | `dw 0.7438` / `unwt 0.7671` | **`dw 0.7761`** / **`unwt 0.7845`** | `dw 0.7445` / `unwt 0.7673` | `dw 0.7285` / `unwt 0.7569` | **NOT MET** *(Arm c < a1 & a2; Arm a2 0.18ms literal won overall)* |
| **PM2** | Top-K Cited Recall & Char Pruning (`N > 10`, `n = 49`) | `recall ≥ 85.0%` AND `char_cut ≥ 25.0%` | `65.4%` (`-53.3%`) | `66.0%` (`-56.4%`) | `61.8%` (`-51.2%`) | `63.3%` (`-51.2%`) | **NOT MET** *(hard row-pruning to 10–15 drops 34–37% of cited rows)* |
| **PM3** | Anchor Replay Check (`harness-replay.mts`) | `0/55` regressions (re-ranked) | `0/55` *(pruned diag: 24/55)* | `0/55` *(pruned diag: 23/55)* | `0/55` *(pruned diag: 23/55)* | `0/55` *(pruned diag: 22/55)* | **MET** |
| **PM4** | Speed & Cost | `≤ 50 ms` CPU med, `$0` | `0.0 ms` | `0.184 ms` | `0.480 ms` | **`24.95 ms` med / `38.3 ms` p90** (`63/85` calls), `$0` | **MET** |
| **PM5** | Clean-Room Provenance | Non-Chinese base, commercial license, 40-char SHA | N/A | N/A | N/A | `ms-marco-MiniLM-L12-v2` (`Apache-2.0`, `7b023523…`, US/DE) | **MET** |

---

## Per-Tool Breakdown (Explains the Number)

| MCP Tool | Lists | Arm (a1) Native | Arm (a2) Literal (`award-relevance.ts`) | Arm (b) Code Features | Arm (c) Code + MiniLM | Takeaway |
|---|---:|---:|---:|---:|---:|---|
| `search_past_contracts` | 29 | `0.7207` | `0.7046` | `0.7489` | **`0.7630`** | **MiniLM wins (+0.0423)** on prose award descriptions |
| `get_buying_offices` | 20 | `0.7622` | **`0.9410`** | `0.7291` | `0.6913` | **Literal wins (+0.1788)**; MS-MARCO hurts structured office names |
| `find_opportunities` | 15 | **`0.7908`** | `0.7905` | `0.7639` | `0.7481` | Native `discovery/rank.ts` already strongest |
| `find_capable_contractors` | 7 | **`0.8949`** | `0.7190` | `0.8949` | `0.8949` | Native dollar-ordered rank already near-optimal |
| `get_expiring_contracts` | 5 | `0.7144` | `0.5971` | **`0.7623`** | `0.7021` | Structured domain features beat both literal & MiniLM |
| `search_sam_opportunities` | 3 | **`0.9145`** | `0.8885` | `0.9145` | `0.9145` | Native already optimal |
| `search_federal_events` | 2 | `1.0000` | `1.0000` | `1.0000` | `1.0000` | Tied |
| `search_contractors` | 2 | `0.6295` | `0.6295` | `0.6295` | `0.6295` | Tied |
| `search_agency_opps_by_office` | 1 | `0.3562` | **`0.6309`** | `0.3869` | `0.3869` | Literal wins |
| `lookup_solicitation` | 1 | `1.0000` | `1.0000` | `1.0000` | `1.0000` | Tied |

---

## Per-Job Held-Back Breakdown (Demand-Weighted by `jobs.json`)

| Job | 30-Day Demand | Lists | Arm (a1) Native | Arm (a2) Literal | Arm (b) Code | Arm (c) Code + MiniLM |
|---|---:|---:|---:|---:|---:|---:|
| `buyers-offices` | 8 | 19 | `0.6410` | **`0.6414`** | `0.6389` | `0.5635` |
| `contacts` | 8 | 13 | `0.6562` | **`0.8047`** | `0.6721` | `0.6795` |
| `action-plan` | 7 | 14 | `0.8026` | **`0.9149`** | `0.8071` | `0.8071` |
| `incumbents-competitors` | 5 | 29 | **`0.8654`** | `0.8061` | `0.8440` | `0.8596` |
| `set-asides` | 4 | 3 | `0.7308` | `0.6652` | **`0.8740`** | **`0.8740`** |
| `events` | 2 | 7 | **`0.8524`** | `0.8365` | `0.8501` | `0.8501` |

---

## Worst Misses (Arm c, NDCG@10 < 0.55 — 12 lists)

Concentrated in multi-office / broad historical searches where Haiku cited specific named offices or low-dollar targeted awards buried in 15–50 row lists:
- `fail:doe-remediation-invented-offices` (`buyers-offices`): `get_expiring_contracts` (`0.0000`, 1/18 cited), `search_past_contracts` (`0.1208` on run2, `0.4374` on run1), `get_buying_offices` (`0.3562`, 1/15 cited).
- `r10:R10` (`incumbents-competitors`): `find_capable_contractors` (`0.2641`, 2/25 cited).
- `fail:army-hvac-fort-cavazos-invented-office` (`contacts`): `find_opportunities` (`0.2641` run2, `0.3869` run1).
- `bench:B3` (`action-plan`): `search_agency_opps_by_office` (`0.3869`, 1/6 cited).

## Key Takeaway for Product Architecture

1. **Do NOT apply a blanket MS-MARCO cross-encoder across all MCP tool lists** — it degrades structured office/opportunity tables (`get_buying_offices`: `−0.25` vs literal). Scope `ms-marco-MiniLM-L12-v2` **strictly to prose award descriptions (`search_past_contracts`, `+0.0423` NDCG@10)** and MRR (P7), and use fast `0.18 ms` literal matching (`award-relevance.ts`) on `get_buying_offices`.
2. **Do NOT hard-prune long tool lists down to 10–15 rows** — that drops **34%–37%** of records Haiku actually cites and triggers **22–24/55** grounding violations in Anchor Replay. To stay below Haiku 5.5's 100K 5× cliff, prefer **P8's tool-schema pruning (`−25.8K` tok/round, `0/55` regressions)** plus lossless JSON field projection (dropping verbose metadata keys while preserving every row's ID/name/amount/date).
