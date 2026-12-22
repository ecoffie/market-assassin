# Harness improvement loop (loop 2)

Eric, 2026-12-12. There are two loops:

- **Loop 1** is the agent: Ask Mindy plans, calls a tool, reads the result and repeats until it stops. That is the Agent Harness, and it exists.
- **Loop 2** is the work around it: record every run, score it, change the harness, and keep the change only if the score goes up. The model is not trained. The harness is patched. The weights stay put until Suite B shows a small open model can win the extraction step.

```
run the frozen suite
  → save a trace per case (tool calls, arguments, failures)
  → score against the golden set
  → classify each failure first (missing or wrong data, retrieval, model reasoning limit, domain understanding, factual accuracy, strategic judgment, presentation)
  → only for a class a harness change can fix: an optimizer or a second model proposes ONE patch (an instruction, the tool order, a retry rule)
  → rerun the same suite on the same config
  → keep the patch only if nothing regresses (a person still merges it)
```

This page holds the mechanics. The rules in `docs/agents/evals-first.md` and `docs/agents/evaluation-principles.md` apply unchanged, and root `CLAUDE.md` rule 15 decides every merge.

## Hard limits

- Loop 2 never edits production, production settings or flags, and never deploys. It produces a draft branch at most.
- Loop 2 never edits a golden question or answer, a baseline, a grader, or the gate itself. `src/lib/evals/patch-gate.ts` refuses such a patch (`GOLDEN_PROTECTED_PATHS`), and `src/lib/evals/golden.unit.test.ts` fails CI when a pinned case moves.
- One change at a time. A patch that touches several things cannot say which one helped.
- Held-out cases (`held_out: true`) are scored but never shown to an optimizer or a patch proposer.
- No model from a Chinese maker on either side (student or reflection), the same rule as the model table.

## Suites A, B and D

Eric named the frozen sets A, B and D. This is the repo's reading of those names. Correct it here and in `src/lib/evals/golden.ts` if it is wrong.

| Group | Suites | What it guards |
|---|---|---|
| A | `ask-mindy` | Ask Mindy end to end: R10 regressions, competition, benchmark, trajectory and failure cases. Blockers decide keep-or-drop. |
| B | `extraction` | Compliance-matrix extraction. The first optimizer target. **It has no reviewed gold file yet** (`scripts/extraction-eval/gold/` is empty), so it pins 0 cases and cannot score a candidate until gold is reviewed. |
| D | `ask-mindy-routing`, `search-plan` | Deterministic Ask Mindy understanding: tool routing and the search planner. Already blocks merges in CI. |

`evals/golden/manifest.json` pins every case in these groups by the SHA-256 of its canonical JSON. `npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts` checks it. `npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze` re-pins, only in a reviewed PR that says why.

## Step 1: failed traces become cases

`evals/cases/ask-mindy-failures.json` holds questions that went wrong in a recorded run, what was observed, and the check that catches it. They run as `fail:` cases in the `ask-mindy` suite, all blockers.

| Failure class | Check |
|---|---|
| `wrong_tool_first` | Trajectory: first tool, `before`, `not_called` |
| `repeat_call` | Trajectory: `max_calls` |
| `missed_field` | `required_if_in_evidence`: when the turn's tool results hold the fact, the answer states it. When they no longer do, the check does not apply. |
| `hallucinated_number` | `grounded_figures`: every dollar figure and date is in a tool result |
| `invented_entity` | `grounded_names`: a listed name may appear only when a tool result has it |

`src/lib/evals/failure-cases.unit.test.ts` replays each case's recorded failure through its own checks. It must fail, or the case would not have caught it.

The first 11 cases come from the frozen harness held-out run (`docs/benchmarks/harness/heldout-v2-2026-12-11/`), the 2026-10-02 routing audit and the 2026-10-04 document-paging bug.

## Step 2: a trace per case

Every `ask-mindy` case run writes `<out>/traces/<config>/<case>.run<N>.json`: the ordered tool calls with arguments, status, error category and the result excerpt the grader read, plus the answer, the answering model, cost, timing and the verdict (`src/lib/evals/case-trace.ts`). Traces stay in `--out`, never in the repo, because a result can hold contact details.

To draft new cases from a run:

```bash
npx tsx --tsconfig tsconfig.json scripts/eval/mine-failures.mts --from <the run's --out dir>
```

It writes `failure-drafts.json` next to the traces: one inactive draft per case and failure class, with contact details scrubbed (`src/lib/evals/trace-mine.ts`). A person reads each draft against its trace, fixes the check, adds `"blocker": true` and moves it into `evals/cases/ask-mindy-failures.json`, then re-pins the golden set in the same PR.

## Step 3: the patch step

Eric, 2026-12-12: the patch step is a prompt optimizer, and **DSPy with GEPA** is the one to use. A reflection model reads failed traces and scores and writes a new instruction. It keeps a pool of candidates and drops any that lose on the metric.

Run it only on failures diagnosed as instruction gaps. A failure classed as missing data, a retrieval gap or a model reasoning limit is fixed where it lives (data, tools) or recorded as that model's limit, never optimised around with a longer prompt (Eric's principles, 2026-12-21: accept a limit the evidence establishes).

- Wrap **one** instruction, never all of Ask Mindy. The first target is the extraction prompt (Suite B). Tool choice in Suite A comes second.
- The metric is the deterministic check (for B: every field correct, valid JSON, no extra fields; for A: the case's assertions), never a 1–10 judge score.
- The student is the candidate model. The reflection model is Claude, GPT or Gemini.
- Run GEPA in light mode, about six candidates.
- Skip TextGrad, MIPROv2 (it needs about 200 labelled examples) and hosted trace products. Never send solicitation or Vault text to a hosted optimizer.

The GEPA runner for Suite B is `scripts/extraction-eval/gepa/optimize.py` (how to run it: `scripts/extraction-eval/README.md`, "Improving the prompt with GEPA"). It drives GEPA (the engine behind `dspy.GEPA`) through an adapter, because the program under test is the TypeScript extraction pipeline: every evaluation runs `scripts/extraction-eval/gepa-eval.mts` with only the instruction swapped, and the metric is `caseMetric` in `src/lib/evals/extraction/gepa.ts`. Until a person signs off the gold files, every run is marked DRAFT and `apply-candidate.mts` refuses its winner.

## Step 4: keep or drop

Run the same suite on the same config before and after the patch, then:

```bash
npx tsx --tsconfig tsconfig.json scripts/eval/patch-gate.mts --before <before>/run-<config>.json --after <after>/run-<config>.json --base origin/main
```

`decidePatch` (`src/lib/evals/patch-gate.ts`) returns KEEP only when all of these hold:

1. The patch changes only allowlisted harness files (`HARNESS_PATCH_PATHS`) and nothing protected.
2. Both runs graded the same frozen cases, with the same expected answers, and neither stopped early.
3. No blocker case that passed before does anything but pass after. A fail, an error, an ungraded run or a missing case all count as a drop.
4. No other case regressed.
5. Cost per case is not higher. Unmeasured cost is not read as $0, so it drops the patch.
6. At least one case improved.

KEEP means "open a draft PR with both runs in its Proof section". The release path is unchanged: independent review, then Max or Eric merges by tier.

## Running it continuously (hillclimb)

Eric, 2026-12-12: run loop 2 autonomously. The lever is `scripts/eval/hillclimb.mts`. One cycle is:

1. **Pick one failing, non-held-out case** from the suite's last run (Suite D is free and deterministic, so it goes first; Suite A needs a preview and the test account; Suite B waits on gold). Never tune on a `held_out` case: report it only.
2. **Write one hypothesis grounded in a mechanism** ("P2 names 'where do I start' as find intent, but `FIND_PHRASE_SIGNAL` lacks it"), and make the smallest change in an allowlisted harness file. Commit it on the cycle branch.
3. **Measure and decide** with the lever, which runs the suite on the base and the candidate in throwaway worktrees, runs the eval and chat unit tests on the candidate, applies `decidePatch` and appends a row to the decision log:

   ```bash
   npx tsx --tsconfig tsconfig.json scripts/eval/hillclimb.mts --suite ask-mindy-routing --hypothesis "<mechanism>" --base origin/main --candidate HEAD
   ```

4. **KEEP** (exit 0): leave the commit; it ships in the cycle's draft PR with the decision-log row in Proof. **DROP** (exit 1): `git revert` or drop the commit and log why. Either way, the next cycle starts from the newest kept commit.
5. **Stop predicate:** every non-held-out case in the suite passes, or three cycles in a row drop. Never relax the predicate to stop; say which one ended the run. Two dropped hypotheses on the same case stop work on that case: test the premise (is the case right, or is this a model limit?) and record the answer instead of trying a third patch.

The decision log is `~/.cache/mindy-hillclimb/decision.tsv`, outside the tree (columns: id, at, suite, hypothesis, change, base, candidate, before, after, delta, held_out_after, tests, verdict, note). Baselines are re-recorded on `main` after the PR merges, never on the cycle branch. Agents never merge, deploy, or edit golden cases or baselines inside a cycle.

## Standard chat (Eric, 2026-12-13)

Loop 2 on the standard (non-research) Ask Mindy engine: it answers every customer off the research allowlist, every turn past the daily research cap, and every staging arm. Research mode and the agent harness are covered by their own sets and are out of scope here.

- **Cases:** `evals/cases/ask-mindy-standard.json`, run as `std:` cases in the `ask-mindy` suite (group A of the golden set). 25 cases in eight areas: first turn, follow-up, grounding, unknown is never zero, routing, conversation, app action, customer copy. 19 train, 6 held out (`heldout-*`): scored, never tuned on, never shown to a patch proposer.
- **Checks** (`src/lib/evals/standard-chat.ts`, deterministic only): the trajectory checks, the failure-case grounding checks (`grounded_figures`, `grounded_names`, `required_if_in_evidence`), and `no_tools`, `grounded_contacts`, `no_incumbent_overclaim`, `no_zero_market`, `no_internal_terms` (no tool names, no credits or per-call cost), `answer_any`, `answer_none`, `action`.
- **Engine:** a `std:` turn answered by research mode is ungraded. Run with `--configs standard`: production's model selection on the preview, with research mode skipped even for an allowlisted account. A follow-up runs in its parent's conversation, so `--only` must include the parent.
- **Blockers:** every train and held-out case except the two app-action cases and the map case, which depend on preview settings (`ASK_MINDY_APP_ACTIONS` and its allowlist for the test account) and are tagged `needs:app-actions` / `surface:map`.

Baseline and cycle:

```bash
# on a preview of the commit under test, signed in as the test account (never production)
npm run eval -- --suite ask-mindy --configs standard --runs 3 --budget-usd 5 \
  --host <preview>.vercel.app --email <test account> --token-file <0600 file> \
  --only "$(node -e "const c=require('./evals/cases/ask-mindy-standard.json').cases;console.log(c.filter(x=>!x.held_out).map(x=>'std:'+x.id).join(','))")" \
  --out <dir>
```

Then label every failure against its trace (`<dir>/traces/standard/`) as a real bug or a grader artifact, fix one real bug with a test, re-run only the affected cases plus their parents, and keep the patch only if `scripts/eval/patch-gate.mts` says KEEP. Held-out cases run once per kept patch, as a report.

## Offline replay before a paid run (Ask Mindy harness)

Eric 2026-12-13: fix bugs from saved traces first; a paid run only confirms. For each failed case in a run report:

1. Regrade the saved answer with the current grader (`src/lib/chat/eval/grade.ts`, `src/lib/evals/trajectory.ts`) to confirm the failure reproduces offline.
2. Read the answer and its tool results to find the cause: routing (`requirementsForV2`), a tool call made with the wrong input, or a claim the checks missed.
3. Fix it in the harness and add a unit test cut from the saved answer (`src/lib/ask-mindy/harness/checks.unit.test.ts` is the pattern).
4. Replay every saved answer through the current checks: `npx tsx scripts/eval/harness-replay.mts <out>/traces/<config>/`. Every failed run should be flagged (a claim-check violation or an in-loop step), and the count of passing runs flagged is the regression risk: each one gets an extra rewrite.
5. Only then write the re-run prompt.
