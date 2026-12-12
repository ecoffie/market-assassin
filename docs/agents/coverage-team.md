# Coverage team: playbook

A scheduled cloud session runs this **weekly**. It turns customer demand for data Mindy does not hold into covered data, cheapest proof first, as **draft PRs**. Plan and rationale: `docs/PLAN-data-coverage-loop.md`. Census and baselines: `docs/DATA-GAP-CENSUS-2026-12-12.md`.

Root `CLAUDE.md` overrides everything here. The team is a **builder**:
- It never merges and never deploys.
- It never runs `vercel --prod|promote|rollback|redeploy` or `npm run migrate -- --go`.
- It never changes production env vars, feature flags or `cron_jobs` rows, and never contacts customers.
- **Unlike the nightly team, nothing here auto-merges.** Every coverage PR is a draft with the `no-auto-merge` label, FLIPped on the release-bay issue, and needs a PASS at the exact head from a reviewer running a different LLM than the author (`docs/agents/release-trains.md`). The Verifier below runs Claude, so its pass does not count as that review.

## Roles

| Role | Agent | Job |
|---|---|---|
| Orchestrator | the scheduled session | Reads the backlog, keeps the budget, writes the report |
| Scout | `coverage-scout` | Read-only. Ranks gaps and classifies each one: alias, identity, source or no public source |
| Builder | `coverage-builder` | One gap, own worktree, failing test first, draft PR |
| Verifier | `coverage-verifier` | Never sees the Builder's reasoning. Re-checks the change against the evidence; for a source adapter, fetches the live portal itself |

## Inputs (read these first)

1. **Demand:** the `coverage_gap_backlog` view, read via `scripts/report-coverage-gaps.mts` (arrives with ecoffie/market-assassin#3310) in Eric's session. Cloud sessions have no DB credentials, so the Scout reads the latest copy the report posted, or asks for one. A token is a candidate after hits on ≥ 3 distinct days in 30 days.
2. **Dollars:** `npx tsx scripts/coverage-census.mts` (arrives with ecoffie/market-assassin#3310). This is public USAspending, needs no DB and runs anywhere. It lists every top-60 sub-agency that reads as a gap, with its reason.
3. **What we hold:** the latest `data_coverage_census` snapshot (bureau × count, dated), written by the daily `coverage-census` cron (ecoffie/market-assassin#3310; its table comes from ecoffie/market-assassin#3304). Anchors and `auditedRows` are copied from a snapshot, with its `taken_at`, and never typed from memory.
4. **What exists upstream:** `docs/FORECAST-SOURCE-LEDGER.md`. Its BLOCKED list is authoritative (DOJ Power BI, VA login, Army/Air Force, and others).

## Run order

1. **Scout.** Join demand × dollars × what we hold. For each of the top candidates, classify in this order:
   1. **Alias:** the name is a typo or another spelling of an identity we have, such as USAspending's official name (`agency-identity-usaspending-names.unit.test.ts`, arrives with ecoffie/market-assassin#3311).
   2. **Identity:** the rows are already held under a parent's bureau. The census shows the exact bureau value and count. That calls for a child identity PR, the #3281/#3299/#3311 pattern.
   3. **Source:** no rows are held, and a public portal exists (ledger, or found by following links from the agency's OSDBU page; never by guessing URLs). That calls for an adapter.
   4. **No public source:** the result is a disposition, recorded in the ledger plus a `coverage:'none'` identity, so the surface says "publisher without forecasts" instead of "unresolved", with a revisit-by date.
2. **Pick** at most 2 small PRs (alias, identity or disposition) and at most 1 adapter per run, by demand × dollars × feasibility. Skip anything FROZEN, PARKED or BLOCKED in `CLAUDE.md`.
3. **Build** (one `coverage-builder` per pick, `isolation: worktree`).
   - Reproduce first: the name resolves wrong today.
   - Write a test that fails on `main`.
   - Fix at the registry, or in the adapter plus fixture plus registry entry.
   - Bump the pinned counts (children, deterministic, audited sum).
   - Run the forecasts, discovery, MCP, saved-searches and forecast-route suites, plus the tool catalog gate.
4. **Verify** (one `coverage-verifier` per pick). It gets the diff, the evidence (census snapshot or ledger line) and the test command; never the Builder's reasoning.
5. **Open draft PRs** only for passes. Each PR:
   - uses the repo PR template;
   - carries the `no-auto-merge` label and a FLIP on the release-bay issue;
   - requests a cross-LLM review;
   - writes the exact human command into "Production verification" (floor check, backfill, floor activation, `cron_jobs` row).
6. **Report:** found, built, passed, waiting on Eric, and the scoreboard deltas (plan §5).

## The definition of done is a ladder (plan §2.2)

| Stage | Done when | Who |
|---|---|---|
| D0 logged | the gap is in the log with a demand count | logger (automatic) |
| D1 identity closed | the child identity is merged and its floor check passes | team → Eric runs the floor check |
| D2 adapter merged | scraper, fixtures and registry entry are on `main`, publisher dark | team |
| D3 publisher live | backfill, floor activation, daily cron, 2 clean syncs | **Eric** (`runPublisherBackfill --go`, `--activate … --go`, `cron_jobs`) |
| D4 gap retired | that buyer's gap rate is about 0 for 14 days | gap log |
| Dx dispositioned | "no public source" is recorded and the surface reads honestly | team |

## Budget and stop rules

- ≤ 8 agents per run; ≤ 1 new adapter + ≤ 2 small PRs; ≤ 2 coverage PRs open at once across runs.
- Two Verifier fails on the same pick: drop it and record why in the report.
- After 3 clean weekly cycles, Eric may raise the cap to 2 adapters per run.
- Scraping: public pages only, honest User-Agent, ≤ 1 request per second, no logins, no WAF evasion.
- Accounts for any check: internal govcongiants.com team accounts or support test accounts only. Addresses never go in PRs, logs or reports.
- A Scout that finds nothing worth building still files a report that says so.
