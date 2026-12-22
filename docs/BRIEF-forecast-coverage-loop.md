# Data coverage loop: what we are trying to accomplish (forecast first)

*Brief for planning. Facts checked against `origin/main` on 2026-12-12; no design here on purpose.*

## The goal

When a customer asks Mindy about a buyer Mindy holds no procurement forecasts for, Mindy is honest today: it shows a "coverage gap", not zero. That honesty is the floor, not the goal. **We want every gap a customer hits to be recorded as demand, and we want a harness, meaning a loop with LLM ops, that turns the most-requested gaps into real forecast coverage over time.** Each gap should be closed with a verified source adapter that passes the normal review and release process, not by a human remembering to look.

In one line: **customer demand finds the gap → the system closes it → the customer's next question gets a real answer.**

**Scope: all data gaps, with forecast first.** The loop is for every kind of data gap Mindy has, not only forecasts. A gap is any time Mindy has to say "I can't establish this":
- a horizon or source it doesn't hold (source gap)
- a name it can't resolve (identity gap)
- a field that's empty (field gap)
- a feed that has gone quiet (freshness gap)
- data that can never be placed (structural gap)

`docs/DATA-GAP-CENSUS-2026-12-12.md` has a first census of these. **Forecast publishers are the first lane** because the signal is already structured (`coverage_gaps`), the fix is well defined (an adapter plus a registry entry), and the gap is large: 35% of FY2025 contract dollars at sub-agency level. The plan should build the demand log, the backlog and the loop so that other gap types plug in later, without building those lanes now.

## Why now

- The #1673 work (merged today: #3258, #3267, #3268) made gaps visible and honest on every surface: the forecasts page, the `/api/forecasts` list, MCP `get_agency_forecasts`, `find_opportunities` Coming soon, and Maps Forecast. The production check passed. NOAA shows the coverage gap with total `null`, and the DHS control shows 2,028.
- The gap is now a clean, structured signal (`coverage_gaps` with `requested`, `label`, `reason`), but **nothing keeps it.** Each gap is shown once and lost.
- Coverage is about 21 publisher codes, not government-wide. Customers ask about buyers outside that set every day.

## What exists today (facts the plan should build on)

**How coverage is decided: one registry.**
- File: `src/lib/forecasts/agency-identity.ts`.
- It holds `FORECAST_SOURCE_AGENCY_CODES`, `FORECAST_AGENCY_IDENTITIES` and the child identities.
- A buyer is covered when it resolves to a publisher code that has rows.
- Gap reasons:
  - `unresolved_publisher`: no identity at all. NOAA, HUD, SBA and Commerce are in this group.
  - `publisher_without_forecasts`: the identity is known but has no source. FAA, FBI, DEA, ATF, DLA, SOCOM and SEC are in this group.

**Sources.**
- Scraper contract: `scrapeX(): Promise<ScraperResult>`, defined in `src/lib/forecasts/types.ts`. Scrapers are registered in `src/lib/forecasts/scrapers/index.ts`.
- Production syncs are per-publisher cron routes that use `forecastWriterClient('daily_sync')`.
- Documentation of sources:
  - `docs/FORECAST-SOURCE-LEDGER.md`: one row per source, including blocked ones such as DOJ Power BI and the VA login.
  - `docs/phase-ii-forecast-source-disposition.md`.
- **No doc lists the uncovered buyers.**

**Loading a new publisher is guarded on purpose.**
- A DB floor trigger (`agency_forecasts_floor_guard`) stops new rows for a publisher with an active floor.
- `runPublisherBackfill`: suspend → verify → load → reconcile.
- Activation is a separate human step: `scripts/forecast-publisher-floor.ts --activate … --go`.
- These guards exist so that a bad bulk load can't flood saved-search alerts.

**Demand logging: there is none for this.**
- `mcp_call_log.args_redacted` records arguments only for Ask Mindy calls, never for Claude/hosted MCP calls, and only keeps agencies with a known alias.
- The `/api/forecasts` page is not logged.
- `forecast_search_analytics` is keyed by NAICS and nothing writes to it.

**Agent harness: there is a pattern to reuse.**
- `docs/agents/nightly-team.md`: Scout → Fixer → Verifier, with draft PRs, auto-merge rules, a kill switch, and run memory.
- `docs/agents/research-team.md`: parallel analysts → an editor who fact-checks.
- `docs/agents/evals-first.md`.

## Outcomes we want

1. **Demand is recorded.** Every gap hit on every surface (app, page, MCP, Ask Mindy, Maps) is recorded with:
   - which buyer was asked for
   - why it's a gap
   - which surface it came from
   - when

   It never records who asked. It never slows or breaks the customer's request.
2. **A ranked backlog.** We can see which uncovered buyers customers want most, and how that changes over time. This backlog is what the loop works from.
3. **A loop that closes gaps.** For the top of the backlog, agents:
   - find the buyer's public forecast source, or prove there isn't one
   - build and test an adapter against the real source
   - open a reviewable PR that registers the publisher

   Buyers with no public source get a recorded disposition, such as blocked, login-only or not published, so the loop doesn't retry them forever.
4. **Measured closure.** For each gap, we can show four moments: when it was first requested, when its PR merged, when the publisher was activated, and when its gap rate dropped to zero.
5. **The same rule everywhere.** A newly covered buyer flips from "coverage gap" to real counts on every surface at once (rule 9), because they all read the one registry.

## Constraints the plan must respect

**Release control (CLAUDE.md).**
- Agents open draft PRs only, and an agent never merges its own work.
- No `vercel --prod`, promote, rollback or redeploy.
- No production env or flag changes by agents.

**Migrations.**
- Any new table (for example a gap log) is a migration, so the PR is HIGH: it needs a second reviewer and Eric's OK.
- Applying it is a separate step, `npm run migrate -- --go --only <file>`, with Eric's approval.

**Data loading.**
- New publisher rows go through `runPublisherBackfill`, and activation is a human step.
- Never bypass the floor guard.
- The loop must not do bulk production writes by itself.

**Truthfulness.**
- Unknown is never zero.
- A scraper that finds nothing is a failure, not "0 forecasts".
- Every number shown needs provenance (`docs/agents/data-integrity.md`).

**Privacy and quota.**
- The gap log stores only what was asked for, never who asked.
- The repo is public, so no secrets or customer data go into it.
- Cache-first on SAM.gov; the loop must not burn the shared SAM key.

**Respect sources.**
- Use public pages only, with polite rates, and no login walls.
- `FORECAST-SOURCE-LEDGER.md`'s BLOCKED list is authoritative.

**Process constraints learned on 2026-12-12:**
- **Cross-LLM review.** Eric's rule: no PR merges, on any tier and by any route (the release train included), without a PASS at the exact head from a reviewer running a **different LLM** from the one that wrote it. Max runs on Grok and Reviewer B on Gemini. A loop whose agents are Claude needs one of them on every PR it opens.
- **Measurements need a DB session.** Cloud agent sessions have no database credentials. Anchors and counts must come from a read-only query (`BEGIN TRANSACTION READ ONLY`) run where `.env.local` lives (Eric's local session), and must be copied, never reconstructed. The plan should say who runs these and how results reach the loop.
- **Today the measurement step is a manual relay, and it's the bottleneck** (observed 2026-12-12). Each gap needed four hand-offs: a cloud agent wrote the SQL, a coordinating session forwarded it, Eric's local session ran it, and the output was pasted back. This happened twice in one afternoon, once for ICE/IRS/FDA/CDC and once for the 15 remaining candidates. **This is the core LLM-ops requirement.** The loop needs a safe, auditable way to run *read-only* measurements and get exact results back without a human relaying them. It must stay read-only, scoped to the tables the loop needs, logged, and free of customer data. How to do that is for the plan.
- **Audited counts drift.** The corpus grows daily, so any audited count the loop records is a **floor**, not an exact value (#3284). A check that is always red stops being read.

## Out of scope for this effort

- Changing how gaps are shown to customers (done in #1673).
- *Building* lanes for non-forecast gaps now. Designing so they can plug in later is in scope.
- The parked specialty feeds (DIBBS, Grants, SBIR); see `CLAUDE.md`.
- Paid data sources.

## Open questions for the plan

1. **Gap log.** Should it be a new table (HIGH, a migration) or something built on an existing store, and how long should rows be kept?
2. **Where the loop runs.** Options: a new lane in the nightly team, its own scheduled session, or a workflow.
3. **Cadence and budget.** How many gaps per night or week, and how much model and agent spend per gap?
4. **What "done" means for one gap:** PR merged, backfill run, or publisher activated? And who owns the human steps (backfill and `--activate`)?
5. **How the loop proves an adapter is right** before review: fixture tests, a live re-scrape by an independent verifier, or a row-count check against the portal.
6. **What counts as a real gap versus noise:** typos, unknown names, and one-off requests.
7. **The general gap model.** How should gaps of every kind (source, identity, field, freshness, structural) share one log, backlog and loop, so that the next lanes after forecast plug in without a redesign? The census suggests the next candidates are recompete fields, SBIR coverage and the research sources.
8. **Identity gaps versus source gaps.** The first five were confirmed as identity gaps: ICE, USCIS, FDA, CDC and IRS, with 1,946 rows already held and $12.3B of FY25 contract dollars. They are fixed by #3281 without any new source. So the cheap check works. Should the loop always measure the parent's `bureau` values first, before looking for a new source? Which of the remaining "identity gap?" rows in the census need the same treatment?

## How we'll know it works

- Gap hits per week, by buyer, are visible and trustworthy.
- The top-N requested buyers each have either a live publisher or a recorded "no public source" disposition within an agreed time.
- The share of forecast requests that hit a gap goes down month over month.
- No regressions: no alert floods, no fabricated counts, and no unreviewed production writes.
