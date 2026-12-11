# T4 post-cutoff v3 (2026-12-10): every scored case verified

- Same model answers as `docs/benchmarks/runs/2026-12-09/incumbent-postcutoff-v2` (no new model calls), rescored on 58 cases
  after the 22 pilot cases went through the `govcon-label-verifier` pass (`verifier/verdicts-*.tsv`: 14 CONFIRM, 8 REJECT).
- `runs/facts/*.json`, `find/*.json`: rows filtered to the 58 cases, summaries recomputed by `scripts/incumbent-eval/rescore.mts`.
  `runs/facts/baseline.json` + `compare-facts.md`: the no-model baseline refit on the 58 cases (`run-eval.mts` with an empty model list).
- `labels-postcutoff-all.json`: the label file as of this run (meta.test incumbent-retention-postcutoff-v3).
