# gpt-4o / gpt-4o-mini retirement: slot inventory (2026-12-12)

Assignment (coordinating session, Eric approved in chat 2026-12-11: "yes send it to the Ask Mindy lane"): move every
gpt-4o and gpt-4o-mini use off those models before they shut down on **2027-01-14**. Target: every replacement merged
and production-checked by **2027-01-07**.

Status: **inventory, with the production read (2026-12-12) folded in.** Base: `main` at `90fb9294`. Earlier record:
`tasks/gpt-4o-retirement-dependencies-2026-11-15.md` (rows A1–A7, B1–B8).

## Where the uses are (code)

Since #3218, #3234 and #3237, every code default sits in one model table (`src/lib/llm/model-table.ts`).
`retiringModelReport()` lists **11 slots** on a retiring model. A grep of `src` finds no other gpt-4o call: the rest
are comments, the planner allow-list (`TOOL_COMPATIBLE_PLANNERS`, data), the price table (keep it, so straggler calls are
priced, not $0), the context-window regex, and the preview-only staging config `fallback-mini`. Embeddings
(`text-embedding-3-*`) and Whisper are not retiring.

## What production runs (read 2026-12-12 by Eric's local session; outputs on #3273)

A code default runs only when its env var is unset in Production. The 2026-11-15 record says `LLM_OPENAI_MODEL`,
`CHAT_OPENAI_MODEL` and the `BRIEFING_*` model variables were unset then; that has to be re-read, not assumed.

**For Eric's local session (read-only, two steps):**

1. Volume per slot over the last 30 days, from `llm_usage_log` (runs in a `READ ONLY` transaction; prints no emails):

   ```
   npx tsx scripts/report-retiring-model-usage.mts
   npx tsx scripts/report-retiring-model-usage.mts --all
   ```

   The first command covers the retiring models only; the second covers every model, to show what each job runs on now.

2. The production values of the model env vars that override these slots (they are model names, not secrets).
   Pull, print only these keys, then delete the file:

   ```
   vercel env pull .env.prod.check --environment=production
   ```
   ```
   grep -E '^(LLM_OPENAI_MODEL|CHAT_OPENAI_MODEL|CHAT_ANSWER_FALLBACKS|CHAT_PLANNER_FALLBACKS|CHAT_BUDGET_DOWNGRADE|CHAT_ANSWER_REASONING_EFFORT|PROPOSAL_CHAT_OPENAI_MODEL|BRIEFING_[A-Z_]*MODEL|LLM_CLAUDE_MODEL|ASK_MINDY_RESEARCH_[A-Z_]*)=' .env.prod.check
   ```
   ```
   rm .env.prod.check
   ```

### Production read, 2026-12-12

**Env** (Vercel dashboard, read-only):
- **Unset, so the code defaults below run:** `LLM_OPENAI_MODEL`, `PROPOSAL_CHAT_OPENAI_MODEL`, `BRIEFING_WEEKLY_PRIMARY_MODEL`, `BRIEFING_PURSUIT_FALLBACK_MODEL`.
- **Set, but stored as the Secret type, so their values can't be read:** `CHAT_OPENAI_MODEL`, `LLM_CLAUDE_MODEL`, `BRIEFING_DAILY_PRIMARY_MODEL`. Slots behind them wait for Eric. Logs show the daily briefing answered by `claude-haiku-5-5` from 2026-12-12.

**30-day volume on gpt-4o / gpt-4o-mini:** 10,908 calls, $33.91. Across all models: 24,210 calls, $709.34, of which $661.71 is Opus research mode.

**What the "untagged" rows were** (tagged in #3275 / #3276):
- `untagged` / extraction (7,451) = the SEO enrichment cron (`seo_enrich`).
- `untagged` / reasoning on gpt-4o (93) = most likely `scripts/eval-cap-parse.ts` runs, which happen in predeploy (`eval_cap_parse`). This is inferred: no product caller sends untagged reasoning on gpt-4o.
- `untagged` / reasoning on gpt-4o-mini (35) = the Vault team resume parse (`vault_team_resume`).

| # | Slot | 30-day calls on the retiring model | Env | PR |
|---|---|---|---|---|
| 1 | Ask Mindy chat | 698 (`chat` 345 + `chat_tool_round` 353), none since 2026-12-04 | `CHAT_OPENAI_MODEL` set (Secret) | skipped: not running (research mode serves chat) |
| 2–3 | Ask Mindy downgrade / answer fallback | 734 on gpt-4o-mini (`chat` 371 + `chat_tool_round` 363), none since 2026-11-25 | — | skipped: not running |
| 4 | callLLM openai | about 9,000 (SEO 7,451, follow-ups 601, evidence match 497, proposal_v2 163, compliance 135, profile 58, referee 36, resume 35, draft 34, others) | unset | #3275 → gpt-6-luna, eval PASS |
| 5 | Vault parse | 51 | none | #3276 → gpt-6.1-terra |
| 6 | Bid gates | 6 | none | #3276 |
| 7 | Bid/no-bid | 203 | none | #3276 |
| 8 | Proposal chat | 36 | unset | #3277 → gpt-6.1-terra (stacked on #3276) |
| 9 | Daily briefing | 62 on `gpt-4o-mini-2024-07-18` (through 2026-12-11) | set (Secret); now answering on Haiku 5.5 | waits on Eric |
| 10–11 | Weekly / pursuit briefing | included in row 9's count | unset | #3278 → gpt-6-luna |

## Slot table

The original plan table follows. Volumes and PRs are in the production-read table above. In `llm_usage_log`, each slot shows up as these (tool, job, model) rows:

| # | Slot (model-table key) | Code default | Env override | What it serves | Logged as (tool / job) | Volume (30d) | Candidate replacement | How it is tested |
|---|---|---|---|---|---|---|---|---|
| 1 | `ASK_MINDY_SLOTS.chat` (A1) | gpt-4o | `CHAT_OPENAI_MODEL` | Ask Mindy standard chat, planner + answer: card chats, research-mode over-cap turns, anyone research mode skips | `chat_tool_round` (planner), `chat` / no job (answer) | _pending_ | gpt-6.1-terra; answer at low effort (`CHAT_ANSWER_REASONING_EFFORT`, #3220) | Ask Mindy regression set on a preview, `terra-low` vs `current` staging configs (verify-ask-mindy); in-app benchmark arms (#3222) |
| 2 | `ASK_MINDY_SLOTS.downgrade` (A2) | gpt-4o-mini | `LLM_OPENAI_MODEL` | Over-budget users, only when `CHAT_BUDGET_DOWNGRADE=true` | `chat_tool_round`, `chat` | _pending_ (likely 0) | gpt-6-luna (already in `TOOL_COMPATIBLE_PLANNERS`, planner tool-round test 24/24 on 2026-11-15) | `over-budget-terra` staging config on a preview, plus route tests |
| 3 | `ASK_MINDY_SLOTS.answerFallback` (A3) | gpt-4o-mini | (`CHAT_ANSWER_FALLBACKS` replaces it) | Answer fallback when the primary fails | `chat` (fallback turns) | _pending_ | gpt-6-luna | `fallback-luna` staging config (forced primary failure) on a preview |
| 4 | `CALL_LLM_SLOTS.openai` (B2) | gpt-4o-mini | `LLM_OPENAI_MODEL` | callLLM: leads `extraction` and `reasoning`, fallback for `drafting` and `referee`; about 23 call sites (follow-ups, market profile, SOW card facts, proposal pieces, ...) | many tools / job `extraction`, `reasoning`, `drafting`, `referee` | _pending_ | **Claude Haiku 5.5** (cheap-job default) or gpt-6-luna (same provider, same price class). #3231 handles the reasoning-family request shape. | Per job: `eval:evidence-match`, plus a before/after on a fixed sample of each high-volume tool's real inputs on a preview |
| 5 | `CALL_SITE_SLOTS.vaultDocParse` (B5) | gpt-4o | none | Vault capability-statement parse (sensitive data) | `vault_doc_parse` / `reasoning` | _pending_ | gpt-6.1-terra; also measure Haiku 5.5 / Sonnet 5.5 | `eval:cap-parse` (completeness, value roundtrip, no fabrication), before vs after |
| 6 | `CALL_SITE_SLOTS.proposalBidGates` (B4) | gpt-4o | none | Proposal bid gates | `proposal_bid_gates` / `reasoning` | _pending_ | gpt-6.1-terra; also measure Haiku 5.5 | The proposal test's 12 notices (plan doc), before vs after |
| 7 | `CALL_SITE_SLOTS.bidNoBid` (B3) | gpt-4o | none | Analyst bid/no-bid | `bid_no_bid` / `reasoning` | _pending_ | gpt-6.1-terra; also measure Haiku 5.5 | Same 12 notices, before vs after |
| 8 | `CALL_SITE_SLOTS.proposalChat` (B1) | gpt-4o | `PROPOSAL_CHAT_OPENAI_MODEL` | Proposal chat primary | `proposal_chat` | _pending_ | gpt-6.1-terra (#3214 sends the GPT-6 shape) | Before/after on a fixed set of proposal-chat prompts on a preview |
| 9 | `briefing.daily:openai` (B6) | gpt-4o-mini | `BRIEFING_DAILY_PRIMARY_MODEL` | Daily briefing (high volume, ~230 templates/day) | `briefing_generate` | _pending_ | **Claude Haiku 5.5** (plan doc's first candidate) or gpt-6-luna | No briefing gold set exists (plan doc). Build a small one: N real briefing inputs, graded for invented facts, before vs after |
| 10 | `briefing.weekly:openai` (B7) | gpt-4o-mini | `BRIEFING_WEEKLY_PRIMARY_MODEL` | Weekly briefing | `briefing_generate` | _pending_ | as 9 | as 9 |
| 11 | `briefing.pursuit:openai` (B8) | gpt-4o-mini | `BRIEFING_PURSUIT_FALLBACK_MODEL` | Pursuit brief (currently disabled) | `briefing_generate` | _pending_ (expected 0) | as 9 | Unit tests only while disabled |

Prices (per 1M tokens in/out, from `src/lib/llm/usage-cost.ts`): gpt-4o 2.50/10.00, gpt-4o-mini 0.15/0.60,
gpt-6.1-terra 1.00/5.00, gpt-6-luna 0.10/0.50, claude-haiku-5-5 0.10/0.50 (0.50/2.50 past 100K prompt tokens),
claude-sonnet-5-5 2.00/10.00. Every candidate passes the allowed-makers guard (#3251).

## Not in this table

- **The research-mode model (Opus 5.5).** Out of scope; it waits on the prompt-method benchmark.
- `TOOL_COMPATIBLE_PLANNERS` entries for gpt-4o / gpt-4o-mini: removed once nothing routes to them.
- Staging config `fallback-mini`: preview only; repointed with slot 3.
- The price-table rows: kept, so straggler or historical calls are priced, not $0.
- `scripts/` uses (`extract-podcast-metadata.js`, `eval-cap-parse.ts`, `redact-kb-names.ts`,
  `spike-chat-v2-toolcall.mjs`, `proposal-finetune/submit-finetune.mjs`): not production paths. Listed for a cleanup PR.

## Proposed order (one PR per slot or small group)

1. **Slots 2 + 3** (luna, already planner-tested; low risk; fallback paths).
2. **Slots 9–11** (briefings, high volume, batch), after a small briefing gold set.
3. **Slot 4** (callLLM openai; widest blast radius), job by job behind its eval.
4. **Slots 5–7** (opt-up reasoning calls), behind cap-parse and the 12-notice proposal test.
5. **Slot 8** (proposal chat).
6. **Slot 1** (Ask Mindy standard chat), after the in-app benchmark result.

Each PR changes only the model-table code default, never a production env var. If production sets an override for a
slot (step 2 above), the code change does not move it, and that slot needs Eric's env change instead; the table will
say which.
