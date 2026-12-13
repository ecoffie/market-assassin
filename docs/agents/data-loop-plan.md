# Mindy data loop and harness plan

**Status:** draft for Eric's review, 2026-12-13. Nothing here is approved, and each decision in §4 is Eric's.

**How it was made:**
1. A builder session wrote a first draft.
2. Gemini 4 Neon (high reasoning) reviewed that draft against `origin/main` and wrote the comprehensive plan below (§1–§5).
3. The builder session checked the Neon plan's repository facts and added the review notes that follow.

It extends `docs/agents/evals-first.md`, `docs/agents/evaluation-principles.md` and `docs/agents/harness-improvement-loop.md`, and replaces none of them. Root `CLAUDE.md` rule 15 decides every merge.

## Review notes from the builder session (read first)

**Checked against `origin/main` on 2026-12-13, all confirmed:**
- evidence caps: `EVIDENCE_MAX_RESULTS = 12`, `EVIDENCE_MAX_CHARS = 6000`;
- the existing nightly regression cron, `ask-mindy-regression` (35 competition prompts + the B prompts, batch-resume);
- pass^k and cost per success, already in `harness.ts`;
- `HARNESS_PATCH_PATHS` has 5 entries, none of them under `src/lib/ask-mindy/harness/`;
- suite A has 96 cases and 26 blockers, B has 0 cases, D has 56 cases and 17 blockers;
- `retiringModelReport()` lists exactly the 8 slots named in §1.1;
- `admin-identity.ts` falls back to `'admin'` for the shared password;
- these files exist: `dataset-status.ts`, `go-no-go.ts`, `incumbent/replay-cache.ts`, the harness rollout runbook and SQL, `trace-mine.ts`, `audit-doc-paths.mjs`.

**Not checked from a cloud session (still unverified):**
- production `cron_jobs` rows and Vercel Secret values;
- eligible traffic volume;
- the briefing slot's served model;
- the per-turn cost estimates in §1.3 item 7.

**Corrections and cautions:**

1. **The schedule in §3 is too tight on Eric, the one person every HIGH PR and owner action goes through.** It puts five HIGH PRs (W0-2, W3-1, W4-1, W4-4, W8-1) through a one-at-a-time HIGH queue in two holiday weeks, plus 50 open-coding labels, 11 gold reviews, the Harness v2 run and the GPT-4o Secret checks. Treat only the GPT-4o dates as fixed. Every data-loop date is a target that moves with Eric's review capacity, never something to rush.
2. **Fewer HIGH PRs:**
   - **Split W0-2.** The fingerprint part (judge model and rubric hash) is MEDIUM and should ship alone. Only widening `HARNESS_PATCH_PATHS` is HIGH.
   - **Merge the migrations.** W3-1 and W4-1 can share one migration file (quality-sample results, labels, overrides), so Eric applies one migration instead of two. The code PRs stay separate.
   - **Split W4-4.** The taxonomy library is MEDIUM; only the admin-UI wiring is HIGH.
3. **W7's dates are unrealistic under its own trust bar.** At 20 labels a week, with failures a minority of answers, no failure class reaches 10 confirmed fails by early January. Expect most classes to read `uncalibrated` for weeks, which is the honest result. So:
   - deterministic invariant checks, which need only one confirmed failure, are the realistic first output of W7;
   - judge-based checks come later.
4. **W2 depends on #3384 and #3385.**
   - #3384 is stacked on #3355's branch. #3355 is now merged, so #3384 is retargeted to main before review.
   - #3385 carries the runner fixes that missed #3372's merge.
5. **Synthetic questions (Decision 4)** fill the review queue, but they can't show what customers actually get wrong. Report their failure rates separately, never mixed with organic rates (§1.3 item 1 already says so), and never use them to set criteria alone.

---

## Executive Summary (One-Page Brief)

**Objective:** Turn customer-visible Ask Mindy failures into permanent, deterministic-first regression checks while shipping two hard-deadline initiatives through the same eval harness: **GPT-4o retirement (target done 2027-01-07; OpenAI shutdown 2027-01-14)** and the **Harness v2 in-app comparison** (`#3355` + `#3384` + `#3385`).

**Where the draft stands:** The draft correctly diagnoses Mindy's central gap—the machinery (traces, cross-family judge, golden manifest, `patch-gate.ts`) is largely built, but **zero real production answers have been human-labelled**, so the harness optimizes for engineer-written criteria. However, checking the draft against `origin/main` (`526ba8254`) and `docs/agents/evaluation-principles.md` exposes **five structural flaws** that would stall execution or corrupt measurements if built as written:

1. **Broken queue dependency in Step 4:** The draft queues "quality sample failures first" in the review screen, but `src/app/api/cron/ask-mindy-quality-sample/route.ts` stores **zero verdicts** (email alert only). Step 4 cannot prioritize quality-sample failures until verdicts are persisted.
2. **Evidence truncation creates false failure labels:** `src/lib/chat/evidence-policy.ts` truncates stored production tool results at **12 results × 6,000 chars** (`… [cut]`), whereas `docs/benchmarks/inapp-repro/PLAN.md` (`origin/main`) had to raise traces to **60,000 chars** specifically to grade accurately. Humans and judges reading cut production evidence will mark real facts as "invented" unless truncation is explicitly flagged and treated as `unknown`.
3. **Unresolved collision with an existing nightly cron:** The draft plans Step 8 (nightly Suite A) from scratch while overlooking `src/app/api/cron/ask-mindy-regression/route.ts` (`origin/main`), which already runs 35 competition + 7 B-prompts nightly via batch-resume and stores results in Supabase. Building a second nightly runner duplicates spend and ops alerts.
4. **Statistical & overfitting gaps in Steps 4–7:** Promoting a check after "3 human fails" without a held-out validation split will overfit to 3 anecdotes; raw % agreement hides class imbalance (90% agreement on a 5%-failure class is worse than always predicting `pass`); and reviewer identity via `src/lib/admin-identity.ts` falls back to anonymous `'admin'` on shared passwords or leaks raw emails unless hashed/mapped.
5. **Missing Principle 8 (Ask Mindy frozen replay) & `patch-gate.ts` blind spot:** The draft never schedules Ask Mindy evidence snapshots/replay, and `src/lib/evals/patch-gate.ts` (`origin/main`) does not yet allowlist `src/lib/ask-mindy/harness/*`, blocking Loop 2 patches on Harness v2.

**Critical path to 2027-01-07 (24 days from 2026-12-14):**
- **Week 1 (Dec 14–20):** Eric unblocks all four owner prerequisites (Suite A baseline, 3 `cron_jobs` rows, prod Secret inspection for GPT-4o slots 1 & 9, `eval-cap-parse` output ceiling for slot 5). Builders land `#3384`/`#3385`, run the Harness v2 in-app benchmark, and merge GPT-4o slots 2–3 & 5–8.
- **Week 2 (Dec 21–27):** Complete GPT-4o slots 1 & 9; ship quality-sample verdict persistence (W3) and the HIGH-tier Review Screen + Label Store (W4A); bootstrap Failure Taxonomy v1 via open coding on the first 50 answers (W4B, seeded by the Harness v2 review packet + first week of eligible traffic).
- **Week 3 (Dec 28–Jan 3):** Ship production failure mining + named blocker axes (W5), multi-judge calibration + T7 thoroughness in `npm run eval` (W6), and Ask Mindy frozen replay (W8). Verify 0 calls/day on `gpt-4o`/`gpt-4o-mini` in `llm_usage_log`.
- **Week 4 (Jan 4–Jan 7 Target Done; Jan 14 Hard Shutdown):** Freeze first calibrated checks from labels (W7), consolidate nightly Suite A blockers into the scheduled runner (W9A), launch Suite B GEPA light-mode pilot once Eric finishes reviewing the 11 draft extraction gold files (W9B), and confirm 7 clean days with zero retiring-model traffic.

---

## 1. Critique of the Draft Plan

### 1.1 Repository vs. Prompt/Draft Discrepancies (Verified on `origin/main` @ `526ba8254`)

Where the prompt/draft and repository disagree, the repository wins:

| Item | Prompt / Draft Says | Verified on `origin/main` (`526ba8254`) | Impact on Plan |
|---|---|---|---|
| **Suite D case count** | 40 cases, 17 blockers | **56 cases** (32 `ask-mindy-routing` + 24 `search-plan`), **17 blockers** (6 + 11), **17 held-out** (11 + 6) (`evals/golden/manifest.json` after `#3343`) | Update docs/reporting expectations; CI gate already guards all 56. |
| **Principles 7 & 11 (`pass@k`, `pass^k`, per-run, cost/success)** | Listed as open gap #2 in `evaluation-principles.md` | **Already implemented** in `src/lib/evals/harness.ts` (`summarize()` and `consistencyLine()` compute `pass^k`, `pass@k`, per-run rate, and `cost.per_success_usd`, returning `null` if `unmeasured > 0` or `passed === 0`) | Do not rebuild; update `docs/agents/evaluation-principles.md` in a LOW doc PR. |
| **Existing nightly regression cron** | Omitted; Step 8 treats nightly Ask Mindy runs as net-new | `src/app/api/cron/ask-mindy-regression/route.ts` (`origin/main`) **already exists** (35 competition + 7 B-prompts, batch-resuming over 02:00–04:59 UTC, Supabase store, diff-and-alert) | Consolidate Step 8 with the existing cron rather than running two nightly suites. |
| **GPT-4o remaining slots** | "8 call-site slots must move" (no breakdown) | `tasks/gpt-4o-retirement-inventory-2026-12-12.md` started at 11 slots; `src/lib/llm/model-table.ts` (`origin/main`) already moved **3** (`CALL_LLM_SLOTS.openai`, `briefing.weekly`, `briefing.pursuit` → `gpt-6-luna`). **Exactly 8 code defaults remain** (`ASK_MINDY_SLOTS.{chat,downgrade,answerFallback}`, `CALL_SITE_SLOTS.{vaultDocParse,proposalBidGates,bidNoBid,proposalChat}`, `briefing.daily:openai`); 2 have prod Secret overrides | Gives exact PR scope for W1; two slots require Eric's Vercel env check/update, not just code PRs. |
| **`HARNESS_PATCH_PATHS` allowlist** | Assumes Loop 2 can patch the harness | `src/lib/evals/patch-gate.ts` (`origin/main`) allowlists only 5 files and **omits `src/lib/ask-mindy/harness/*`** (merged in `#3355`) | Must add harness v2 files to `HARNESS_PATCH_PATHS` before Loop 2 can patch Harness v2. |
| **Blind/seen provenance guard** | Not mentioned in draft | `src/lib/evals/dataset-status.ts` (`#3340`, `origin/main`) already enforces `DatasetMeta` (`blind`/`seen`/`dev`, `labelled_by`, `rubric_version`), `perCaseOutputRefusal`, and `runTripwire` (>50% undecided = setup failure) | Reuse directly for calibration sets and check-promotion validation sets. |
| **Suite B draft gold files** | "`scripts/extraction-eval/gold/` is empty; Eric reviewing 11 drafts" | Verified: `origin/main` has only `.gitkeep` (0 reviewed files). Local branch has 11 unreviewed JSON drafts (`reviewed_by: null`) | Confirms GEPA stays blocked on Eric's review. |
| **Harness v2 rollout & go/no-go tooling** | Mentions `#3355`, `#3384`, `#3385`, `PLAN.md` | `origin/main` already has `#3355`, `#3359` (`docs/runbooks/ask-mindy-harness-rollout.md` + `scripts/ops/harness-rollout-check.sql`), `#3369` (`src/lib/evals/go-no-go.ts`), and `#3372` (`docs/benchmarks/inapp-repro/PLAN.md` + `pass-rule.json`). `#3384` and `#3385` are not yet on `origin/main` | Reuse `go-no-go.ts` and rollout SQL checks directly; only `#3384`/`#3385` remain before the preview run. |

---

### 1.2 Audit Against Eric's 11 Evaluation Principles & Order of Work

Comparing the draft against `docs/agents/evaluation-principles.md` ("Order of work for the open gaps"):

| Principle / Doc Order | Draft Coverage | Assessment |
|---|---|---|
| **1. Golden-case schema & named blocker axes (P1, P2, P10)** | Missing. Draft leaves `ask-mindy-failures.json` on the existing 5-class schema and never adds named blocker axes (`fabricated_entity`, `wrong_eligibility`, `unsupported_high_impact_rec`, `unknown_as_zero`) or the "critical deterministic failure overrides judge" rule. | **Gap.** Must be added in W5 before checks from Step 7 become release blockers. |
| **2. `pass@k`, `pass^k`, per-run rate, cost/successful task (P7, P11)** | Missing from draft, **already built in `src/lib/evals/harness.ts`** (`origin/main`). | **Closed in code; doc stale.** |
| **3. Second judge + disagreement record + human calibration & override store (P4, P5)** | Covered in Step 6, but underspecified (no sample-size math, no agreement statistic, no override schema, ignores the Harness v2 human review packet as seed). | **Weak; needs rigorous stats & schema (W6).** |
| **4. T7 thoroughness inside `npm run eval` + earliest-failure + rubric/judge versions in fingerprint (P3, P8)** | Earliest-failure is in Step 4/5, but **T7 thoroughness in `npm run eval`** and **rubric/judge versions in `RunFingerprint`** are completely missing from the draft. | **Gap.** Add in W0 (fingerprint) and W6 (thoroughness suite integration). |
| **5. Evidence snapshot & frozen replay for Ask Mindy (P8)** | **Completely omitted** from the draft. | **Major gap.** Without frozen replay, nightly Suite A (Step 8) and GPT-4o/Harness comparisons cannot separate live SAM/USAspending data drift from model/prompt regressions (W8). |
| **6. Privacy-safe production trace review & failure taxonomy (P9)** | Covered in Steps 4–5, but starts with a fixed list instead of open coding and lacks a persisted queue from the quality sample. | **Mis-ordered & missing persistence (W3 + W4).** |

---

### 1.3 Deep Critique of the Eight High-Risk Areas

#### 1. Data Sufficiency (Internal + Test + Free-Plan Traffic)
- **What is wrong/unverified:** The draft assumes 20 reviewable production answers/week will naturally appear from internal (`govcongiants.com`), listed test, and free-plan accounts on turns that touch zero `BUSINESS_INFO_TOOLS` and zero `BUSINESS_INFO_SOURCES` (`src/lib/chat/evidence-policy.ts`). Production volume of eligible free-plan non-business turns is **unverified** (agents cannot read production DB from cloud sessions; the 30-day total in `tasks/gpt-4o-retirement-inventory-2026-12-12.md` was 24,210 LLM calls across all tools/plans, with Ask Mindy standard chat at 698 calls and research mode dominating spend—eligible free-plan non-business Ask Mindy turns could easily be <15/week or heavily skewed toward trivial 1-turn greetings).
- **Risk:** If eligible organic volume is low, reaching 50 answers for bootstrapping or 3+ failures per class will take months, starving Steps 4–7.
- **Fallback (required in plan):**
  1. **Measure first (Day 1–3 after W0):** Once the purge and quality-sample crons run, measure the actual 7-day eligible turn count (never guess).
  2. **Seed immediately from existing artifacts:** Start human labelling on Day 1 using the **Harness v2 in-app comparison answers** (90 internal-account turns across V1–V8 and B1–B7) plus internal `govcongiants.com` dogfooding turns.
  3. **Structured internal synthetic pool (if organic eligible < 20/week):** Run a weekly batch of realistic, anonymized public-record GovCon questions (drawn from public consulting archetypes, SAM.gov notices, and recurring customer question *templates*—never copying customer text or private docs) through a dedicated internal test account (`QUALITY_SAMPLE_TEST_ACCOUNTS`), tagged `source = 'synthetic_internal'` in the review queue so organic vs. synthetic failure rates are always reported separately.

#### 2. Bootstrapping the Failure Taxonomy
- **What is wrong:** Draft Step 4 proposes a *"fixed list, extendable in review"* on Day 1. Starting with an engineer-invented fixed list reproduces the exact bias the draft warns against ("optimizing for what engineers guessed matters").
- **Correct protocol (Open Coding → Axial Coding → Frozen v1):**
  1. **Open coding (first ~50 reviewed answers):** For the first 50 answers (e.g., 15 from Harness v2 review packet + first 35 eligible production/internal answers, prioritizing quality-sample flags and long/complex turns), the labeller writes **free-text failure descriptions** + `earliest_wrong_step` (`routing | tool_args | tool_failure_recovery | evidence_coverage | grounding_number | grounding_entity | eligibility_logic | synthesis_recommendation | premature_stop | unknown`) without being forced into a pre-baked taxonomy.
  2. **Axial grouping (after 50 answers):** Eric + one builder session (reading only scrubbed notes/classes, never raw customer PII) cluster the free-text failures into **6–10 mutually exclusive, clearly defined failure classes** (aligning with existing `failure-cases.ts` classes where they genuinely recur: `wrong_tool_first`, `repeat_call`, `missed_field`, `hallucinated_number`, `invented_entity`, plus newly observed classes like `wrong_eligibility`, `unsupported_recommendation`, `stale_or_wrong_agency`, `unknown_as_zero`).
  3. **Freeze Taxonomy v1:** Version it (`taxonomy_version: 'v1.0'`) in code (`src/lib/evals/failure-taxonomy.ts`), lock it behind reviewed PRs, and keep an explicit `other_unclassified` escape hatch so genuinely new failure modes are never shoehorned into old buckets. Re-cluster only at explicit version bumps (`v1.1`, `v2.0`).
  4. **Who does it:** Eric (or a GovCon domain expert designated by Eric) must do at least the first 50 labels (or co-review 100% of a second labeller's first 20 to verify inter-annotator agreement ≥ 85%) because GovCon strategic judgment and eligibility errors cannot be reliably spotted by generalists or engineers.

#### 3. Label Store Design, Privacy, Purge Survival & Reviewer Identity
- **Five defects in the draft's Step 4 design:**
  1. **Missing quality-sample persistence:** `src/app/api/cron/ask-mindy-quality-sample/route.ts` stores nothing today. We need a small `ask_mindy_quality_sample_results` table (`message_id`, `sampled_at`, `answering_model`, `judge_model`, `rubric_version`, `deterministic_flags jsonb`, `invented_entities_count`, `failed boolean`, `unknown_reason`, `evidence_truncated boolean`—**never** question/answer/evidence text, **never** email).
  2. **Evidence truncation blindness:** `src/lib/chat/evidence-policy.ts` cuts evidence at 12 results / 6,000 chars. The review screen MUST parse `… [cut]` and compare `tool_executions.length > EVIDENCE_MAX_RESULTS` to display a loud **"Evidence Truncated — Cannot Prove Fabrication Beyond Cut"** banner, and the label schema MUST include `evidence_truncated: boolean` and a `verdict` tri-state: `'pass' | 'fail' | 'cannot_verify'` (unknown is never pass or fail).
  3. **Reviewer identity without leaking addresses:** `src/lib/admin-identity.ts` returns `actorEmail` for session/2FA auth and `'admin'` for shared `ADMIN_PASSWORD`. Storing raw `actorEmail` puts emails in an eval table that downstream scripts export; storing `'admin'` destroys per-reviewer accountability. **Fix:** Require `method === 'session' || method === '2fa'` on label writes (refuse shared `ADMIN_PASSWORD` for labelling), and map `actorEmail` server-side to an opaque `reviewer_handle` (e.g. `reviewer_<sha256(REVIEWER_ID_SALT + email).slice(0,10)>` or an explicit non-email staff handle table like `eric`, `expert_1`)—zero emails ever stored in `ask_mindy_answer_labels` or exported to eval artifacts.
  4. **Post-purge survival & foreign keys:** `mindy_chat_messages` retains the message row while `purge-chat-evidence` strips `trace.evidence` after 30 days. Do **not** `ON DELETE CASCADE` labels if messages are ever cleaned up, and store non-PII structural metadata on the label row (`message_id` soft ref, `answering_model`, `harness_version`, `evidence_basis`, `evidence_truncated`, `verdict`, `taxonomy_version`, `failure_class`, `earliest_wrong_step`, `rubric_version`, `scrubbed_note` checked by email/phone scrubber at write time, `reviewer_handle`, `labelled_at`). Store **no question, no answer, no tool evidence, no owner email**. Also note: `account_<n>` in `src/lib/chat/eval/quality-sample.ts` is only unique within a single run; for the review UI, compute `account_<n>` deterministically per query window (or keyed HMAC per 30-day rolling salt) so it stays opaque and non-correlatable across months.
  5. **Retention & eligibility re-check:** Every `GET` on the review API MUST re-run `evidenceEligibility()` and `businessInfoTouched()` live (identical to `quality-sample.ts`) AND enforce `created_at >= now() - 30 days` AND `trace->evidence IS NOT NULL` AND `actingScopeKind === 'own'` (`private_docs_read !== true`). If a free user upgraded to paid yesterday, their turn disappears immediately from the review queue.

#### 4. Judge Calibration (Statistics, Bar, Re-Calibration & Fingerprinting)
- **What is wrong:** Draft Step 6 asks Eric to pick a single raw agreement % (e.g., "90%") with no sample size requirement, no base-rate correction, no distinction between false negatives (missing real failures) and false positives (noisy alerts), and no re-calibration cadence.
- **Why raw 90% agreement is broken:** If a failure class occurs in 5% of answers, a degenerate judge that always outputs `pass` gets **95% raw agreement** and 0% recall on failures.
- **Statistical standard to build in W6:**
  - **Metrics (never one blended score):** Report per failure class:
    1. **Chance-corrected agreement:** **Gwet's AC1** (preferred over Cohen's κ under skewed prevalence, alongside Cohen's κ for transparency).
    2. **Failure Recall (Sensitivity / TPR on `fail`):** `TP / (TP + FN)` — most critical for release gates so regressions aren't missed.
    3. **Failure Precision (PPV on `fail`):** `TP / (TP + FP)` — controls alert/gate noise.
    4. **Judge-vs-Judge disagreement rate** (Primary Judge from Family B vs. Secondary Judge from Family C, neither equal to Answering Family A).
  - **Minimum sample size before trusting a judge on a class:** At least **n ≥ 30 human-labelled examples** for that class, with at least **10 confirmed `fail` and 10 confirmed `pass`** (stratified sampling, not random draw, so rare failure classes get enough positives). Below that minimum, status is **`uncalibrated` (unknown)**—never trusted.
  - **Recommended trust bar (for Eric's decision):** A judge is trusted for a failure class only when **all three hold**: `TPR (fail recall) ≥ 0.85` (lower 95% Wilson CI ≥ 0.65 at n≥15 fails), `Precision ≥ 0.80`, and `Gwet's AC1 ≥ 0.75` (with `cannot_verify` cases excluded from denominator and reported separately). Below bar → human review fallback.
  - **Re-calibration triggers (automatic invalidation):** Calibration status flips to `stale` whenever any of these change: (a) judge model ID or provider version, (b) rubric prompt hash, (c) answering model family or major harness version (e.g., Opus → Haiku + Harness v2), or (d) 60 days elapsed since last calibration spot-check (20-answer drift check).
  - **Fingerprint upgrade (Principle 8):** Add `judge_model`, `judge_rubric_version` (SHA-256 of rubric prompt), and `secondary_judge_model` to `RunFingerprint.settings` in `src/lib/evals/fingerprint.ts`. Today `fingerprint.ts` hashes `prompts` and `cases`, and `ask-mindy.ts` puts judge on/off in settings, but rubric prompt versions and T7/pooled judge versions are not hashed into `RunFingerprint`.

#### 5. Labels → Pass/Fail Checks (Deterministic vs. Judge, Freezing & Anti-Overfitting)
- **What is wrong:** Draft Step 7 says "≥3 human `fail` labels → write a check, tested against its own labelled examples." That guarantees **100% overfitting** (a check designed from 3 examples and tested only on those 3 examples will always look 3/3 perfect while failing silently on unseen phrasings).
- **Decision rule (Deterministic vs. Binary Judge):**
  - **Always Deterministic Code first (Principle 2)** when the failure depends on structured tool outputs or invariants:
    - Invented names/entities/UEIs/contract numbers not present in tool evidence (`names.ts`, `figure-grounding.ts`);
    - Unknown/null rendered as `0` or `"none found"` (`answer-gates.ts`, `result-contract.ts`);
    - Eligibility/set-aside mismatch against record fields (e.g., claiming SDVOSB set-aside when `set_aside_code` is unrestricted or null);
    - Contract vehicle membership, agency attribution, duplicate notice rows, deadline past/future mismatch, freshness wording, truncated answers, wrong first tool / repeat tool calls.
    - **Hard rule (Principle 2 gap):** A critical deterministic failure **fails the case outright**, regardless of any favourable LLM judge verdict.
  - **Binary Yes/No LLM Judge ONLY** when code cannot settle the claim (e.g., "Did the answer address the contradiction between open notices and expiring incumbent spend?", "Is the bid/no-bid recommendation grounded in the retrieved evidence?"), **and ONLY for classes calibrated in W6**.
- **Anti-overfitting & freezing protocol:**
  1. **Promotion threshold:**
     - **Deterministic invariant bugs** (e.g., unknown shown as 0, fabricated contact): **1 confirmed production failure** is enough to add a regression test + deterministic check (per `CLAUDE.md` / `docs/agents/data-integrity.md` "every bug fixed adds a check").
     - **Heuristic or LLM-judged checks:** Require **≥5 human `fail` labels across ≥3 distinct questions/accounts** before writing a new check.
  2. **Train/Validation split using `src/lib/evals/dataset-status.ts` (`#3340`):** Split labelled examples into `dev` (used to author the check) and `blind` validation (`DatasetMeta.status = 'blind'`, at least 5 fails + 10 passes untouched during authoring). A new check merges only if it passes 100% on `dev` AND clears precision/recall on `blind` (or, for new rare classes with <5 blind fails, enters **shadow mode** in the daily quality sample for 14 days before promoting to blocker).
  3. **Versioning & freezing:** Every check lives in `src/lib/evals/checks/` (already covered by `GOLDEN_PROTECTED_PATHS` `/^src\/lib\/evals\//` in `src/lib/evals/golden.ts`), carries an explicit `check_version` and `failure_class`, and ships in a reviewed PR with unit tests (red on main: fixture fails before check, passes after).

#### 6. Ask Mindy Evidence Snapshot & Frozen Replay (Principle 8 — Missing from Draft)
- **Why this omission is fatal:** Live SAM.gov, USAspending, forecasts, and contacts change every day. Running Suite A (`ask-mindy`) live against a preview cannot distinguish a model/prompt regression from a solicitation closing yesterday. That makes GPT-4o swaps, Harness v2 tweaks, and Loop 2 Hillclimb noisy and prone to false reverts.
- **How to build it without a new framework (W8):** Follow the exact pattern already proven in `src/lib/evals/incumbent/replay-cache.ts` (`#3337`, `origin/main`) and `mcp-find-replay`:
  - Add a **preview/local-only tool-replay shim** (`ASK_MINDY_REPLAY_MODE=record|replay`, hard-refused when `VERCEL_ENV=production`, just like `ASK_MINDY_HARNESS` and `ASK_MINDY_TRACE_EVENTS`).
  - Record mode saves canonicalized `(tool_name, normalized_args) → tool_result_payload + captured_at` into a versioned snapshot bundle (public federal records only, contact-scrubbed via `trace-mine.ts`'s `scrub()`, never committed with customer data).
  - Replay mode serves frozen tool outputs deterministically (returning an explicit `replay_cache_miss` error—never silently hitting live APIs or fabricating empty results—so trajectory changes that call new unrecorded tools are immediately visible).
  - Keep **both modes** per Principle 8: **Frozen Replay** for PR/model/prompt/harness before-vs-after comparisons (fast, deterministic, comparable), and **Live Eval** for the nightly drift check and post-deploy verification.

#### 7. Scheduled Suite A Cost, Cadence & Consolidation with `/api/cron/ask-mindy-regression`
- **What the draft missed:** `src/app/api/cron/ask-mindy-regression/route.ts` (`origin/main`) already runs nightly (35 competition + 7 B-prompts = 42 turns, 1 run each) on production using `ASK_MINDY_REGRESSION_EMAIL` + `ASK_MINDY_TRACE_ACCOUNTS`, stores results in Supabase, and alerts on regression.
- **Cost reality check for Step 8:** The draft proposes running 26 Suite A blockers (`r10` 10 + `fail` 11 + `traj` 5) × 3 runs = **78 research/chat turns/night** (~2,340 turns/month).
  - **Estimated cost (inferred, unverified exact per-turn cost until Suite A baseline runs):** From `tasks/gpt-4o-retirement-inventory-2026-12-12.md`, Opus research mode accounts for $661.71 across all production research turns in 30 days. If an Opus research turn averages ~$0.40–$1.50, 78 turns/night × 30 days = **$900–$3,500/month** on Opus, vs. **~$70–$250/month** on Haiku + Harness v2 or standard GPT-6.1-terra.
  - **Recommendation:** Do NOT run 78 Opus turns/night blindly.
    1. **Measure exact cost/turn first** during Step 1 (Suite A baseline) and the Harness v2 comparison.
    2. **Consolidate into one nightly runner** (avoid running both `ask-mindy-regression` and a separate nightly Suite A).
    3. **Tiered cadence:** Run the **26 Suite A blockers × 1 run nightly** (live drift tripwire, ~26 turns/night) and **× 3 runs (`pass^3`) weekly or on release-candidate previews** (consistency check), with a hard `--budget-usd` ceiling per run (exiting 3 and alerting if hit, never silently truncating).
    4. **Ownership:** Keep nightly scheduled execution in the **evals/ops cron lane** (opening a `self-fix` issue on confirmed regression, handed off to `mindy-self-improve` or a builder session), rather than splitting suite definitions across two sessions.

#### 8. Critical-Path Integration: GPT-4o Retirement (2027-01-14) & Harness v2 Comparison
- **What is wrong with the draft's "Running alongside" framing:** Treating GPT-4o retirement (24 days to target done 2027-01-07; 31 days to hard shutdown 2027-01-14) as a sidebar ("Running alongside") while putting Review Screen / Calibration / Checks ahead of it risks missing the hard OpenAI shutdown.
- **Exact dependency map (verified from `origin/main:src/lib/llm/model-table.ts` & `tasks/gpt-4o-retirement-inventory-2026-12-12.md`):**
  - **Slots 2 & 3 (`ASK_MINDY_SLOTS.downgrade`, `answerFallback` → `gpt-6-luna`):** Need Suite A baseline (W0) + preview run of `over-budget-terra` / `fallback-luna` + `#3331` params test. Do NOT depend on Steps 4–7.
  - **Slots 5–7 (`vaultDocParse`, `proposalBidGates`, `bidNoBid` → `gpt-6.1-terra`):** Depend on Eric running `eval-cap-parse` (`#3352`) to confirm max output ceiling for `#3331` + 12-notice proposal test. Do NOT depend on Suite A baseline or Steps 4–7. Can ship Week 1.
  - **Slot 8 (`proposalChat` → `gpt-6.1-terra`):** Depends on fixed proposal-chat prompt eval on preview + `#3331`. Can ship Week 1–2.
  - **Slot 9 (`briefing.daily:openai`):** Overridden by Vercel Secret `BRIEFING_DAILY_PRIMARY_MODEL` (logs show answering on Haiku 5.5 since 2026-12-12). Code default still `gpt-4o-mini` → must update default to `gpt-6-luna` (or Haiku if intended) AND Eric must verify/clean the Secret env var so no fallback hits `gpt-4o-mini` after 2027-01-14. Needs small briefing gold set (no invented facts).
  - **Slot 1 (`ASK_MINDY_SLOTS.chat` → `gpt-6.1-terra`):** Overridden by Vercel Secret `CHAT_OPENAI_MODEL` (0 calls since 2026-12-04 because research mode serves chat, but standard path still serves card chats / over-cap turns / fallback). Needs Suite A baseline (W0) + `terra-low` vs `current` preview run + Eric verifying `CHAT_OPENAI_MODEL` is not pinned to `gpt-4o`.
  - **Harness v2 In-App Comparison (`#3355` + `#3384` + `#3385`):** Directly feeds **W4B (Taxonomy Bootstrapping)** and **W6 (Judge Calibration)**. Its 90 turns + 10–15 answer human review packet is the fastest zero-wait way to seed Principle 5 while production free-plan evidence accumulates.

---

## 2. Comprehensive Execution Plan

All workstreams extend the existing harness (`src/lib/evals/`, `scripts/eval/run.mts`, `npm run eval`). Risk tiers follow `src/lib/release/risk-tier.ts` and `docs/agents/release-trains.md`. Builder agents **never** merge, deploy to production, apply migrations, or modify production env vars, flags, or `cron_jobs` rows. LOW/MEDIUM PRs merge via Release Bay (`scripts/release/train.ts`) only after an independent cross-LLM APPROVED review at exact head (when `docs/agents/self-merge.json` is enabled); HIGH PRs require two independent reviewers (including cross-LLM) plus Eric's explicit OK, one at a time.

---

### Workstream W0: Unblock Baselines, Production Signals & Harness Plumbing (Critical Path)

- **Goal:** Turn on production data collection, record Suite A's missing baseline, close stale doc drift, and unlock `patch-gate.ts` + `RunFingerprint` for Harness v2 and rubric versioning.
- **Deliverables:**
  1. **Owner Ops 0A (No PR — Eric):** Run Suite A (`ask-mindy`) baseline on a preview of `main` (`#3323` command with `--token-file` 0600) and commit `evals/baselines/ask-mindy.json` via PR (**Tier: MEDIUM** — baseline fixture).
  2. **Owner Ops 0B (No PR — Eric):** Insert/verify the 3 production `cron_jobs` rows: `/api/cron/llm-spend-alert` (daily), `/api/cron/ask-mindy-quality-sample` (daily), `/api/cron/purge-chat-evidence` (daily). Confirm `ASK_MINDY_QUALITY_JUDGE_MODEL` (OpenRouter cross-family, e.g. `google/gemini-4-neon`) and `QUALITY_SAMPLE_TEST_ACCOUNTS` are set in prod.
  3. **Owner Ops 0C (No PR — Eric):** Run `scripts/eval-cap-parse.ts` (`#3352`) to measure Vault doc parse max output ceiling (unblocks GPT-4o slot 5), and inspect Vercel Secret values for `CHAT_OPENAI_MODEL` and `BRIEFING_DAILY_PRIMARY_MODEL`.
  4. **PR W0-1 (`docs/agents/evaluation-principles.md` sync):** Mark Principles 7 & 11 (`pass@k`, `pass^k`, per-run rate, cost/successful task) as met in `harness.ts`, update Suite D count to 56 cases, and link this plan.
     - **Risk Tier:** **LOW** (non-release-authority markdown doc).
     - **Red-on-main / Acceptance:** `scripts/audit-doc-paths.mjs` passes; doc matches `harness.ts` and `evals/golden/manifest.json`.
  5. **PR W0-2 (Fingerprint rubric/judge versioning + `HARNESS_PATCH_PATHS` update):** Add `judge_model`, `judge_rubric_hash`, and `secondary_judge_model` to `RunFingerprint.settings` in `src/lib/evals/fingerprint.ts` & `src/lib/evals/suites/ask-mindy.ts`; add `src/lib/ask-mindy/harness/(index|requirements|names)\.ts` to `HARNESS_PATCH_PATHS` in `src/lib/evals/patch-gate.ts`.
     - **Risk Tier:** **HIGH** (classifier = MEDIUM on `src/lib/evals/`, **policy-escalated to HIGH** because `HARNESS_PATCH_PATHS` widens the automated patch gate allowlist).
     - **Red-on-main test:** Unit test asserting two runs with identical cases/models but different rubric prompt strings produce different `RunFingerprint.id` (fails on main because rubric text is not hashed); unit test asserting `decidePatch` allows a clean diff to `src/lib/ask-mindy/harness/requirements.ts` while still rejecting `GOLDEN_PROTECTED_PATHS`.
- **Owners:** Eric (Ops 0A–0C, HIGH approval for W0-2); Builder agent (W0-1, W0-2); Cross-LLM reviewers (Reviewer A + B for W0-2).
- **Dependencies:** None (starts 2026-12-14).
- **Rough Size:** Eric ~2 hours total; Builder 0.5 day.
- **Measured "Done" in Production:**
  - `npm run eval -- --suite ask-mindy --compare` exits `0` or `1` (never exit `2` missing baseline).
  - `cron_job_runs.http_status = 200` (not merely `last_run_at` populated, per `CLAUDE.md`) for all 3 cron jobs on 2 consecutive days, with `purge-chat-evidence` returning `{ success: true, remaining: 'none' }` and `ask-mindy-quality-sample` returning `complete: true` and actual `sampled` + `excluded` counts.

---

### Workstream W1: GPT-4o / GPT-4o-mini Retirement (Hard Deadline 2027-01-14; Target 2027-01-07)

- **Goal:** Migrate all 8 remaining retiring code defaults in `src/lib/llm/model-table.ts` and any retiring production Secret overrides off `gpt-4o`/`gpt-4o-mini`, proven through the eval harness and `#3331` output-ceiling guard, with 7 days of zero retiring-model traffic before OpenAI shutdown.
- **Deliverables (one PR per logical slot group):**
  1. **PR W1-1 (Slots 5–7: `vaultDocParse`, `proposalBidGates`, `bidNoBid` → `gpt-6.1-terra`):** Update `CALL_SITE_SLOTS` in `model-table.ts` + `#3331` ceiling test + before/after proof on `eval:cap-parse` and 12-notice proposal eval.
     - **Risk Tier:** **MEDIUM** (`src/lib/llm/model-table.ts` + tests; confirm no `flags.ts` or billing files touched).
     - **Red-on-main test:** `model-table.snapshot.unit.test.ts` + `retiringModelReport()` test asserting slots 5–7 are no longer in `retiringModelReport()` (red on main), plus `#3331` max-output-tokens guard passing against Eric's measured ceiling.
  2. **PR W1-2 (Slot 8: `proposalChat` → `gpt-6.1-terra`):** Update `CALL_SITE_SLOTS.proposalChat` + before/after on fixed proposal-chat prompt set on preview.
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** `retiringModelReport()` excludes `proposalChat`; proposal-chat replay/fixture regression passes.
  3. **PR W1-3 (Slots 2–3: `ASK_MINDY_SLOTS.downgrade` + `answerFallback` → `gpt-6-luna`, repoint `fallback-mini` staging config):** Update `model-table.ts` + preview `over-budget-terra` / `fallback-luna` Suite A subset proof.
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** `retiringModelReport()` excludes `downgrade` and `answerFallback`; Suite A `--compare` on fallback/downgrade configs shows 0 blocker regressions.
  4. **PR W1-4 (Slot 9: `briefing.daily:openai` code default + mini briefing gold set):** Add small deterministic/grounded briefing gold fixture (N=10 real public-data briefing inputs graded for invented facts/numbers), update `briefing.daily:openai` default from `gpt-4o-mini` to `gpt-6-luna` (matching weekly/pursuit).
     - **Risk Tier:** **MEDIUM** (code + gold fixture).
     - **Red-on-main test:** Briefing gold eval passes with 0 invented facts; `retiringModelReport()` excludes `briefing.daily:openai`.
  5. **PR W1-5 (Slot 1: `ASK_MINDY_SLOTS.chat` → `gpt-6.1-terra` at low answer effort):** Update `ASK_MINDY_SLOTS.chat` after Suite A `--configs current,terra-low` preview comparison passes with 0 blocker regressions and TTFT within `+1.5s` budget (`CONFIG_TTFT_BUDGET_MS`).
     - **Risk Tier:** **MEDIUM** (or **HIGH** if `CHAT_ANSWER_REASONING_EFFORT` or flags change—keep env changes with Eric).
     - **Red-on-main test:** `retiringModelReport()` returns **empty array `[]`** (0 retiring slots left in `model-table.ts`—red on main today where 8 remain); Suite A `--compare` passes.
  6. **PR W1-6 (Cleanup `TOOL_COMPATIBLE_PLANNERS` + non-prod `scripts/` gpt-4o refs, keeping `usage-cost.ts` pricing rows):** Remove retiring entries from planner allowlist and helper scripts after Slots 1–11 are live.
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** Repo audit test asserting zero active production call sites reference `gpt-4o` or `gpt-4o-mini` (excluding price table and historical fixtures).
  7. **Owner Ops W1-7 (No PR — Eric):** Update Vercel prod Secrets (`CHAT_OPENAI_MODEL`, `BRIEFING_DAILY_PRIMARY_MODEL`) if either still points to `gpt-4o*`, then run `npx tsx scripts/report-retiring-model-usage.mts`.
- **Owners:** Builder agent (PRs W1-1 through W1-6); Eric (Ops 0C ceiling measurement, Ops W1-7 prod Secrets, `report-retiring-model-usage.mts`); Cross-LLM reviewers.
- **Dependencies:** W1-1 depends on Ops 0C; W1-3 & W1-5 depend on Ops 0A (Suite A baseline); W1-6 depends on W1-1..W1-5 + Ops W1-7.
- **Rough Size:** 5–6 builder-days (parallelizable across 2 builders).
- **Measured "Done" in Production:** `retiringModelReport()` returns `[]` on `main`, AND `npx tsx scripts/report-retiring-model-usage.mts` shows **0 calls** to `gpt-4o` / `gpt-4o-mini` across **7 consecutive days** ending no later than **2027-01-13** (target first zero-call day: **2027-01-07**).

---

### Workstream W2: Harness v2 In-App Comparison & Rollout Decision

- **Goal:** Execute the frozen 90-turn in-app comparison (`Haiku 5.5 + Harness v2` vs `Opus 5.5 research mode`) on one preview deploy, produce a single `go-no-go.ts` verdict, and reuse its human review packet to seed W4B/W6.
- **Deliverables:**
  1. **PR `#3384` (in flight):** Stream per-request token usage in research trace (required to price Haiku 5.5's >100k long-context tier accurately—null cost fails `pass-rule.json`). **Risk Tier:** **MEDIUM** (unverified diff; confirm against `risk-tier.ts`).
  2. **PR `#3385` (in flight):** In-app runner fixes missed in `#3372`. **Risk Tier:** **MEDIUM** (`scripts/eval` + `src/lib/evals`).
  3. **Owner Ops W2-1 (Eric):** Deploy one preview containing `#3355` + `#3384` + `#3385`; set preview-only env vars per `docs/benchmarks/inapp-repro/PLAN.md` §4 (`ASK_MINDY_HARNESS=true`, `ASK_MINDY_HARNESS_ALLOWLIST=<H>`, `ASK_MINDY_TRACE_EVENTS=true`, `ASK_MINDY_TRACE_RESULT_CHARS=60000`); confirm equal profiles on accounts H and O; run 90 turns + `grade-pooled.mts` + `thoroughness.mts` + `go-no-go.mts`.
  4. **PR W2-2 (Benchmark Report + 15-Answer Human Review Packet):** Commit scrubbed results (zero emails/session IDs, verified by `inapp-arm.unit.test.ts`), pass-rule evaluation, and 15-answer human calibration packet (10 V/B disagreements or edge cases + 5 clean passes).
     - **Risk Tier:** **LOW** (`docs/benchmarks` markdown + sanitized summary; **MEDIUM** if JSON artifacts added).
     - **Red-on-main / Acceptance:** `evaluatePassRule` runs with zero `null` costs, zero SHA drift, zero non-research turns (`NOT_RESEARCH_ERROR`), and `judgedCoverage()` returns `[]`.
- **Owners:** Builder agent (`#3384`, `#3385`, W2-2 report PR); Eric (preview deploy, preview env vars, running paid credentialed benchmark, rollout flag decision).
- **Dependencies:** `#3384` and `#3385` merged to `main` (or preview branch) before Ops W2-1.
- **Rough Size:** 1–2 builder-days + 1 Eric run window (3 days if daily research cap is not raised on preview; 0.5 day if raised).
- **Measured "Done" in Production:** If GO and Eric enables `ASK_MINDY_HARNESS` for an allowlist cohort, `scripts/ops/harness-rollout-check.sql` (`#3359`) runs after ≥20 harness turns/day and stays below all 7 rollback triggers (error <5%, non-answer <3%, residual names <5% and <3/day, residual figures <10%, cost ≤25% of Opus). If NO-GO, `ASK_MINDY_HARNESS` stays off and failed criteria become W5 golden cases.

---

### Workstream W3: Quality-Sample Persistence & Evidence-Truncation Visibility

- **Goal:** Close the draft's biggest structural hole so daily quality-sample verdicts persist (without copying answer text or PII) and evidence truncation (`EVIDENCE_MAX_CHARS = 6000` / `EVIDENCE_MAX_RESULTS = 12`) is surfaced as `unknown`/`truncated`, never fabricated into a false failure.
- **Deliverables:**
  1. **PR W3-1 (Migration + Verdict Store for Daily Quality Sample):**
     - Add idempotent migration `supabase/migrations/<date>_ask_mindy_quality_sample_results.sql` creating `ask_mindy_quality_sample_results`:
       - `id uuid pk`, `run_id uuid`, `sampled_at timestamptz`, `message_id uuid unique` (soft ref, no cascade delete), `account_label text` (`account_<n>`), `evidence_basis text` (`internal|test|free_plan`), `answering_model text`, `judge_model text`, `judge_rubric_hash text`, `evidence_truncated boolean not null`, `evidence_result_count int`, `deterministic_flags jsonb` (gate codes only, no raw customer excerpts), `invented_entities_count int`, `incomplete_answer boolean`, `failed boolean not null`, `unknown_reason text`.
       - **Zero question text, zero answer text, zero raw tool payload, zero email addresses.**
     - Update `src/lib/chat/eval/quality-sample.ts` and `src/app/api/cron/ask-mindy-quality-sample/route.ts` to detect `[cut]` truncation, upsert results on non-dry runs (`?dry_run=1` writes nothing), and fail loudly (incomplete alert) if the DB write errors.
     - **Risk Tier:** **HIGH** (migration in `supabase/migrations/`).
     - **Red-on-main test:** Unit test asserting (a) `[cut]` evidence sets `evidence_truncated: true` and prevents `invented_entities` from marking a hard fail without flagging truncation; (b) `scoreSample` + persistence writer never writes email/answer/question fields; (c) write failure marks report `complete: false` and triggers ops alert (all red on main).
  2. **Owner Ops W3-2 (Eric):** Apply migration via `npm run migrate -- --go --only <file>` and verify table exists + first daily cron writes rows (`SELECT count(*), count(*) FILTER (WHERE evidence_truncated) FROM ask_mindy_quality_sample_results`).
- **Owners:** Builder agent (W3-1); Two cross-LLM reviewers + Eric (HIGH approval + migration apply).
- **Dependencies:** W0 (Ops 0B cron active).
- **Rough Size:** 1.5 builder-days.
- **Measured "Done" in Production:** 3 consecutive daily runs of `/api/cron/ask-mindy-quality-sample` return HTTP 200, persist rows into `ask_mindy_quality_sample_results` matching `report.sampled`, report exact `evidence_truncated` rate (if >25%, triggers a follow-up decision on raising `EVIDENCE_MAX_CHARS` for eligible turns), and contain 0 email strings on an audit query.

---

### Workstream W4: Human Review Screen, Label Store & Taxonomy Bootstrapping

- **Goal:** Give Eric / domain experts a privacy-hardened internal screen to review real eligible answers alongside their tool evidence, record structured verdicts without storing customer text or reviewer emails, and bootstrap Failure Taxonomy v1 via open coding on the first 50 answers.
- **Deliverables:**
  1. **PR W4-1 (Label Store Migration + Privacy-Safe Review API + `/admin/ask-mindy-review` UI):**
     - Idempotent migration `supabase/migrations/<date>_ask_mindy_answer_labels.sql`:
       - `ask_mindy_answer_labels`: `id uuid pk`, `message_id uuid not null`, `labelled_at timestamptz not null default now()`, `reviewer_handle text not null` (opaque handle/salted hash—never an email), `verdict text not null check (verdict in ('pass','fail','cannot_verify'))`, `taxonomy_version text not null` (`'open_coding_v0'` initially, then `'v1.0'`), `failure_class text` (nullable during open coding or on `pass`), `earliest_wrong_step text`, `free_text_reason text` (scrubbed at write time for emails/phones, max 500 chars), `evidence_truncated boolean not null`, `evidence_basis text not null`, `answering_model text`, `harness_version text`, `superseded_by uuid` (immutable audit trail; re-labels insert a new row and link `superseded_by`).
       - `ask_mindy_label_overrides`: `id uuid pk`, `message_id uuid not null`, `judge_model text not null`, `judge_rubric_hash text not null`, `judge_verdict text not null`, `human_label_id uuid not null references ask_mindy_answer_labels(id)`, `override_reason text not null`, `created_at timestamptz not null default now()`.
       - **Zero question/answer/evidence text in either table.** Purging `trace.evidence` at 30 days automatically removes all viewable content while preserving aggregate counts and calibration metadata.
     - API routes `src/app/api/admin/ask-mindy-review/queue/route.ts` and `.../labels/route.ts`:
       - Auth via `src/lib/admin-identity.ts` `verifyAdminAuth`: **require `method === 'session' || method === '2fa'`** (reject shared `ADMIN_PASSWORD` for both viewing evidence and writing labels so every label has an attributable non-anonymous `reviewer_handle`).
       - Live re-check of `evidenceEligibility()` (now), `businessInfoTouched()`, `private_docs_read !== true`, `acting_scope === 'own'`, `trace->evidence IS NOT NULL`, and `created_at >= now() - 30 days` on every read.
       - Queue order: (1) unlabelled `ask_mindy_quality_sample_results` where `failed = true`, (2) unlabelled where `unknown_reason IS NOT NULL`, (3) stratified random sample of unlabelled eligible passes (to measure false negatives).
       - Renders owner as ephemeral per-response `account_<n>`, shows a clear warning banner when `evidence_truncated === true`, and strips/blocks any write containing an email/phone pattern.
     - UI page `src/app/admin/ask-mindy-review/page.tsx`: fast keyboard-friendly triage (question, answer, collapsible tool evidence with `[cut]` indicator, quality-sample flags, verdict buttons `Pass / Fail / Cannot Verify`, earliest-wrong-step picker, note box).
     - **Risk Tier:** **HIGH** (migration + `src/app/api/admin/**` + `src/app/admin/**` + auth).
     - **Red-on-main tests:**
       1. Ineligible owner (paid, trial, Team/pool seat, `plan_unknown`), business-info turn, client workspace turn, or >30-day-old / purged evidence **never** returned by queue API (tested against all 6 exclusion cases—red on main: route does not exist).
       2. Shared `ADMIN_PASSWORD` auth rejected with `403` (`session` or `2fa` required).
       3. Raw email/phone in `free_text_reason` scrubbed/rejected; `reviewer_handle` never contains `@`.
       4. After simulating evidence purge (`trace.evidence = null`), the message disappears from queue while its existing `ask_mindy_answer_labels` row remains intact for counts.
  2. **Owner Ops W4-2 (Eric):** Apply migration via `--only <file>`, verify admin 2FA access to `/admin/ask-mindy-review` on production, and confirm ineligible test rows are excluded.
  3. **Human Labeller Milestone W4-3 (Open Coding Bootstrap — Eric / Designated GovCon Expert):** Label first **50 answers** in `open_coding_v0` mode (15 from W2 Harness v2 packet + 35 eligible production/internal answers; if organic eligible < 20/week, supplement with tagged internal synthetic pool).
  4. **PR W4-4 (Freeze Failure Taxonomy v1.0):** Commit `src/lib/evals/failure-taxonomy.ts` with the 6–10 clustered classes + definitions + `other_unclassified` escape hatch + `taxonomy_version: 'v1.0'`, wire into `/admin/ask-mindy-review` dropdown, and backfill `taxonomy_version='v1.0'` mapping script (read-only dry-run default; Eric runs if backfill wanted, or leave `v0` historical).
     - **Risk Tier:** **HIGH** (touches `src/app/admin/**`; can split into a **MEDIUM** lib PR + tiny **HIGH** UI wiring PR if preferred).
     - **Red-on-main test:** Unit test validating every failure class has an ID, definition, severity (`blocker|non_blocker`), and deterministic-eligibility flag; invalid class rejected at label API boundary.
- **Owners:** Builder agent (W4-1, W4-4); Two cross-LLM reviewers + Eric (HIGH reviews, migration apply, open-coding review W4-3).
- **Dependencies:** W4-1 depends on W3-1/W3-2; W4-3 depends on W4-2 (and W2-2 for seed packet); W4-4 depends on W4-3.
- **Rough Size:** W4-1: 3 builder-days; W4-3: ~2.5 hours human labelling (50 answers × ~3 min); W4-4: 1 builder-day.
- **Measured "Done" in Production:** ≥50 human labels stored in `ask_mindy_answer_labels` with 0 emails in DB, `taxonomy_version = 'v1.0'` live in `/admin/ask-mindy-review`, and weekly labelling cadence ≥20 answers/week measured via `SELECT count(*) FROM ask_mindy_answer_labels WHERE labelled_at >= now() - interval '7 days'`.

---

### Workstream W5: Production Failures → Golden Cases, Richer Schema & Named Blocker Axes (Principles 1, 2, 3, 9, 10)

- **Goal:** Upgrade the golden-case schema and Ask Mindy grader with named blocker axes and the "critical deterministic failure overrides judge" rule, and extend `mine-failures.mts` to draft frozen cases from human-confirmed production `fail` labels.
- **Deliverables:**
  1. **PR W5-1 (Golden-Case Schema v2 + Named Blocker Axes + Deterministic-Override Rule):**
     - Extend `EvalCase` / `FailureCase` in `src/lib/evals/types.ts` and `src/lib/evals/failure-cases.ts` (backward-compatible optional fields) with: `expected_facts`, `source_records`, `acceptable_unknowns`, `failure_conditions`, `earliest_wrong_step`, and `taxonomy_version`.
     - Add named blocker axes in `CaseOutcome.axes` for Ask Mindy: `fabricated_entity`, `ungrounded_figure`, `unknown_as_zero`, `wrong_eligibility`, `unsupported_high_impact_rec`, `tool_trajectory`.
     - Enforce **Principle 2 hard rule** in `src/lib/evals/suites/ask-mindy.ts`: if any critical deterministic axis (`fabricated_entity`, `ungrounded_figure`, `unknown_as_zero`, `wrong_eligibility`) is `false`, `CaseOutcome.pass` is forced to `false` regardless of any LLM judge verdict.
     - **Risk Tier:** **MEDIUM** (classifier = MEDIUM; **escalate to HIGH** if modifying `golden.ts` or CI gate contracts; keep `manifest.json` unchanged by making new fields optional so existing 96 Suite A hashes stay intact).
     - **Red-on-main test:** Unit test where an answer triggers `unknown_as_zero = false` while mock LLM judge returns `pass = true` → suite MUST return `pass: false` (fails on main where judge/gates are not unified under a deterministic-override rule).
  2. **PR W5-2 (Production Failure Miner Extension):**
     - Extend `src/lib/evals/trace-mine.ts` and `scripts/eval/mine-failures.mts` with `--from-labels <exported-scrubbed-json>` (reading only human-confirmed `verdict = 'fail'` labels whose evidence is still eligible & unpurged, never raw quality-sample alerts without human confirmation).
     - Generates `status: "draft"` cases carrying `failure_class`, `earliest_wrong_step`, `taxonomy_version`, scrubbed ask/excerpt (zero emails, phones, private user UEIs, or account names; verified by `scrub()`), and `held_out` flag option.
     - Promotion remains strictly human-reviewed PR + `scripts/eval/golden.mts --refreeze` (`patch-gate.ts` already blocks automated edits).
     - **Risk Tier:** **MEDIUM** (`src/lib/evals/` + `scripts/eval/`).
     - **Red-on-main test:** Unit test feeding a mocked `ask_mindy_answer_labels` export containing (a) a human `fail` label, (b) an unconfirmed quality-sample flag, (c) a `cannot_verify` label, and (d) an email/phone string → only (a) produces a draft, with PII scrubbed and `earliest_wrong_step` preserved (red on main: `--from-labels` doesn't exist).
- **Owners:** Builder agent (W5-1, W5-2); Cross-LLM reviewers; Eric (refreeze PR reviews when first prod failures are promoted).
- **Dependencies:** W5-1 can run in parallel with W4; W5-2 depends on W4-1 schema + W4-4 taxonomy v1.
- **Rough Size:** 2.5 builder-days total (1.5 + 1).
- **Measured "Done" in Production:** First 5+ human-confirmed production failures mined into drafts, reviewed, promoted into `evals/cases/ask-mindy-failures.json` with `--refreeze`, proven red against their recorded failure traces in `failure-cases.unit.test.ts`, and passing CI `verify`.

---

### Workstream W6: Multi-Judge Calibration, Disagreement Tracking & T7 Thoroughness in `npm run eval` (Principles 3, 4, 5, 8)

- **Goal:** Calibrate AI judges quantitatively against human labels using two cross-family judges, record every disagreement and human override, enforce the trust bar programmatically, and fold the T7 thoroughness review into `npm run eval`.
- **Deliverables:**
  1. **PR W6-1 (Calibration Runner, Second Cross-Family Judge & Trust Registry):**
     - Add `src/lib/evals/calibration.ts` + `scripts/eval/calibrate-judges.mts`:
       - Reads human-labelled calibration set (enforcing `DatasetMeta` from `src/lib/evals/dataset-status.ts` + `runTripwire` so >50% undecidable aborts as setup failure).
       - Runs Primary Judge (Family B, e.g., `google/gemini-4-neon`) AND Secondary Judge (Family C, e.g., `x-ai/grok-4.3` or `openai/gpt-6.1-terra`, strictly `modelFamily(judge1) !== modelFamily(judge2) !== modelFamily(answeringModel)`, OpenRouter `dataCollection: 'deny'`).
       - Records every Judge-vs-Human and Judge-vs-Judge disagreement (persisted to `ask_mindy_label_overrides` when humans adjudicate, or written to `<out>/calibration-report.json`).
       - Computes per-class: `n_total`, `n_fail`, `n_pass`, `n_cannot_verify`, **Gwet's AC1**, **Cohen's κ**, **Fail Recall (TPR)**, **Fail Precision (PPV)**, and **95% Wilson CI**.
       - Outputs a typed trust table `evals/calibration/judge-trust.json` marking each `(judge_model, rubric_hash, failure_class)` as `trusted | untrusted | uncalibrated | stale` (automatically `uncalibrated` if `n_total < 30` or `n_fail < 10` or `n_pass < 10`; `stale` if rubric/judge/harness changed or >60 days old).
     - **Risk Tier:** **MEDIUM** (`src/lib/evals/` + `scripts/eval/` + new `evals/calibration/` fixture; `GOLDEN_PROTECTED_PATHS` already covers `/^evals\//` so Loop 2 cannot touch `judge-trust.json`).
     - **Red-on-main test:** Unit test asserting (a) same-family judge1/judge2/answering is refused; (b) a mock judge that always predicts `pass` on a 5%-failure dataset fails trust (`TPR = 0`, `untrusted`) even though raw agreement is 95%; (c) `n_fail = 9` returns `uncalibrated` (never `trusted`); (d) changing `rubric_hash` flips `trusted` → `stale`.
  2. **PR W6-2 (Fold T7 Thoroughness Review into `npm run eval`):**
     - Port the pure grading core of `scripts/eval/mcp-arm/thoroughness.mts` into `src/lib/evals/thoroughness.ts` and register an optional `--thoroughness` flag (or `ask-mindy-thoroughness` suite) in `src/lib/evals/registry.ts`, adding separate binary axes (`strategic_judgment`, `customer_specificity`, `recommendation_backed`, `no_premature_stop`) and `earliest_failure_step`, with rubric hash inside `RunFingerprint` (W0-2).
     - **Risk Tier:** **MEDIUM**.
     - **Red-on-main test:** Unit test running a passing transcript, a premature-stop transcript, and an ungrounded-recommendation transcript through `gradeThoroughness` (mocked judge) verifying binary axis verdicts and `RunFingerprint` changes when rubric changes.
- **Owners:** Builder agent (W6-1, W6-2); Eric (sets trust bar & runs paid calibration job locally via OpenRouter with `dataCollection: 'deny'`); Cross-LLM reviewers.
- **Dependencies:** W6-1 depends on W0-2 (fingerprint), W4-3/W4-4 (human labels + taxonomy v1); W6-2 depends on W0-2.
- **Rough Size:** 3 builder-days (2 + 1).
- **Measured "Done" in Production:** Calibration report run on ≥50 human-labelled answers across 2 cross-family judges; `evals/calibration/judge-trust.json` committed with explicit `trusted / untrusted / uncalibrated` status per failure class; any `untrusted`/`uncalibrated` class programmatically falls back to human review in the daily quality sample.

---

### Workstream W7: Labels → Versioned, Frozen Pass/Fail Checks (Anti-Overfitting Pipeline)

- **Goal:** Convert recurring human-confirmed failure classes into versioned, frozen checks (deterministic first; calibrated binary judge only when code cannot settle it) that run in both Suite A and the daily quality sample without overfitting to small label counts.
- **Deliverables:**
  1. **PR W7-1 (Check Registry + Blind-Split Validator + Quality-Sample Integration):**
     - Add `src/lib/evals/checks/registry.ts`: typed registry of named checks (`id`, `version`, `failure_class`, `kind: 'deterministic' | 'judge'`, `blocker: boolean`, `min_calibration_status`, `run(turn)`).
     - Enforces Principle 2 & W6 trust rule: a `kind: 'judge'` check refuses to execute as a blocker unless `judge-trust.json` shows `trusted` for its `(judge_model, rubric_hash, failure_class)` — otherwise returns `pass: null` (`unknown: 'judge_uncalibrated'`).
     - Add `scripts/eval/validate-check.mts` using `dataset-status.ts`: tests any proposed check against a `dev` split AND a `blind` validation split (requiring ≥5 human fails across ≥3 distinct questions for heuristic/judge checks; ≥1 for deterministic invariant bugs), failing if blind precision <0.80 or recall <0.85 (or marking `mode: 'shadow'` for 14 days when blind fail count <5).
     - Wire active checks into both `src/lib/evals/suites/ask-mindy.ts` and `src/lib/chat/eval/quality-sample.ts`.
     - **Risk Tier:** **MEDIUM** (classifier = MEDIUM; **escalate to HIGH** if modifying `golden.ts` manifest pinning to also hash check versions, which is recommended so checks are frozen by CI).
     - **Red-on-main test:** Unit test asserting (a) an uncalibrated judge check returns `pass: null` (never `true`) and never silently passes; (b) `validate-check` rejects a check that passes `dev` but fails `blind`; (c) deterministic check failure forces overall case failure.
  2. **PR W7-2+ (First 2–3 Recurring-Class Checks, one PR per check):** Written once W4/W6 data identifies the top recurring failure classes (likely candidates from `evaluation-principles.md`: deterministic eligibility/set-aside mismatch check, deterministic agency/vehicle attribution check, deterministic incumbent-in-evidence check).
     - **Risk Tier:** **MEDIUM** (one PR per check, with labelled failure/pass fixtures as red-on-main tests).
- **Owners:** Builder agent (W7-1, W7-2+); Eric + Cross-LLM reviewers.
- **Dependencies:** W5-1 (blocker axes), W6-1 (calibration trust table), W4-3/W4-4 (labels).
- **Rough Size:** W7-1: 2 builder-days; each W7-2+ check: 0.5–1 builder-day.
- **Measured "Done" in Production:** At least 2 checks promoted from real human labels (with blind validation or 14-day shadow-mode confirmation showing <10% false-positive rate against human spot-checks), running on every Suite A eval and daily quality sample.

---

### Workstream W8: Ask Mindy Evidence Snapshot & Frozen Replay (Principle 8)

- **Goal:** Eliminate live SAM.gov/USAspending drift when evaluating prompt, model, or harness changes by adding record/replay snapshots for Ask Mindy tool calls (preview/local only, never production).
- **Deliverables:**
  1. **PR W8-1 (Tool Evidence Replay Store + Preview-Only Replay Hook):**
     - Add `src/lib/evals/ask-mindy-replay.ts` (modeled on `src/lib/evals/incumbent/replay-cache.ts` `#3337`): versioned snapshot manifest (`snapshot_version`, `captured_at`, `tool_catalog_hash`, normalized `(tool, args) → result`), scrubbing any personal contact info if committed or storing snapshots in `--out` / local store.
     - Wire preview/local-only `ASK_MINDY_REPLAY_MODE=record|replay` into Ask Mindy's tool executor (hard-refused when `VERCEL_ENV=production`, matching `harnessEnabledFor` in `#3355`).
     - Replay mode fails explicitly with `replay_cache_miss` on unrecorded tool calls (never falls through to live APIs silently, never returns empty `[]` as `0`).
     - Record `evidence_snapshot_id` in `RunFingerprint.settings` (`src/lib/evals/fingerprint.ts`).
     - **Risk Tier:** **HIGH** (touches Ask Mindy tool execution seam + preview env guard `VERCEL_ENV=production`).
     - **Red-on-main tests:**
       1. `VERCEL_ENV=production` refuses `ASK_MINDY_REPLAY_MODE` unconditionally (flag-off byte-identical test).
       2. Same prompt replayed twice against a frozen snapshot produces identical tool outputs even with live DB/SAM mocked to throw.
       3. Unrecorded tool call returns explicit `replay_cache_miss` (never `0` or live fetch).
- **Owners:** Builder agent (W8-1); Two cross-LLM reviewers + Eric (HIGH approval).
- **Dependencies:** W0-2 (fingerprint plumbing). Can run in parallel with W4–W6.
- **Rough Size:** 2.5 builder-days.
- **Measured "Done" in Production:** Two consecutive Suite A runs on the same commit + frozen snapshot achieve 0 data-drift discrepancies across all 26 blockers, and `RunFingerprint.id` changes deterministically when the snapshot updates.

---

### Workstream W9: Scheduled Suite A Nightly Gate & Suite B GEPA Pilot

- **Goal:** Run the 26 Suite A blockers on a predictable, budget-capped nightly schedule consolidated with the existing regression cron, and execute the first measured GEPA prompt-optimization experiment on Suite B extraction.
- **Deliverables:**
  1. **PR W9-1 (Consolidate Nightly Suite A Blockers into `/api/cron/ask-mindy-regression` or Preview Workflow):**
     - Extend `src/app/api/cron/ask-mindy-regression/route.ts` (`origin/main`)—or wire a nightly preview GitHub Action per Decision 1—to run the declared nightly suite profile (`blockers_26`: `r10` 10 + `fail` 11 + `traj` 5), comparing against `evals/baselines/ask-mindy.json` (or last clean run), enforcing a hard per-night USD budget cap (`ASK_MINDY_NIGHTLY_BUDGET_USD`), and emitting a structured alert/issue payload on a confirmed blocker regression (never auto-merging or auto-remediating).
     - **Risk Tier:** **MEDIUM** (cron route + eval lib; **HIGH** if adding a new GitHub Actions workflow `.github/workflows/` to run against preview + open issues).
     - **Red-on-main test:** Unit test asserting (a) budget cap stops the run and marks status `stopped_budget` (never `pass`); (b) a blocker regression emits a structured regression alert referencing exact case IDs and `deployed_sha`; (c) ungraded turn counts as regression/alert, never pass.
  2. **Owner Ops W9-2 (Eric):** Finish reviewing the 11 draft extraction gold files in `scripts/extraction-eval/gold/` (setting `reviewed_by`, `reviewed_at`) and commit via reviewed PR + `--refreeze` on Group B in `evals/golden/manifest.json`.
  3. **PR W9-3 (Suite B GEPA Light-Mode Pilot):** Run `scripts/extraction-eval/gepa/optimize.py` (`#3373`) in light mode (~6 candidates, deterministic recall/invented-share metric, non-Chinese student & reflection models, held-out split untouched) against the 11 frozen gold files; if `patch-gate.mts` returns `KEEP`, open a draft PR with before/after Proof.
     - **Risk Tier:** **MEDIUM** (`src/lib/proposal/compliance-matrix.ts` only — inside `HARNESS_PATCH_PATHS`).
     - **Red-on-main test:** `patch-gate.mts` exits `0` (`KEEP`: ≥1 case improved, 0 regressions, cost not higher, 0 protected files touched, held-out score reported separately).
- **Owners:** Builder agent (W9-1, W9-3); Eric (W9-2 gold review, budget cap & host policy approval); Cross-LLM reviewers.
- **Dependencies:** W9-1 depends on Ops 0A (Suite A baseline) + Decision 1/2 (host/budget); W9-3 depends on W9-2 (Suite B gold frozen).
- **Rough Size:** W9-1: 1.5 builder-days; W9-2: Eric ~3–4 hours for 11 filings; W9-3: 1 builder-day.
- **Measured "Done" in Production:**
  - **W9-1:** 7 consecutive nightly runs complete within budget, with 0 silent skips and accurate regression diffing verified via one synthetic/controlled regression dry-run.
  - **W9-3:** Measured before/after table for ≥1 small open model (non-Chinese) vs baseline on frozen Suite B gold, with either a `KEEP` draft PR or a documented `DROP` decision-log entry.

---

## 3. Dated Sequence (2026-12-14 → 2027-01-14)

**Hard constraint:** GPT-4o / GPT-4o-mini shutdown is **2027-01-14**; target all replacements live and verified by **2027-01-07** (7-day zero-call soak before shutdown). Release Bay's **one-HIGH-PR-at-a-time** rule applies: HIGH PRs are staggered across days so they never queue-block each other.

```text
CRITICAL PATH (GPT-4o Shutdown 2027-01-14):
  Dec 14 (W0 Ops: Baseline + Secrets + Cap-Parse Ceiling)
    ──▶ Dec 15–18 (W1-1..W1-3: Slots 5–8, 2–3)
      ──▶ Dec 21–24 (W1-4..W1-5: Slots 9 & 1 + Eric Secret cleanup)
        ──▶ Dec 28–Jan 3 (W1-6 cleanup + 7-day zero-call soak starts)
          ──▶ Jan 7 TARGET DONE (0 gpt-4o* calls in llm_usage_log) ──▶ Jan 14 SHUTDOWN

CRITICAL PATH (Data Loop & Criteria):
  Dec 14 (W0 Ops: 3 cron_jobs rows) ──▶ Dec 16–18 (W3-1 HIGH: Quality-sample store)
    ──▶ Dec 21–23 (W4-1 HIGH: Review screen + label store)
      ──▶ Dec 24–29 (W4-3: Eric labels 50 answers, seeded by W2 Harness v2 packet)
        ──▶ Dec 30–31 (W4-4: Taxonomy v1.0 + W5-2: Prod failure miner)
          ──▶ Jan 2–5 (W6-1: 2-judge calibration) ──▶ Jan 6–10 (W7-1/2: First frozen checks)
```

### Week-by-Week Execution Schedule & Parallel Builder Tracks

| Dates | Track A: GPT-4o & Harness v2 | Track B: Signals, Review & Labels | Track C: Harness & Replay | Eric (Owner Actions) |
|---|---|---|---|---|
| **Week 1**<br>**Dec 14–20** | • Land `#3384` + `#3385` (Dec 14–15)<br>• **W1-1** (Slots 5–7 → terra) after ceiling run (Dec 16–17)<br>• **W1-2** (Slot 8 → terra) (Dec 17–18)<br>• **W1-3** (Slots 2–3 → luna) after baseline (Dec 18–19)<br>• **W2-2** Harness v2 report + 15-answer review packet (Dec 19–20) | • **W0-1** (LOW doc sync, Dec 14)<br>• **W3-1** (**HIGH** #1: quality-sample verdict store + truncation flag, Dec 15–17) | • **W0-2** (**HIGH** #2: fingerprint rubric/judge hash + `HARNESS_PATCH_PATHS`, Dec 14–16)<br>• Start **W5-1** (golden schema v2 + blocker axes + deterministic override, Dec 18–20) | • **Dec 14:** Ops 0A (Suite A baseline), Ops 0B (3 `cron_jobs` rows), Ops 0C (`eval-cap-parse` ceiling + check 2 Secret envs), approve Decisions 1–8<br>• **Dec 16–18:** Run W2-1 (90-turn Harness v2 preview benchmark); approve & apply W0-2 & W3-1 migrations one at a time |
| **Week 2**<br>**Dec 21–27** | • **W1-4** (Slot 9 daily briefing gold + default, Dec 21–22)<br>• **W1-5** (Slot 1 Ask Mindy chat → terra-low, Dec 22–24)<br>• Verify 0 retiring slots in `model-table.ts` | • **W4-1** (**HIGH** #3: `/admin/ask-mindy-review` + `ask_mindy_answer_labels` + overrides migration, Dec 21–23)<br>• Measure 7-day eligible prod volume from W3 (Dec 23) | • Finish **W5-1** (Dec 21)<br>• Build **W8-1** (**HIGH** #4: Ask Mindy evidence snapshot & frozen replay, Dec 22–26) | • **Dec 22–24:** Approve & apply W4-1 migration; Ops W1-7 (update prod Secret overrides if on `gpt-4o*`); decide Harness v2 allowlist rollout<br>• **Dec 24–27:** Begin **W4-3** open coding (first 25 of 50 answers); review first 5 of 11 Suite B gold drafts |
| **Week 3**<br>**Dec 28–Jan 3** | • **W1-6** (cleanup planner allowlist + scripts, Dec 28–29)<br>• Run daily `report-retiring-model-usage.mts` checks (Dec 29–Jan 3) | • **W4-4** (Freeze Taxonomy v1.0, Dec 30–31)<br>• **W5-2** (Mine confirmed prod `fail` labels → drafts, Dec 31–Jan 2)<br>• Start **W6-1** (2-judge calibration runner, Jan 2–3) | • Merge **W8-1** (Dec 29)<br>• **W6-2** (T7 thoroughness in `npm run eval`, Dec 30–Jan 2)<br>• **W9-1** (Nightly Suite A 26-blocker consolidation, Jan 2–3) | • **Dec 28–29:** Finish **W4-3** open coding (reach 50 labels); approve W8-1 (**HIGH**)<br>• **Dec 30–Jan 2:** Finish **W9-2** (remaining Suite B gold drafts → freeze 11 gold cases); run first W6-1 calibration pass |
| **Week 4 (Target Done)**<br>**Jan 4–Jan 7** | • **Jan 7 TARGET DONE:** Verify **0 calls** to `gpt-4o`/`gpt-4o-mini` in prod `llm_usage_log` | • Promote first 5+ mined prod failures to `ask-mindy-failures.json` (`--refreeze`, Jan 4–5)<br>• Commit `evals/calibration/judge-trust.json` (Jan 5)<br>• **W7-1** (Check registry + blind validator, Jan 5–7) | • **W9-3** (Suite B GEPA light-mode pilot on 11 frozen gold files, Jan 4–6)<br>• Verify first 3 clean nightly Suite A runs (Jan 4–7) | • **Jan 4–7:** Approve W7-1; review promoted prod failure PRs + any GEPA `KEEP` draft PR; verify `report-retiring-model-usage.mts` = 0 |
| **Soak & Steady State**<br>**Jan 8–Jan 14** | • **7-day zero-call soak** on prod before **2027-01-14 OpenAI shutdown**; emergency buffer for any straggler call site | • **W7-2+** (First 2–3 recurring-class pass/fail checks from human labels, Jan 8–13)<br>• Steady-state: 20 human labels/week | • Expand Suite B gold toward ~50 cases (parallel ongoing)<br>• Run Loop 2 Hillclimb cycles on frozen replay snapshots | • **Jan 14:** Confirm zero errors from OpenAI shutdown; review weekly quality + calibration trend |

---

## 4. Eric's Decisions

Every decision below can be made **only by Eric**. Each is framed as yes/no or pick-one with a recommendation.

1. **Suite A nightly host & consolidation (W9-1):** Should the nightly 26-blocker Suite A run (a) **consolidate into `/api/cron/ask-mindy-regression`** (replacing/extending its 42-prompt set to avoid double nightly spend), or (b) **run as a separate GitHub Action against a preview of `main`**?
   - **Recommendation:** **(b) Preview of `main` via GitHub Action** for Suite A's 26 blockers (preserves `evals-first.md` rule 5: model suites run on previews, not production), AND **retire or shrink** `/api/cron/ask-mindy-regression` so we don't pay twice. If a nightly preview URL isn't automated, **(a)** is the faster fallback—explicitly documenting the exception to rule 5.
2. **Nightly Suite A cadence & monthly budget cap (W9-1):** Pick one:
   - **(A)** 26 blockers × 1 run nightly + × 3 runs (`pass^3`) weekly (estimated ~$100–$350/mo on Haiku+harness or terra; ~$350–$1,200/mo on Opus — exact figure verified after Ops 0A);
   - **(B)** 26 blockers × 3 runs nightly (~3× higher cost).
   - **Recommendation:** **(A)** with a hard `$15/night` cap (adjusted once Ops 0A measures exact $/turn).
3. **Human labelling owner & weekly quota (W4-3):** Who labels answers on `/admin/ask-mindy-review`, and is **20 answers/week** (after the initial 50-answer open-coding bootstrap) approved?
   - **Recommendation:** **Yes (20/week)**, done by **Eric** for the first 50 open-coding answers, then optionally shared with one designated GovCon specialist after a 20-answer calibration check (≥85% inter-rater agreement).
4. **Low-volume fallback for eligible traffic (W4):** If organic eligible production turns (internal + test + free-plan, non-business) produce fewer than 20 reviewable answers/week, may we run a **weekly scheduled batch of 25 synthetic public-record GovCon questions through an internal test account** (tagged separately as `synthetic_internal`) to maintain labelling velocity?
   - **Recommendation:** **Yes** — strictly internal test account, public federal records only, never mixed invisibly with organic free-plan rates.
5. **Judge calibration trust bar (W6-1):** Approve the three-part trust bar per failure class: **n ≥ 30 labels (≥10 fail, ≥10 pass)** AND **Fail Recall ≥ 0.85** AND **Precision ≥ 0.80** AND **Gwet's AC1 ≥ 0.75** (below bar → human review fallback)? (Yes / No — or pick tighter/looser numbers before first run.)
   - **Recommendation:** **Yes** — prevents the 95%-agreement-on-all-pass trap while staying achievable at 50–100 total labels for top failure classes.
6. **Evidence truncation cap for eligible turns (W3):** If Week 1 measurements show >25% of eligible production turns hit the 6,000-char `EVIDENCE_MAX_CHARS` cap in `src/lib/chat/evidence-policy.ts`, approve raising `EVIDENCE_MAX_CHARS` from `6,000` to `24,000` (still 30-day purged, still eligible non-business turns only)?
   - **Recommendation:** **Yes, conditional on the >25% measured trigger** — otherwise human reviewers will have to mark too many turns `cannot_verify`.
7. **GEPA Suite B thread ownership (W9-3):** Should the Suite B GEPA light-mode run stay in **this data-loop lane** or return to the **`#3301`/`#3373` Loop 2 thread**?
   - **Recommendation:** **`#3301`/`#3373` Loop 2 thread** (keeps extraction optimization decoupled from Ask Mindy review/calibration while sharing `patch-gate.mts`).
8. **Harness v2 allowlist rollout gate (W2):** If the 90-turn in-app comparison passes all 6 frozen criteria in `pass-rule.json`, do you want to roll out `ASK_MINDY_HARNESS` to **internal (`govcongiants.com`) first for 7 days** against `harness-rollout-check.sql` triggers before expanding?
   - **Recommendation:** **Yes** — zero paid-customer blast radius and immediately feeds real Harness v2 turns into `/admin/ask-mindy-review`.

---

## 5. Risks and Kill Criteria

| Workstream | Primary Risk | Early Warning Signal (Measured) | Kill / Pivot Criterion | Fallback Action |
|---|---|---|---|---|
| **W0: Baselines & Signals** | Cron routes 401/500 silently or `ask-mindy` baseline run hits budget/timeout before finishing 96 cases | `cron_job_runs.http_status ≠ 200`, or `SuiteRun.stopped ≠ null` | Baseline not recorded by **2026-12-16**, or any cron fails 2 consecutive days | Record baseline on the **26 blockers only** first (`--only`) to unblock W1 GPT-4o slots immediately; fix full 96-case run in parallel. |
| **W1: GPT-4o Retirement** | Secret env override still pinned to `gpt-4o*`, or `gpt-6.1-terra` fails `#3331` ceiling / Suite A blockers | `report-retiring-model-usage.mts` shows >0 calls after 2027-01-03, or any blocker drops on `terra-low` | Any slot still unmerged by **2027-01-03** or failing eval on `gpt-6.1-terra` | Pivot failing slot to **Claude Haiku 5.5 / Sonnet 5.5** (already allowed in `model-makers.ts` and priced in `usage-cost.ts`) rather than missing the 2027-01-14 shutdown. |
| **W2: Harness v2 Comparison** | Null cost (missing per-request usage), daily research cap degrades turns to standard mode, or invented names fail on B | Any `NOT_RESEARCH_ERROR`, `cost === null`, or >0 invented names in B | Any criterion in frozen `pass-rule.json` fails | **Kill rollout:** `ASK_MINDY_HARNESS` stays `false` in prod. If facts pass but names fail, fix `names.ts` and mint a **new frozen question set** (V1–V8 is spent). |
| **W3: Quality-Sample Store** | >40% of stored production evidence is truncated at 6,000 chars (`[cut]`) | `evidence_truncated = true` share in `ask_mindy_quality_sample_results` | >40% truncated over 7 days makes grounding checks `unknown` | Trigger Decision 6 (raise `EVIDENCE_MAX_CHARS` to 24,000 for eligible turns) OR store tool-extracted entity/number digests alongside raw excerpts. |
| **W4: Review Screen & Labels** | (a) Privacy leak risk; (b) Insufficient eligible organic volume; (c) Reviewer burnout (<10 labels/week) | (a) Any exclusion test fails or audit query finds `@` in labels; (b) <10 eligible turns/week; (c) <10 labels/week for 2 consecutive weeks | **(a) Immediate kill/disable** admin route on any eligibility leak. **(b)** <10 organic turns/week for 2 weeks → activate synthetic internal pool. **(c)** <10 labels/week → pause W7 new-check builds. | Revert/disable route immediately for (a); narrow weekly quota to 10 failure-only turns/week if (c) persists. |
| **W5: Prod Failures → Cases** | Live-data drift causes promoted production failure cases to flap (`pass` today, `fail` tomorrow) | Promoted `fail:` case fails intermittently on unchanged `main` | >15% flaky rate across 3 consecutive runs on unchanged `main` | Require **W8 frozen replay** for all new `fail:` cases whose evidence depends on time-sensitive SAM notices (use `required_if_in_evidence` only for live runs). |
| **W6: Judge Calibration** | Both cross-family judges fail trust bar on reasoning/strategic classes (`AC1 < 0.75` or `Recall < 0.85`) | Calibration report shows wide judge-vs-human or judge-vs-judge gap (>20% disagreement) | Two rubric iterations still fail the trust bar on a class | **Stop tuning LLM judge for that class:** mark class `human_review_only` permanently or decompose into smaller deterministic checks (Principle 2). |
| **W7: Labels → Checks** | Overfitted checks trigger false-positive blocker failures on PRs, causing devs to ignore or waive gates | Shadow-mode false-positive rate >15% on human spot-check, or PR reverts caused by check noise | >15% false-positive rate in 14-day shadow mode, or 2 false-alarm blocker stops in 14 days | Demote check from `blocker` to `advisory` immediately; require ≥10 blind failures before re-promoting. |
| **W8: Frozen Replay** | Snapshot maintenance burden: minor tool-argument formatting changes cause constant `replay_cache_miss` | >20% cache miss rate on unchanged tool logic | Cache miss rate >20% across 2 PRs despite normalized args | Scope replay cache to **deterministic tool-response fixtures per case** (keyed on `(case_id, tool_name, canonical_key_args)`) rather than exact full-arg byte match. |
| **W9: Nightly Suite A & GEPA** | (a) Nightly Suite A exceeds budget or generates alert fatigue; (b) GEPA fails to beat baseline on Suite B | (a) Hits budget cap >2 nights/week or >2 unactioned alerts/week; (b) 3 consecutive GEPA runs `DROP` on `patch-gate.mts` | (a) >3 consecutive budget stops → cut nightly cadence to 2×/week; (b) 3 consecutive `DROP`s on 11 gold cases → pause GEPA until Eric expands gold set to ≥30–50 cases | Never relax `patch-gate.mts` or raise spend silently; expand gold diversity before retrying optimizer. |
