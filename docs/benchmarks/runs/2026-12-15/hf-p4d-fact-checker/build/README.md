# P4d build split (2026-12-15, Claude, container CPU, $0)

Plan: `docs/research/hf-specialist-models/p4d-plan.md`. Command:
`bash scripts/research/hf-specialist-models/run_p4d.sh build <this folder> <python with gliner>` (then `tmp/` deleted:
it holds the answers, which are already in the repo under `runs/2026-12-11/`).

- `baseline-summary.json`: Mindy's code checks on main. `names` = name family (the bar), `all` = every claim check.
- `checker-code-summary.json`: P4d code steps (salutation off).
- `checker-final-summary.json`: P4d code steps + GLiNER on leftovers at 0.3.

Build: 248 answers (B1, B4, B5, B6, B7), 43 with a judge-listed invented entity. Recall 88.4% in every arm; false alarms
33.2% (bar), 19.0% (code steps), 18.0% (with the small model). The held-back split has not been scored.
