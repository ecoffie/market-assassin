# P3 Plan: Self-Supervised NAICS/PSC Auditor (Frozen 2026-12-15, Before Any Blind Scoring)

## Objective
Test whether models trained self-supervised on historical FY2018–FY2025 federal contract awards (`description -> NAICS / PSC`) can catch far more wrong NAICS/PSC codes on unseen FY2026 award records than Mindy's deterministic rules (`src/lib/usaspending/record-checks.ts` on `main`), without raising false alarms and while staying fast enough to run on CPU on every award Mindy shows (`$0`, Mac Studio Apple M4 Max only).

## BigQuery Export & Guardrails (Read-Only, Outside Repo)
Approved by Eric (2026-12-15 22:34Z): one read-only BigQuery export (`<= 100 GB` dry-run guardrail), stored outside the repository under `~/benchmark-runs/p3-awards-fy18-25/` (never committed).

| Export | SQL | Dry-Run Bytes | Actual Bytes Processed | Rows | Window | Output SHA256 (outside repo) |
|---|---|---:|---:|---:|---|---|
| Awards (FY18–25) | `scripts/research/hf-specialist-models/p3_export.sql` | `14,594,921,479` (`14.59 GB`) | `14,594,921,479` (billed `14,595,129,344`) | `42,438,485` (`42,435,865` NAICS, `42,438,344` PSC) | `FY2018–FY2025` strictly (`min=2018`, `max=2025`; FY2026 excluded) | `49a21075d2c2bbc4d89cf37ce8e39881a73e024769e8361bfc7dcec58a03133a` (`awards_fy18_25.parquet`, `1.29 GB` zstd) |
| Pair counts | `scripts/record-errors-eval/cooccur/pair-counts.sql` | `3,962,553,276` (`3.96 GB`) | `3,962,553,276` (billed `3,962,568,704`) | `97,768` `(naics, psc)` pairs | `FY2021–FY2025` strictly | `6ac2394642402fb593625a953261882a901436bd59ba12b5fe00498e1db6b069` (`pair-counts.csv`, `1.3 MB`) |

- **Grain & columns (`p3_export.sql`):** Contracts only (`STARTS_WITH(award_id, 'CONT_')`), deduplicated on `txn_id`, one base (earliest `action_date`, `txn_id` tie-break) row per `award_id`. Columns exported: `award_id`, `fiscal_year`, `description`, `naics_code`, `naics_description`, `psc_code`, `psc_description`, `awarding_office` ONLY (no recipient names, no people, no UEIs).
- **Combined dry-run bytes:** `18.56 GB` (`< 100 GB` guardrail).

## Evaluation Sets (Existing Hand Labels; All FY2026; Untouched)
- **Dev (threshold selection ONLY):**
  - `scripts/record-errors-eval/labels.json` (`t3`, SHA256 `2e6c22d439e73c0437739925439538cf27bb4c9132305e3b49eba6b63fb0a9da`): `48` scored (`17` code errors, `11` non-code-only errors, `20` clean).
  - `scripts/record-errors-eval/fresh-labels.json` (`fresh`, SHA256 `eb88c2a4e5397058fa47c1aa6ad7cf3fedba9f83568a743a34b7c84a4542de33`): `78` scored (`22` code errors, `5` non-code-only errors, `51` clean).
  - **Dev pooled:** `126` scored (`39` code errors, `16` non-code-only errors, `71` clean).
- **Blind (scored ONCE at the frozen dev-picked thresholds below AFTER this plan is pushed; never inspected to tune anything):**
  - `scripts/record-errors-eval/fresh-v3-labels.json` (SHA256 `af9b1e4686578049a6e94aabdeba75d9f7a31b58139921af62382ef49195862b`).
  - `origin/main:scripts/record-errors-eval/fresh-v4-labels.json` (SHA256 `dc5c4e6638cc07804ac6fb12787a8e92c184a4a86ce41c1acad6544f72cf49f5`; read directly from `origin/main` without modifying the branch's label files).
  - `scripts/record-errors-eval/heldout-labels.json` (SHA256 `4fefa4971c04042ba13ce4fb825ab8fc12fefc3014b4ec801b308a98c76f194a`).
- **Scoring definitions:**
  - Excluded cases (`excluded` truthy or `status === 'excluded'`) are omitted, matching `scripts/record-errors-eval/score-checks-by-rule.mts`.
  - **Code error:** `errors.some(e => e.field === 'codes' || e.field === 'naics' || e.field === 'psc')` (matching `score-rare-pairs.mts`).
  - **Catch:** a labelled code error that the method flags.
  - **False alarm:** a clean record (`errors.length === 0`) that the method flags.
  - **Unknown codes / empty vocab:** codes unseen or with `< 5` training awards (or descriptions with `0` in-vocab tokens in Arm 3; unseen PSCs in Arm 2) are treated as `unknown`, never an alarm (rule 5).
  - **Input mapping:** exact `toInput` mapping from `scripts/record-errors-eval/score-checks-by-rule.mts`.
  - **Ledger bar reference:** `docs/benchmarks/GOVCON-BENCH-LEDGER.md` lines 137–141 (`fresh-v3`: `record-checks.ts` v2/v3 on `main` = `4/10` caught, `2/54` false alarms, `~4%` weighted recall over `900`).

## Arms, Provenance & Frozen Dev-Picked Thresholds (Cheapest First)

| Arm | Method / Model | Provenance / License / HF SHA | Training Data & Wall Time | Frozen Decision Rule (Picked on Dev) | Dev Caught (39) | Dev FA (71) | Dev CPU Latency |
|---|---|---|---|---|---:|---:|---:|
| **Arm 1 (Bar)** | `src/lib/usaspending/record-checks.ts` (`record-checks-v3`, identical to `main`) | Deterministic TS rules | None (tuned on `t3`, `fresh`, `heldout`) | Primary bar: code rules (`field in {codes,naics,psc}`). All-issues (`issues.length > 0`) also reported. | `29/39` (`74.4%`) code-only (`31/39` all) | `0/71` (`0.0%`) | `0.0045 ms` |
| **Arm 2** | Rare `(NAICS, PSC)` pair rule (`score-rare-pairs.mts`) | Deterministic lookup on `pair-counts.csv` | `97,768` pairs from FY21–25 (`2s` BQ) | `seen <= 25 AND seen / psc_total < 0.02` (best on `score-rare-pairs.mts` grid with dev FPR `< 5%`) | `6/39` (`15.4%`) | `1/71` (`1.4%`) | `0.0005 ms` |
| **Arm 3** | TF-IDF (`120k` unigrams+bigrams on `description`) → two independent multinomial logistic regression models (NAICS `1,205` classes, PSC `2,559` classes) | PyTorch `EmbeddingBag` + AdamW (no pretrained weights) | All `42,438,485` FY18–25 awards, `2` epochs (`1,666.7s` = `27m 47s` incl. `22.0s` vocab) | Flag if known NAICS has `top1_p >= 0.15` and (`p < 0.003` OR `rank > 15`), OR same for PSC. *(Ablation: pure `p < 0.002` logged non-gating.)* | `8/39` (`20.5%`, `3` new vs Arm 1) | `2/71` (`2.8%`) | `0.048 ms` |
| **Arm 4a (Base)** | `answerdotai/ModernBERT-base` (shared encoder + dual NAICS/PSC heads) | **Apache-2.0** · Base: ModernBERT from scratch (Answer.AI + LightOn, US/France; clean-room non-Chinese) · HF SHA `8949b909ec900327062f0ebf497f51aef5e6f0c8` | `303,097` code-stratified FY18–24 awards (`1,188` NAICS, `2,482` PSC, max PSC share `0.12%`, max NAICS share `0.25%`), `3` epochs (`2,977.9s` = `49m 38s`), FY25 val (`32,511` strat + `15,000` rand) | Flag if known NAICS has `top1_p >= 0.15` and (`p < 0.0005` OR `rank > 20`), OR same for PSC. | `14/39` (`35.9%`, `5` new vs Arm 1) | `2/71` (`2.8%`) | `25.3 ms` mean (`23.3 ms` med) |
| **Arm 4b (Scaled)** | `answerdotai/ModernBERT-base` (same model, scaled data) | Same (`Apache-2.0`, HF SHA `8949b909ec900327062f0ebf497f51aef5e6f0c8`) | `685,151` code-stratified FY18–24 awards (`1,196` NAICS, `2,529` PSC, max PSC share `0.15%`, max NAICS share `0.32%`), `2` epochs (`4,273.2s` = `71m 13s`), same FY25 val splits | Flag if known NAICS has `top1_p >= 0.15` and (`p < 0.002` OR `rank > 30`), OR same for PSC. | `10/39` (`25.6%`, `1` new vs Arm 1) | `1/71` (`1.4%`) | `26.9 ms` mean (`24.5 ms` med) |

### Scale-Up Decision (Section C.4)
- **Both scale-up criteria met on Arm 4a:** (1) FY2025 stratified validation loss decreased monotonically at every half-epoch (`7.626 -> 6.758 -> 6.347 -> 6.058 -> 6.009 -> 5.978`, `N top1 27.5% -> 38.7%`, `P top1 29.9% -> 43.3%`) with a `1.73` train–val gap (`train_loss 4.25` vs `val_loss 5.98`), proving data-limited rather than capacity-limited performance; and (2) Arm 4a beat Arm 3 on dev (`14/39 = 35.9%` vs `8/39 = 20.5%` at identical `2/71 = 2.8%` FA).
- **Scaled more rows (Arm 4b, `685,151` awards), NOT `ModernBERT-large`:** `ModernBERT-base` (149.6M) already takes `23–25 ms` on CPU (`<= 50 ms` PM4 bar); `ModernBERT-large` (395M, `2.64x` parameters) would exceed `50 ms/record` on CPU (automatic PM4 fail) and worsen small-slice overfitting. Scaling to `685k` rows reduced FY2025 stratified val loss from `5.978 -> 5.553` (`N top1 40.7%`, `P top1 46.0%`) and FY2025 random val loss from `3.563 -> 2.828` (`N top1 56.8%`, `P top1 70.0%`), while preserving `~25 ms` CPU inference.
- **`microsoft/deberta-v3-base` (MIT):** Omitted due to time budget (`> 2.5h` local MPS compute already used across Arms 3, 4a, 4b) and CPU latency risk (184.4M disentangled-attention encoder typically runs near/above `50 ms/record` on CPU).

## Frozen Pass Marks (All 4 Required to MEET P3)
Evaluated ONCE across the three blind sets pooled (`fresh-v3`, `fresh-v4`, `heldout`):
- **PM1 (Recall):** `>= 50.0%` of labelled code errors caught pooled across the three blind sets.
- **PM2 (False Alarms):** `< 5.0%` of clean records flagged pooled across the three blind sets.
- **PM3 (Beats the Bar):** Strictly more code-error catches than Arm 1 (`record-checks.ts` on `main`, code rules primary bar; also checked against all-issues bar) on the pooled blind sets, with no more false alarms (`arm_catches > bar_catches AND arm_fa <= bar_fa`).
- **PM4 (CPU Speed):** `<= 50.0 ms` per record on CPU at inference (measured unbatched single-record-at-a-time on Mac Studio CPU; both mean and median reported, mean gated `<= 50.0 ms`).

An arm **MEETS P3** if and only if **PM1, PM2, PM3, and PM4 all pass**. Every arm is reported against every pass mark, plus per-set counts (`fresh-v3`, `fresh-v4`, `heldout`) so small-sample movements remain transparent.

## Pre-Registered Non-Gating Diagnostics
- **Hybrid combinations (`Arm 1 code rules OR Arm 3 / 4a / 4b`):** Pre-registered strictly as non-gating diagnostics to test whether combining deterministic rules (which catch systematic historical vehicle-default mislabeling like DLA `311812` on meat) with self-supervised description-to-code models (which catch one-off no-telltale-word errors) adds net catches without breaching PM2.
- **Arm 3 pure-probability ablation (`p < 0.002`, no `min_top1` gate):** Logged non-gating alongside primary Arm 3.

## Runners & Scorers
- Export SQL & runner: `scripts/research/hf-specialist-models/p3_export.sql`, `scripts/research/hf-specialist-models/export_p3_bq.py`
- Arms 1–2 scorer: `scripts/research/hf-specialist-models/p3_score_ts.mts`
- Arm 3 trainer: `scripts/research/hf-specialist-models/train_p3_arm3_linear.py`
- Arm 4 trainer: `scripts/research/hf-specialist-models/train_p3_arm4_encoder.py`
- One-shot blind scorer: `scripts/research/hf-specialist-models/score_p3_blind.py`
