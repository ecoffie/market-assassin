# Data coverage loop — the executable plan (forecast first)

*Plan by Fable, 2026-12-12. Companion to `docs/BRIEF-forecast-coverage-loop.md` (the goal) and `docs/DATA-GAP-CENSUS-2026-12-12.md` (the measurements). Every number here is dated; nothing is a guess. New files are marked (planned).*

**Status (2026-12-12, end of day):** Phases 0–2 are built and Phase 3's playbook is merged. The loop is not yet running unattended: it waits on Eric's steps in §7. Revised the same day from a cross-model review (§5b); the body below already reflects it.

**One line:** customers' questions tell us where data is missing → that demand is logged → a weekly agent loop turns the top of the backlog into verified coverage or an honest, recorded "no source exists" → a scoreboard says whether the gap is actually shrinking.

---

## 1. Data core review — where Mindy's data stands (2026-12-12)

| Domain | State | The gap, measured | Evidence |
|---|---|---|---|
| **Forecasts** | 21 publisher codes, 20 child identities, ~37K rows | **Dept-level: 98% of FY25 contract $ covered ($766.6B of $780.1B). Sub-agency top-60: 65% ($501.0B of $766.7B) — a $265.7B gap, ~$253B after #3281.** HHS source 70 days stale, Treasury 132 days stale. | census; `src/lib/forecasts/agency-identity.ts` |
| **Open (SAM)** | Healthy, canonical Discovery | `notice_type_code` NULL fleet-wide (stage is derived); ~477 rows permanently location-less (structural, honest) | CLAUDE.md Workstream C; map-truth contract |
| **Recompetes** | Live, trigram-indexed, canonical | `naics_description` **0% filled**; follow-on outcome (kept/lost) dark: verified sources = 0 | `src/lib/recompete/unverified-follow-on.ts` |
| **Awards warehouse** | 65M transactions, weekly ingest + lookup rebuild + freshness alert | Transaction grain, not distinct awards (known, documented) | `docs/SEO-RECOVERY-2026-11.md` |
| **Contacts / decision makers** | 247K rows, scheduled sync, durable checkpoint | No person identity (~21K people behind 247K rows; 2,321 emails with conflicting names); vendor-POC provenance debt | `docs/runbooks/decision-makers-sam-contacts.md` |
| **DIBBS / Grants / SBIR / Research** | **Parked by decision** | SBIR: 1 of ~11 agencies; `nsf_sbir` has never written a row; `darpa_baa` quiet ~5 months (as of the park) | `docs/data-core-reliability-dibbs-grants-sbir.md` |
| **Semantic index** | Live | ~55K rows carry the empty-array sentinel (`embedding_source='none'`), not a vector | CLAUDE.md data-inventory section |
| **Demand signal** | Honest gaps shown since #3258/#3263/#3268 | **Nothing records them** — each gap a customer hits is shown once and lost | brief §"Why now" |

The pattern across every row: the *honesty* layer is done (unknown is never zero), the *collection* layer mostly exists, and what's missing is a **closed loop** from customer demand → prioritized fix → verified coverage.

## 2. Operating model — the loop itself

### 2.1 The pipeline for one gap (cheapest proof first)

```
gap logged → threshold met → Scout classifies:
  1. alias/typo?        → registry alias fix (LOW/MEDIUM PR)
  2. identity gap?      → check the bureau census (§2.3); rows held → child identity PR (the #3281 pattern)
  3. source gap?        → research public source → adapter + fixture tests + registry entry (draft PR)
  4. no public source?  → disposition recorded (ledger + a `coverage:'none'` identity so the surface
                          says "publisher without forecasts", not "unresolved") + revisit-by date
```
Order is mandatory: #3281 proved the identity check closes $12.3B for a ~30-line registry change, versus weeks of scraper work.

### 2.2 Definition of done — a ladder, not a word

| Stage | Means | Proven by |
|---|---|---|
| **D0 logged** | gap in the log with demand count | backlog view (planned) |
| **D1 identity closed** | child identity merged, name resolves | `npm run verify:forecast-agency` (Eric's session) |
| **D2 adapter merged** | scraper + fixtures + registry entry on `main`, publisher dark | CI + cross-LLM PASS |
| **D3 publisher live** | backfill run, floor activated, daily cron registered, 2 consecutive clean syncs | `runPublisherBackfill` → `scripts/forecast-publisher-floor.ts --activate … --go`; `cron_job_runs` |
| **D4 gap retired** | that buyer's gap-rate ~0 for 14 days **while it served requests** (silence is not retirement: a low-volume buyer can show 0 hits by chance) | gap log + its `request` counter |
| **Dx dispositioned** | "no public source" recorded, surface reads honestly | ledger + registry |

**Human steps stay human (Eric):** applying the migration (`--only`), `cron_jobs` rows, `runPublisherBackfill --go`, floor `--activate`, HIGH merges. The loop prepares everything up to the line and writes the exact command into the PR.

### 2.3 LLM-ops: kill the measurement relay

Today each measurement takes four hand-offs (agent → coordinator → Eric's local session → paste back). Twice in one afternoon. The fix, in order of appearance:

1. **Phase 2 — a daily bureau census, server-side.** A cron route (planned: `src/app/api/cron/sync-coverage-census/route.ts`) snapshots `source_agency × bureau × count` from `agency_forecasts` (one Supabase GROUP BY, no BigQuery) into a census table. Identity-gap anchors and `auditedRows` are then **copied from the latest snapshot with its timestamp** — no relay, provenance preserved. This covers ~all identity-gap measurements.
2. **What remains manual** (rare): truly ad-hoc queries. Protocol: the agent writes the exact read-only SQL into the issue/PR; Eric's local session runs it (`BEGIN TRANSACTION READ ONLY`); output is pasted as a comment. One command, auditable.
3. **Never:** DB credentials in cloud sessions; an RPC that accepts SQL text (standing rule); writes from the loop.

### 2.4 Where it runs, cadence, budget

- **A weekly "coverage team" scheduled session** (fresh session per fire), modeled on `docs/agents/nightly-team.md`: **Scout** (read-only: backlog + census + `docs/FORECAST-SOURCE-LEDGER.md`) → **Builder** (worktree, failing test first, draft PR) → **Verifier** (independent; re-runs the scraper live at the PR head, compares against fixtures and the portal; never sees the Builder's reasoning). Agent definitions (planned): `.claude/agents/coverage-scout.md`, `coverage-builder.md`, `coverage-verifier.md`; lane doc (planned): `docs/agents/coverage-team.md`.
- **Budget per run:** ≤ 8 agents, ≤ 1 new source adapter + ≤ 2 small PRs (identity/alias/disposition), ≤ 2 loop PRs open at once. Two Verifier fails = drop the target and record why. After 3 clean cycles, Eric may raise to 2 adapters/run.
- **Governance:** every loop PR is a **draft** with the `no-auto-merge` label, FLIPped on the release-bay issue, and needs a **cross-LLM PASS at the exact head** (author agents are Claude → Max/Grok or Reviewer B/Gemini), per Eric's 12-12 rule. Tiers per `src/lib/release/risk-tier.ts`; anything HIGH (migrations, cron allowlists like `DAILY_SYNC_WRITERS` in `src/lib/forecasts/writer.ts`) waits for Eric.
- **Scraping ethics:** public pages only, honest UA, ≤1 req/sec, ledger's BLOCKED list is authoritative (DOJ Power BI, VA login, Army/Air Force). Evals and prod checks that need accounts use internal govcongiants.com team accounts or support test accounts only, addresses never in PRs/logs (Eric, 12-12).

### 2.5 What counts as demand (noise control)

Logged as daily counters keyed (day, domain, kind, normalized-token, reason, surface) — **no user identity, ever**. A token becomes a backlog candidate when it has hits on **≥3 distinct days in 30 days**, or appears in the census top-60/top-40. Scout's alias check catches typos before any build. One-off junk never reaches a Builder.

## 3. Forecast execution plan

### Phase 0 — honesty + first identity wins ✅ (done 2026-12-12, evidence on the PRs)
#3258/#3263/#3268 (gaps honest on every surface, NOAA null verified in prod) · #3281 (ICE/USCIS/FDA/CDC/IRS = 1,946 rows, $12.3B, D1) · #3284 (CMS/NIH re-audit + growth-tolerant floor) · census + brief merged (#3274, update in #3287).

### Phase 1 — record demand (the log) — ✅ built 2026-12-12 · waiting on Eric's migration
- **Shipped:** #3304 (migration `supabase/migrations/20261213_data_coverage_gaps.sql` + logger `src/lib/coverage/log-gap.ts`) and #3306 (logging at MCP `get_agency_forecasts`, `/api/forecasts` first page, the Map's counted response, FIND Coming-soon first page). Map pans (`counts=0`) and `/api/forecasts/unplaced` are deliberately not logged (no double counts). Tokens screened for emails, phone numbers (any separator), long text.
- **In review (from the cross-model review):** #3338 — writes handed to `after()` so they survive the response; a per-request counter so gap-rate has a denominator; `withoutDemandLogging()` for evals; URL redaction; migration `20261214_data_coverage_gaps_v2.sql` (backlog excludes request rows, `coverage_gap_rate` view, 90-day purge).
- **Freshness (done):** Treasury was 133 days stale (loaded once by hand, never scheduled) — #3309 put it on the daily sync with a direct guest fetch (200 forecasts, merged). HHS was not stale (31 days, own cron).
- **Known limit:** eval turns sent through production routes with internal accounts still log; filtering needs caller identity at the auth boundary (follow-up).
- **Human:** Eric applies both migrations with `--only` (v1 then v2); confirms rows appear (read-only).
- **Exit:** 14 days of logging WITH the request counter = the gap-rate baseline.

### Phase 2 — measure without the relay — ✅ built 2026-12-12 · waiting on Eric's cron row
- **Shipped:** #3310 — `src/app/api/cron/coverage-census/route.ts` (daily bureau census; auth `hasValidCronSecret` only — `x-cron-dispatch` is caller-set and never trusted; all-or-nothing snapshot; keyset paging under PostgREST's 1,000-row cap; now also runs the 90-day purge, #3338), `src/lib/coverage/census-floor.ts` (the `verify:forecast-agency` verdicts from a stored census), `scripts/report-coverage-gaps.mts` and `scripts/coverage-census.mts` (USAspending dollar census, re-runnable by anyone).
- **Identity backlog worked (measured anchors only):** #3299 (15 children incl. FAA/FBI/DEA/ATF, which had wrongly read "none"), #3311 (USAspending-name aliases — BOP "Federal Prison System / Bureau of Prisons" $2.05B, ATF — plus FPI, OJP, Fiscal Service, FinCEN, TTB). Remaining candidates without a measured bureau value (HRSA, ARS, APHIS, USGS, …) wait for the census cron — no relay.
- **Human:** Eric adds the `coverage-census` `cron_jobs` row (exact SQL in #3310), after the v1 migration.
- **Exit:** identity measurements need zero hand-offs; the census floor report is green.

### Phase 3 — the loop runs — playbook merged · team NOT scheduled yet
- **Shipped:** #3312 — `docs/agents/coverage-team.md` + `.claude/agents/coverage-scout.md`, `.claude/agents/coverage-builder.md`, `.claude/agents/coverage-verifier.md`. Nothing auto-merges; the Verifier (Claude) is never the cross-LLM review.
- **Every cycle, in this order:** (0) **freshness of held publishers** — a stale publisher is the first pick; (1) alias; (2) identity (held rows, census-measured); (3) source adapter; (4) **access** — a source exists but refuses scripts (login/WAF): disposition naming the human-download path; (5) no public source: disposition. Dispositions are honest but never counted as coverage (§5).
- **Cycles run by hand so far:** #3311 (aliases + 5 children), #3317 (Air Force $98.4B, US Mint, HHS ASPR → no public forecast).
- **DoD probe (2026-12-12) replaced the old "first adapter" guess.** Commerce, Education and the GSA Acquisition Gateway turned out to block scripts (login / WAF), and USAID's functions moved to State. Found instead:
  - **DHA ($18.4B, 0 held):** public one-page PDF on dha.mil → dark adapter #3333 (26 rows, live PASS). **This is the first D2→D3 candidate.**
  - **MDA ($9.5B), DISA ($7.2B), USTRANSCOM ($4.9B), DTRA ($1.1B), DCSA ($1.0B):** no public machine-readable forecast → dispositions #3339 (DTRA and DCSA: human download possible; USTRANSCOM: forecast posted as a SAM.gov notice — a lead).
- **Scheduling rule:** Eric schedules the weekly session only after DHA reaches D3 (backfill + floor activation) — one adapter proven end-to-end first.
- **Exit:** DHA at D3, its gap-rate visibly drops (D4 with served requests), and two clean weekly cycles.

### Phase 4 — generalize (design now, build after forecast proves)
Wire `check-data-freshness` findings into the same log (freshness lane, nearly free); then the next domains below. The log schema already carries `domain` and `gap_kind`, so lanes plug in without redesign.

## 4. After forecast — ranked next areas

| # | Area | Why next | First step | Measure |
|---|---|---|---|---|
| 1 | **Freshness lane** (now step 0 of every cycle) | Treasury proved it: a held source can die silently | log `check-data-freshness` findings into `data_coverage_gaps` | stale-source count, time-to-green |
| 1b | **Access gaps** | Commerce, Education, GSA Gateway, DTRA, DCSA exist but refuse scripts | a monthly human-download batch for Eric (one list, exact files) | $ behind access gaps |
| 2 | **Recompete field gaps** | `naics_description` 0% filled starves Coming-back recall; bounded backfill from the NAICS table | design note + backfill script (dry-run first) | % filled; Coming-back recall delta on the replay oracle |
| 3 | **Recompete follow-on truth** | kept/lost is built but dark; one decision unblocks it | Eric verifies `usaspending_followon_v2` (open since this morning) | % recompetes with outcome |
| 4 | **Decision-maker identity** | ~21K people behind 247K rows; runbook already defines the pass | person-identity pass per `docs/runbooks/decision-makers-sam-contacts.md` | distinct persons; conflicting-email count → 0 |
| 5 | **Semantic index holes** | ~55K unembedded rows undercut search | measure which corpora; batch embed | sentinel-row count → 0 |
| 6 | **SBIR / Research** | Parked — **product decision needed before any build**; until then the log just records demand | demand report to Eric after 30 days of logging | demand hits/week |

## 5. The scoreboard (what we measure against)

Review ritual: the weekly loop run posts this table's deltas; census re-runs quarterly via the census script. Baselines dated 2026-12-12.

| Metric | Baseline (12-12) | Target | Measured by |
|---|---|---|---|
| **Forecast gap-rate** (gap hits ÷ forecast requests served, per surface) | unknown — baseline = first 14 days of the log **with its denominator** | −50% within 60 days of baseline, counting **unresolved** gaps only | gap log + `request` counter |
| **Sub-agency contract-$ — COVERED** (fresh rows held, top-60) | 65% → 70% (12-12, after #3281/#3299) | ≥75% in Q1 | `scripts/coverage-census.mts` |
| **Sub-agency contract-$ — DISPOSITIONED** (no public source, honest `coverage:'none'`) | reported separately, never added to COVERED | tracked, no target (a disposition is honest, not coverage) | census classification |
| **Sub-agency contract-$ — UNRESOLVED** | 22 depts + ~40 subs | **0** by end of Cycle 2 | census classification |
| **Demand on dispositioned buyers** (hits with reason `publisher_without_forecasts`) | n/a | tracked — shows what customers want that no public source offers (e.g. Air Force) | gap log |
| **Publisher freshness** (every held publisher) | Treasury 133d → fixed by #3309; HHS 31d | all < 8 days; a stale publisher is **priority 0** in every cycle | `check-data-freshness` + MCP `sources[].age_days` |
| **Identity backlog latency** (D0→D1/Dx for top-5 demanded) | n/a | ≤30 days | backlog view |
| **New live publishers (D3)** | 0 this quarter | ≥2 in 8 weeks (DHA #3333 is the first candidate) | `verify:forecast-agency` + `cron_job_runs` |
| **Measurement relays per identity gap** | ~4 hand-offs | 0 (census cron) | Phase 2 exit |
| **Guardrails** | — | 0 floor-guard violations, 0 alert floods, 0 unreviewed prod writes, reverts within release rules | floor guard logs; release ledger |

## 5b. Revision 2026-12-12 (cross-model review, folded in)

An outside review (different model family) checked this plan against the code. What changed and why:

- **Scoreboard cannot be gamed by dispositions.** Covered, dispositioned and unresolved are three separate numbers; only covered counts toward coverage targets, and the gap-rate target counts unresolved gaps only. Disposition hits stay logged under `publisher_without_forecasts`, so demand for sources that do not exist stays visible.
- **Gap-rate needs a denominator.** The logger also counts forecast requests served (`gap_kind = 'request'`), so gap-rate and D4 are real from day one, and D4 requires served requests, not silence.
- **Logging must survive the response.** Fire-and-forget promises can be cut off when a serverless function returns; the logger hands its write to Next's `after()` inside a request scope.
- **Only interactive demand counts.** Eval suites, replay fixtures and tool fan-out (market report / capability match calling the forecasts tool) are tagged non-interactive and excluded from the backlog.
- **Freshness is priority 0.** 15 of 17 earlier scrapers rotted (`docs/FORECAST-SOURCE-LEDGER.md`); Treasury sat 133 days stale. Every cycle checks held publishers' freshness BEFORE alias / identity / new sources. A dying $30B feed outranks a new $2.5B one.
- **Access is a gap class.** The DoD probe and the civilian scout found sources that exist but refuse scripts (GSA Gateway login, Commerce/Education/DTRA/DCSA WAF). These are dispositions with a named human-download path, not "no source".
- **Token privacy:** URL-shaped tokens are redacted too, and gap rows are purged after 90 days.
- **Tiering:** `src/lib/forecasts/writer.ts` (`DAILY_SYNC_WRITERS`) and `docs/agents/coverage-team.md` become HIGH in `src/lib/release/risk-tier.ts` rather than relying on reviewer escalation.
- **Weekly team stays unscheduled** until one manual cycle and one adapter (DHA, #3333) reach D3; then Eric schedules it.

## 6. Risks & kill switches

- **Logger risk:** fail-soft; the write is handed to `after()` so it survives the response; the table's absence is the off switch; worst case is a console.warn, never a broken response.
- **Prompt injection:** fetched portal pages, PDFs and spreadsheets are data, never instructions — agents extract fields and report instruction-like text.
- **Metric gaming:** dispositions are reported separately and never counted as coverage.
- **Census cron:** fail-closed, previous snapshot kept; disable = Eric toggles the `cron_jobs` row.
- **Scraper fragility:** fixtures pin parsing; `data_source_instances` + `check-data-freshness` catch silent death; floor guard caps bad loads at 500 rows.
- **Count drift:** audited counts are floors (#3284), with a loud RE-AUDIT flag on >50% growth.
- **Loop runaway:** budget caps (§2.4); two Verifier fails drops a target; the weekly schedule itself is Eric's to pause.

## 7. Eric's steps (batched — everything else the loop does on its own)

In order. Each has the exact command in its PR.
1. **Apply migrations** `20261213_data_coverage_gaps.sql` then `20261214_data_coverage_gaps_v2.sql` (after #3338 merges), each with `npm run migrate -- --go --only <file>`.
2. **Add the census cron row** (SQL in #3310).
3. **Onboard DHA** after #3333 merges: `scripts/backfill-dha-forecast.mts` dry run → `--go` → `scripts/forecast-publisher-floor.ts --activate DHA … --go`.
4. **Schedule the weekly coverage team** — only after DHA reaches D3.
5. **Verify `usaspending_followon_v2`** (unblocks recompete outcomes).
6. **Later:** SBIR/Research product decision once 30 days of demand data exist; a monthly human-download batch for access-gap sources if worth it.
