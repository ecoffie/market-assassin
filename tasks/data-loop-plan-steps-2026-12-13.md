# Data loop and harness plan: step-by-step checklist

The ordered checklist for `tasks/data-loop-and-harness-plan-2026-12-13.md` (the plan). Work through it top to bottom. Tick a step only when its **Done when** column is true, measured, not assumed.

- **Owner:** **Builder** = a builder session (branch + draft PR, never merges). **Eric** = approvals, production settings, migrations, paid runs.
- **Tiers:** LOW, MEDIUM or HIGH under root `CLAUDE.md` rule 15. Every PR needs a reviewer from another LLM family at its exact head. A HIGH PR needs two reviewers plus Eric's OK, one at a time.
- **Dates:** only the GPT-4o dates are fixed (target 2027-01-07, OpenAI shutdown 2027-01-14). Everything else goes at Eric's review pace.

## Stage 0: Eric's decisions and owner actions (start now)

| ✓ | # | Step | Owner | Done when |
|---|---|---|---|---|
| ☑ | 0.1 | Answer the 8 decisions in plan §4. Decision 8 needs W2-3 (HIGH) before any production rollout. | Eric | **Done 2026-12-13:** all 8 recommendations approved, recorded in plan §4 |
| ☐ | 0.2 | **Ops 0A:** record the suite A baseline on a preview of main (`--token-file`, 0600), committed by PR | Eric | `npm run eval -- --suite ask-mindy --compare` exits 0 or 1, never 2 |
| ☐ | 0.3 | **Ops 0B:** add the 3 `cron_jobs` rows: spend alert, quality sample, evidence purge | Eric | `cron_job_runs.http_status = 200` on 2 consecutive days for all 3 |
| ☐ | 0.4 | **Ops 0C:** run `scripts/eval-cap-parse.ts --model gpt-6.1-terra`; read the `CHAT_OPENAI_MODEL` and `BRIEFING_DAILY_PRIMARY_MODEL` Secrets | Eric | Longest output recorded; both Secret values known |
| ☑ | 0.5 | Run `scripts/eval-proposal-chat-cap.ts --model gpt-6.1-terra` (#3395) and paste back the `longest output` line. #3331's ceiling guard refuses the slot 8 swap without it. | Eric | Longest output recorded, no call hit the 4,000 ceiling **done 2026-12-13: longest 840 of 4000, 12 calls, 0 ceiling hits** |

## Stage 1: unblocked builder PRs (start now, in parallel)

| ✓ | # | Step | Tier | Owner | Done when |
|---|---|---|---|---|---|
| ☑ | 1.1 | Retarget #3384 (per-request research usage) to main and get it reviewed; get #3385 (runner fixes) reviewed | MEDIUM | Builder → reviewers | Both merged **#3384 and #3385 merged** |
| ☑ | 1.2 | **W0-1:** sync `evaluation-principles.md` (pass^k and cost per success are met; suite D is 56 cases) | LOW | Builder | Merged; `audit-doc-paths` passes **#3396 merged** |
| ☑ | 1.3 | **W0-2a:** judge model and rubric hash in `RunFingerprint` | MEDIUM | Builder | Merged; a rubric change changes the fingerprint id **#3398 merged** |
| ☑ | 1.4 | **W5-1:** named blocker axes; a critical code failure overrides the judge | MEDIUM | Builder | Merged; the `unknown_as_zero` + judge-pass test fails the case **#3400 merged** |
| ☑ | 1.5 | **W6-2:** T7 thoroughness inside `npm run eval` | MEDIUM | Builder | Merged **#3397 merged** |
| ☑ | 1.6 | **W4-0:** `failure-taxonomy.ts` at `open_coding_v0` | MEDIUM | Builder | Merged **#3399 merged** |
| ☑ | 1.7 | **W1-2:** slot 8 `proposalChat` → `gpt-6.1-terra`. Needs 0.5: the measurement script is #3395. | MEDIUM | Builder | Merged; `retiringModelReport()` no longer lists it **#3401 merged** |

## Stage 2: GPT-4o retirement (fixed dates)

**Measurement tools for each slot (all merged unless noted):** slot 8, proposal chat (#3395 + Opus arm #3415); slot 9, daily briefing (#3405 + Opus arm #3414); slots 6–7, bid gates and bid/no-bid (#3407, open: Eric's blinded verdicts + Opus ceiling); slots 1–3, Ask Mindy (#3409: suite A prints the longest output per model; `opus-5.5-high` is the ceiling config); code-only slots such as `downgrade` are now covered by the ceiling guard (#3412). Slot 5 (Vault) has a swap branch ready, waiting on 0.4.

**Scoring rule for every slot (plan, "Scoring rule"):** score against verified truth (your verdicts, gold, grounding checks), never against another model. Run an Opus 5.5 ceiling arm beside the candidate. gpt-4o is only the "no worse than today" floor.

| ✓ | # | Step | Needs | Tier | Owner | Done when |
|---|---|---|---|---|---|---|
| ☐ | 2.1 | **W1-1:** slots 5–7 (`vaultDocParse`, `proposalBidGates`, `bidNoBid`) → `gpt-6.1-terra` | 0.4 | MEDIUM | Builder | Merged; the #3331 ceiling guard passes |
| ☐ | 2.2 | **W1-3:** slots 2–3 (`downgrade`, `answerFallback`) → `gpt-6-luna` | 0.2 | MEDIUM | Builder | Merged; 0 blocker regressions |
| ☐ | 2.3 | **W1-4:** slot 9 `briefing.daily:openai` → `gpt-6-luna` + a 10-input briefing gold set | — | MEDIUM | Builder | Merged; 0 invented facts |
| ☐ | 2.4 | **W1-5:** slot 1 `ASK_MINDY_SLOTS.chat` → `gpt-6.1-terra` (low effort) | 0.2 | MEDIUM | Builder | Merged; TTFT within +1.5 s |
| ☐ | 2.5 | **Ops W1-7:** update any prod Secret still on `gpt-4o*` | 0.4 | — | Eric | Neither Secret names a retiring model |
| ☐ | 2.6 | **W1-6:** clean up the planner allowlist and scripts | 2.1–2.5 | MEDIUM | Builder | `retiringModelReport()` returns `[]` on main |
| ☐ | 2.7 | **Target 2027-01-07:** 0 calls to `gpt-4o`/`gpt-4o-mini` (`report-retiring-model-usage.mts`) | 2.6 | — | Eric | 0 calls that day |
| ☐ | 2.8 | **Soak to 2027-01-14:** 7 consecutive zero-call days | 2.7 | — | Eric | 0 errors at shutdown |

## Stage 3: Harness v2 comparison: CANCELLED (Eric, 2026-12-13)

Eric cancelled the separate in-app comparison. Haiku is already known to be cheaper, and the Ask Mindy harness ship decision belongs to the release-gate eval run by another agent, with both arms judged by Hydrogen. No more spend on duplicate tests.
- The merged runner (#3372, #3385) stays as it is.
- #3403 (judge amendment) is closed.
- #3384 (per-request usage in the research trace) still lets any traced research run price Haiku correctly.
- A production rollout still needs W2-3 (the harness refuses production in code). That PR goes to whoever owns the ship decision.

The rows below are kept for the record; none of them will be done here.

| ✓ | # | Step | Needs | Tier | Owner | Done when |
|---|---|---|---|---|---|---|
| ✗ | 3.1 | **Ops W2-1:** one preview with #3355 + #3384 + #3385, env per `docs/benchmarks/inapp-repro/PLAN.md` §4; run 90 turns + grading | 1.1 | — | Eric | Every turn file has a non-null cost and one SHA |
| ✗ | 3.2 | **W2-2:** report + 15-answer human review packet | 3.1 | LOW | Builder | Merged; pass rule evaluated |
| ✗ | 3.3 | **W2-3:** allow the harness in production for allowlisted accounts, and fix the rollout runbook. Only if GO and Decision 8 is yes. | 3.2 | **HIGH** | Builder → 2 reviewers + Eric | Merged; the production + allowlist test passes |
| ✗ | 3.4 | Internal 7-day rollout under `harness-rollout-check.sql` | 3.3 | — | Eric | No rollback trigger fires |

## Stage 4: persistence and the review screen (at Eric's pace, max 1 HIGH a week)

| ✓ | # | Step | Needs | Tier | Owner | Done when |
|---|---|---|---|---|---|---|
| ☑ | 4.1 | **W3-1:** one migration (3 tables) + quality-sample persistence + truncation flag + the 30-day purge nulls both note columns | — | **HIGH** | Builder → 2 reviewers + Eric | Merged **#3423 merged (migration NOT yet applied: step 4.2)** |
| ☐ | 4.2 | **Ops W3-2:** apply the migration with `--only <file>` | 4.1, 0.3 | — | Eric | 3 tables exist; 3 clean daily sample runs write rows; 0 emails |
| ☐ | 4.3 | Measure 7-day organic eligible volume and the truncation rate (Decisions 4 and 6 act on these) | 4.2 | — | Eric (read-only query) | Both numbers recorded in the plan PR |
| ☑ | 4.4 | **W4-1:** `/admin/ask-mindy-review` (session/2FA only, opaque reviewer handle, live eligibility re-check; no migration) | 4.2, 1.6 | **HIGH** | Builder → 2 reviewers + Eric | Merged; all 7 exclusion cases tested **#3435 merged (needs 4.2 migration to work)** |

## Stage 5: labels, cases and checks

| ✓ | # | Step | Needs | Tier | Owner | Done when |
|---|---|---|---|---|---|---|
| ☑ | 5.1 | **W7-1:** check registry + blind-split validator | 1.4 | MEDIUM | Builder | Merged; an uncalibrated judge check returns `pass: null` **#3422 merged; review fixes #3434 merged** |
| ☐ | 5.2 | **W4-2:** open-code the first 50 answers (~15–20 a week; the 3.2 packet no longer exists: seed from the release-gate eval's answers if its owner shares them, else from eligible production answers) | 4.4 | — | Eric (or a designated expert) | 50 labels stored |
| ☐ | 5.3 | **W4-3:** freeze Taxonomy v1.0 (library only, no admin diff) | 5.2 | MEDIUM | Builder + Eric | Merged; the review screen shows v1.0 |
| ☑ | 5.4 | **W5-2:** mine human-confirmed production fails → draft cases | 5.3 | MEDIUM | Builder | Merged **#3430 merged; review fixes #3434 merged** |
| ☐ | 5.5 | Promote the first 5+ production failures into golden cases (`--refreeze`) | 5.4 | MEDIUM | Builder + Eric | Merged; each is red on its recorded trace |
| ☐ | 5.6 | **W7A:** deterministic invariant checks, one PR each (1 confirmed fail is enough) | 5.1, 5.2 | MEDIUM | Builder | ≥2 active; <10% false positives on spot-check |
| ☑ | 5.7 | **W6-1:** two-judge calibration runner + `judge-trust.json` | 1.3, 5.3 | MEDIUM | Builder; Eric runs the paid calibration | Report on ≥50 labels; most classes honestly `uncalibrated` **#3429 merged (runs once Taxonomy v1.0 exists, 5.3)** |
| ☐ | 5.8 | **W9-1:** nightly suite A blockers, merged into the existing regression cron, budget-capped | 0.2, Decisions 1–2 | MEDIUM | Builder | 7 nightly runs within budget |
| ☐ | 5.9 | **Ops W9-2:** review the 11 suite B extraction gold drafts; freeze group B | — | — | Eric | Group B has reviewed cases |
| ☐ | 5.10 | **W9-3:** suite B GEPA light-mode pilot | 5.9 | MEDIUM | #3301/#3373 Loop 2 thread (Decision 7) | `KEEP` draft PR or a logged `DROP` |

## Stage 6: deferred (after GPT-4o and the review loop)

| ✓ | # | Step | Needs | Tier | Owner | Done when |
|---|---|---|---|---|---|---|
| ☐ | 6.1 | **W8-1:** Ask Mindy frozen replay (preview/local only) | 1.3 | **HIGH** | Builder → 2 reviewers + Eric | Two runs on one snapshot match exactly |
| ☐ | 6.2 | **W0-2b:** add the harness v2 files to `HARNESS_PATCH_PATHS` (when the improvement loop targets the harness) | — | **HIGH** | Builder → 2 reviewers + Eric | Merged |
| ☐ | 6.3 | **W7B:** judge-based checks, per class, once that class is `trusted` (≥30 labels, ≥10 fail, ≥10 pass) | 5.7 | MEDIUM | Builder | First check passes a 14-day shadow soak |
