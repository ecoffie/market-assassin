# Evals first

An Ask Mindy answer, an extraction, a search ranking or a drafted section is a product claim. A change that can move one ships with an eval that shows it did not get worse. "The prompt reads better" is not evidence. A before/after on a frozen gold set is.

This page holds the rule and the mechanics. Release authority is unchanged: root `CLAUDE.md` rule 15 and `docs/agents/release-trains.md` win over anything here.

## The rule

1. **A change to a prompt, model, tool definition, tool routing, or answer post-processing** needs an eval run in its PR. Run the matching suite before and after, put both results in the PR body (**Proof**), and list each regression with its reason.
2. **No suite covers the behaviour yet?** Add the gold cases first, record the baseline on the unchanged code, then make the change. Those cases are the regression test.
3. **A blocker regression stops the PR.** Fix it, or get a reviewer to agree in the PR that the old expectation was wrong and re-record the baseline. A non-blocker regression needs a written reason.
4. **Unknown is never a pass.** An ungraded, errored, timed-out or budget-skipped run counts as not passed. Cost that was not measured is `null`, never `$0` (`docs/agents/data-integrity.md`).
5. **Evals never run against production.** Use a preview or local dev with the TEST account (`regression@getmindy.ai`, already signed in; never enter a password or code). The model suites refuse any host except `*.vercel.app` previews and localhost; the production project's own aliases (`market-assassin.vercel.app`, `market-assassin-eric-coffies-projects.vercel.app`, `market-assassin-git-main-eric-coffies-projects.vercel.app`) are refused like getmindy.ai.

## Running

```bash
npm run eval -- --list
npm run eval -- --suite ask-mindy-routing --compare        # vs evals/baselines/ask-mindy-routing.json
npm run eval -- --suite ask-mindy-routing --record-baseline
npm run eval -- --suite ask-mindy --host https://<preview>.vercel.app --email <TEST account> \
    --configs current,luna-low --runs 3 --budget-usd 10 [--only r10:R1,comp:C3]
```

| Flag | Meaning |
|---|---|
| `--compare` | Compare with the committed baseline. Exits 1 on a blocker regression. |
| `--strict` | Exits 1 on any regression. |
| `--configs a,b` | Run each staging config (`src/lib/chat/staging-model-config.ts`). Every later config is compared with the first, strictly, plus the latency budget (median time to first token ≤ the first config's + 1.5 s). |
| `--runs N` | Runs per case. Model suites default to 3. |
| `--budget-usd` | Required for model suites. The run stops before the next paid call once estimated spend reaches it, and exits 3. |
| `--out DIR` | Per-case artifacts and the frozen manifest. Defaults to a temp dir, never the repo. |

Exit codes: 0 means no blocking regression, 1 means a regression blocked, 2 means a usage error or missing baseline, 3 means the budget stopped the run.

## Design defaults

- **Deterministic checks first.** Grade everything that can be checked in code (tool chosen, ids cited, required sections, no invented numbers) before any judge.
- **Judges use binary assertions and a different model family** from the model under test. They never give a 1–10 score.
- **k-of-n with k = n.** A judged case runs 3 times and passes only if all 3 pass.
- **Frozen data.** Gold cases carry their inputs, or point at committed fixtures, so a run does not depend on today's database.
- **Held-out split.** Mark some cases `held_out: true` and don't tune prompts against them. The summary reports them separately.
- **Public gold data only.** Gold cases use public federal records. No customer names, emails, documents or saved searches, because the repo is public.
- **Cost and latency are part of quality.** Every run reports cost per case and TTFT p50/p95.
- **Leaderboards only shortlist.** Artificial Analysis and similar can nominate a candidate model. Only our suites can approve it.

## CI

| Suite kind | Where it runs | Blocks merge? |
|---|---|---|
| `deterministic` | In `verify`, via `src/lib/evals/deterministic-suites.unit.test.ts`. | Yes. Any regression, or a new case without a baseline entry, fails CI. |
| `db` | Locally or nightly, against a read-only snapshot. | No. Report it in the PR. |
| `model` | Locally on a preview, and (planned) nightly plus on PRs that touch prompts, models or tools. | No in CI. A blocker regression still stops the release under rule 3. |

## Run fingerprint

Every run records what it measured (`src/lib/evals/fingerprint.ts`). The manifest has one fingerprint per config, written before any case runs. Each `run-<config>.json` carries it again with the models the turns actually used, and the summary prints one line, `fingerprint <id> · sha … · models … · prompts N@hash · tools N@hash · pipeline hash · config name@hash`. A fingerprint covers:

- the git SHA and whether the tree was dirty;
- the suite and kind;
- the config name, a hash of its definition, and the definition itself (public: model names and flags only);
- the models the config **declares**, and after the run the models the turns **observed** (trace usage);
- a hash of **each** case's exact prompt (or of the case itself when a suite sends no prompt), plus a set hash;
- a hash of the tool definitions offered (null when the suite offers none);
- a hash of each source file that defines the pipeline under test (the extraction eval hashes its compliance-matrix prompts and code).

The id hashes every input, which is everything except observed models: equal ids mean the same inputs. A suite declares its inputs through the optional `fingerprint(config)` method, and a new suite should declare at least its pipeline files. `scripts/extraction-eval/run-eval.mts` writes the same fingerprint into each model's `scores.json`, and adds `fingerprint_id`, `git_sha` and `pipeline_hash` to its summary.

## Run history

Every run appends one line to `evals/history/<suite>.jsonl` (`src/lib/evals/history.ts`). Commit that line with the PR that ran the eval. `--no-history` skips it, for scratch runs. A line holds:
- the suite, kind, config, time and run shape;
- whether the run was partial (`--only`) or stopped;
- the run fingerprint;
- a summary: pass/fail/ungraded counts, cost, TTFT p50/p95 and per-axis counts;
- per case: pass, score/max, axis booleans, runs/passes, cost, TTFT, latency and a **count** of failures.

**The repository is public, so the line is built from an allowlist.** Prompt and answer text, failure and error messages, hosts, emails, tokens and artifacts are never stored. A test checks this. `npm run eval -- --explain` (Q15) reads the history to compare a case's last passing run with its first failing one.

## Baselines

`evals/baselines/<suite>.json` records each case's pass, score, blocker and held-out flags, plus the date, git SHA and runs per case.

- Record a baseline on code that matches `main`. A PR that re-records one must say why in its body. The diff of the baseline file is the review.
- A known failing case stays failing in the baseline. It is a measured gap, not something to hide. When a fix makes it pass, the compare reports it as an improvement. Re-record to lock it in.
- To retire a case, set `retired: "<reason>"` instead of deleting it. That keeps the history readable.

## Adding a suite

1. **Write the gold cases.** Put them in `evals/cases/<suite>.json`, or point at an existing committed fixture. Each case has an `id`, and optionally `blocker`, `held_out`, `tags` and `retired`.
2. **Write the suite** in `src/lib/evals/suites/<suite>.ts`. It implements `Suite` from `src/lib/evals/types.ts`: `name`, `kind`, `description`, `cases()` and `runCase(case, ctx)` returning a `CaseOutcome`.
   - `pass` is `true`, `false` or `null` (ungraded).
   - `failures` holds readable reasons.
   - The optional `axes` map holds per-dimension pass/fail.
   - Model suites also report `cost_usd` and `ttft_ms`, and call `ctx.addSpend()`.
3. **Register it** in `src/lib/evals/registry.ts`.
4. **Unit-test the grader** with a passing case, a failing case and an ungraded case. Mock any network call.
5. **Record the baseline**: `npm run eval -- --suite <suite> --record-baseline`. Commit it with the cases.
6. **Do a red check before opening the PR.** Break one expectation and watch the compare (or the CI gate) fail, then restore it.

## Suites

| Suite | Kind | What it guards |
|---|---|---|
| `ask-mindy-routing` | deterministic | Intent classification and which tools are offered (`filterToolsForTurn`) for P2 first-turn prompts. |
| `ask-mindy` | model | R10 regression prompts (blockers), competition prompts and the benchmark set, end to end through the chat route, per staging config. `--judge` adds the cross-family grader on benchmark cases that passed the deterministic gates. |
| `mcp-find-replay` | db | `find_opportunities` over the replay fixtures vs a reference snapshot (`--snapshot`, from `scripts/mcp-find-replay.ts` on main). Every changed horizon must be classified (`--classification`), the same rule as `scripts/mcp-find-replay-diff.ts`. |
| `recompete-parity` | db | Recompete compute-once SQL vs the live multi-read path, byte identity per fixture (`scripts/recompete-parity.ts`). The script always runs every fixture; `--only` limits what is graded. |
| `verify-oracles` | db | `scripts/verify-oracles.mjs`, one case per check. An unmeasured record makes the case ungraded. |

The db suites need live read-only credentials (`.env.local`; `DATABASE_URL` for parity). Without them every case is ungraded with the reason, never failed or passed.

Planned, in order: Ask Mindy trajectory assertions from the P2 host rules; extraction (GPT-4o retires 2027-01-14); search; compliance matrix; drafting; referee.
