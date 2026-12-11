# Mindy evaluation principles

Eric, 2026-12-11. These are permanent standards for every change that can move Mindy's intelligence: models, prompts, tools, retrieval, the Agent Harness and answer post-processing. They extend `docs/agents/evals-first.md`, which holds the mechanics (`npm run eval`, suites, baselines, CI). Release authority is unchanged: root `CLAUDE.md` rule 15 wins.

Mindy has two complementary systems:
- **Agent Harness:** controls how Mindy researches, gathers evidence, reasons and completes customer work.
- **Evaluation Harness:** proves whether Mindy does that work accurately, thoroughly and consistently. It is the existing `npm run eval` harness (`src/lib/evals/`) plus the GovCon-Bench runners (`docs/benchmarks/GOVCON-BENCH-LEDGER.md`), not a new framework.

Each principle below states the standard, where it is already met, and the gap still open. Close a gap in the existing harness; do not start a parallel one.

## 1. Golden sets grounded in real customer work

**Standard.** Build cases from real government-contracting questions, historical consulting engagements, verified federal records and confirmed customer-facing failures. Every golden case holds:
- the customer question and its context;
- the expected decision-critical facts;
- the authoritative source records;
- acceptable conclusions and recommendations;
- the required evidence dimensions;
- known limitations and acceptable unknowns;
- explicit failure conditions.

Further rules:
- Use the consulting library as expert knowledge.
- Keep development cases and held-out evaluation cases apart.
- Freeze the manifest and grading criteria before choosing or changing the models under test.
- Never remove a hard case to raise a score; retire it with a reason instead.
- Every material, confirmed customer-facing mistake becomes a permanent regression case.

**Met today.** `EvalCase` has `held_out`, `blocker`, `tags` (`hard` cases can never be retired) and `retired` (kept, never deleted). The harness writes the frozen manifest before any case runs. The harness experiment froze its held-out set and criteria before implementation (`docs/benchmarks/harness/frozen-2026-12-11.json`, on branch `claude/harness-pilot` (planned on main)).

**Gap.** No case schema yet carries expected facts, source records, acceptable conclusions, acceptable unknowns and failure conditions together. Golden cases from the consulting library are not built yet.

## 2. Deterministic verification before AI judgment

**Standard.** Check in code anything that can be checked objectively, before any AI judge:
- dollar amounts and calculations;
- award identifiers and company identities;
- solicitation deadlines and status;
- agency attribution;
- certifications and eligibility;
- contract vehicle membership;
- citation validity;
- duplicate records;
- required document sections;
- tool argument validity;
- unknown versus zero.

Never use an LLM to grade arithmetic or validate a fact that records or code can check. A critical deterministic failure cannot be overridden by a favourable AI judgment.

**Met today.**
- Figures and dates are traced to the evidence (`src/lib/ask-mindy/figure-grounding.ts`).
- Answer gates cover freshness dates, unsourced contacts, unsupported absence and unavailable-as-zero (`src/lib/chat/eval/answer-gates.ts`).
- `factViolations` (`src/lib/chat/eval/benchmark-grade.ts`) wraps both.
- Result states (`src/lib/mcp/result-contract.ts`) separate confirmed zero from unavailable.
- Judge claims are checked in software: a quote must be in the evidence (`src/lib/chat/eval/benchmark-judge.ts`).
- The benchmark runner records malformed tool arguments and tool errors.

**Gap.**
- No deterministic check yet for eligibility, vehicle membership, agency attribution or duplicate records against authoritative records.
- No rule yet in code that a critical deterministic failure fails the case whatever the judge says.

## 3. Grade research trajectories, not just final answers

**Standard.** Evaluate the whole observable research trajectory:
- tool choice and argument accuracy;
- decision-critical evidence investigated;
- earlier findings informing later calls;
- contradictions investigated;
- unavailable sources handled;
- recovery from failures;
- missed obvious follow-ups;
- premature stopping;
- recommendations supported by the evidence.

Identify the earliest material failure in the process. Reward meaningful evidence, never tool-call volume. Different research paths are acceptable when they meet the same evidence requirements.

**Met today.**
- Trajectory cases: tool order and count plus answer shape (`src/lib/evals/trajectory.ts`, `evals/cases/ask-mindy-trajectory.json`).
- The T7 thoroughness review covers material dimensions investigated, follow-up linkage, repeated calls, recovery after empty results, missed follow-ups, recommendations backed by quoted evidence, and premature stop.

**Gap.**
- The earliest-material-failure label is not recorded.
- The thoroughness review lives in the benchmark runner, not yet in `npm run eval`.

## 4. Independent AI judges

**Standard.** Use AI judges only where code cannot settle the question: strategic reasoning, recommendation quality, customer relevance, research thoroughness, actionability, interpretation of evidence.
- The primary judge comes from a different model family than the model under test wherever practicable.
- A second independent judge scores a representative sample.
- Disagreements are recorded, never averaged away.
- The model that wrote an answer is never the sole authority on whether it is correct.

**Met today.** The cross-family judge is enforced: it refuses a judge equal to the answering model. Gemini 4 Neon judged T7, which had no Gemini candidate.

**Gap.** The second-judge sample and the disagreement record are not built yet.

## 5. Human expert calibration

**Standard.** Calibrate AI judges against human government-contracting expertise: Eric's consulting method, verified historical reports and expert-reviewed answers. Humans review:
- representative successes and failures;
- cases where judges disagree;
- high-impact strategic recommendations;
- cases that expose rubric gaps.

Keep every human override or dismissal, with its reason, so the system learns to tell real defects from noise.

**Gap.** No calibration set or override store exists. The first one is the 10-answer human review packet of the harness experiment.

## 6. Separate evaluation dimensions

**Standard.** Never one intelligence score. Measure each of these on its own:
- factual accuracy;
- decision-critical accuracy;
- evidence coverage;
- research thoroughness;
- strategic judgment;
- customer specificity;
- recommendation quality;
- unsupported claims;
- hallucinations;
- task completion;
- reliability;
- cost;
- latency.

Prefer binary, evidence-backed assertions. A strong writing score never compensates for a fabricated contract, a wrong eligibility call or an unsupported recommendation.

**Met today.** `CaseOutcome.axes` holds per-dimension pass/fail. T7 reports pooled facts, decision-critical facts, invented entities, ungrounded figures, completion, cost and seconds separately.

**Gap.** Strategic judgment, customer specificity and recommendation quality are not yet separate binary axes.

## 7. Consistency across repeated runs

**Standard.** One success does not show production reliability. Measure:
- the per-run success rate;
- pass@k (at least one of k runs passes);
- pass^k (all k runs pass);
- variation in facts and recommendation quality;
- provider failures and incomplete answers.

For customer-facing intelligence, consistent correctness beats occasional brilliance. Failed calls, empty answers and timeouts count against task completion and are never silently dropped.

**Met today.** Model suites run 3 times and a case passes only if all runs pass, which is pass^k. Ungraded is never a pass. T7 reports per-run spread and counts every failed answer.

**Gap.** pass@k and the per-run rate are not reported next to pass^k yet.

## 8. Reproducible evaluation and regression attribution

**Standard.** Every run records:
- model and provider, and the model version where available;
- reasoning settings;
- prompt version and harness version;
- tool definitions and versions;
- evidence snapshot and timestamp;
- rubric version;
- judge model and version;
- tokens, actual cost and time;
- the trajectory and the final answer.

There are two kinds of evaluation:
- **Frozen replay:** identical evidence and controlled conditions, including clock and seed where supported, to isolate changes in models, prompts, tools and harness.
- **Live evaluation:** current production-equivalent data and tools, to catch source changes, provider failures and real regressions.

Attribute every regression to its origin: data, tool execution, research planning, evidence interpretation, premature completion, model reasoning, context compaction, synthesis or verification. Not every failure is the model's.

**Met today.**
- The run fingerprint records the git SHA, case inputs, prompt hashes, the tool list, model ids, the staging config and verdict-changing settings (`src/lib/evals/fingerprint.ts`).
- The benchmark runner records the serving provider, tokens and billed cost, and the full trajectory.
- Frozen replay exists for search and recompete (`mcp-find-replay`, `recompete-parity`).

**Gap.**
- No evidence snapshot or replay for Ask Mindy model runs: they are live only.
- Rubric and judge versions are not in the fingerprint.
- No regression-origin label.

## 9. Production failures become permanent tests

**Standard.** Review production traces with customer privacy protected.
- Classify each failure and find its earliest incorrect decision.
- Group repeats by root cause.
- Turn objectively verifiable patterns into deterministic regression tests.
- Add complex reasoning failures to the expert-reviewed set.
- Start with a sample of 50–100 failed traces when enough exist, most consequential and most frequent first.

Collect no unnecessary customer data, and never send private documents to an evaluation provider that is not approved for them.

**Met today.** The self-check routine opens self-fix issues with evidence. CLAUDE.md's "one fix = every surface" and silent-failure rules apply.

**Gap.** No privacy-safe trace sampling or failure taxonomy exists yet.

## 10. Release gates protect customer quality

**Standard.** A change to models, prompts, tools or the Agent Harness must show improvement, or no loss, on the relevant evaluation set. A release is blocked for:
- a critical factual regression;
- fabricated entities or awards;
- an unsupported high-impact recommendation;
- a broken customer workflow;
- a wrong eligibility conclusion;
- unknown shown as a measured zero;
- a security or privacy regression.

Set thresholds before running. Never move a threshold afterwards to suit a preferred model. Green CI is not enough: the customer must get better, or equally reliable, intelligence.

**Met today.**
- `evals-first.md` rule 3: a blocker regression stops the PR.
- Committed baselines, `--compare`.
- verify-ask-mindy's before/after rule.
- The harness experiment fixed its criteria before running.

**Gap.** Fabricated entities, unsupported high-impact recommendations and wrong eligibility are not yet named blocker axes in the Ask Mindy suite.

## 11. Optimise for customer outcomes, not token cost

**Standard.** Cost and latency matter, but they are not the goal. The questions are:
- whether cheaper models become substantially more intelligent inside Mindy's Agent Harness;
- whether frontier models become more capable inside it;
- whether more research produces better customer decisions;
- whether escalation helps hard investigations;
- whether customers get more thorough, actionable intelligence.

Measure total cost per successfully completed customer task, including retries, research, verification and escalation. A more expensive answer can be the better product decision when it delivers materially more valuable intelligence.

**Met today.** Cost per answer is reported as billed, and unknown cost is never $0.

**Gap.** Cost per *successfully completed* task, including retries and escalation, is not computed yet.

## Order of work for the open gaps

1. Golden-case schema (principle 1) and named blocker axes (principles 2 and 10) in the Ask Mindy suite.
2. Report pass@k, pass^k and the per-run rate side by side (principle 7), and cost per successful task (principle 11).
3. Second-judge sample with a disagreement record, and the human calibration and override store, seeded by the harness experiment's review packet (principles 4 and 5).
4. Move the T7 runner and its thoroughness review into `npm run eval` as a suite (principle 3), adding the earliest-failure label and rubric and judge versions in the fingerprint (principle 8).
5. Evidence snapshot and frozen replay for Ask Mindy runs (principle 8).
6. Privacy-safe production trace review and failure taxonomy (principle 9).
