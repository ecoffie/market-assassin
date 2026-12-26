# Verification recipes

> Moved verbatim from the root `CLAUDE.md` on 2026-11-17 (instruction cleanup). Nothing was removed; wording changed only where marked **[Release control 2026-11-17]**. Root `CLAUDE.md` rule 15 overrides anything here.

## Verification Recipes — how to PROVE each surface works (rule #2)

The concrete "it works" evidence, centralized so skills/agents stop re-deriving it.
"It compiles" ≠ "it works." **A 200 with 0 rows is a FAIL, not a pass.**

**Standard of proof.** Two canonical verification skills, and no competing framework. Customer behavior and engineering
changes: Mindy Verification (`.cursor/skills/mindy-verification/SKILL.md`). Any stated fact, number, quote or
result: Notice Verify (`.cursor/skills/notice-verify/SKILL.md`; for solicitations and notices, its deterministic checker and frozen fixtures in
`docs/benchmarks/notice-verify/README.md`). Notice Verify grounds each claim in the source text, keeps stated requirements apart from
interpretation, reports missing information as missing, and keeps a failing case as a fixture. Both share these rules:

- Green CI is not proof of a customer outcome, and code correctness is reported apart from the customer outcome.
- A claim a skill cannot verify is `UNVERIFIED` or `BLOCKED` in the PR Proof, never a pass.
- Nobody tells an agent to treat a check as passed. A skill file existing is not the skill having run: Proof names the run.

Two scripts encode these rules — prefer them over hand-rolled `curl` / inline `createClient`
probes. They exit non-zero on failure, so an agent can't mistake a red run for a green one.

**Live surfaces** — `scripts/verify-live.mjs`:
```bash
npm run verify:live -- /api/recompete /forecasts        # status + row count + timing
npm run verify:live -- /api/<route> --min-rows 1        # 200 with 0 rows → FAIL
npm run verify:live -- /pricing --expect-text "$149" --no-rows
npm run verify:live -- /api/<route> --post --json       # POST + machine-readable out
```
Rows are found under `results`/`data`/`rows`/`items` or `_meta.grounded`. A 3xx to login on a
gated page = OK, but note it. Default host is `https://getmindy.ai` (`--host` to override).

**Database** — `scripts/db.mjs` (read-only):
```bash
npm run db -- <table> --count                            # how many rows
npm run db -- <table> --eq owner_email=x@y.com --limit 5
npm run db:check -- <table> <column>                     # did the migration REALLY land?
```
Never trust "Success. No rows returned" from the SQL editor — `db:check` is the proof.

**Cron is registered** — it's a `cron_jobs` row, **NOT** `vercel.json`. The dispatcher ticks
roughly HOURLY, so a `*/10` expression really fires ~once/hr. Columns are
**`job_name` / `cron_expr` / `enabled`** (NOT `name`/`cron_expression`/`active`), and `enabled`
is the *string* `'true'`:
```bash
npm run db -- cron_jobs --select job_name,cron_expr,enabled --eq enabled=true
```

**Env var is in prod:** `vercel env ls production | grep -i <VAR>`. Remember a var only binds on
a build *after* `vercel env add` — trigger a fresh deploy.

**Ask Mindy answer changes: the Claude + Mindy MCP baseline is the release bar** (Eric, 2026-11-27: "anything about
Claude MCP should be a baseline benchmark … we don't have to copy but we can learn from them"). For every PR that
changes Ask Mindy answers, the same fixed prompts answered by Claude with the Mindy MCP connector are the reference.
**Hard gates** (block release): wrong or invented facts; a fact the baseline found, with tool support, that Ask Mindy
misses; the dates policy; sourcing and attribution. **Soft signals** (reported, not blocking): structure, tone, length,
approach. Each run writes `tasks/ask-mindy-vs-claude-mcp-<date>.md` with a learnings section. Design:
`tasks/claude-mcp-baseline-benchmark-design.md`. **Built** (runner, graders, judge, report: #2636 #2637 #2642 #2655
#2658). Run R1–R10 from `verify-ask-mindy` and run the full baseline against the preview for the reviewed SHA:

```bash
npx tsx scripts/ask-mindy-baseline.mts --set claude-mcp-baseline \
  --host "$REVIEWED_PREVIEW_URL" --email "$INTERNAL_TEST_ACCOUNT" \
  --judge --commit "$REVIEWED_PR_SHA" --flags "$REVIEWED_PREVIEW_FLAGS" \
  --report "$LOCAL_REPORT_PATH"
```

Use the full reviewed SHA and a share-safe preview URL. Review the local report for private data before saving it
as the PR's release artifact. For the normal gate, confirm every hard check ran and inspect the report as well as the exit
status. Report any unavailable check as `BLOCKED` in the PR Proof with the affected prompts, reason and next step.

**Until the operator transcripts are recorded**, run the same command with the judge and report enabled. B-prompts are
graded absolutely. Record baseline-supported missed facts as `BLOCKED (baseline transcripts unavailable)` and attach a
manual Claude + MCP side-by-side for the changed behavior. The manual comparison is interim evidence.

**Panel renders what the API returns** (rendered rows == API rows): `/verify-panel <name>`.

**Backfill/drainer progress:** `/backfill-status <job>` (drained vs stalled vs progressing).

**Full deploy proof** (everything a ship touched): `/verify-prod`.

### What actually exists (keep this honest)

Referencing a command that doesn't exist is worse than referencing none — the model burns turns
looking for it. **If you add or remove one, update this table in the same commit.**

`/verify-mindy` is a Claude Code command. It only opens `.cursor/skills/mindy-verification/SKILL.md`.
Cursor, Codex and Grok read that skill directly. That file is the one procedure. Do not add another wrapper.

| Invoke | Kind | Does |
|---|---|---|
| `/verify-mindy` | command | Customer-behavior verification for Ask Mindy, App/Map, Data Core, and Design/Output. Opens `.cursor/skills/mindy-verification/SKILL.md`. Read-only by default. A green CI run is not a pass. |
| `/verify-prod` | command | Proves everything the latest ship touched is live |
| `/verify-panel` | command | Rendered rows == API rows (the facet-bug class) |
| `/backfill-status` | command | Drained vs progressing vs stalled |
| `npx tsx scripts/release/flag-set.ts NAME VALUE --env <production/preview/development> --approval "<PR / Agent 4 verdict ref + approval message link>" [--replace] [--allow-star] [--operator <role>]` | script | **Production is changed by Eric or a named human operator (CLAUDE.md never-list); agents use `preview` and `development`.** For production the script asks for the variable name to be typed back at a terminal and refuses with no TTY. That is an accident guard against a mistyped `--env`, not an access control (a pseudo-terminal passes it): the never-list is enforced by keeping production-capable Vercel credentials out of agent environments. Sets ONE Vercel env var from a checkout whose `.vercel/project.json` names market-assassin. Refuses an existing var without `--replace`, `*` for any `*_ALLOWLIST`/`*_ACCOUNTS` without `--allow-star`, a missing approval, and an email in the approval (cite references, not people: the ledger is public). Value on stdin. `--replace` uses the CLI's in-place update when it exists; otherwise rm then add, and a failed add prints and records `REMOVED, NOT RE-ADDED`. A change the listing cannot confirm is recorded `UNCONFIRMED`, never dropped. Appends a public-safe line to `docs/ops/flag-ledger.md` (value only for booleans/integers; lists = count; secrets never). Reports NOT LIVE until the next build. Never redeploys. |
| `npm run q -- <name> [--param k=v] [--json]` · `npm run q -- --list` | script | Named READ-ONLY query packs (`scripts/queries/*.sql` Postgres in a READ ONLY transaction with a 60 s timeout; `*.bq.sql` BigQuery with a 20 GB bytes cap). Parameters bind, never interpolate; a pack that is not a single SELECT/WITH is refused before it runs. Seeded: buyers-by-state, outcome-loop-coverage, paywall-drift, sol-id-fill-by-month, dup-txn-ids. Add a pack instead of pasting SQL into chat. |
| `npx tsx scripts/verify-migration.ts --table T [--migration X.sql] [--expect-rows N] [--expect-columns a,b] [--expect-policies N] [--public]` | script | READ-ONLY post-apply check for one table (READ ONLY transaction, `DATABASE_URL`): exists · expected columns + types · RLS on · policy count · `has_table_privilege` for anon/authenticated (expected none unless `--public`; Supabase's default grants mean a migration that only enables RLS fails here — add `REVOKE ALL … FROM anon, authenticated`) · row count · the `schema_migrations` row with the on-disk checksum. Exits 1 on any mismatch. Apply runbook: `npm run migrate -- --go --only X.sql && npx tsx scripts/verify-migration.ts --table T --migration X.sql` (a runner "ok" is not proof — CLAUDE.md safety rule 2). |
| `npm run ledger:audit` | script | Re-greps every fix's proof anchor in the ledger (`docs/repair-ledger/*.md` + the frozen `docs/REPAIR-LEDGER.md` archive) against the code — catches REVERTS (a stale preview that only LOOKS reverted is not flagged; it checks the code). `--ref main` audits what ships. Add a ledger row in the SAME commit as every non-trivial fix. |
| `npm run verify:search` | script | ORACLE test for every search surface — hits the LIVE DB + asserts CORRECTNESS vs ground truth (not just non-empty): a real term returns notices that genuinely contain it; a garbage term returns 0 (no fabrication); a code-like term word-boundary-matches (M7 ≠ M776); **Andre's multi-word query "cyber cloud compliance network server"** returns many rows (regression guard — it once returned 0) and the top-10 match MORE terms than the bottom-10 (ranking works); location "FL" is genuinely pop-OR-office FL. Exits non-zero on any mismatch. `-- --json` machine-readable. |
| `npm run verify:beginner-try` | script | SAM-cache oracle for `/try`. Never calls USASpending. Pinned regressions (lidar sentence, fix doors, janitorial, HVAC≠Dale Carnegie, vague follow-up, garbage empty) plus a reverse sample: distinctive nouns taken from live `sam_opportunities` titles, wrapped in beginner sentences. If the cache has the noun, `/try` must not return empty/follow-up. `-- --sample 250` (default) · `-- --pinned` · `-- --json`. |
| `node scripts/acquisition-scorecard.mjs` | script | READ-ONLY 7-day acquisition scorecard (new vs re-touched vs source-modified, latency, one id spot-check). Exits 2 and prints unknown — never zero — when Supabase credentials are missing. `--json` for the machine-readable report. |
| `node scripts/daily-acquisition-scorecard.mjs` | script | READ-ONLY weekday acquisition scorecard. Per source: new unique rows at 24h and 7d (`created_at` / `first_seen`, or insert-only `discovered_at`), material source changes, last nonempty ingest, stalled. Customer findability reads granted columns through the `scorecard_reader` login and does not select `institute_sources.raw`. Up to 5 new pain points and forecasts with agency and a public source link. A failed read is unknown, never zero, and the server error text is not printed. Stdout wraps a published markdown report in `=== SCORECARD BEGIN ===` / `=== SCORECARD END ===`. `--out-dir` writes `acquisition-scorecard.json` and `.md` only after the credential is accepted. A missing credential exits 2 and writes no report. An expired or rejected credential, or a credential that can write, exits non-zero and writes no report. Exits 1 when `data_source_instances` cannot be read after a valid credential. Workflow `.github/workflows/daily-acquisition-scorecard.yml` exchanges a GitHub OIDC token for a 30-minute `scorecard_reader` password It runs weekdays at 12:45 UTC and again at 21:45 UTC. A run publishes only after confirming no successful scorecard job that Eastern day. If that check cannot be read, the run skips without a report and the summary says today's publish could not be confirmed. It stores no database password and no signing secret. The credential step prints the route's reason code. |
| `npm run verify:oracles` | script | ORACLE test for the high-stakes NON-search surfaces where a confident-but-wrong output changes a BID decision (and a green build + unit tests would miss it — the search 1000-row-cap bug passed 11 unit tests + a green build). **scope**: a state-scoped contractor search returns firms genuinely IN that state, not the national top-N-by-$ (the map "national whales only" starvation — proven: drop the state scope → 15/15 off-state leaks). **report**: `generate_market_report`'s agency table uses the canonical 3-FY `MARKET_SPEND_WINDOW`, not a 1-FY window (proven: 1-FY shows $28.6B vs the correct 3-FY $86.0B for 541512 — the "your data is wrong" gap). **contacts**: a known DoDAAC (W912PL → LA District) returns THAT office's real `@usace.army.mil` roster, not a dept-wide `osd.osbp` fallback. **alert**: `normalizeNAICSForPersist` keeps a 6-digit code EXACT — never fans 541512 into the whole 51-code 541 family (the cross-industry alert flood). **pricing**: `get_pricing_intel` keeps grounded/degraded DISTINCT — a real NAICS is grounded=true, a no-input call is an honest empty (grounded=false, degraded=false, validation_error), and an ERRORED CALC is degraded=true — so the documented 429-swallow trap ("no rates exist" when CALC merely throttled) can't return. **mwin**: a PARTIAL win-prob match (same NAICS+agency, wrong set-aside, no capability) keeps its earned NAICS+agency credit (≥40) and lands strictly between the no-profile floor (30) and a strong match (98) — the GRADIENT guard that `verify:m-scale`'s strong-total(98)+fallback checks don't cover (proven: drift the real agency weight 15→0 → partial drops to 37 < 40 → FAIL). **filters**: every Filters-tab filter (NAICS/PSC, set-aside group, Full & Open, notice type, state, closing window, agency) runs through the SHARED `applyMapFilters` (used by BOTH the viewport API and saved-search alerts) against the LIVE corpus and must (a) genuinely NARROW (count < baseline) and (b) return rows that ALL satisfy the predicate — the existing unit test only asserts the PostgREST expression SHAPE (a stub query), so it can't catch a filter that matches the wrong column or narrows nothing (proven: point NAICS at psc_code → 0 rows → FAIL). This is the check that CAUGHT the Agency-"Navy" bug: the Agency field's own placeholder is "e.g. Navy" but Navy lives in `sub_tier`, not `department`, so a dept-only match returned 0 of ~2,043 active Navy opps — fixed to match department OR sub_tier. **freshness**: the 63M-row BQ `usaspending.awards` table (backs /awards, contractor DB, Past Awards horizon) is fed by the WEEKLY ingest (`scripts/ingest-usaspending-awards.ts` → `npm run ingest:awards:apply`); the check FAILS when the last successful run is 8 or more days old (a missed weekly run, `AWARDS_INGEST_RUN_STALE_DAYS`) or when the BigQuery key is rejected (rotated or revoked `GCP_SA_JSON`), and WARNS when `MAX(action_date)` is more than 10 days old behind a fresh run (`upstream_stale`). (Corrected 2026-12-13: this line used to say a 21-day `MAX(action_date)` budget; the code has used run clocks since the four-clock change.) This is the guard that makes a STALLED ingest fail loudly instead of silently serving stale awards (it got to ~101 days behind before this existed). Two independent guards: this oracle + the `check-data-freshness` cron reminder (a `data_sources[bq_awards]` weekly row; the ingest auto-stamps `last_built` on a successful `--apply`, so a real run clears the nag). **recompete-count** (2026-08-04): the Expiring-Contracts headline count. A NARROW filter (541512/6mo) returns an EXACT vehicle count that reconciles ±5% with a direct DB count and is NOT capped; a BROAD filter (no NAICS, 60mo → whole 130k-row table) hits the `GROUP_FETCH_CAP=6000` FLOOR so `capped` is true and the UI MUST render "6,000+" — the guard against the documented "9,450 total in database" cap-as-a-hard-total lie (proven: compare to a wrong-NAICS DB count → delta 100% FAIL; shrink the broad window so total<6000 → FLOOR FAIL). **forecast-match** (2026-08-04): the Upcoming-Buys NAICS filter over `agency_forecasts`. A real 6-digit NAICS returns forecasts that ALL carry exactly that code (route uses `.eq` for 6-digit — no sibling-code leak); a bogus NAICS (999999) returns 0 (honest miss, never fabricated) (proven: swap `.eq` for a 3-digit prefix `.ilike` → allExact=false FAIL; point "bogus" at a real code → 677 rows FAIL). Each check is proven by inject→red→revert→green. `-- --only <scope\|report\|contacts\|alert\|pricing\|mwin\|filters\|freshness\|recompete-count\|forecast-match>` runs one; `-- --json` machine-readable. |
| `npm run verify:m-scale` | script | Proves the two branded Mindy numbers are GROUNDED, like verify:live for a route. **M-Estimate™**: the `opp_value_range` RPC's low/median/high must EQUAL the real 25th/50th/75th percentiles of `recompete_opportunities` re-derived from raw amounts (no drift/stale RPC), + the honest-miss gate (bogus NAICS < 8 comparables → null, never a fabricated band). **M-Win**: a fixed profile+opp must produce the EXACT documented factor total (25+25+15+15+10+8=98), so a weight change can't silently move the score. `-- --naics <code>` to check another market; `-- --json` machine-readable. Exits non-zero on any mismatch. |
| `npm run verify:maps-account` | script | Required Maps chrome regression. Source greps HMAC `b64json(parts[0])`, never-`?` initials, Players=`companies`. `-- --live` curls the **currently serving** host (before merge that can be the previous good build). `-- --live --expect-sha <release>` waits until production's `maps-account-build` stamp matches, then fails if it does not. Missing HMAC secrets → **NOT TESTED**; a configured secret that gets HTTP 401 → **FAIL**. Does not Google-login or paint the avatar — browser acceptance stays required. `-- --self-test` pins the 401/SHA reporting. |
| `npx tsx scripts/acceptance/map-consistency.mts [base-url] [--json out.json]` | script | Map CONSISTENCY guard (2026-11-23, after a customer saw a count that ignored the horizon filter and "28 results" beside one pin). Opens `/opportunity-map` (default `https://getmindy.ai`, or a preview URL) in headless Chrome via puppeteer (`CHROME_PATH=/usr/bin/google-chrome` to use an installed Chrome) for 8 deep-linked combos — each horizon alone, Open + Coming soon, all three, set-aside SDVOSB, NAICS 541512, keyword "cybersecurity" — plus one session that toggles horizons with `window.toggleHorizon`. Waits for a SETTLED, quiet round, reads `__horizonCounts` / `__mapMatchTotals` / `__roundEnabled` / `__unplacedForecastTotal`, the `#rescount` header, the `#mapCount` pill, the list `rows` and the drawn layer (pins + cluster members), and runs `checkMapConsistency()` from `src/lib/maps/consistency.ts`: header = Σ enabled horizon totals + list-only rows; horizons loaded = horizons asked; no count for an off horizon; list ≤ matched; plotted + list-only ≤ matched; every located list row is on the map; pill total = header and pill "shown" = plotted; list not empty while matches are in view; the header moves when the horizons change. Read-only, anonymous. Exit 1 on any `error`. An unknown count (failed horizon, `countsSkipped`) is reported `unchecked`, never compared as 0. Add new symptoms as checks in `consistency.ts` with a unit test. |
| `npm run tidy:branches` | script | Prunes LOCAL branches already fully merged into origin/main — the residue GitHub's `delete_branch_on_merge` can NEVER clear (it deletes its copy of the branch, not yours; verified 2026-08-17 that the setting was already ON and working — 0 merged branches on origin — while the local list had reached 516). **Dry-run by default; `-- --go` deletes.** Refuses to touch main, the current branch, any branch checked out in a WORKTREE (~25 live here), and anything with ≥1 unmerged commit. Uses `git branch -d`, never `-D`: the safe form refuses a branch whose UPSTREAM has commits the local ref lacks, and that refusal is information. ⚠️ "Remote is gone" is NOT evidence the work landed — a SQUASH merge rewrites the commit so the original ref never looks merged; measured, 39 of 44 gone-remote branches still held unmerged commits. Only the commit count decides. A `post-merge` hook REPORTS the count on main (never deletes on its own). |
| `/ui-fix` | command | Render fixes — only after the data is proven right |
| `/check-access` `/kv` `/admin-endpoint` `/email-template` `/stripe-handler` `/product-page` `/test-sam-api` | commands | Repo-specific recipes (`.claude/commands/`) |
| `/rootcause` `/from-screenshot` `/email` `/plan-first` `/session-update` `/reconcile-todo` | commands | Global (`~/.claude/commands/`). The global `/deploy` command and `ship` agent are not used in this repo: production deploys only from a merge to `main` (`CLAUDE.md` rule 1). |
| **fix-and-ship** | agent | Symptom → cause → fix → proof → draft PR. An independent reviewer and the release path take it live; it then confirms the fix on the live URL. |

### The screenshot-debug decision tree (the 386-turn loop)
A number/label on screen looks wrong → diagnose in THIS order before touching a component:
1. **Wrong DATA?** Query the source table/API, compare to screen. A "No X found" when data exists, or a stale figure = a **query/wiring bug** → fix the backend, don't mask it in the UI. (Most "still shows X" loops are this.)
2. **Stale CACHE?** DB is right but screen is old → fix the cache layer (KV / last-good / SWR), not the component.
3. **UI RENDER?** Data is right, presentation wrong → the component. Apply standing UI standards (counts at top · names not codes · chips clickable · spinner on load · legible contrast · vertical bars · no dead empty-state · jargon defined).
Then: `/ui-fix` (render) → `/verify-panel` (prove) → draft PR through the release path → `/verify-prod` once it is merged. Or hand
symptom → cause → fix → proof to the **fix-and-ship** agent, which stops at a draft PR; it never reviews or releases its own fix.

The assignment and pull-request loop that uses these recipes is `docs/agents/engineering-workflow.md`.

## Post-deploy customer outcomes (read-only verifier)

A merged PR with green CI is not proof that the customer problem is solved. After production serves main,
`.github/workflows/prod-serves-main.yml` runs `scripts/release/customer-outcomes.ts`. It connects as the
read-only role `mindy_verifier` and runs every `verify.*` function. Exit 1 opens one issue ("Customer-outcome check
failing in production") and only when a check returned `pass = false` (a `FAIL ` line in the output). Exit 2 means
unknown and fails the job without opening an issue: a missing URL, a dropped connection, an unhandled error and a
missing module are all unknown, and the workflow treats any other exit 1 (no `FAIL ` line) as unknown too.

- **Access (Eric approved the configuration 2026-12-22; migration `20261222_mindy_verifier.sql`):** the role may only
  execute the `verify.*` functions. It has no table access and no write, at most 2 connections and 10-second
  statements, and every session starts read-only. Each function is a fixed query with no arguments that returns
  `check_name / pass / detail`, with counts and keys only, never customer data. Each is `SECURITY DEFINER` with
  `search_path = pg_catalog, pg_temp`: without `pg_temp` named last, a caller can shadow a type in its own temp schema
  and run code as the owner (PGlite test `SECURITY DEFINER search_path`).
- **Checks today:** `briefing_dead_letter`, `cron_job_health` (the newest judged run inside the job's own schedule
  window must be a 2xx `success` or a `continuing` 202 handoff, not "registered and firing"; `dispatched` is judged only
  for jobs proven to self-report) and `data_source_freshness` (skips the sources `check-data-freshness` does not judge
  from `last_built`). Planned: confirmed agency boundaries in delivered alerts, once the delivery log table is
  identified. A new check is a new `verify.*` function in a reviewed migration, never an ad-hoc query.
- **Enabling (Eric only, in this order):**
  1. apply the migration with `--only`;
  2. run `scripts/verifier/exposure-check.sql` and confirm it returns no rows (it is one query; a `role_missing` row means the role is not there);
  3. set the role's password out of band;
  4. store its connection string as the Actions secret `VERIFIER_DATABASE_URL`;
  5. set the repo variable `VERIFIER_ENABLED=true`.

  Agents never do any of these.
