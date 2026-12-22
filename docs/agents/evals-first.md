# Evals first

An Ask Mindy answer, an extraction, a search ranking or a drafted section is a product claim. A change that can move one ships with an eval that shows it did not get worse. "The prompt reads better" is not evidence. A before/after on a frozen gold set is.

This page holds the rule and the mechanics. The standards behind it (golden sets, deterministic checks first, trajectory grading, independent judges, human calibration, separate dimensions, pass@k and pass^k, reproducibility, production failures as tests, release gates, outcome over token cost) are in `docs/agents/evaluation-principles.md`. Release authority is unchanged: root `CLAUDE.md` rule 15 and `docs/agents/release-trains.md` win over anything here.

## The rule

1. **A change to a prompt, model, tool definition, tool routing, or answer post-processing** needs an eval run in its PR. Run the matching suite before and after, put both results in the PR body (**Proof**), and list each regression with its reason.
2. **No suite covers the behaviour yet?** Add the gold cases first, record the baseline on the unchanged code, then make the change. Those cases are the regression test.
3. **A blocker regression stops the PR.** Fix it, or get a reviewer to agree in the PR that the old expectation was wrong and re-record the baseline. A non-blocker regression needs a written reason.
4. **Unknown is never a pass.** An ungraded, errored, timed-out or budget-skipped run counts as not passed. Cost that was not measured is `null`, never `$0` (`docs/agents/data-integrity.md`).
5. **Evals run against production only in post-deploy mode.** Use a preview or local dev with the TEST account (`regression@getmindy.ai`, already signed in; never enter a password or code). Every suite refuses any host except `*.vercel.app` previews and localhost. The production project's own aliases (`market-assassin.vercel.app`, `market-assassin-eric-coffies-projects.vercel.app`, `market-assassin-git-main-eric-coffies-projects.vercel.app`) count as production, like getmindy.ai. The one exception is `--post-deploy`, which runs only a suite's declared no-write subset (see Post-deploy below).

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
| `--post-deploy` | Run the suite's declared post-deploy subset against `--base` (production allowed). Implies `--compare --strict`. See Post-deploy. |
| `--out DIR` | Per-case artifacts and the frozen manifest. Defaults to a temp dir, never the repo. |

Exit codes: 0 means no blocking regression, 1 means a regression blocked, 2 means a usage error or missing baseline, 3 means the budget stopped the run.

## Post-deploy

After a production deploy, run the cheap read-only checks against the live site:

```bash
npm run eval -- --suite live-surfaces --base https://getmindy.ai --post-deploy
```

- A suite opts in with `Suite.postDeploy = { cases, writes: false }`: the case ids that are safe on production (no writes, no credentials, no paid calls by default). A suite without it refuses `--post-deploy`, and only `--post-deploy` lets a suite reach a production host (`src/lib/evals/hosts.ts`).
- The run compares with the committed baseline, exits 1 on any regression and prints `POST-DEPLOY PASS` or `POST-DEPLOY FAIL`. `--only` narrows within the subset; `--config` is refused.
- It reports; it never rolls back or redeploys. A failure goes to the release coordinator (CLAUDE.md rule 15).

## Design defaults

- **Deterministic checks first.** Grade everything that can be checked in code (ids cited, figures and names grounded in tool results, unknown never shown as zero, no invented numbers) before any judge. Grade the outcome, not the research path or the answer's layout; tool order is checked only where it is a routing contract (the P2 first turn, solicitation-intent routing).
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
| `http` | Against a preview (`--base`) before merge, and against production with `--post-deploy` after a deploy. | No in CI (it needs a deployment). A post-deploy failure is reported to the release coordinator. |
| `model` | Locally on a preview, and (planned) nightly plus on PRs that touch prompts, models or tools. | No in CI. A blocker regression still stops the release under rule 3. |

## Golden set and the improvement loop

`evals/golden/manifest.json` pins every case of suites A (`ask-mindy`), B (`extraction`) and D (`ask-mindy-routing`, `search-plan`) by hash, and CI fails when one moves (`npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts`). Failed traces become cases, and a candidate patch is kept only through `npx tsx --tsconfig tsconfig.json scripts/eval/patch-gate.mts`. See `docs/agents/harness-improvement-loop.md`.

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
| `ask-mindy` | model | R10 regression prompts (blockers), competition prompts, the benchmark set, the P2 trajectory cases (`traj:`, `evals/cases/ask-mindy-trajectory.json`: tool-call order and count plus answer shape, `src/lib/evals/trajectory.ts`; they guard routing contracts, not research quality) and the failure cases (`fail:`, `evals/cases/ask-mindy-failures.json`, blockers; see `docs/agents/harness-improvement-loop.md`), end to end through the chat route, per staging config. Each case run writes a tool-call trace to `<out>/traces/`. `--judge` adds the cross-family grader on benchmark cases that passed the deterministic gates. |
| `live-surfaces` | http | Read-only GETs of public surfaces (`evals/cases/live-surfaces.json`): health, MCP OAuth discovery, the MCP 401 auth challenge, home, pricing, robots and sitemap. Redirects are not followed. The whole set is its post-deploy subset; an MCP case needs `--mcp-base` off production or it is ungraded. |
| `search-plan` | deterministic | What the canonical discovery planner understands from a customer's words (`evals/cases/search-plan.json`, `buildDiscoveryPlan` under the MCP policy, fixed clock): buyer, region, set-aside and horizon hint resolved, the capability words required, and filler a host passes through ("I sell", "where's the money", "help me") never a required concept. Claims, not snapshots (those stay in `src/lib/discovery/__fixtures__/golden-plans.json`). Cases tagged `known-gap` fail today and are the gap to close. |
| `extraction` | model | Compliance-matrix extraction per model (`--config <model id>` from `scripts/extraction-eval/models.json`, or `--models <file>`), through the production pipeline (`runGoldCase`: windows → model → truth gate → merge) over the reviewed gold anchors in `scripts/extraction-eval/gold/`. Pass = recall ≥ `--min-recall` (0.8), invented share ≤ `--max-invented` (0.25) and every window ok; score = recall × 100. One run per case. Ungraded with the reason when the model, its key, the local package snapshot or a reviewed gold file is missing (`--draft` scores a draft). Each call checks the budget before it is sent; an unpriced call is unmeasured and stops the run. Calls providers directly, never a Mindy deployment. |
| `compliance-matrix` | deterministic | The compliance matrix's model-free decisions (`evals/cases/compliance-matrix.json`). **plan:** every package document gets one stated disposition (`planPackageExtraction`: extract, reference_data, duplicate, foreign_instrument, empty). **verify:** a requirement shows as verified only when its quote is in the source and supports it; a paraphrase is an interpretation carrying the real sentence; everything else is withheld with a reason; an unproven section label is withheld (`verifyComplianceMatrix`). Synthetic public-style text. A requirement that contradicts its quote by one word ("may exceed" against "shall not exceed", another weekday, time zone, delivery method, including/excluding) is withheld, and faithful rewording (imperative, conditional prohibition, place names) stays verified. |
| `mcp-find-replay` | db | `find_opportunities` over the replay fixtures vs a reference snapshot (`--snapshot`, from `scripts/mcp-find-replay.ts` on main). Every changed horizon must be classified (`--classification`), the same rule as `scripts/mcp-find-replay-diff.ts`. |
| `recompete-parity` | db | Recompete compute-once SQL vs the live multi-read path, byte identity per fixture (`scripts/recompete-parity.ts`). The script always runs every fixture; `--only` limits what is graded. |
| `verify-oracles` | db | `scripts/verify-oracles.mjs`, one case per check. An unmeasured record makes the case ungraded. |

**Notice verify** (not a registered suite yet): does a model list only the requirements a federal notice states, quoting each one unchanged and inventing no page limit, bonding amount or wage rate? One prompt, one set of frozen fixtures (`src/lib/chat/eval/notice-verify-fixtures/`) and one deterministic checker (`src/lib/chat/eval/notice-verify.ts`), shared by the Ask Mindy eval judge, extraction, compliance-matrix and draft work and model bake-offs; the checker runs before any model judge. Skill: `.claude/skills/notice-verify/SKILL.md` (the only copy; it supersedes the org plugin skill `notice-verify:notice-verify`). Runner: `scripts/eval/notice-verify.mts` (`docs/benchmarks/notice-verify/README.md`).

The db suites need live read-only credentials (`.env.local`; `DATABASE_URL` for parity). Without them every case is ungraded with the reason, never failed or passed.

Planned, in order: extraction (GPT-4o retires 2027-01-14; the harness suite is `extraction`, waiting on reviewed gold files); search (the planner part is `search-plan`; ranking over a snapshot is next); compliance matrix (the model-free part is `compliance-matrix`; extraction quality over a recorded package is covered by `extraction`); drafting; referee.
