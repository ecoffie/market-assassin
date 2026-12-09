# T4 post-cutoff v2 run outputs (2026-12-09)

- `labels-postcutoff-all.json`: labels for 838 parents (66 scored), same file as `scripts/incumbent-eval/labels-postcutoff-all.json`.
- `parents.json`: the three builds merged (256 from the 2026-12-07 pilot, 582 from `build-wide.mts`).
- `runs/facts/*.json`, `compare-facts.{json,md}`: facts arm, 66 scored cases.
- `find/`: web arm (Haiku 5.5, Sonnet 5.5, Gemini 4 Neon, each with the OpenRouter web plugin), concurrency 2.
- `wide-labelling/`: labeller output for the 582 wide parents (`decisions.tsv`, 8 fields per line), follow-on signing dates,
  the four verifier verdict files (`verdicts-*.tsv`, 68 cases: 44 CONFIRM / 24 REJECT) and the build meta.
- Candidate lists (about 40 MB) and the request cache are not archived; rebuild with the commands in the ledger section.
