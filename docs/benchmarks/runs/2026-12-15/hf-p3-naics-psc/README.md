# P3 Results: Self-Supervised NAICS/PSC Auditor (2026-12-15)

**Verdict:** **NOT MET (`0/4` standalone candidate arms passed all four frozen pass marks PM1–PM4).**
**Frozen plan commit (pushed BEFORE any blind scoring):** `bfae7219fb6a2e1f50dd5eb0034850f48bdf8f2a` (`docs/research/hf-specialist-models/p3-plan.md`).
**Ledger bar reference:** `docs/benchmarks/GOVCON-BENCH-LEDGER.md` lines 137–141 (`fresh-v3`: `record-checks.ts` v2/v3 on `main` = `4/10` caught, `2/54` false alarms, `~4%` weighted recall over `900`).
**Hardware & Cost:** Mac Studio Apple M4 Max (16-core CPU, 40-core GPU, 48 GB RAM), offline MPS `bfloat16` training + unbatched single-record CPU inference, `caffeinate -dims`, **`$0.00`** (`0` GPU rentals, `0` paid API calls).

---

## 1. BigQuery Read-Only Export Summary (Saved Outside Repo)

Approved by Eric (2026-12-15 22:34Z): one read-only BigQuery export (`<= 100 GB` guardrail). Raw exports live under `~/benchmark-runs/p3-awards-fy18-25/` (never committed).

| Export | SQL | Dry-Run Bytes | Actual Bytes Processed | Rows | Window | Output SHA256 (outside repo) |
|---|---|---:|---:|---:|---|---|
| Awards FY18–25 | `scripts/research/hf-specialist-models/p3_export.sql` | `14,594,921,479` (`14.59 GB`) | `14,594,921,479` (billed `14,595,129,344`) | `42,438,485` (`42,435,865` NAICS, `42,438,344` PSC) | `FY2018–FY2025` strictly (`min=2018`, `max=2025`; FY2026 excluded) | `49a21075d2c2bbc4d89cf37ce8e39881a73e024769e8361bfc7dcec58a03133a` (`awards_fy18_25.parquet`, `1.29 GB`) |
| Pair counts | `scripts/record-errors-eval/cooccur/pair-counts.sql` | `3,962,553,276` (`3.96 GB`) | `3,962,553,276` (billed `3,962,568,704`) | `97,768` `(naics, psc)` pairs | `FY2021–FY2025` strictly | `6ac2394642402fb593625a953261882a901436bd59ba12b5fe00498e1db6b069` (`pair-counts.csv`, `1.3 MB`) |

Export wall times: `p3_export.sql` query `29.14 s` + BigQuery Storage stream `50.88 s`; `pair-counts.sql` `~2 s`. Columns strictly limited to `award_id`, `fiscal_year`, `description`, `naics_code`, `naics_description`, `psc_code`, `psc_description`, `awarding_office` (no recipient names, no people, no UEIs).

---

## 2. Frozen Pass Marks — Pooled Blind Score (`360` Scored: `54` Code Errors, `293` Clean, `13` Non-Code-Only)

Thresholds were selected strictly on Dev (`labels.json` + `fresh-labels.json`, `39` code errors / `71` clean), frozen in `p3-plan.md` (`bfae7219fb6a2e1f50dd5eb0034850f48bdf8f2a`), and scored ONCE on the three blind FY2026 sets (`fresh-v3`, `fresh-v4`, `heldout`).

| Arm | Model / Provenance | Train Wall Time | PM1 Recall (`>= 50%`) | PM2 False Alarms (`< 5%`) | PM3 Beats Bar (`>29` & `<=2` FA) | PM4 CPU Latency (`<= 50 ms`) | Meets P3? |
|---|---|---:|---|---|---|---|---|
| **Arm 1 (Bar — code rules)** | `src/lib/usaspending/record-checks.ts` (`record-checks-v3` on `main`, code rules) | `0 s` | `29/54` (`53.7%`) PASS | `2/293` (`0.7%`) PASS | — (bar) | `0.005 ms` PASS | *(bar)* |
| **Arm 1 (Bar — all issues)** | `src/lib/usaspending/record-checks.ts` (`record-checks-v3`, any issue) | `0 s` | `29/54` (`53.7%`) PASS | `2/293` (`0.7%`) PASS | — (bar) | `0.005 ms` PASS | *(bar)* |
| **Arm 2 (Pair counts)** | `scripts/record-errors-eval/cooccur/score-rare-pairs.mts` (`share<0.02, seen<=25`) | `2 s` | **`11/54` (`20.4%`) FAIL** | **`11/293` (`3.8%`) PASS** | **FAIL** | **`0.0001 ms` PASS** | **NO (2/4)** |
| **Arm 3 (TF-IDF Linear)** | TF-IDF `120k` unigrams+bigrams → independent NAICS (`1,205`) & PSC (`2,559`) logistic regression (`42.4M` FY18–25 awards; `top1>=0.15 & (p<0.003 OR r>15)`) | `1,666.7 s` (`27m 47s`) | **`13/54` (`24.1%`) FAIL** | **`26/293` (`8.9%`) FAIL** | **FAIL** | **`0.049 ms` PASS** | **NO (1/4)** |
| **Arm 4a (ModernBERT-base 303k)** | `answerdotai/ModernBERT-base` (`Apache-2.0`, HF SHA `8949b909ec90`, US/FR clean-room, `303,097` stratified FY18–24, 3 ep; `top1>=0.15 & (p<0.0005 OR r>20)`) | `2,977.9 s` (`49m 38s`) | **`16/54` (`29.6%`) FAIL** | **`58/293` (`19.8%`) FAIL** | **FAIL** | **`27.19 ms` mean (`25.42 ms` med) PASS** | **NO (1/4)** |
| **Arm 4b (ModernBERT-base 685k)** | `answerdotai/ModernBERT-base` (`Apache-2.0`, HF SHA `8949b909ec90`, scaled to `685,151` stratified FY18–24, 2 ep; `top1>=0.15 & (p<0.002 OR r>30)`) | `4,273.2 s` (`71m 13s`) | **`17/54` (`31.5%`) FAIL** | **`41/293` (`14.0%`) FAIL** | **FAIL** | **`26.05 ms` mean (`24.91 ms` med) PASS** | **NO (1/4)** |

### Pre-Registered Non-Gating Diagnostics

| Diagnostic | Caught (54) | Recall | FA (293) | FPR | CPU Latency | Notes |
|---|---:|---:|---:|---:|---:|---|
| `Arm 3 ablation (p < 0.002, no top1 gate)` | `11/54` | `20.4%` | `27/293` | `9.2%` | `0.049 ms` | Strictly worse than primary Arm 3 |
| `Hybrid: Arm 1 code OR Arm 3` | `35/54` | `64.8%` | `28/293` | `9.6%` | `0.054 ms` | `+6` net new catches vs bar, `+26` FA (PM2 FAIL) |
| `Hybrid: Arm 1 code OR Arm 4a` | `37/54` | `68.5%` | `60/293` | `20.5%` | `27.195 ms` | `+8` net new catches vs bar, `+58` FA (PM2 FAIL) |
| `Hybrid: Arm 1 code OR Arm 4b` | `38/54` | `70.4%` | `43/293` | `14.7%` | `26.055 ms` | `+9` net new catches vs bar (`+8` on unseen `fresh-v3+v4`), `+41` FA (PM2 FAIL) |

---

## 3. Per-Set Breakdown (`fresh-v3`, `fresh-v4`, `heldout`)

Small sets move rates sharply; reporting every set separately also distinguishes strictly unseen draws (`fresh-v3`, `fresh-v4`) from `heldout` (which `record-checks.ts` v2 was tuned on in PR #3221 — ledger lines 107, 115–116).

| Arm | `fresh-v3` (`10` err / `54` clean) | `fresh-v4` (`19` err / `125` clean) | `heldout` (`25` err / `114` clean) | Strictly Unseen Pooled (`fresh-v3+v4`: `29` err / `179` clean) |
|---|---|---|---|---|
| **Arm 1 (`record-checks.ts` bar)** | `4/10` (`40.0%`) · `2/54` (`3.7%` FA) | `3/19` (`15.8%`) · `0/125` (`0.0%` FA) | `22/25` (`88.0%`) · `0/114` (`0.0%` FA) *(v2 tuned)* | `7/29` (`24.1%`) · `2/179` (`1.1%` FA) |
| **Arm 2 (Pair counts)** | `4/10` (`40.0%`) · `1/54` (`1.9%` FA) | `2/19` (`10.5%`) · `2/125` (`1.6%` FA) | `5/25` (`20.0%`) · `8/114` (`7.0%` FA) | `6/29` (`20.7%`) · `3/179` (`1.7%` FA) |
| **Arm 3 (TF-IDF Linear, 42.4M)** | `4/10` (`40.0%`) · `3/54` (`5.6%` FA) | `4/19` (`21.1%`) · `8/125` (`6.4%` FA) | `5/25` (`20.0%`) · `15/114` (`13.2%` FA) | `8/29` (`27.6%`) · `11/179` (`6.1%` FA) |
| **Arm 4a (`ModernBERT-base` 303k)** | `2/10` (`20.0%`) · `10/54` (`18.5%` FA) | `5/19` (`26.3%`) · `18/125` (`14.4%` FA) | `9/25` (`36.0%`) · `30/114` (`26.3%` FA) | `7/29` (`24.1%`) · `28/179` (`15.6%` FA) |
| **Arm 4b (`ModernBERT-base` 685k)** | `4/10` (`40.0%`) · `5/54` (`9.3%` FA) | **`6/19` (`31.6%`)** · `10/125` (`8.0%` FA) | `7/25` (`28.0%`) · `26/114` (`22.8%` FA) | **`10/29` (`34.5%`)** · `15/179` (`8.4%` FA) |
| *Diag: `Arm 1 OR Arm 4b`* | `6/10` (`60.0%`) · `7/54` (`13.0%` FA) | `9/19` (`47.4%`) · `10/125` (`8.0%` FA) | `23/25` (`92.0%`) · `26/114` (`22.8%` FA) | `15/29` (`51.7%`) · `17/179` (`9.5%` FA) |

---

## 4. Encoder Validation Curve & Scale-Up Decision (`FY2025` Held-Out Validation)

| Run | Train Slice (FY18–24) | Epoch | FY25 Strat Loss (`32,511`) | FY25 Strat N Top-1 / Top-5 | FY25 Strat P Top-1 / Top-5 | FY25 Random Loss (`15,000`) | FY25 Rand N / P Top-1 |
|---|---|---:|---:|---|---|---:|---|
| Arm 4a | `303,097` | `0.5` | `7.6257` | `27.5% / 50.2%` | `29.9% / 50.4%` | — | — |
| Arm 4a | `303,097` | `1.0` | `6.7577` | `32.2% / 57.0%` | `35.8% / 57.2%` | `4.0423` | `48.2% / 61.7%` |
| Arm 4a | `303,097` | `2.0` | `6.0579` | `37.6% / 63.3%` | `42.2% / 62.8%` | `3.6980` | `48.0% / 66.2%` |
| Arm 4a | `303,097` | `3.0` | `5.9780` | `38.7% / 64.5%` | `43.3% / 63.4%` | `3.5626` | `50.2% / 67.3%` |
| Arm 4b | `685,151` | `0.5` | `6.8263` | `31.2% / 56.0%` | `35.7% / 56.4%` | — | — |
| Arm 4b | `685,151` | `1.0` | `5.9892` | `36.7% / 63.7%` | `41.9% / 63.1%` | `3.0779` | `52.3% / 68.2%` |
| Arm 4b | `685,151` | `1.5` | `5.6590` | `39.9% / 66.4%` | `45.2% / 65.6%` | — | — |
| Arm 4b | `685,151` | `2.0` | **`5.5529`** | **`40.7% / 67.5%`** | **`46.0% / 66.3%`** | **`2.8279`** | **`56.8% / 70.0%`** |

Scaling from `303k` → `685k` rows (chosen over `ModernBERT-large` because `large` would breach `<= 50 ms` CPU latency and worsen overfitting) improved **every** metric: FY25 stratified loss (`-0.425`), FY25 random loss (`-0.735`), pooled blind catches (`16 → 17`), strictly unseen `fresh-v3+v4` catches (`7 → 10`), and cut blind false alarms by `29%` (`58 → 41`).

---

## 5. "Explain the Number" — Why Pure Self-Supervised Auditing Failed P3

1. **Systemic historical mislabeling ("The Self-Supervised Trap"):** Historical FY2018–2025 USAspending awards contain millions of systematically wrong vehicle-default codes (`2.66M` DLA meat orders under `NAICS 311812` Commercial Bakeries, DLA tactical gear under `PSC 4220`, USDA Forest Service incident procurement under `PSC F003`). Any model trained self-supervised on historical `(description -> code)` learns those systematic errors as ground truth with `0.50–0.99` confidence. That caps standalone self-supervised recall around `~30–35%` even when the encoder catches `2×` more novel errors than `record-checks.ts` on `fresh-v4` (`6/19` vs `3/19`).
2. **Defensible neighboring codes vs true errors:** Self-supervised `P(code | description)` penalizes legitimate neighboring codes (e.g., `NAICS 511210` Software Publishers vs `541519` Other Computer Related Services; `PSC 2915` Engine Fuel Components vs `2940` Engine Filters) alongside genuinely wrong codes. That drove blind FPR to `8.9%` (Arm 3) and `14.0%` (Arm 4b), well above the `< 5%` PM2 bar—especially on `heldout` (`13.2%–22.8%` FA), whose clean pool was enriched with hard edge-case records originally flagged by Haiku and v1 rules.
3. **Which method won head-to-head?** Among the three new families:
   - **Small encoder (`ModernBERT-base` 685k, `26.1 ms` CPU)** achieved the highest recall (`31.5%` pooled; `34.5%` on strictly unseen `fresh-v3+v4`, doubling `record-checks.ts` on `fresh-v4` `6/19` vs `3/19`),
   - **TF-IDF linear (`42.4M` awards, `0.049 ms` CPU)** was `530×` faster with lower FPR (`8.9%` vs `14.0%`) at `24.1%` recall (`27.6%` on unseen `fresh-v3+v4`),
   - **Pair-count rule (`0.0001 ms` CPU)** was the only candidate under `< 5%` FPR (`3.8%`), but caught only `20.4%` (`11/54`) because vehicle-default wrong codes typically carry a common `(NAICS, PSC)` pair.
4. **Recommendation:** Do **not** ship any standalone P3 self-supervised model as a live Mindy warning gate (`NOT MET`). If revisited later, any follow-up would need (a) **code-family / 2-digit-sector / PSC-group distance gating** (flagging only cross-domain mismatches, never neighboring codes) and (b) **combining with deterministic rules** (`record-checks.ts` catches systemic DLA/USDA defaults; an encoder catches one-off no-telltale-word errors).

## Artifacts
- `docs/benchmarks/runs/2026-12-15/hf-p3-naics-psc/summary.json` — full machine-readable metrics, pass marks, export provenance, validation curves, and wall times.
- `docs/benchmarks/runs/2026-12-15/hf-p3-naics-psc/per-record.json` — per-record scores for all `360` blind labelled records ONLY (zero raw export rows).
