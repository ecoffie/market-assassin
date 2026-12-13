# Ask Mindy agent harness: post-launch check and rollback triggers

The agent harness (`src/lib/ask-mindy/harness.ts` (planned, PR #3353), flag `ASK_MINDY_HARNESS`, model `ASK_MINDY_HARNESS_MODEL`) runs research-mode turns on a cheaper model. Mindy's code checks the evidence and the names in each answer before it ships. This page says how to watch it after launch and when to switch it off.

Status: **proposal**. Eric sets the thresholds and decides on any rollback. Turning the flag on or off is a production env change, and only Eric makes it (CLAUDE.md rule 15).

## The check

`scripts/ops/harness-rollout-check.sql` holds four read-only SELECT queries. They are run in production only with Eric's go-ahead, for example pasted into the Supabase SQL editor. Each query has a `params` window, 7 days by default. Before running, set `harness_model` to the production value of `ASK_MINDY_HARNESS_MODEL`.

| Query | Reports, per day |
|---|---|
| 1 | Research turns by arm (harness vs Opus), with errors, "taking too long" non-answers, forced final steps, median and p90 seconds per answer, and average tool calls |
| 2 | Harness gate behaviour: extra research passes (a `status` log entry with `continued: true`), final-step notes, claim-check rewrites inside the loop, **residual** unsupported names or figures in the accepted answer (the last `claim_check` entry's violations; names counted apart), and the route's own figure and claim rewrites |
| 3 | The question types the harness saw, with residual rate per type |
| 4 | Cost per answer by model: the day's `llm_usage_log` research cost divided by that model's research turns, plus `research_mode_failed` rows. A day with cost but no turns, or turns but no cost, is a logging gap. Report it as a gap, never as $0. |

The queries select no customer text, only counts, rates, costs and times.

Trace shape: a harness turn writes `trace.harness = { type, model, log }` when the turn finishes. `log` entries are `{ step: 'status', statuses, continued }`, `{ step: 'final' }` and `{ step: 'claim_check', violations, rewrite }` (`src/lib/ask-mindy/harness/index.ts`). `harness-rollout-sql.unit.test.ts` pins the queries to that shape. Arm of a turn: a turn with a `harness` block, or a turn on the harness model. An errored turn may have no `harness` block, so Query 1's model test is what counts it.

## Rollback triggers (proposed)

Judge each trigger only on a day with at least 20 harness turns. Below that, read the trend over several days.

| Trigger | Threshold | Why |
|---|---|---|
| Errors | harness `error_pct` above 5%, or 2 points above Opus on the same day | The customer reads "could not finish" |
| Non-answers | harness `no_answer_pct` above 3% | The extra passes must not run into the deadline |
| Unsupported names reach customers | `residual_name` on more than 5% of harness turns, or on any 3 turns in one day | The name check exists to stop invented names. In the Dec 11 runs, Haiku with harness v2 had 1 invented entity in 24 answers. |
| Unsupported figures reach customers | `residual_pct` (all kinds) above 10% | The same bar as above, for figures |
| Slower than Opus | harness `seconds_median` above Opus's, or `seconds_p90` above 180 s | The harness should be faster than Opus research |
| Cost | harness `cost_per_answer` above 1/4 of Opus's | This is the A1 pass mark |
| Gate stuck | `extra_pass_pct` above 60% for 2 days running | This means requirements don't match real questions. Review the question-type templates rather than roll back. |

**Rollback:** Eric unsets `ASK_MINDY_HARNESS` in production, or removes the allowlist entry. Research mode then runs as before on its own model. No data needs changing.

**After any trigger:** list the affected turns' question types (query 3), take one example per type, and add it as a frozen eval case (`docs/agents/harness-improvement-loop.md`) before changing the harness.
