---
name: benchmark-run
description: Runbook for building, labelling and running a GovCon-Bench test end to end (T4 incumbent retention pattern) with parallel labeller + verifier agents, a hard OpenRouter budget, and one commit/push at the end. Use when asked to build a new benchmark case set, re-run T4 (or a post-cutoff variant), add models to a benchmark, or scale up a pilot.
---

# benchmark-run

Ledger of record: `docs/benchmarks/GOVCON-BENCH-LEDGER.md` (read the test's design + latest result section first; do
not re-derive). Scripts: `scripts/incumbent-eval/`. Agents: `.claude/agents/govcon-labeller.md`,
`.claude/agents/govcon-label-verifier.md`. Public data only (api.usaspending.gov); no DB, no Vercel, no migrations.

## Ground rules (from the T4 runs, 2026-12-06..09)
- **Unknown is not zero.** Unknown cost is "unknown"; a failed model call counts as wrong, never dropped.
- **Spend of record = OpenRouter key delta** (`GET https://openrouter.ai/api/v1/key`, `data.usage`), not the harness
  `cost_usd` (it undercounts and is often null). Check `/api/v1/credits` too: the key limit and the account balance
  are different; a low balance gives HTTP 402 `in_flight_budget_exhausted` at concurrency ≥ 4. Use `--concurrency 2`.
- **Never overwrite earlier runs:** every script takes `--out-dir out/<name>` and `--labels labels-<name>.json`.
- **Context hygiene:** never read chunk/triage files or subagent transcripts inline; delegate. Monitors emit only
  terminal events (DONE/STOP/error), not progress ticks.
- **Git:** commit locally as you go, push ONCE at the end with
  `git -c core.hooksPath="$PWD/.githooks" push -u origin <branch>` (the pre-push gate takes ~10 min; run it in the
  background). If the gate fails on files you did not touch, `git fetch origin main && git merge --no-edit origin/main`
  usually clears it (inherited failures). Never `--no-verify`.
- **Scale is capped by data, not money.** For a post-cutoff set, scorable cases need a follow-on signed on/after the
  cutoff AND posted to USAspending (DoD posts ~90 days late). Say so up front when asked for a target n.

## Steps
1. **Build parents + candidates.** Small/random: `build-cases.mts --out-dir out/X --from .. --to .. --n .. --seed ..`
   (add `--allow-recent` for windows < 20 months old). Wide, prefiltered for post-cutoff follow-ons:
   `build-wide.mts --out-dir out/X --from 2026-01-01 --to 2027-03-31 --sign-from 2012 --sign-to 2025 --per-agency 150 --exclude-labels <earlier labels>`
   (cached under `out/X/cache`, resumable). Run in the background with `NODE_USE_ENV_PROXY=1`.
2. **Triage + chunk.** `triage.mts --out-dir out/X --labels <empty or earlier labels>` then
   `label-pipeline.mts chunks --out-dir out/X --chunks 12` (~50 parents per chunk).
3. **Label in parallel.** One `govcon-labeller` agent per chunk, all in one message, background. Prompt = chunk path +
   output path `<scratchpad>/labels-chunkNN.tsv` + repo root/out-dir for lookups. Then
   `label-pipeline.mts collect --out-dir out/X --from <scratchpad>` (repairs 7-field lines, fails on gaps).
4. **Signing dates.** `followon-dates.mts --out-dir out/X --cutoff 2026-07-01` (date_signed, never start date).
5. **Verify.** `label-pipeline.mts verify --out-dir out/X --files 4`, then one `govcon-label-verifier` agent per file
   (output `<scratchpad>/verdicts-N.tsv`). Expect ~1/3 rejected; rejected → EXCLUDED, never flipped.
6. **Merge.** `label-pipeline.mts merge --out-dir out/X --verdicts <scratchpad> --write labels-X.json [--base labels-earlier.json --base-parents out/earlier/parents.json]`.
   Spot-check ~15 scored cases yourself (parent vs follow-on description, value, dates) before spending money.
7. **Run models under a budget.** Check credits first. Facts arm:
   `run-budgeted.mts --arm facts --models models-postcutoff.json --budget <USD> --out-dir out/RUN --labels labels-X.json --concurrency 2`
   (runs the no-model baseline first). Web arm: same with `--arm web --models models-web.json`. Retry an
   infrastructure-failed system once at concurrency 1 and report both runs.
8. **Archive + ledger.** Copy `runs/`, `find/`, `compare-*`, labels, parents, `followon-dates.json`, `spend-*.json` to
   `docs/benchmarks/runs/<date>/<test>/` with a README (skip multi-MB candidate files; give the rebuild command).
   Ledger section: counts table (KEPT/LOST/PENDING/EXCLUDED + reasons), results side by side with the previous run
   (AUC + 95% range, answered, cost; web: kept/lost right, on losses, winner right), caveats (n, agency mix/DoD lag,
   labeller and verifier are Claude = systems under test, non-independent pairs), spend, reproduce commands. Label a
   set under ~100 scored cases a **pilot, not a score**. Add a Log line. Then commit and push once.
