# T4 facts as of the prediction date (2026-12-15)

Rerun of the T4 facts arm with each contract's record rebuilt from the USAspending transactions signed on or before
(final end date − 182 days), by `scripts/incumbent-eval/build-asof.mts`. Same 9 models + no-model baseline as the
post-cutoff runs.

- `t4/`: original T4, 109 scored cases (`scripts/incumbent-eval/labels.json`).
- `post/`: post-cutoff, 58 verified cases (`scripts/incumbent-eval/labels-postcutoff-all.json`).
- Each holds `parents.json` (the as-of records the models saw), `asof-meta.json` (per case: as-of date, final vs as-of
  end date, snapshot vs at-award value), `compare-facts.{json,md}`, `runs/facts/*.json` and `spend-facts.json`.

Spend: OpenRouter key usage 502.44 → 507.29 = $4.85. Results and reading: `docs/benchmarks/GOVCON-BENCH-LEDGER.md`,
section "T4 facts frozen at the prediction date".
