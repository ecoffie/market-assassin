# Mindy Data Loop & Harness Plan

**Status:** Draft for review (2026-12-13). Eric approved all 8 decisions in §4 on 2026-12-13; nothing else here is approved yet.

**How it was made:**
1. A builder session wrote the initial draft.
2. Gemini 4 Neon (high reasoning) audited the draft against `origin/main` (`526ba8254`) and expanded it into a full build plan (§1–§5).
3. The builder session verified all repository facts against `origin/main` and supplied five operational refinements (HIGH-PR consolidation, realistic holiday pacing, W7 deterministic-first split, `#3384` retargeting, synthetic-data guardrail), which are folded directly into this revision.
4. A second builder pass applied six consistency fixes (listed under "Second-pass fixes" below), verified against `origin/main` on 2026-12-13.

It extends `docs/agents/evals-first.md`, `docs/agents/evaluation-principles.md`, and `docs/agents/harness-improvement-loop.md`, and replaces none of them. Root `CLAUDE.md` rule 15 decides every merge.

---

## Verification Status & Reconciled Review Notes

**Verified against `origin/main` (`526ba8254`) by both sessions:**
- Evidence caps: `EVIDENCE_MAX_RESULTS = 12`, `EVIDENCE_MAX_CHARS = 6000` (`src/lib/chat/evidence-policy.ts`).
- Existing nightly regression cron: `src/app/api/cron/ask-mindy-regression/route.ts` (35 competition prompts + B prompts, batch-resume).
- `pass^k`, `pass@k`, per-run rate, and `cost.per_success_usd`: already implemented in `src/lib/evals/harness.ts`.
- `HARNESS_PATCH_PATHS` in `src/lib/evals/patch-gate.ts`: 5 entries, none under `src/lib/ask-mindy/harness/`.
- Golden manifest (`evals/golden/manifest.json`): Suite A = 96 cases / 26 blockers; Suite B = 0 reviewed cases; Suite D = 56 cases / 17 blockers (17 held-out: 11 in `ask-mindy-routing.json`, 6 in `search-plan.json`).
- `retiringModelReport()` (`src/lib/llm/model-table.ts`): lists exactly the 8 remaining `gpt-4o`/`gpt-4o-mini` slots in §1.1.
- `src/lib/admin-identity.ts`: falls back to anonymous `'admin'` for the shared password.
- Supporting modules already on `origin/main`: `dataset-status.ts`, `go-no-go.ts`, `incumbent/replay-cache.ts`, `docs/runbooks/ask-mindy-harness-rollout.md` + `scripts/ops/harness-rollout-check.sql`, `trace-mine.ts`, `audit-doc-paths.mjs`.

**Still unverified (requires Eric's local/prod read):**
- Production `cron_jobs` rows and Vercel Secret values (`CHAT_OPENAI_MODEL`, `BRIEFING_DAILY_PRIMARY_MODEL`).
- Actual weekly volume of eligible production turns (internal + test + free-plan, non-business).
- Daily briefing slot's current served model vs. fallback behavior.
- Actual per-turn cost for Suite A / nightly estimates in §1.3 item 7.

**Five refinements folded into this plan:**
1. **Only GPT-4o dates are fixed.** The holiday schedule cannot force five one-at-a-time HIGH PRs plus 50 labels, 11 gold reviews, Harness v2, and GPT-4o onto Eric in two weeks. GPT-4o stays on the hard **2027-01-07 target / 2027-01-14 shutdown** timeline; all data-loop milestones are paced to Eric's review capacity.
2. **HIGH PRs cut from 5 to 2 on the near-term path** (plus 2 deferred until needed):
   - **Split W0-2:** `W0-2a` (fingerprint rubric/judge hash) is **MEDIUM** and ships now; `W0-2b` (widening `HARNESS_PATCH_PATHS`) is **HIGH** and defers until Harness v2 enters Loop 2.
   - **Combine W3 + W4 migrations:** One single migration creates `ask_mindy_quality_sample_results`, `ask_mindy_answer_labels`, and `ask_mindy_label_overrides` (one `--only` apply for Eric); code PRs remain separate.
   - **Eliminate W4-4 HIGH PR:** `/admin/ask-mindy-review` reads the active taxonomy dynamically from `src/lib/evals/failure-taxonomy.ts` from Day 1, so freezing Taxonomy v1.0 is a **MEDIUM** lib PR with zero admin-UI diff.
3. **W7 split into W7A (deterministic) and W7B (judge-based):** At 20 labels/week with failures a minority, no class will hit 10 confirmed fails + 10 passes by early January. Most classes will honestly read `uncalibrated` for weeks. Deterministic invariant checks (1 confirmed failure) are the realistic January output (**W7A**); calibrated judge checks (**W7B**) follow once sample minimums are met.
4. **W2 unblocking:** `#3384` (stacked on `#3355`, now merged) is retargeted to `main` before review; `#3385` carries the runner fixes missed in `#3372`.
5. **Synthetic questions guardrail (Decision 4):** Never mixed with organic rates, and **never used alone to set or freeze quality criteria**.

**Second-pass fixes (builder session, verified on `origin/main`):**
1. **Harness v2 cannot run in production today.** `harnessEnabledFor` (`src/lib/ask-mindy/harness/index.ts`) returns `false` whenever `VERCEL_ENV === 'production'`, whatever the allowlist says. That is #3355's deliberate guard. `docs/runbooks/ask-mindy-harness-rollout.md` (#3359) assumes Eric only sets the flag, which would do nothing. Any production rollout (Decision 8, W2's "done") first needs **W2-3**, a HIGH PR that allows the harness in production for allowlisted accounts only and corrects the runbook. Near-term HIGH PRs are therefore **3** (W3-1, W4-1, and W2-3 if the comparison passes), plus 2 deferred.
2. **Reviewer notes must not outlive the 30-day purge.** `ask_mindy_answer_labels.free_text_reason` and `ask_mindy_label_overrides.override_reason` can hold pasted answer text that no email/phone scrubber detects. The evidence purge (`purge-chat-evidence`) also sets both to `NULL` once the message's evidence is 30 days old; verdicts, classes, steps and calibration metadata stay. This goes in the same W3-1 migration and purge code, so it adds no HIGH PR.
3. **Deterministic checks are not gated on judge calibration.** W7-1 (check registry) depends on W5-1 only. With no `judge-trust.json` yet, every judge check reads `uncalibrated`, so W7A ships without waiting for W6-1.
4. **No merge-order-dependent tests.** W1-5's red-on-main test checks that `ASK_MINDY_SLOTS.chat` leaves `retiringModelReport()`. The empty report stays W1's "done" criterion.
5. **Count fixed:** W4-1 excludes 7 ineligible cases, not 6.
6. **W3-1 build is not blocked on the cron rows.** Only its production verification needs Ops 0B.

---

## Executive Summary (One-Page Brief)

**Objective:** Turn customer-visible Ask Mindy failures into permanent, deterministic-first regression checks while shipping two priority initiatives through the same eval harness: **GPT-4o retirement (hard deadline 2027-01-14; target done 2027-01-07)** and the **Harness v2 in-app comparison** (`#3355` + `#3384` + `#3385`).

**Core finding from the draft audit:** The draft rightly identifies that Mindy's eval machinery is largely built while **zero real production answers have been human-labelled**. Checking the draft against `origin/main` (`526ba8254`) and `docs/agents/evaluation-principles.md` surfaced **five structural gaps** fixed in this plan:

1. **Broken queue dependency in Step 4:** The draft queues "quality sample failures first", but `src/app/api/cron/ask-mindy-quality-sample/route.ts` stores **zero verdicts** (alert only). W3 adds verdict persistence (sharing one migration with W4).
2. **Evidence truncation creates false failure labels:** `src/lib/chat/evidence-policy.ts` cuts production evidence at **12 results × 6,000 chars** (`… [cut]`), whereas `docs/benchmarks/inapp-repro/PLAN.md` required **60,000 chars** to grade accurately. W3/W4 surface `evidence_truncated` explicitly and add a `cannot_verify` verdict so cut evidence never causes false "invented fact" labels.
3. **Collision with an existing nightly cron:** `src/app/api/cron/ask-mindy-regression/route.ts` already runs nightly (35 competition + B prompts). W9 consolidates with it rather than running two nightly spenders.
4. **Statistical & overfitting gaps in Steps 4–7:** Promoting checks from 3 anecdotes overfits; raw % agreement fails under class imbalance (95% agreement on a 5%-fail class can have 0% failure recall); and `admin-identity.ts` falls back to `'admin'` on shared password or exposes raw emails unless mapped to an opaque `reviewer_handle`.
5. **Missing Principle 8 (Ask Mindy frozen replay) & `patch-gate.ts` blind spot:** W8 adds preview-only frozen tool replay; W0-2b adds `src/lib/ask-mindy/harness/*` to `HARNESS_PATCH_PATHS` when needed.

**Two-track schedule from 2026-12-14:**
- **Fixed-Date Track (GPT-4o Retirement — Target 2027-01-07, Shutdown 2027-01-14):** All 8 remaining `model-table.ts` slots + 2 Vercel prod Secret checks ship via MEDIUM PRs + Eric's ops steps, achieving 7 consecutive zero-call days before Jan 14.
- **Capacity-Paced Track (Harness v2 + Data Loop):** Only **2 HIGH PRs** bring the full human-review loop live (combined W3/W4 schema migration + `/admin/ask-mindy-review` UI). A third, **W2-3** (allow the harness in production for allowlisted accounts), is needed only if the Harness v2 comparison passes and Eric chooses to roll out. `W0-2b` (`HARNESS_PATCH_PATHS`) and `W8-1` (frozen replay) are scheduled afterward without crowding Eric's holiday review queue.

---

## 1. Critique of the Draft Plan

### 1.1 Repository vs. Prompt/Draft Discrepancies (Verified on `origin/main` @ `526ba8254`)

| Item | Prompt / Draft Says | Verified on `origin/main` (`526ba8254`) | Impact on Plan |
|---|---|---|---|
| **Suite D case count** | 40 cases, 17 blockers | **56 cases** (32 `ask-mindy-routing` + 24 `search-plan`), **17 blockers** (6 + 11), **17 held-out** (11 + 6) (`evals/golden/manifest.json` after `#3343`) | Update doc counts; CI already guards all 56. |
| **Principles 7 & 11 (`pass@k`, `pass^k`, per-run, cost/success)** | Listed as open gap #2 in `evaluation-principles.md` | **Already implemented** in `src/lib/evals/harness.ts` (`summarize()` and `consistencyLine()`, returning `null` if `unmeasured > 0` or `passed === 0`) | Do not rebuild; sync `docs/agents/evaluation-principles.md` in a LOW PR. |
| **Existing nightly regression cron** | Omitted; Step 8 treats nightly Ask Mindy runs as net-new | `src/app/api/cron/ask-mindy-regression/route.ts` **already exists** (35 competition + B prompts, batch-resuming 02:00–04:59 UTC, Supabase store, diff-and-alert) | Consolidate Step 8 with this cron; avoid duplicate nightly spend. |
| **GPT-4o remaining slots** | "8 call-site slots must move" (no breakdown) | `tasks/gpt-4o-retirement-inventory-2026-12-12.md` started at 11 slots; `src/lib/llm/model-table.ts` already moved **3** (`CALL_LLM_SLOTS.openai`, `briefing.weekly`, `briefing.pursuit` → `gpt-6-luna`). **Exactly 8 code defaults remain** (`ASK_MINDY_SLOTS.{chat,downgrade,answerFallback}`, `CALL_SITE_SLOTS.{vaultDocParse,proposalBidGates,bidNoBid,proposalChat}`, `briefing.daily:openai`); 2 have prod Secret overrides | Exact PR scope for W1; 2 slots also need Eric's Vercel env check/update. |
| **`HARNESS_PATCH_PATHS` allowlist** | Assumes Loop 2 can patch the harness | `src/lib/evals/patch-gate.ts` allowlists 5 files and **omits `src/lib/ask-mindy/harness/*`** (`#3355`) | Add harness v2 files in deferred HIGH PR `W0-2b` before Loop 2 patches Harness v2. |
| **Blind/seen provenance guard** | Not mentioned in draft | `src/lib/evals/dataset-status.ts` (`#3340`) already enforces `DatasetMeta` (`blind`/`seen`/`dev`, `labelled_by`, `rubric_version`), `perCaseOutputRefusal`, and `runTripwire` (>50% undecided = setup failure) | Reuse directly for calibration and check-validation sets. |
| **Suite B draft gold files** | "`scripts/extraction-eval/gold/` is empty; Eric reviewing 11 drafts" | `origin/main` has only `.gitkeep` (0 reviewed files); 11 unreviewed draft JSONs (`reviewed_by: null`) wait on Eric | Confirms GEPA waits on Eric's review. |
| **Harness v2 rollout & go/no-go tooling** | Mentions `#3355`, `#3384`, `#3385`, `PLAN.md` | `origin/main` already has `#3355`, `#3359` (rollout runbook + SQL), `#3369` (`go-no-go.ts`), and `#3372` (`inapp-repro/PLAN.md` + `pass-rule.json`). `#3384` (needs retarget from `#3355` to `main`) and `#3385` remain open | Reuse `go-no-go.ts` and rollout SQL directly. |

---

### 1.2 Audit Against Eric's 11 Evaluation Principles & Order of Work

Comparing the draft against `docs/agents/evaluation-principles.md` ("Order of work for the open gaps"):

| Principle / Doc Order | Draft Coverage | Assessment |
|---|---|---|
| **1. Golden-case schema & named blocker axes (P1, P2, P10)** | Missing. Draft leaves `ask-mindy-failures.json` on the 5-class schema and omits named blocker axes (`fabricated_entity`, `wrong_eligibility`, `unsupported_high_impact_rec`, `unknown_as_zero`) and the deterministic-overrides-judge rule. | **Gap.** Add in W5 before promoted checks become release blockers. |
| **2. `pass@k`, `pass^k`, per-run rate, cost/successful task (P7, P11)** | Omitted in draft; **already built in `src/lib/evals/harness.ts`**. | **Closed in code; doc stale (W0-1).** |
| **3. Second judge + disagreement record + human calibration & override store (P4, P5)** | Covered in Step 6, but underspecified (no sample-size floor, no chance-corrected metric, no override schema, ignores Harness v2 review packet as seed). | **Weak; hardened in W4/W6.** |
| **4. T7 thoroughness in `npm run eval` + earliest-failure + rubric/judge versions in fingerprint (P3, P8)** | Earliest-failure is in Steps 4–5, but T7 thoroughness in `npm run eval` and rubric/judge versions in `RunFingerprint` are missing. | **Gap.** Add in W0-2a (fingerprint, MEDIUM) and W6-2 (thoroughness, MEDIUM). |
| **5. Evidence snapshot & frozen replay for Ask Mindy (P8)** | **Completely omitted** from draft. | **Major gap.** Added as W8 (HIGH, scheduled after GPT-4o + review loop). |
| **6. Privacy-safe production trace review & failure taxonomy (P9)** | Covered in Steps 4–5, but starts with a fixed list instead of open coding and lacks quality-sample verdict persistence. | **Fixed in W3 + W4.** |

---

### 1.3 Deep Critique of the Eight High-Risk Areas

#### 1. Data Sufficiency (Internal + Test + Free-Plan Traffic)
- **What is unverified:** Eligible production volume (internal `govcongiants.com`, listed test accounts, and free-plan accounts touching zero `BUSINESS_INFO_TOOLS` / `BUSINESS_INFO_SOURCES`) is **unverified** from cloud sessions. If organic eligible traffic is <15–20 turns/week or skewed toward trivial queries, bootstrapping 50 answers and reaching 10+ fails per class will stall.
- **Fallback protocol:**
  1. **Measure first:** After W0 Ops 0B + W3-2 go live, measure 7-day organic eligible volume directly—never assume.
  2. **Seed immediately:** Start open coding with the **Harness v2 in-app comparison answers** (90 internal-account turns across V1–V8 and B1–B7) plus internal `govcongiants.com` dogfooding.
  3. **Synthetic internal supplement (only if organic < 20/week):** Run a weekly batch of public-record GovCon questions through a dedicated internal test account (`QUALITY_SAMPLE_TEST_ACCOUNTS`), tagged `source = 'synthetic_internal'`. **Hard guardrail:** Always report synthetic failure rates separately from organic free-plan/internal rates, and **never use synthetic answers alone to define or freeze production quality criteria**.

#### 2. Bootstrapping the Failure Taxonomy
- **Flaw in draft:** Starting with an engineer-authored fixed list on Day 1 re-introduces engineer-guessed criteria.
- **Correct protocol (Open Coding → Axial Coding → Frozen v1.0):**
  1. **Open coding (first ~50 reviewed answers):** Record `verdict` (`pass | fail | cannot_verify`), `earliest_wrong_step` (`routing | tool_args | tool_failure_recovery | evidence_coverage | grounding_number | grounding_entity | eligibility_logic | synthesis_recommendation | premature_stop | unknown`), and a scrubbed free-text failure description (`taxonomy_version = 'open_coding_v0'`).
  2. **Axial grouping (after 50 answers):** Eric + a builder session (reading scrubbed notes only) group recurring patterns into **6–10 mutually exclusive classes**, aligning with existing `failure-cases.ts` classes where observed and keeping an `other_unclassified` escape hatch.
  3. **Freeze Taxonomy v1.0:** Commit to `src/lib/evals/failure-taxonomy.ts` (`taxonomy_version = 'v1.0'`). Because `/admin/ask-mindy-review` reads the active taxonomy dynamically from that module, freezing v1.0 is a **MEDIUM** PR (no admin-route edit required).
  4. **Who does it:** Eric (or a GovCon expert Eric designates, co-verified on their first 20 answers at ≥85% inter-rater agreement).

#### 3. Label Store Design, Privacy, Purge Survival & Reviewer Identity
- **Combined single migration (reduces Eric's HIGH migration burden from 2 to 1):** Create all three eval-loop tables in one idempotent migration (`ask_mindy_quality_sample_results`, `ask_mindy_answer_labels`, `ask_mindy_label_overrides`).
- **Zero customer text or PII in any of the three tables:** Store only `message_id` (soft ref, no `ON DELETE CASCADE`), non-PII structural metadata (`answering_model`, `harness_version`, `evidence_basis`, `evidence_truncated`, `verdict`, `taxonomy_version`, `failure_class`, `earliest_wrong_step`, `rubric_version`, email/phone-scrubbed short note, `reviewer_handle`, timestamps). When `purge-chat-evidence` strips `trace.evidence` at 30 days, all viewable turn content disappears while aggregate counts and calibration metadata survive cleanly. The same purge sets `ask_mindy_answer_labels.free_text_reason` and `ask_mindy_label_overrides.override_reason` to `NULL` for that message, because a reviewer could paste answer text that no scrubber detects.
- **Evidence truncation safety:** Parse `… [cut]` and `tool_executions.length > EVIDENCE_MAX_RESULTS` (`12`) at sample and review time, persist `evidence_truncated: boolean`, display a loud truncation warning in `/admin/ask-mindy-review`, and provide a `cannot_verify` verdict (unknown is never pass or fail).
- **Opaque reviewer identity:** `src/lib/admin-identity.ts` returns raw `actorEmail` for session/2FA and `'admin'` for shared `ADMIN_PASSWORD`. Require `method === 'session' || method === '2fa'` on `/api/admin/ask-mindy-review/**` (reject shared password with `403`), and map `actorEmail` server-side to an opaque `reviewer_handle` (salted hash or staff handle map)—zero email addresses stored in labels or exported to evals.
- **Live eligibility re-check:** Every `GET` on the review queue re-runs `evidenceEligibility()`, `businessInfoTouched()`, `private_docs_read !== true`, `actingScopeKind === 'own'`, `trace->evidence IS NOT NULL`, and `created_at >= now() - 30 days`. A free user who upgrades to paid disappears immediately.

#### 4. Judge Calibration (Statistics, Bar, Re-Calibration & Fingerprinting)
- **Why raw 90% agreement fails:** On a 5%-failure class, a judge that always predicts `pass` achieves 95% raw agreement and 0% failure recall.
- **Metrics per failure class:**
  1. **Gwet's AC1** (chance-corrected agreement robust to skewed prevalence) + **Cohen's κ**;
  2. **Fail Recall (TPR):** `TP / (TP + FN)` — protects release gates against missed regressions;
  3. **Fail Precision (PPV):** `TP / (TP + FP)` — controls alert noise;
  4. **Judge-vs-Judge disagreement rate** (Primary Judge Family B vs. Secondary Judge Family C, both distinct from Answering Family A, OpenRouter `dataCollection: 'deny'`).
- **Minimum sample size:** **n ≥ 30 human-labelled examples** with **≥10 confirmed `fail` and ≥10 confirmed `pass`** per class. Below that, status is honestly **`uncalibrated` (unknown)**—never trusted.
- **Recommended trust bar (for Eric's approval):** `Fail Recall ≥ 0.85` AND `Precision ≥ 0.80` AND `Gwet's AC1 ≥ 0.75` (`cannot_verify` excluded from denominator and reported separately).
- **Automatic staleness triggers:** Status flips to `stale` on any change to (a) judge model ID, (b) rubric prompt SHA-256, (c) answering model family or major harness version, or (d) >60 days without a 20-answer drift spot-check.
- **Fingerprint upgrade (Principle 8):** Hash `judge_model`, `judge_rubric_hash`, and `secondary_judge_model` into `RunFingerprint.settings` in `src/lib/evals/fingerprint.ts` (MEDIUM PR `W0-2a`).

#### 5. Labels → Pass/Fail Checks (Deterministic First, Anti-Overfitting, Realistic Pacing)
- **Deterministic before AI judge (Principle 2):** Code checks always run first for structured invariants (invented names/UEIs/contracts, `unknown` shown as `0`, set-aside/eligibility mismatch, agency/vehicle attribution, freshness wording, truncation, tool trajectory). A **critical deterministic failure fails the case outright**, overriding any LLM judge.
- **Realistic two-phase output (W7A vs W7B):**
  - **W7A — Deterministic invariant checks (January):** Only **1 confirmed production failure** is needed to add a regression test + deterministic check (`docs/agents/data-integrity.md`).
  - **W7B — Heuristic / LLM-judged checks (post-January, as label counts mature):** Require **≥5 human `fail` labels across ≥3 distinct questions/accounts**, validated via `src/lib/evals/dataset-status.ts` (`#3340`) against a `blind` split (or 14-day **shadow mode** in the daily quality sample when blind fail count <5), AND for LLM-judged checks, `judge-trust.json` status MUST be `trusted` (otherwise returns `pass: null` / `unknown`, never silently passing).
- **Freezing:** Checks live under `src/lib/evals/checks/` (already protected by `GOLDEN_PROTECTED_PATHS` `/^src\/lib\/evals\//` in `golden.ts`), versioned and modified only in reviewed PRs.

#### 6. Ask Mindy Evidence Snapshot & Frozen Replay (Principle 8 — Missing from Draft)
- Live SAM.gov/USAspending drift makes PR/model/prompt comparisons noisy. Follow `src/lib/evals/incumbent/replay-cache.ts` (`#3337`): add a preview/local-only `ASK_MINDY_REPLAY_MODE=record|replay` shim (hard-refused when `VERCEL_ENV=production`), failing explicitly with `replay_cache_miss` on unrecorded tool calls (never silently calling live APIs or returning `0`). Keep **both** Frozen Replay (PR/model/harness diffs) and Live Eval (nightly drift + post-deploy). Scheduled as **W8** (HIGH, after GPT-4o and core review loop).

#### 7. Scheduled Suite A Cost, Cadence & Consolidation with `/api/cron/ask-mindy-regression`
- `src/app/api/cron/ask-mindy-regression/route.ts` already runs 42 prompts nightly. Running 26 Suite A blockers × 3 runs = 78 turns/night separately would double alerts and could cost ~$900–$3,500/month on Opus (**unverified** until Ops 0A measures exact $/turn).
- **Recommendation:** Measure exact $/turn during Ops 0A first; consolidate into one scheduled runner; run **26 blockers × 1 run nightly** (drift tripwire) + **× 3 runs (`pass^3`) weekly** (consistency), behind a hard per-run USD budget cap.

#### 8. Critical-Path Integration: GPT-4o Retirement (2027-01-14) & Harness v2 Comparison
- **GPT-4o (Fixed Deadline):** 8 code defaults remain in `model-table.ts` (3 already moved on `origin/main`):
  - Slots 5–7 (`vaultDocParse`, `proposalBidGates`, `bidNoBid` → `gpt-6.1-terra`): unblocked immediately once Eric runs `eval-cap-parse` (`#3352`).
  - Slot 8 (`proposalChat` → `gpt-6.1-terra`): needs Eric's measured longest output for proposal chat on terra (`scripts/eval-proposal-chat-cap.ts`, #3395), because #3331's ceiling guard refuses the swap without it.
  - Slots 2–3 (`downgrade`, `answerFallback` → `gpt-6-luna`) & Slot 1 (`chat` → `gpt-6.1-terra`): unblocked once Eric records Suite A baseline (Ops 0A) + checks Secret `CHAT_OPENAI_MODEL`.
  - Slot 9 (`briefing.daily:openai` → `gpt-6-luna` default): mini briefing gold set + Eric checks Secret `BRIEFING_DAILY_PRIMARY_MODEL`.
- **Harness v2 Comparison:** Retarget `#3384` to `main` (since `#3355` merged), land `#3384` + `#3385`, run 90-turn preview benchmark against frozen `pass-rule.json`, and feed its 15-answer human review packet directly into W4 open coding. A production rollout additionally needs W2-3: the harness refuses production in code today.

---

## Scoring rule: truth is the answer key, a frontier model is the ceiling (Eric, 2026-12-13)

Every model comparison in this plan, including each GPT-4o slot, follows these rules:
1. **Score against verified truth**, never against another model's output. Truth means:
   - human verdicts (Eric's, or a designated expert's);
   - frozen gold cases;
   - deterministic checks against source records (grounded facts, invented names and figures, unknown never shown as zero).
2. **Run a frontier model as the ceiling arm**, Opus 5.5 or Fable 5.2, scored against the same truth. Report each candidate as a share of the ceiling (e.g. "terra reaches 92% of Opus"), so the headroom and the price/quality trade-off are visible. The ceiling arm is a reference, never the answer key.
3. **gpt-4o is only the "no worse than today" floor.** It is what production runs now, so a swap must not score below it. Agreement with gpt-4o is never a pass bar.

**Why:** #3276's bid/no-bid eval failed gpt-6.1-terra on "≥80% agreement with gpt-4o". gpt-4o had said skip on 15 of 15 opportunities because the eval gave it an empty company profile, so the metric rewarded copying a weaker model's mistake.

**How each slot applies it:**
- **Bid gates and bid/no-bid** (#3407): a blinded review packet goes to Eric, his verdicts become the gold file, and the eval scores every model against them, with a `claude-opus-5-5` ceiling arm.
- **Daily briefing** (#3405): the grounding check is the truth, with an Opus reference arm.
- **Proposal chat** (#3395): output length only. There's no quality truth yet, so the script says so rather than inventing one.
- **Ask Mindy slots 1–3**: suite A's gold and deterministic checks, with the existing `opus-5.5-high` staging config as the ceiling arm in `--configs`.
- **Cost still decides per job:** Opus 5.5 lists at $4 / $20 per million tokens and Fable 5.2 at $8 / $40, against terra's $1 / $5. The cheapest model that reaches an agreed share of the ceiling on truth wins. That share is Eric's call per job.

## 2. Comprehensive Execution Plan

All workstreams extend `src/lib/evals/`, `scripts/eval/run.mts`, and `npm run eval`. Risk tiers follow `src/lib/release/risk-tier.ts` and `docs/agents/release-trains.md`. Builder agents **never** merge, deploy to production, apply migrations, or touch production env vars, flags, or `cron_jobs` rows. LOW/MEDIUM PRs merge via Release Bay (`scripts/release/train.ts`) after independent cross-LLM approval at exact head (when `docs/agents/self-merge.json` is enabled); HIGH PRs require two independent reviewers (including cross-LLM) plus Eric's explicit OK, one at a time.

---

### Workstream W0: Unblock Baselines, Production Signals & Harness Plumbing

- **Goal:** Activate production signals, record Suite A's baseline, sync stale docs, and add judge/rubric versioning to `RunFingerprint`.
- **Deliverables:**
  1. **Owner Ops 0A (Eric):** Run Suite A (`ask-mindy`) baseline on a preview of `main` (`#3323` command, `--token-file` 0600) and commit `evals/baselines/ask-mindy.json` via PR (**Tier: MEDIUM**).
  2. **Owner Ops 0B (Eric):** Add/verify the 3 production `cron_jobs` rows (`/api/cron/llm-spend-alert`, `/api/cron/ask-mindy-quality-sample`, `/api/cron/purge-chat-evidence`) and confirm `ASK_MINDY_QUALITY_JUDGE_MODEL` (OpenRouter cross-family) + `QUALITY_SAMPLE_TEST_ACCOUNTS`.
  3. **Owner Ops 0C (Eric):** Run `scripts/eval-cap-parse.ts` (`#3352`) for Vault doc parse max output ceiling, and check Vercel Secret values for `CHAT_OPENAI_MODEL` and `BRIEFING_DAILY_PRIMARY_MODEL`.
  4. **PR W0-1 (Doc Sync — `docs/agents/evaluation-principles.md`):** Mark Principles 7 & 11 (`pass@k`, `pass^k`, per-run, cost/success) as met in `harness.ts`, update Suite D count to 56 cases, and link this plan.
     - **Risk Tier:** **LOW**.
     - **Acceptance:** `scripts/audit-doc-paths.mjs` passes.
  5. **PR W0-2a (Fingerprint Judge & Rubric Versioning):** Add `judge_model`, `judge_rubric_hash`, and `secondary_judge_model` to `RunFingerprint.settings` in `src/lib/evals/fingerprint.ts` and `src/lib/evals/suites/ask-mindy.ts`.
     - **Risk Tier:** **MEDIUM** (split from `patch-gate.ts` so it ships without touching the HIGH queue).
     - **Red-on-main test:** Two runs with identical cases/models but different rubric prompt strings produce different `RunFingerprint.id` (red on main).
  6. **PR W0-2b (Deferred until Loop 2 targets Harness v2 — `HARNESS_PATCH_PATHS` update):** Add `src/lib/ask-mindy/harness/(index|requirements|names)\.ts` to `HARNESS_PATCH_PATHS` in `src/lib/evals/patch-gate.ts`.
     - **Risk Tier:** **HIGH** (policy-escalated: widens automated patch-gate allowlist).
     - **Red-on-main test:** `decidePatch` allows a clean diff to `src/lib/ask-mindy/harness/requirements.ts` while still rejecting `GOLDEN_PROTECTED_PATHS`.
- **Owners:** Eric (Ops 0A–0C, deferred HIGH approval for W0-2b); Builder agent (W0-1, W0-2a, W0-2b); Cross-LLM reviewers.
- **Dependencies:** None.
- **Rough Size:** Eric ~2 hours; Builder 0.5 day.
- **Measured "Done" in Production:** `npm run eval -- --suite ask-mindy --compare` exits `0` or `1` (never `2`); `cron_job_runs.http_status = 200` on 2 consecutive days for all 3 crons; `purge-chat-evidence` returns `remaining: 'none'`; `ask-mindy-quality-sample` returns `complete: true` with measured `sampled` and `excluded` counts.

---

### Workstream W1: GPT-4o / GPT-4o-mini Retirement (FIXED DEADLINE: Target 2027-01-07; Shutdown 2027-01-14)

- **Goal:** Move all 8 remaining `gpt-4o`/`gpt-4o-mini` code defaults in `src/lib/llm/model-table.ts` and any retiring prod Secrets off retiring models, proven through the harness and `#3331` ceiling guard, with a 7-day zero-call soak before shutdown.
- **Deliverables (all MEDIUM code PRs — zero HIGH-queue contention):**
  1. **PR W1-1 (Slots 5–7: `vaultDocParse`, `proposalBidGates`, `bidNoBid` → `gpt-6.1-terra`):** Update `CALL_SITE_SLOTS` + `#3331` ceiling test + before/after proof on `eval:cap-parse` and 12-notice proposal eval. **Tier: MEDIUM.**
     - **Red-on-main test:** `retiringModelReport()` excludes slots 5–7; `#3331` max-output-tokens guard passes against Eric's measured ceiling.
  2. **PR W1-2 (Slot 8: `proposalChat` → `gpt-6.1-terra`):** Update `CALL_SITE_SLOTS.proposalChat` + fixed proposal-chat prompt before/after on preview. **Tier: MEDIUM.**
     - **Red-on-main test:** `retiringModelReport()` excludes `proposalChat`; proposal-chat regression passes.
  3. **PR W1-3 (Slots 2–3: `downgrade`, `answerFallback` → `gpt-6-luna` + repoint `fallback-mini`):** Update `model-table.ts` + preview Suite A subset on `over-budget-terra` / `fallback-luna`. **Tier: MEDIUM.**
     - **Red-on-main test:** `retiringModelReport()` excludes `downgrade` and `answerFallback`; 0 blocker regressions.
  4. **PR W1-4 (Slot 9: `briefing.daily:openai` → `gpt-6-luna` + mini briefing gold set):** Add N=10 public-data briefing gold fixture (graded for invented facts/numbers) and update code default. **Tier: MEDIUM.**
     - **Red-on-main test:** Briefing gold eval passes with 0 invented facts; `retiringModelReport()` excludes `briefing.daily:openai`.
  5. **PR W1-5 (Slot 1: `ASK_MINDY_SLOTS.chat` → `gpt-6.1-terra` at low answer effort):** Update default after Suite A `--configs current,terra-low` preview run passes with 0 blocker regressions and TTFT within `+1.5s`. **Tier: MEDIUM.**
     - **Red-on-main test:** `retiringModelReport()` no longer lists `ASK_MINDY_SLOTS.chat` (red on main); Suite A `--compare` passes. (The empty report is W1's "done" criterion, not this PR's test, so the test does not depend on W1-4 merging first.)
  6. **PR W1-6 (Cleanup `TOOL_COMPATIBLE_PLANNERS` + non-prod `scripts/` gpt-4o refs; keep `usage-cost.ts` pricing):** **Tier: MEDIUM.**
     - **Red-on-main test:** Audit test asserting zero active production call sites reference `gpt-4o` or `gpt-4o-mini` (excluding price table and historical fixtures).
  7. **Owner Ops W1-7 (Eric):** Update Vercel prod Secrets (`CHAT_OPENAI_MODEL`, `BRIEFING_DAILY_PRIMARY_MODEL`) if either still points to `gpt-4o*`, then verify via `npx tsx scripts/report-retiring-model-usage.mts`.
- **Owners:** Builder agent (W1-1..W1-6); Eric (Ops 0C, Ops W1-7); Cross-LLM reviewers.
- **Dependencies:** W1-1 ← Ops 0C; W1-3 & W1-5 ← Ops 0A; W1-6 ← W1-1..W1-5 + Ops W1-7.
- **Rough Size:** 5–6 builder-days (parallelizable across 2 builders).
- **Measured "Done" in Production:** `retiringModelReport()` is `[]` on `main` AND `report-retiring-model-usage.mts` shows **0 calls** to `gpt-4o`/`gpt-4o-mini` for **7 consecutive days** ending no later than **2027-01-13** (target first zero-call day: **2027-01-07**).

---

### Workstream W2: Harness v2 In-App Comparison & Rollout Decision

> **CANCELLED by Eric, 2026-12-13.** The Ask Mindy harness ship decision belongs to the release-gate eval run by another agent, with both arms judged by Gemini 4 Hydrogen. No separate in-app comparison will run. The merged runner stays; #3403 is closed. W2-3 (allowing the harness in production for allowlisted accounts) is still needed for any rollout and belongs to whoever owns that decision. The text below is kept for the record.

- **Goal:** Run the frozen 90-turn interleaved in-app comparison (`Haiku 5.5 + Harness v2` vs `Opus 5.5 research mode`) on one preview, generate a single `go-no-go.ts` verdict, and produce a 15-answer human review packet to seed W4 open coding.
- **Deliverables:**
  1. **PR `#3384` (retarget from `#3355` branch to `main`, then review):** Per-request token usage in research trace (required to price Haiku 5.5's >100k long-context tier). **Tier: MEDIUM** (verify against `risk-tier.ts` after retarget).
  2. **PR `#3385` (in flight):** Runner fixes missed in `#3372`. **Tier: MEDIUM**.
  3. **Owner Ops W2-1 (Eric):** Deploy one preview of `main` containing `#3355` + `#3384` + `#3385`; set preview-only env vars per `docs/benchmarks/inapp-repro/PLAN.md` §4 (`ASK_MINDY_HARNESS=true`, `ASK_MINDY_HARNESS_ALLOWLIST=<H>`, `ASK_MINDY_TRACE_EVENTS=true`, `ASK_MINDY_TRACE_RESULT_CHARS=60000`); confirm equal profiles on H and O; run 90 turns + `grade-pooled.mts` + `thoroughness.mts` + `go-no-go.mts`.
  4. **PR W2-2 (Benchmark Report + 15-Answer Human Review Packet):** Commit scrubbed results (zero emails/session IDs), pass-rule evaluation, and 15-answer human review packet. **Tier: LOW** (markdown; **MEDIUM** if JSON artifacts added).
     - **Acceptance:** Zero `null` costs, zero SHA drift, zero `NOT_RESEARCH_ERROR`, `judgedCoverage()` returns `[]`.
  5. **PR W2-3 (HIGH, only if GO and Eric chooses to roll out — allow the harness in production for allowlisted accounts):** Change `harnessEnabledFor` in `src/lib/ask-mindy/harness/index.ts` so production runs the harness only for exact addresses on `ASK_MINDY_HARNESS_ALLOWLIST` (never a domain wildcard, never without the flag), and correct `docs/runbooks/ask-mindy-harness-rollout.md` to name this PR as the prerequisite.
     - **Risk Tier:** **HIGH** (changes production behaviour behind a production flag).
     - **Red-on-main tests:** (a) production + flag + allowlisted address → harness runs (red on main, which refuses production); (b) production + flag + non-allowlisted address → research mode unchanged, byte-identical to the flag-off snapshot; (c) production without the flag → unchanged.
- **Owners:** Builder agent (`#3384` retarget, `#3385`, W2-2, W2-3); Eric (preview deploy/env, paid run, rollout decision, HIGH approval for W2-3).
- **Dependencies:** `#3384` and `#3385` merged before Ops W2-1.
- **Rough Size:** 1–2 builder-days + 1 Eric run window.
- **Measured "Done" in Production:** If GO, W2-3 is merged, and Eric enables `ASK_MINDY_HARNESS` for an allowlist cohort, `scripts/ops/harness-rollout-check.sql` (`#3359`) stays below all 7 rollback triggers after ≥20 harness turns/day. If NO-GO, flag stays off and failed criteria become W5 golden cases.

---

### Workstream W3: Combined Eval-Loop Schema Migration & Quality-Sample Persistence

- **Goal:** Ship **one combined idempotent migration** covering W3 + W4 tables (halving Eric's migration burden), persist daily quality-sample verdicts with zero customer text/PII, and surface `evidence_truncated` explicitly.
- **Deliverables:**
  1. **PR W3-1 (HIGH #1 — Combined Migration + Quality-Sample Verdict Persistence & Truncation Detection):**
     - **One migration file** `supabase/migrations/<date>_ask_mindy_eval_loop_tables.sql` creating all three tables (zero customer question/answer/evidence text, zero email addresses, no `ON DELETE CASCADE` on labels):
       - `ask_mindy_quality_sample_results`: `id`, `run_id`, `sampled_at`, `message_id unique`, `account_label`, `evidence_basis`, `answering_model`, `judge_model`, `judge_rubric_hash`, `evidence_truncated`, `evidence_result_count`, `deterministic_flags jsonb`, `invented_entities_count`, `incomplete_answer`, `failed`, `unknown_reason`.
       - `ask_mindy_answer_labels`: `id`, `message_id`, `labelled_at`, `reviewer_handle` (opaque, never email), `verdict` (`pass | fail | cannot_verify`), `taxonomy_version`, `failure_class`, `earliest_wrong_step`, `free_text_reason` (scrubbed, ≤500 chars, nulled at 30 days), `evidence_truncated`, `evidence_basis`, `answering_model`, `harness_version`, `source` (`organic | synthetic_internal | benchmark_packet`), `superseded_by`.
       - `ask_mindy_label_overrides`: `id`, `message_id`, `judge_model`, `judge_rubric_hash`, `judge_verdict`, `human_label_id references ask_mindy_answer_labels(id)`, `override_reason` (nulled at 30 days), `created_at`.
     - Extend the evidence purge (`src/lib/chat/evidence-purge.ts`, `purge-chat-evidence`): when a message's evidence passes 30 days, also set `ask_mindy_answer_labels.free_text_reason` and `ask_mindy_label_overrides.override_reason` to `NULL` for that `message_id`. Verdict, class, step and calibration columns are kept.
     - Update `src/lib/chat/eval/quality-sample.ts` and `src/app/api/cron/ask-mindy-quality-sample/route.ts` to detect `[cut]` / >12-result truncation, upsert results on non-dry runs (`?dry_run=1` writes nothing), and fail loudly (`complete: false` + ops alert) if the DB write errors.
     - **Risk Tier:** **HIGH** (migration in `supabase/migrations/`).
     - **Red-on-main tests:** (a) `[cut]` evidence sets `evidence_truncated: true` and never silently treats cut evidence as complete; (b) persistence payload never contains email, question, or answer text; (c) DB write error marks report `complete: false` and alerts; (d) the purge nulls `free_text_reason` and `override_reason` for a 31-day-old message and keeps its verdict and class, while a 29-day-old message is untouched; a failed note purge is reported as incomplete, never as done.
  2. **Owner Ops W3-2 (Eric):** Apply the single migration via `npm run migrate -- --go --only <file>` and verify all 3 tables exist + first daily cron writes rows.
- **Owners:** Builder agent (W3-1); Two cross-LLM reviewers + Eric (HIGH approval + one migration apply).
- **Dependencies:** None to build. Production verification needs Ops 0B (cron rows active).
- **Rough Size:** 2.5 builder-days.
- **Measured "Done" in Production:** 3 consecutive daily runs of `/api/cron/ask-mindy-quality-sample` return HTTP 200, persist rows matching `report.sampled`, report exact `evidence_truncated` rate, and pass a 0-email audit query; a read-only check shows no `free_text_reason` / `override_reason` on any message older than 30 days.

---

### Workstream W4: Human Review Screen, Open Coding & Taxonomy v1.0

- **Goal:** Ship `/admin/ask-mindy-review` over the already-applied W3 tables, complete open coding on the first 50 answers, and freeze Taxonomy v1.0 in a MEDIUM lib PR (no second HIGH admin PR).
- **Deliverables:**
  1. **PR W4-0 (Taxonomy Registry Library — `open_coding_v0`):** Add `src/lib/evals/failure-taxonomy.ts` exporting `ACTIVE_TAXONOMY_VERSION = 'open_coding_v0'`, `EARLIEST_WRONG_STEPS`, and typed class definitions (`[]` initially during open coding, plus validator). **Risk Tier: MEDIUM.**
     - **Red-on-main test:** Unit test validating taxonomy schema, step enum, and `other_unclassified` handling.
  2. **PR W4-1 (HIGH #2 — Privacy-Safe Review API & `/admin/ask-mindy-review` UI):**
     - API routes `src/app/api/admin/ask-mindy-review/queue/route.ts` and `.../labels/route.ts` + UI `src/app/admin/ask-mindy-review/page.tsx`:
       - Auth via `verifyAdminAuth`: **require `method === 'session' || method === '2fa'`** (reject shared `ADMIN_PASSWORD` with `403`); map `actorEmail` server-side to opaque `reviewer_handle`.
       - Live re-check of `evidenceEligibility()`, `businessInfoTouched()`, `private_docs_read !== true`, `acting_scope === 'own'`, `trace->evidence IS NOT NULL`, and `created_at >= now() - 30 days` on every read.
       - Queue priority: (1) unlabelled `ask_mindy_quality_sample_results` where `failed = true`, (2) `unknown_reason IS NOT NULL`, (3) stratified sample of unlabelled eligible passes.
       - Reads active taxonomy dynamically from `src/lib/evals/failure-taxonomy.ts`; renders ephemeral `account_<n>`, truncation warning banner, and `Pass / Fail / Cannot Verify` controls; scrubs/rejects emails & phones in `free_text_reason`.
     - **Risk Tier:** **HIGH** (`src/app/api/admin/**` + `src/app/admin/**` + auth; **no migration**—already applied in W3-2).
     - **Red-on-main tests:** (a) All 7 ineligible cases (paid, trial, Team/pool, `plan_unknown`, business-info turn, client workspace, >30-day/purged) never reach queue response; (b) shared `ADMIN_PASSWORD` returns `403`; (c) raw email/phone rejected/scrubbed and `reviewer_handle` never contains `@`; (d) purged evidence removes item from queue while preserving existing label row.
  3. **Human Labeller Milestone W4-2 (Open Coding Bootstrap — Eric / Designated Expert):** Label first **50 answers** in `open_coding_v0` mode (seeded by W2's 15-answer Harness v2 packet + eligible production/internal answers; synthetic internal tagged separately and never sole basis for criteria).
  4. **PR W4-3 (Freeze Failure Taxonomy v1.0):** Update `src/lib/evals/failure-taxonomy.ts` to `ACTIVE_TAXONOMY_VERSION = 'v1.0'` with the 6–10 clustered classes + definitions + `other_unclassified`. Because W4-1 reads this module dynamically, **zero admin-route files change**.
     - **Risk Tier:** **MEDIUM** (lib + unit tests only!).
     - **Red-on-main test:** Unit test validating every v1.0 class has ID, definition, severity (`blocker | non_blocker`), and deterministic-eligibility flag; invalid class rejected by validator.
- **Owners:** Builder agent (W4-0, W4-1, W4-3); Two cross-LLM reviewers + Eric (HIGH approval on W4-1 only; open coding W4-2).
- **Dependencies:** W4-1 ← W3-2 + W4-0; W4-2 ← W4-1 (and W2-2 seed); W4-3 ← W4-2.
- **Rough Size:** W4-0: 0.5 day; W4-1: 3 builder-days; W4-2: ~2.5 hours Eric (paced across weeks); W4-3: 0.5 day.
- **Measured "Done" in Production:** ≥50 human labels stored in `ask_mindy_answer_labels` with 0 emails in DB, `taxonomy_version = 'v1.0'` active on `/admin/ask-mindy-review`, and organic vs. synthetic counts reported separately.

---

### Workstream W5: Production Failures → Golden Cases, Richer Schema & Named Blocker Axes (Principles 1, 2, 3, 9, 10)

- **Goal:** Add named blocker axes and the deterministic-overrides-judge rule to Suite A, and extend `mine-failures.mts` to turn human-confirmed production `fail` labels into scrubbed draft golden cases.
- **Deliverables:**
  1. **PR W5-1 (Golden-Case Schema v2 + Named Blocker Axes + Deterministic-Override Rule):**
     - Add backward-compatible optional fields (`expected_facts`, `source_records`, `acceptable_unknowns`, `failure_conditions`, `earliest_wrong_step`, `taxonomy_version`) to `types.ts` / `failure-cases.ts` (preserving existing 96 Suite A manifest hashes).
     - Add named blocker axes (`fabricated_entity`, `ungrounded_figure`, `unknown_as_zero`, `wrong_eligibility`, `unsupported_high_impact_rec`, `tool_trajectory`) in `src/lib/evals/suites/ask-mindy.ts` and enforce **Principle 2**: any critical deterministic axis = `false` forces `CaseOutcome.pass = false` regardless of judge verdict.
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** Answer failing `unknown_as_zero` while mock judge returns `pass: true` MUST return `pass: false`.
  2. **PR W5-2 (Production Failure Miner Extension):**
     - Add `--from-labels <scrubbed-export.json>` to `src/lib/evals/trace-mine.ts` and `scripts/eval/mine-failures.mts`, reading ONLY human-confirmed `verdict = 'fail'` rows (never unconfirmed quality-sample alerts or `cannot_verify`), scrubbing PII, and emitting `status: "draft"` cases carrying `failure_class`, `earliest_wrong_step`, and `taxonomy_version`. Promotion remains human PR + `--refreeze`.
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** Mock export with human `fail`, unconfirmed alert, `cannot_verify`, and email/phone → only human `fail` produces a scrubbed draft with `earliest_wrong_step`.
- **Owners:** Builder agent (W5-1, W5-2); Cross-LLM reviewers; Eric (reviews promoted golden refreeze PRs).
- **Dependencies:** W5-1 can ship immediately in parallel; W5-2 ← W4-1 + W4-3.
- **Rough Size:** 2.5 builder-days.
- **Measured "Done" in Production:** First 5+ human-confirmed production failures promoted into `evals/cases/ask-mindy-failures.json` via `--refreeze`, proven red on their recorded failure traces in `failure-cases.unit.test.ts`, CI green.

---

### Workstream W6: Multi-Judge Calibration, Disagreement Tracking & T7 Thoroughness in `npm run eval` (Principles 3, 4, 5, 8)

- **Goal:** Quantitatively calibrate two cross-family judges against human labels, enforce sample minimums and trust thresholds programmatically, and integrate T7 thoroughness grading into `npm run eval`.
- **Deliverables:**
  1. **PR W6-1 (Calibration Runner, Second Cross-Family Judge & Trust Registry):**
     - Add `src/lib/evals/calibration.ts` + `scripts/eval/calibrate-judges.mts`: validates `DatasetMeta` (`dataset-status.ts`) + `runTripwire`, runs Primary Judge (Family B) + Secondary Judge (Family C, both distinct from Answering Family A, OpenRouter `dataCollection: 'deny'`), records Judge-vs-Human and Judge-vs-Judge disagreements, computes Gwet's AC1, Cohen's κ, Fail Recall (TPR), Fail Precision (PPV), and 95% Wilson CI, and writes `evals/calibration/judge-trust.json` (`trusted | untrusted | uncalibrated | stale`; `<30 total` or `<10 fail` or `<10 pass` = `uncalibrated`).
     - **Risk Tier:** **MEDIUM** (`evals/` already protected by `GOLDEN_PROTECTED_PATHS`).
     - **Red-on-main tests:** (a) Same-family judge rejected; (b) always-`pass` judge on 5%-fail set marked `untrusted` despite 95% raw agreement; (c) `n_fail = 9` marked `uncalibrated`; (d) changed `rubric_hash` flips `trusted` → `stale`.
  2. **PR W6-2 (Fold T7 Thoroughness into `npm run eval`):**
     - Port core logic of `scripts/eval/mcp-arm/thoroughness.mts` into `src/lib/evals/thoroughness.ts`, expose via `npm run eval` (`--thoroughness` or dedicated suite) with binary axes (`strategic_judgment`, `customer_specificity`, `recommendation_backed`, `no_premature_stop`), `earliest_failure_step`, and rubric hash in `RunFingerprint` (W0-2a).
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** Passing, premature-stop, and ungrounded-recommendation transcripts produce expected binary axes and distinct `RunFingerprint.id` on rubric edit.
- **Owners:** Builder agent (W6-1, W6-2); Eric (sets trust bar, runs paid calibration locally); Cross-LLM reviewers.
- **Dependencies:** W6-1 ← W0-2a + W4-2/W4-3; W6-2 ← W0-2a (can ship early in parallel).
- **Rough Size:** 3 builder-days.
- **Measured "Done" in Production:** Calibration report run on ≥50 human-labelled answers across 2 cross-family judges; `evals/calibration/judge-trust.json` committed; all `uncalibrated`/`untrusted` classes fall back to human review in code.

---

### Workstream W7: Labels → Frozen Pass/Fail Checks (Split: W7A Deterministic Now, W7B Judge-Based Later)

- **Goal:** Convert human-discovered failure patterns into versioned, frozen checks in Suite A and the daily quality sample without overfitting or trusting uncalibrated judges.
- **Deliverables:**
  1. **PR W7-1 (Check Registry + Blind-Split Validator + Suite A / Quality-Sample Hook):**
     - Add `src/lib/evals/checks/registry.ts` (`id`, `version`, `failure_class`, `kind: 'deterministic' | 'judge'`, `blocker`, `mode: 'shadow' | 'active'`).
     - Enforces W6 trust rule: `kind: 'judge'` checks refuse to score as active blockers unless `judge-trust.json` is `trusted` (returning `pass: null` / `unknown: 'judge_uncalibrated'`).
     - Add `scripts/eval/validate-check.mts` using `dataset-status.ts`: validates heuristic/judge checks against `dev` + `blind` splits (or enforces 14-day `shadow` mode when blind fails <5).
     - **Risk Tier:** **MEDIUM** (already under `GOLDEN_PROTECTED_PATHS`).
     - **Red-on-main tests:** (a) Uncalibrated judge check returns `pass: null` (never `true`); (b) `validate-check` rejects `dev`-pass / `blind`-fail check; (c) deterministic check failure forces case failure.
  2. **PRs W7A-1+ (Deterministic Invariant Checks — First Output of W7, 1 PR per check):** Triggered by **≥1 confirmed production failure** (e.g., deterministic set-aside/eligibility mismatch, agency/vehicle attribution, incumbent-in-evidence, `unknown`-as-zero). Each ships with labelled failure/pass tests red on main. **Risk Tier: MEDIUM.**
  3. **PRs W7B-1+ (Calibrated Judge Checks — Post-January, Only After Class Clears Trust Bar):** Triggered only after a class accumulates **≥30 labels (≥10 fail, ≥10 pass)** and reaches `trusted` in `judge-trust.json`, validated on a `blind` split or 14-day shadow soak. **Risk Tier: MEDIUM.**
- **Owners:** Builder agent; Eric + Cross-LLM reviewers.
- **Dependencies:** W7-1 ← W5-1 only (with no `judge-trust.json` yet, every judge check reads `uncalibrated`); W7A ← W7-1 + W4-2 (even 1 confirmed invariant fail); W7B ← W6-1 `trusted` status on ≥1 class.
- **Rough Size:** W7-1: 2 builder-days; each check PR: 0.5–1 builder-day.
- **Measured "Done" in Production:**
  - **W7A:** ≥2 deterministic invariant checks derived from real human labels active in Suite A and daily quality sample, <10% false-positive rate on human spot-check.
  - **W7B:** First judge-based check promoted only after its class moves from `uncalibrated` → `trusted` in `judge-trust.json` and passes 14-day shadow soak.

---

### Workstream W8: Ask Mindy Evidence Snapshot & Frozen Replay (Principle 8 — Deferred HIGH)

- **Goal:** Isolate prompt/model/harness changes from live SAM.gov/USAspending data drift via preview/local-only tool evidence replay.
- **Deliverables:**
  1. **PR W8-1 (HIGH #3 — Deferred Until After GPT-4o & Core Review Loop):**
     - Add `src/lib/evals/ask-mindy-replay.ts` (following `incumbent/replay-cache.ts` `#3337`) and preview/local-only `ASK_MINDY_REPLAY_MODE=record|replay` hook (hard-refused when `VERCEL_ENV=production`).
     - Unrecorded tool calls return explicit `replay_cache_miss` (never live fallback, never empty `0`). Records `evidence_snapshot_id` in `RunFingerprint.settings`.
     - **Risk Tier:** **HIGH** (Ask Mindy tool execution seam + `VERCEL_ENV=production` guard).
     - **Red-on-main tests:** (a) `VERCEL_ENV=production` refuses replay mode unconditionally; (b) two runs on frozen snapshot match identically with live DB/SAM mocked to throw; (c) unrecorded tool returns `replay_cache_miss`.
- **Owners:** Builder agent; Two cross-LLM reviewers + Eric (HIGH approval).
- **Dependencies:** W0-2a. Intentionally scheduled **after** W3-1 and W4-1 to avoid HIGH-queue congestion.
- **Rough Size:** 2.5 builder-days.
- **Measured "Done" in Production:** Two consecutive Suite A runs on unchanged commit + frozen snapshot produce 0 data-drift discrepancies across all 26 blockers.

---

### Workstream W9: Scheduled Suite A Nightly Gate & Suite B GEPA Pilot

- **Goal:** Run the 26 Suite A blockers on a consolidated, budget-capped nightly schedule, and run the first measured Suite B GEPA light-mode optimization once Eric freezes gold.
- **Deliverables:**
  1. **PR W9-1 (Consolidate Nightly Suite A Blockers):** Extend `src/app/api/cron/ask-mindy-regression/route.ts` (or wire a preview GitHub Action per Decision 1) to run `blockers_26` (`r10` 10 + `fail` 11 + `traj` 5) × 1 run nightly + × 3 runs weekly, enforcing `ASK_MINDY_NIGHTLY_BUDGET_USD` and emitting structured regression alerts.
     - **Risk Tier:** **MEDIUM** (cron route + eval lib; **HIGH** if adding `.github/workflows/`).
     - **Red-on-main test:** Budget stop marks `stopped_budget` (never `pass`); blocker drop emits structured regression alert with `deployed_sha`; ungraded turn counts as regression/alert.
  2. **Owner Ops W9-2 (Eric, capacity-paced):** Finish reviewing the 11 draft extraction gold files in `scripts/extraction-eval/gold/` and freeze Group B via reviewed PR + `--refreeze`.
  3. **PR W9-3 (Suite B GEPA Light-Mode Pilot):** Run `scripts/extraction-eval/gepa/optimize.py` (`#3373`, light mode ~6 candidates, deterministic metric, non-Chinese models, held-out untouched); open draft PR only on `patch-gate.mts` `KEEP`. **Risk Tier: MEDIUM** (`src/lib/proposal/compliance-matrix.ts`).
- **Owners:** Builder agent (W9-1, W9-3); Eric (W9-2 gold review, Decision 1/2); Cross-LLM reviewers.
- **Dependencies:** W9-1 ← Ops 0A + Decision 1/2; W9-3 ← W9-2.
- **Rough Size:** W9-1: 1.5 builder-days; W9-2: Eric ~3–4 hours; W9-3: 1 builder-day.
- **Measured "Done" in Production:** W9-1 completes 7 consecutive nightly runs within budget (verified by one controlled regression dry-run); W9-3 produces a measured before/after table + `KEEP` draft PR or documented `DROP`.

---

## 3. Sequence (Fixed-Date GPT-4o Track vs. Capacity-Paced Data Loop)

**Pacing rule:** Only the **GPT-4o retirement dates** are fixed (`2027-01-07` target done; `2027-01-14` OpenAI shutdown). Every data-loop milestone below is ordered by dependency and paced to Eric's review capacity—especially across the late-December holidays—with **only 2 HIGH PRs** required to bring the full human-review loop live (W2-3 is a third, only if the Harness v2 rollout goes ahead).

### Track A — Fixed-Date Critical Path: GPT-4o Retirement (All MEDIUM PRs)

| Target Window | Work | Owner | Gate / Proof |
|---|---|---|---|
| **Dec 14–16** | **Ops 0A** (Suite A baseline) + **Ops 0C** (`eval-cap-parse` ceiling + check 2 Vercel Secrets) | Eric | `evals/baselines/ask-mindy.json` committed; ceiling measured |
| **Dec 16–20** | **W1-1** (Slots 5–7 → `gpt-6.1-terra`), **W1-2** (Slot 8 → `gpt-6.1-terra`), **W1-3** (Slots 2–3 → `gpt-6-luna`) | Builders (2 parallel) → Release Bay | `#3331` ceiling guard + eval before/after + cross-LLM review |
| **Dec 21–29** | **W1-4** (Slot 9 daily briefing gold + default), **W1-5** (Slot 1 `chat` → `terra-low`), **Ops W1-7** (update any retiring prod Secrets) | Builders + Eric (Secrets) | `retiringModelReport()` returns `[]` on `main` |
| **Dec 30–Jan 3** | **W1-6** (planner allowlist + scripts cleanup) + daily `report-retiring-model-usage.mts` checks | Builder + Eric | 0 retiring code defaults; 0 prod calls starting |
| **Jan 7 (TARGET DONE)** | Confirm **0 calls** to `gpt-4o`/`gpt-4o-mini` in `llm_usage_log` | Eric | Verified `report-retiring-model-usage.mts` = 0 |
| **Jan 8–Jan 14** | **7-day zero-call soak** before **2027-01-14 OpenAI shutdown** | Eric (read-only check) | 0 errors on Jan 14 shutdown |

### Track B — Capacity-Paced Data Loop & Harness v2 (Phased, Not Holiday-Forced)

| Phase | Builders (Parallel MEDIUM/LOW PRs) | Eric (Staggered HIGH / Ops Actions — Max 1 HIGH/Week) |
|---|---|---|
| **Phase 1: Signals & Harness v2 Run**<br>*(Target: Mid-Dec)* | • **W0-1** (LOW doc sync)<br>• **W0-2a** (MEDIUM fingerprint rubric/judge hash)<br>• Retarget **`#3384`** to `main` + finish **`#3385`**<br>• **W5-1** (MEDIUM blocker axes + deterministic override)<br>• **W6-2** (MEDIUM T7 thoroughness in `npm run eval`) | • **Ops 0B:** Add 3 `cron_jobs` rows (spend alert, quality sample, evidence purge)<br>• **Ops W2-1:** Run 90-turn Harness v2 preview benchmark once `#3384`+`#3385` merge; decide internal allowlist rollout (if yes, approve **W2-3**, HIGH, before the flag can take effect in production) |
| **Phase 2: Persistence & Review Screen**<br>*(Target: Late Dec / Early Jan)* | • **W3-1** (**HIGH #1**: combined 3-table migration + quality-sample persistence + truncation flag)<br>• **W4-0** (MEDIUM `failure-taxonomy.ts` `open_coding_v0`)<br>• **W2-2** (Harness v2 report + 15-answer review packet)<br>• Prep **W4-1** draft PR (admin review API + UI) | • Approve **W3-1 (HIGH #1)** and apply the **one** migration (`--only`)<br>• Verify 3 clean daily quality-sample runs + measure actual 7-day organic volume & truncation rate |
| **Phase 3: Open Coding & First Checks**<br>*(Target: Early–Mid Jan)* | • Land **W4-1** (**HIGH #2**: `/admin/ask-mindy-review`, zero migration)<br>• **W9-1** (MEDIUM nightly Suite A 26-blocker consolidation)<br>• **W7-1** (MEDIUM check registry; needs only W5-1)<br>• Prep **W5-2** (prod failure miner), **W6-1** (calibration runner) | • Approve **W4-1 (HIGH #2)**<br>• **W4-2:** Open-code first 50 answers at sustainable pace (~15–20/week; seeded by W2 packet)<br>• **Ops W9-2:** Review 11 Suite B extraction gold drafts when ready |
| **Phase 4: Taxonomy v1, Deterministic Checks & GEPA**<br>*(Target: Mid–Late Jan)* | • **W4-3** (MEDIUM freeze Taxonomy v1.0 — zero admin-UI diff)<br>• **W5-2** (MEDIUM mine confirmed prod fails → draft cases)<br>• **W6-1** (MEDIUM run first 2-judge calibration → most classes honestly `uncalibrated`)<br>• **W7A** (MEDIUM deterministic invariant checks from ≥1 confirmed fail; not gated on W6-1)<br>• **W9-3** (MEDIUM Suite B GEPA light-mode pilot once gold frozen) | • Review promoted prod failure `--refreeze` PRs<br>• Approve **W8-1 (HIGH #3: Ask Mindy frozen replay)** and **W0-2b (HIGH #4: `HARNESS_PATCH_PATHS`)** one at a time, after GPT-4o shutdown is behind us |
| **Phase 5: Calibrated Judge Checks**<br>*(Feb+, data-gated)* | • **W7B** (MEDIUM judge-based checks) — unlocked per class **only** once organic+internal labelling hits ≥30 labels (≥10 fail, ≥10 pass) and clears trust bar in `judge-trust.json` | • Steady-state 20 human labels/week + 60-day calibration drift spot-checks |

---

## 4. Eric's Decisions

Every decision below belongs **only to Eric**, phrased as yes/no or pick-one with a recommendation.

### Recorded decisions (Eric, 2026-12-13): all 8 recommendations approved

| # | Decision | Approved |
|---|---|---|
| 1 | Suite A nightly host (W9-1) | **(b)** A GitHub Action on a preview of `main` runs the 26 blockers; `/api/cron/ask-mindy-regression` is retired or shrunk. Fallback to (a), with an explicit rule-5 exception, only if no nightly preview URL is available. |
| 2 | Nightly cadence and cap (W9-1) | **(A)** 26 blockers × 1 run nightly + × 3 runs (pass^3) weekly, hard cap **$15/night**, tuned after Ops 0A measures $/turn. |
| 3 | Labelling owner and quota (W4-2) | **Yes.** 20 answers/week steady state after the first 50-answer open coding; Eric labels at first. A second GovCon specialist is optional after a 20-answer check at ≥85% agreement. |
| 4 | Synthetic supplement (W4) | **Yes**, only if 7-day organic eligible traffic is under 20/week: 25 public-record GovCon questions/week on an internal test account, tagged `synthetic_internal`, always reported separately, never used alone to set criteria. |
| 5 | Calibration trust bar (W6-1) | **Yes.** Per class: n ≥ 30 (≥10 fail, ≥10 pass), Fail Recall ≥ 0.85, Precision ≥ 0.80, Gwet's AC1 ≥ 0.75. Below the bar = `uncalibrated`/`untrusted` → human review fallback. |
| 6 | Truncation cap bump (W3) | **Yes, conditional.** Raise `EVIDENCE_MAX_CHARS` from 6,000 to 24,000 (eligible non-business turns only, still purged at 30 days) if Week 1 measurements show >25% truncation. |
| 7 | Suite B GEPA ownership (W9-3) | The **#3301/#3373 Loop 2 thread**. |
| 8 | Harness v2 rollout gate (W2) | **Yes.** If the 90-turn comparison passes all 6 frozen criteria in `pass-rule.json`, build **W2-3** (HIGH: explicit allowlist in production + fix #3359's runbook), then roll out to govcongiants.com accounts first for 7 days under `harness-rollout-check.sql` triggers. |

The options and recommendations as originally put to Eric:

1. **Suite A nightly host & consolidation (W9-1):** Run the nightly 26-blocker Suite A check via **(a) consolidating into `/api/cron/ask-mindy-regression`** (one cron, avoiding duplicate spend), or **(b) a scheduled GitHub Action targeting a preview of `main`** (retiring/shrinking `ask-mindy-regression` so we don't pay twice)?
   - **Recommendation:** **(b)** if a nightly preview URL is available (preserves `evals-first.md` rule 5); otherwise **(a)** with an explicit documented exception to rule 5.
2. **Nightly Suite A cadence & budget cap (W9-1):** Pick one:
   - **(A)** 26 blockers × 1 run nightly + × 3 runs (`pass^3`) weekly, capped at `$15/night` (tuned after Ops 0A measures exact $/turn);
   - **(B)** 26 blockers × 3 runs nightly (~3× cost).
   - **Recommendation:** **(A)**.
3. **Human labelling owner & weekly pace (W4-2):** Approve **20 answers/week** steady-state (after the initial 50-answer open-coding bootstrap), owned by **Eric** initially (with optional second GovCon specialist after a 20-answer ≥85% agreement check)? (Yes / No)
   - **Recommendation:** **Yes.**
4. **Low-volume synthetic supplement (W4):** If measured 7-day organic eligible traffic is <20 answers/week, approve a weekly internal-account batch of 25 public-record GovCon questions tagged `synthetic_internal`—**always reported separately from organic rates and never used alone to set criteria**? (Yes / No)
   - **Recommendation:** **Yes** (strictly supplemental, never blended with organic).
5. **Judge calibration trust bar (W6-1):** Approve per-class trust criteria: **n ≥ 30 labels (≥10 fail, ≥10 pass)** AND **Fail Recall ≥ 0.85** AND **Precision ≥ 0.80** AND **Gwet's AC1 ≥ 0.75** (below bar → `uncalibrated`/`untrusted` → human review fallback)? (Yes / No)
   - **Recommendation:** **Yes.**
6. **Conditional truncation cap bump (W3):** If Week 1 measurements show >25% of eligible production turns hit `EVIDENCE_MAX_CHARS = 6000`, approve raising it to **24,000** (eligible non-business turns only, still 30-day purged)? (Yes / No)
   - **Recommendation:** **Yes, conditional on >25% measured truncation.**
7. **Suite B GEPA ownership (W9-3):** Keep Suite B GEPA in **this data-loop lane** or assign it to the **`#3301`/`#3373` Loop 2 thread**?
   - **Recommendation:** **`#3301`/`#3373` Loop 2 thread**.
8. **Harness v2 rollout gate (W2):** If the 90-turn in-app comparison passes all 6 frozen criteria in `pass-rule.json`, roll out `ASK_MINDY_HARNESS` to **internal (`govcongiants.com`) accounts first for 7 days** under `harness-rollout-check.sql` triggers before expanding? This needs **W2-3** (HIGH) first, because the harness refuses production in code today. (Yes / No)
   - **Recommendation:** **Yes.**

---

## 5. Risks and Kill Criteria

| Workstream | Primary Risk | Early Warning Signal (Measured) | Kill / Pivot Criterion | Fallback Action |
|---|---|---|---|---|
| **W0: Baselines & Signals** | Cron routes 401/500 silently, or 96-case Suite A baseline hits budget/timeout | `cron_job_runs.http_status ≠ 200`, or `SuiteRun.stopped ≠ null` | Baseline missing by **2026-12-17**, or any cron fails 2 consecutive days | Record baseline on **26 blockers only** (`--only`) first to unblock W1 GPT-4o slots; fix 96-case run in parallel. |
| **W1: GPT-4o Retirement** | Secret env still pinned to `gpt-4o*`, or `gpt-6.1-terra` fails `#3331` ceiling / Suite A blockers | `report-retiring-model-usage.mts` >0 calls after 2027-01-03, or any blocker drops | Any slot unmerged by **2027-01-03** or failing eval on `gpt-6.1-terra` | Pivot failing slot to **Claude Haiku 5.5 / Sonnet 5.5** (allowed in `model-makers.ts`, priced in `usage-cost.ts`) rather than missing the 2027-01-14 shutdown. |
| **W2: Harness v2 Comparison** | Null cost, daily research cap degrades to standard mode, or invented names in B | Any `NOT_RESEARCH_ERROR`, `cost === null`, or >0 invented names in B | Any criterion in frozen `pass-rule.json` fails | **Kill rollout:** `ASK_MINDY_HARNESS` stays off. If facts pass but names fail, fix `names.ts` and mint a **new frozen question set** (V1–V8 is spent). |
| **W3: Quality-Sample Store** | >40% of eligible evidence truncated at 6,000 chars (`[cut]`) | `evidence_truncated = true` share in `ask_mindy_quality_sample_results` | >40% truncated over 7 days makes grounding `unknown` | Trigger Decision 6 (`EVIDENCE_MAX_CHARS` → 24,000) or store extracted entity/number digests alongside excerpts. |
| **W4: Review Screen & Labels** | (a) Eligibility/privacy leak; (b) Low organic volume; (c) Reviewer burnout | (a) Exclusion test fails, `@` found in labels, or any `free_text_reason`/`override_reason` older than 30 days; (b) <10 organic turns/week; (c) <10 labels/week for 2 weeks | **(a) Immediate kill/disable** admin route on any leak. **(b)** <10 organic/week for 2 weeks → enable tagged synthetic supplement (never sole criteria). **(c)** <10 labels/week → pause W7B. | Disable route immediately for (a); narrow weekly quota to 10 failure-first turns/week if (c) persists. |
| **W5: Prod Failures → Cases** | Live SAM/USAspending drift makes promoted cases flap | Promoted `fail:` case fails intermittently on unchanged `main` | >15% flaky rate across 3 runs on unchanged `main` | Gate time-sensitive prod failure cases on **W8 frozen replay** (use `required_if_in_evidence` only for live checks). |
| **W6: Judge Calibration** | Both cross-family judges fail trust bar on reasoning classes | Judge-vs-human or judge-vs-judge disagreement >20% | Two rubric iterations still fail trust bar on a class | Mark class `human_review_only` permanently or decompose into deterministic checks (Principle 2). |
| **W7: Labels → Checks** | Overfitted checks cause false-positive PR blocks | Shadow-mode false-positive rate >15% on human spot-check | >15% false-positive rate in 14-day shadow soak, or 2 false-alarm blocker stops in 14 days | Demote check from `blocker` to `advisory` immediately; require ≥10 blind fails before re-promoting. |
| **W8: Frozen Replay** | Minor tool-argument drift causes high `replay_cache_miss` rate | >20% cache miss rate on unchanged tool logic | Cache miss >20% across 2 PRs | Key replay fixtures on `(case_id, tool_name, canonical_key_args)` rather than exact full-arg byte match. |
| **W9: Nightly Suite A & GEPA** | (a) Nightly exceeds budget / alert fatigue; (b) GEPA fails to beat baseline | (a) Budget stops >2 nights/week; (b) 3 consecutive GEPA `DROP`s on `patch-gate.mts` | (a) >3 budget stops → cut cadence to 2×/week; (b) 3 consecutive `DROP`s on 11 gold cases → pause GEPA until gold reaches ≥30–50 cases | Never relax `patch-gate.mts` or spend caps silently. |
