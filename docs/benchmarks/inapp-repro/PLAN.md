# In-app reproduction plan: Haiku + harness v2 vs Opus research mode

Status: plan + runner in review. Nothing has been run. The run waits until #3355 has both cross-LLM reviews passing at the same head.
Frozen pass rule: [`pass-rule.json`](pass-rule.json) (committed before any run). Runner: `scripts/eval/inapp-arm/run.mts`, pure parts in `src/lib/evals/inapp-arm.ts`.
Branch under test: #3355 (`feat/ask-mindy-harness-v2`, head d97f00fb at the time of writing).

## 1. Question

The OpenRouter pilot showed Haiku + harness v2 finding more decision-critical facts than the other arms:
- 335 pooled facts against 255 (natural) and 227 (depth).
- About 112 per run, against 93 from a single Opus run.

That pilot did not run in the app. It used its own tool loop, its own prompts and no account context.

This plan asks whether the result holds inside the real chat route. That means:
- the same Mindy tool catalog;
- the same research loop;
- a signed-in account;
- the same answer budget, caps and timeouts.

The two arms are:

| Arm | What runs | How it is selected |
|---|---|---|
| **H** (harness) | research mode, model `claude-haiku-5-5`, harness v2 on | test account H is on `ASK_MINDY_HARNESS_ALLOWLIST` |
| **O** (today) | research mode exactly as production runs it (Opus, current effort) | test account O is NOT on the harness allowlist |

Both arms run on **one preview deployment of #3355**, so the code, data and tools are identical. Only the per-account gate differs. #3355's flag-off-identical test already proves that a non-allowlisted account gets main's behaviour byte-for-byte.

## 2. Questions (frozen before the run)

- **V1–V8:** the `held_out_questions` in `docs/benchmarks/harness/frozen-v2-2026-12-11.json`. They are held out: no prompt or harness change may be made after looking at their answers. If one is needed, it becomes a new frozen set.
- **B1–B7:** `tests/fixtures/claude-mcp-baseline/prompts.json`. Attachments, such as `files/larkspur-capability-statement.txt`, are uploaded through the app's own upload path. `askChat`'s `attachments` option does this.
- **3 runs** per question per arm: 15 × 3 × 2 = **90 turns**.
- Every turn starts a **fresh chat session**, so one run's history cannot leak into the next.
- The order is interleaved (H, O, H, O, …), so a data or deploy change mid-run hits both arms equally.

## 3. Accounts (Eric's rule: internal only)

- Two internal accounts, govcongiants.com or `# support-test`, already signed in. No password or one-time code is ever entered by an agent.
- Listed in the untracked `~/.config/mindy-evals/inapp-accounts.txt`: line 1 = H, line 2 = O. It is read by `loadEvalAccounts('inapp')`, which refuses any other domain without printing it. The runner stops unless there are exactly 2.
- Each account's token is in its own 0600 file (`--token-file-h`, `--token-file-o`; `readTokenFile`, never printed).
- **Addresses never appear** in output files, logs, PRs, commits or chat. Files name the arms `H`/`O` and the manifest says `account_1`/`account_2`. Each turn file is built from a fixed field list (unit-tested), so no account, token or session id can reach it.
- Both accounts must have the **same profile** (or both none), so `userProfileBlock` cannot favour one arm. The runner cannot read profiles. Eric confirms this when setting up the accounts.
- **Daily research cap:** each arm needs 45 research turns. At the cap, `researchCapDecision` quietly runs the turn on the standard engine instead. **A turn without a `mode: research` event is a failed turn and is never graded** (`NOT_RESEARCH_ERROR`). Eric either raises the cap for these two test accounts on the preview, or runs one run index per day.

## 4. Preview environment (Eric sets; preview scope only, never production)

| Variable | Value |
|---|---|
| `ASK_MINDY_RESEARCH_MODE` | on, with H and O on its allowlist |
| `ASK_MINDY_HARNESS` | `true` |
| `ASK_MINDY_HARNESS_ALLOWLIST` | account H only |
| `ASK_MINDY_HARNESS_MODEL` | unset (defaults to `claude-haiku-5-5`) |
| `ASK_MINDY_HARNESS_EFFORT` | unset (none), matching the pilot |
| `ASK_MINDY_TRACE_EVENTS` | `true`, which streams `trace` + `trace_usage` (preview only; the route refuses it in production) |
| `ASK_MINDY_TRACE_RESULT_CHARS` | `60000` (default is 6000; see §6) |

`harnessEnabledFor` already refuses to run when `VERCEL_ENV=production`, so none of this can reach production.

## 5. Runner

`scripts/eval/inapp-arm/run.mts`, built on `askChat` (`src/lib/chat/eval/chat-client.ts`). The pure parts are in `src/lib/evals/inapp-arm.ts` (unit tests: `inapp-arm.unit.test.ts`).

```bash
npx tsx --tsconfig tsconfig.json scripts/eval/inapp-arm/run.mts --host https://market-assassin-<hash>-<team>.vercel.app --sha <40-char commit> --token-file-h <file> --token-file-o <file> --runs 1 --out docs/benchmarks/runs/<date>/inapp-arm
```

Optional flags: `--only V1,B3`, `--retry-failed`, and `--bypass` (or `VERCEL_PROTECTION_BYPASS`). Behind a proxy, Node's fetch needs `NODE_USE_ENV_PROXY=1`.

**Output.** It writes exactly what `grade-pooled.mts` reads: `<out>/<H|O>/<id>.r<n>.json` with `answer`, `tool_calls[{tool, result_excerpt}]`, `cost_usd`, `seconds`, `model` and `error`. Each file also records:
- `deployment {host, sha}`;
- `models`;
- `truncated_evidence`;
- `notices`.

`<out>/manifest.json` records the deployment, the model each arm first answered on, and sha256 of the question files and `pass-rule.json`.

**Which code ran (one deployment, one commit).** `--host` must be the preview's **unique deployment URL**. That URL is immutable, so a later push cannot swap the code under a running comparison. A branch alias (`-git-`) and production hosts are refused. The runner resolves the commit that URL serves from GitHub's deployment records (`deployedShaFor`) and refuses to run unless it equals `--sha`. An unknown commit is refused too, never assumed. A run directory holds one deployment only: re-running into it with another SHA is refused.

**Which model answered.** It is taken from the turn's `trace_usage` event, never from the arm label. The runner stops the run when:
- an arm's model changes mid-run;
- both arms answer on the same model (the harness allowlist is not separating them);
- the first turn of either arm fails or reports no model (wrong token, blocked host, research mode or `ASK_MINDY_TRACE_EVENTS` off), so a misconfigured run cannot spend 90 turns failing;
- a provider quota failure occurs.

**Cost** (both arms the same way). Every model call in `trace_usage` (planner when present, answer) is priced with `costOf` / `isPriced` from `src/lib/llm/usage-cost.ts`. In research mode the `answer.usage` is the whole turn's research usage: the loop, harness continuations, the final step, and the figure and claim rewrites. An unpriced model, a call without usage, or a turn without `trace_usage` makes `cost_usd: null`. It is never 0.

**Known blocker for the cost criterion.** Research mode streams only the turn's SUMMED usage. A model with a long-context price tier (claude-haiku-5-5 above 100,000 prompt tokens) cannot be priced from a sum: the sum crossing the threshold says nothing about any single request. Such a turn's cost is therefore null, never the overpriced figure (Codex review of 30ccc996). When the trace carries per-request usage (`answer.requests`), each request is priced and summed. Opus has no tier, so its sum prices exactly.

Until research mode streams per-request usage on the preview, most H turns will have an unknown cost, and §9 criterion 4 will FAIL as unknown. That small trace-only change is a separate PR after #3355 merges, so it doesn't move #3355's reviewed head. The run should wait for it.

**Seconds** are client-measured, from the request to the end of the stream (`timing.total_ms`).

**Failed turns** (error, timeout, standard engine, quota) are written with `error` set and an empty answer. An existing file is never overwritten. A failed one is asked again only with an explicit `--retry-failed` invocation, never silently.

## 6. Evidence completeness

The grader treats `result_excerpt` as the evidence the answer may be checked against. At the default 6000 chars many tool results are cut. A fact the model correctly read past char 6000 would be graded "unsupported".
- The preview raises `ASK_MINDY_TRACE_RESULT_CHARS` to 60000.
- The runner still counts excerpts where `result_chars > excerpt length` (`truncated` in `ChatTurn.evidence`).
- The report states the truncated count per arm. If any arm has more than 5% truncated tool results, the "invented" counts for that arm are marked provisional.

## 7. Grading (same graders as the pilot, unchanged)

Exactly two commands, each run once. `grade-pooled.mts` always writes `<out>/grades-pooled.json`, so V and B are graded in **one** invocation from the combined question file `questions.json`. That file holds V1–V8 and B1–B7 verbatim, and a unit test keeps it identical to both sources. A second invocation would overwrite the first one's grades. `thoroughness.mts` takes `--frozen <file>`: the frozen file supplies the V prompts and their held-out dimensions, and B comes from its built-in fixture.

```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/grade-pooled.mts <out> --runs 1,2,3 --judge google/gemini-4-hydrogen --prompts docs/benchmarks/inapp-repro/questions.json
```
```bash
NODE_USE_ENV_PROXY=1 npx tsx scripts/eval/mcp-arm/thoroughness.mts <out> --frozen docs/benchmarks/harness/frozen-v2-2026-12-11.json
```

The report splits V and B from the per-prompt rows of `grades-pooled.json` and `thoroughness.json`. Turn files carry `id` and each tool call's (redacted) `args`, the fields `thoroughness.mts` reads.

The judge is not one of the arms' models, which avoids self-grading. `manifest.json` records the sha256 of `questions.json` and `pass-rule.json`.

## 8. Report (one table per question set, plus pooled)

| Metric | Source |
|---|---|
| Decision-critical facts (pooled, and mean per run) | grade-pooled `covered_critical` |
| Invented names (named entity not in evidence/attachments/question) | grade-pooled `invented` |
| Recommendations with cited evidence / total recommendations | thoroughness `--frozen` |
| Cost per answer (mean, p90), unknown-cost count | turn files `cost_usd` |
| Seconds per answer (mean, p90) | turn files `seconds` |
| Failed turns (by cause) | turn files `error` |
| Truncated-evidence rate | turn files `truncated_evidence` |

Each row shows the per-run spread (min–max across r1–r3), not only the mean. With 3 runs, a difference smaller than the spread is reported as "no difference shown".

**Harness internals** (continuations used, final-step runs, gaps left, name violations) are recorded in the turn's persisted trace (`rmTrace.harness`). #3355 does **not** stream them to the client, and this plan does not change #3355's reviewed head to add that. For arm H's failed turns, Eric's session reads the persisted trace of those internal test-account turns to attribute harness-caused failures (`harness_failed_turns`). For the rest, the internals are reported as "not measured in this run".

## 9. Pass rule (frozen in `pass-rule.json` before any run)

`evaluatePassRule` (`src/lib/evals/inapp-arm.ts`) applies the committed thresholds. A unit test pins them to the values below. H **replaces** O as the research engine for allowlisted accounts only if ALL hold, across V and B pooled:

1. **Facts:** decision-critical facts per run, H ≥ O. The pilot's lead was large (+20%). In-app, parity is enough because H is far cheaper.
2. **Invented names:** H ≤ O, and H has no invented name in any B answer.
3. **Recommendations with evidence:** H ≥ O − 5 percentage points.
4. **Cost:** mean cost per answer, H ≤ 50% of O.
   - Both arms are measured from the same `trace_usage` stream, priced by `costOf`/`isPriced` (§5).
   - A null cost on **either** arm **fails** this criterion. It never passes it and is never counted as 0.
5. **Speed:** p90 seconds, H ≤ O × 1.2. The harness adds continuations, so some slowdown is allowed, but not a timeout.
6. **Failed turns:** H ≤ O, and none caused by the harness (continuation loop, final step). A turn that did not run on the research engine is a failed turn.

**Run validity:** a turn on another SHA, an arm changing model mid-run, or both arms answering on one model voids the run. The runner stops on the last two.

**Outcomes:**
- **All pass:** this is evidence for Eric's decision on a staged allowlist rollout. That is a production flag, so it is Eric's call, not this plan's.
- **Facts pass, names fail:** fix the name check, then re-run on a NEW frozen set (V is spent).
- **Anything else:** H stays off. The report names the failed criterion and the margin.

## 10. What is mine and what is Eric's

| Step | Who |
|---|---|
| Plan, frozen rule, runner + tests (this PR, LOW: scripts/eval, src/lib/evals, docs) | me |
| Wait for #3355's Gemini and Codex passes at one head; deploy that head's preview | Eric |
| Preview env vars, allowlists, research cap (§4, §3); equal profiles on both accounts | Eric |
| Accounts file and token files, locally | Eric |
| Run the 90 turns (paid, credentialed) | Eric's local session, from one ready prompt sent through the coordinating session |
| Grade + write the report (judge calls are paid) | Eric's local session |
| Read the report, decide | Eric |

## 11. Known limits (stated up front)

- With 3 runs × 15 questions, the test can detect only large differences. It cannot rank close arms.
- O is "Opus as it runs today". If production's research model or effort changes before the run, the manifest records what actually ran (from the trace), and the comparison is to that.
- The B prompts were seen during harness development; only V is truly held out. The report keeps V and B apart and weights the decision on V.
- One preview deploy, one data snapshot: live SAM/USAspending data moves between days. Interleaving H/O per question keeps the comparison fair within a day, but absolute counts are not comparable to the OpenRouter pilot.
