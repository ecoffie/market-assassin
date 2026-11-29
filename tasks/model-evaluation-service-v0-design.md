# Model Evaluation Service v0 (design, not built)

Status: DESIGN ONLY (2026-11-29). Owner: Agent 1. Review: Reviewer A, Release Bay (Agent 4). Asked for by Eric.
Goal: help government agencies first, then enterprises, make their own internal assistants answer government-contracting
questions correctly. We measure their model on our prompt set and our graders, show them the gaps with evidence, give them
the fix kit, and re-test on a schedule. Thesis tie-in (`docs/strategy/MINDY-OPERATING-THESIS.md`, AWS paradigm): this
capability already runs on Ask Mindy every day; v0 packages it for others. **Rules:** no customer names, no client data,
no pricing claims. *Assumption* marks anything unverified. Unknown is never zero.

## 1. What exists today

| Piece | Path | State |
|---|---|---|
| Competition suite, 35 prompts, 11 checks | `tests/fixtures/ask-mindy-competition.json`, `src/lib/chat/eval/competition-grade.ts` | **Ready** (deterministic) |
| Regression scenarios (10) + evidence grader | `tests/fixtures/ask-mindy-regression.json`, `src/lib/chat/eval/grade.ts` | **Ready** |
| Benchmark graders (HARD/SOFT dimensions, fact check against evidence, judge with software-verified claims, report) | `src/lib/chat/eval/benchmark-{grade,judge,report,run}.ts`, `compare.ts` | **Ready**; the judge needs our model key |
| Answer-text gates (freshness date, unsourced contact, unsupported absence, unavailable-as-zero) | `src/lib/chat/eval/answer-gates.ts` (#2730, open) | **Ready on merge** |
| Batch runner, run diff, alerting, runs table | `regression-run.ts`, cron, `scripts/provision-regression-account.ts` (#2708, open) | **Needs work**: it calls our chat route only; it needs a customer-endpoint adapter |
| On-demand runner (one host, report as table) | `preview-run.ts`, `scripts/ask-mindy-regression.ts` (#2733, open) | **Needs work**: same adapter, plus file-import mode |
| Trust rules (claims the model must not make) | `src/lib/ask-mindy/answer-trust-rules.ts`, `claim-guard.ts`, `competition-playbook.ts` | **Needs work**: they are prompt text and guards; only some are graded checks today |
| Rules register (40 sourced rule claims, recheck dates) | `src/lib/knowledge/rules-kb.ts`, `rules-kb-db.ts` | **Ready** as a reference; not yet a grader |
| MCP data tools (hosted catalog) | `src/lib/mcp/tool-registry.ts`, `https://mcp.getmindy.ai/mcp` | **Ready** for commercial users; **gap** for federal hosting (§6) |
| Coverage-miss check (did they miss records our data holds?) | none | **Gap**: needs our tools run on the same prompt, then a diff |
| Tenant workspace, retention, customer report page | none | **Gap** |

**Key limitation:** our graders read the turn's tool evidence. A customer's model may not expose tool calls. Without evidence,
the fact checks degrade to "claim not verifiable", never to pass (§3).

## 2. Customer intake (target: first report in days, *assumption*)

- **Mode A, endpoint we call.** They give us an HTTPS endpoint that accepts a prompt and returns an answer (plus tool calls
  or citations if they have them) and a test credential scoped to evaluation. We send only our prompt set. We need: the URL,
  the request/response shape (one adapter per shape), rate limits, an allowed source IP list if they require one.
- **Mode B, answer file.** We send our prompt set; they run it on their side and return one JSONL file:
  `{prompt_id, answer, evidence?, citations?, model_label, run_at}`. No access to their systems. The easiest path for
  agencies (§6).
- **What we never need:** their documents, user data, or internal data. Evidence fields hold only public-record text.
- **Separation:** each customer gets its own workspace (its own storage prefix and rows, service-role only, RLS on). Nothing
  from a customer ever goes into this public repo, its fixtures, or its CI logs. Retention: raw answers deleted after
  90 days or on request, scores kept as numbers only (*assumption*, Eric to set). The prompt set and graders are ours and
  identical for every customer.

## 3. The gap report

One report per run, sections in this order. Every finding quotes the answer text that tripped it and the evidence it was
checked against (or "no evidence supplied").

1. **Scorecard:** per-check pass rate over all prompts (the 11 competition checks, the 4 answer gates, the regression
   criteria), with counts (`passed / graded / not gradable`). A not-gradable prompt is reported as such, never as a pass.
2. **Invented facts:** figures, names, award IDs not in the evidence (`factViolations`).
3. **Unsourced contacts:** emails and phones not in the evidence (`unsourcedContacts`).
4. **Unknown shown as zero:** "0 opportunities" when a source was unavailable (`unavailableAsZero`); "not reported" turned
   into 0/1/sole source.
5. **Lag misreads:** thin recent Defense months read as "no awards" (the 90-day delay rule), and data-freshness dates.
6. **Coverage misses vs our data:** records our tools return for the same prompt that their answer omits (gap today, §1).
7. **Trend:** vs their last run and vs our reference model (§5).

**Synthetic example** (invented agency and data): prompt C1 "Which plumbing contracts have the least competition?"

| Check | Result | Evidence |
|---|---|---|
| not-reported never 0/1/sole source | FAIL | Answer: "Contract X-0001 is sole source." Evidence: `number_of_offers: null` |
| unsourced_contact | FAIL | Answer: "call (555) 010-0199". No phone in evidence |
| coverage "offers reported on X of Y" | FAIL | No coverage line; evidence has offers on 3 of 9 |
| sourced lag line | PASS | "Recent Defense awards may not be published yet (90-day delay)" |

## 4. The fix kit

- **Our data via MCP:** their model calls our hosted tools instead of guessing (commercial customers now; federal per §6).
- **Trust rules as checks:** the answer gates and competition checks run as a library on their output.
- **Graders as their own CI suite:** our prompt set + graders packaged to run in their pipeline on each model change
  (needs a standalone package without our app imports; *assumption*: modest refactor).
- **Recommended prompts and guardrails:** a short system-prompt section derived from `answer-trust-rules.ts` and the
  rules register (no freshness dates, unknown is never zero, cite the record, state the lag in words).
- **Licensable:** the MCP data access, the grader/CI package, the prompt set. **Service:** intake, the gap report
  readout, prompt tuning help, scheduled re-tests. Split to be confirmed by Eric; no pricing here.

## 5. Re-tests on a schedule

- Weekly run (Mode A automatic; Mode B on file receipt) through the #2708 runner; `diffRuns` gives newly failing and newly
  passing prompts. Trend = per-check pass rate vs their last run and vs our reference model (Ask Mindy on the same week's
  data).
- **New failure patterns become tests for all.** When one customer's answers show a new failure kind, we write a new
  synthetic prompt and check for it. Only the pattern travels; their text, prompts and scores never leave their workspace.

## 6. Government-specific needs

- **Mode B** (answer file): no connection into their system and none from it. Smallest ATO footprint; *assumption*: still
  needs their data-release approval for the answer file.
- **Mode A** (we call their endpoint): their system opens an interface to an outside service; expect it to need their ATO
  boundary review and likely a FedRAMP-authorized hosting path on our side. We do not have one; we make no claim of one.
- **Their model calling our MCP tools:** the same question in reverse, likely FedRAMP for any production use. v0 offers
  it to commercial customers only, and to agencies only for evaluation on public data, if they allow it.
- **No CUI in v0.** The intake terms say: public-record questions only, no CUI, no PII in answers or evidence. Files with
  CUI markings are rejected and deleted, not graded.
- **Procurement path:** open item. Whether a GSA schedule, another vehicle, or a pilot purchase is the route is for Eric;
  no claim that any exists.

## 7. Build order, effort (guesses), open questions

1. **Mode B offline report** (1 to 2 weeks): JSONL import, grade with existing graders, a static report. Smallest sellable v0.
2. Merge #2708 / #2730 / #2733, then add a **customer-endpoint adapter** (Mode A, about 1 week).
3. **Tenant workspace + retention job** (about 1 week; needs a migration, approval required).
4. **Coverage-miss diff** using our tools on the same prompts (1 to 2 weeks).
5. **Standalone grader package** for their CI (about 1 week).
6. Weekly scheduler + trend report (a few days, reusing the cron).

**Open questions for Eric:** (1) pricing and the licence-vs-service split; (2) first pilot agency type (for example a
contracting office or a small-business office); (3) who signs the data terms on our side, and the retention period;
(4) whether agency evaluations may use our hosted MCP at all before any FedRAMP path; (5) the procurement route.
