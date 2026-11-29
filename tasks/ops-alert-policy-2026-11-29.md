# Ops alert policy — Part 2 design (2026-11-29)

Part 1 (the audit): tasks/ops-alert-audit-2026-11-29.md (PR #2720).

## Scope

Approved scope (Agent 4, relaying Eric): record every alert, keep "what to do", one ops channel, the top noise
fixes, and an incident lifecycle that ends every paging alert in a fix. Shipped as stacked draft PRs, smallest first:

| # | PR | What |
|---|---|---|
| 1 | #2723 | `ops_alert_fires`: one row per alert attempt, written after the post with its outcome. `shouldSendAlert` is read-only; `sendOpsAlert({ dedupe })` commits the dedupe state only after Slack accepts the post (fixes the 72h silence after a failed post). Migration `20261129_ops_alert_fires.sql`. |
| 2–3 | #2724 | Links keep their URL (Slack `<url\|label>`, relative → getmindy.ai). `SLACK_OPS_CHANNEL` only; unset = log + send nothing (no SEO / #leads fallback). |
| 4 | #2726 | Noise: DIBBS parked (measured, never alerts) · decision-makers fingerprint = condition only · entitlement-expiry deduped · health-check retries once (never the two tests that email). |
| 5 | this PR | Incident lifecycle + daily digest + weekly summary on `ops_incidents`. Migration `20261129_ops_incidents_lifecycle.sql`. |

### Incident lifecycle (`src/lib/ops/alert-incidents.ts`)

- **Condition** = `{ key, type, owner, severity, title, todo, detail?, signature? }`. `todo` is required: a condition
  that cannot say what to do is refused. `signature` is the material identity — never counters or ages (noise #2).
- **Severity:** `page` (Slack now) · `digest` (daily digest only — known conditions such as DoD's ~90-day
  publication lag never page) · `log` (recorded only).
- **raiseAlert** opens `ops:<key>` (source `ops-alert`) or updates the open one (observations++); it never creates a
  second incident for the same condition. Posts only on opened / reopened / changed signature, and only for `page`.
  A claimed-but-undelivered post is retried on the next observation (same claim → post → confirm pattern as the
  cron watchdog).
- **recoverAlert** closes it when the check passes: `resolution = 'fix_pr'` if a fix PR is linked, else
  `'self_recovered'`, with ONE "recovered" message if it had paged. `recoverAbsent(prefix, failing)` does this for
  list checks (credentials, URLs). `unknown` results neither open nor close anything.
- **A failed incident write never silences an alert:** a lost write is retried once against a fresh read; a second
  loss, a rejected write or a lost notification claim throws `IncidentWriteError`, and the route sends the plain alert
  for that item with NO watchdog marker (the marker is written only when every failure has an incident).
- **Acknowledge / link the fix:** `npx tsx scripts/ops/incident.ts ack|fix <key> [<pr-url>] [--go]` — dry run unless
  `--go`; one row, exact key. A reopen clears `fix_pr` (the fix did not hold).
  Ack is limited to `ops-alert` incidents (the watchdog treats any non-open status as closed). Nothing resolves an
  incident by hand; only its check passing does.
- **Repeat offenders:** each opening/reopening is appended to `fired_at`; 3+ in 7 days with no `fix_pr` = "needs a
  permanent fix", stated in the alert and in every digest until a fix PR is linked.
- **One incident per condition across self-alerting jobs:** a job that raised its own incident starts its
  `reportCronOutcome` note with `[ops-incident]`; the dispatcher watchdog then reports it under `opsIncidentOwned`
  instead of opening `failing:<job>` (noise #5).
- **Digest** (`/api/cron/ops-alert-digest`, daily; weekly summary on Mondays UTC or `?weekly=1`): open incidents
  (owner, age, observations, what to do, ack, fix PR) across every source, repeat offenders, recoveries in 24h; weekly
  adds alerts sent / failed deliveries / most frequent keys from `ops_alert_fires`, incidents opened and closed, mean
  time to resolve, and closures by a fix PR. A quiet weekday posts nothing. An unreadable fires log is reported as
  UNKNOWN, never 0. Open incidents are the feed for Mindy Orbital (Agent 4 wires the display).
- **Applied to tonight's alerts:** credential-health (`credential:<name>`) and published-urls (`url:<url>`) now run
  on incidents, falling back to the old single alert only when the store is unavailable. The ingest self-check
  (#2699) and Ask Mindy regression alerts adopt `raiseAlert` when they merge (the ingest DoD-lag finding as
  `severity: 'digest'`).

### Rollout (each step needs Eric's go)

1. Apply `20261129_ops_alert_fires.sql`, then `20261129_ops_incidents_lifecycle.sql`, each with `--only`; verify
   with `npm run verify:migration`. **The lifecycle migration goes BEFORE #2728 merges.** If the code ships first, every
   incident write is rejected; that is safe (raiseAlert throws, the route sends the plain alert with no watchdog
   marker) but nothing is tracked until the migration lands.
2. Merge 2723 → 2724 (after confirming `SLACK_OPS_CHANNEL` / `SLACK_BOT_TOKEN` in production) → 2726 → this PR.
3. Prove `/api/cron/ops-alert-digest?test=true` on production, THEN insert its `cron_jobs` row (daily, e.g. 13:20 UTC).
4. Later: retire the watchdog's own 12:00 UTC daily summary once this digest is proven (it lists the same incidents).
