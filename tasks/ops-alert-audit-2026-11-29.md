# Ops alert audit — Part 1 (read-only, 2026-11-29)

Scope: every Slack alert the app can send, what triggers it, how often it can repeat, whether it says what to do,
and which ones are noise. Part 2 (policy design + draft PR) follows Agent 4's review of this file. Nothing here
changes code or data.

## Finding 1 — sent alerts are not recorded anywhere

There is no log of alerts sent, so "how many alerts did we send in the last 14 days, by type" **cannot be answered
from our own data**. What exists is latest-state only:

| Store | What it holds | Gap |
|---|---|---|
| `ops_alert_state` (20260821) | one row per key: fingerprint + `last_sent_at` | latest send only; only 9 of 34 senders use it; upserted **before** the post and never told the delivery result (`src/lib/ops-alert-dedup.ts:64-74`), so a failed Slack post is recorded as sent and suppressed for 72h |
| `ops_incidents` (20261005) | dispatcher-watchdog incidents: opened/resolved, observations, last notification | one source only; latest state, not a history |
| KV `dbhealth:*`, `datainv:breaches`, `loginfail:alerted:*` | transition state for 3 watchers | not queryable history |
| `seo_health_runs.slack_state`, `mcp_credit_topups` `alert:*`, `audit_log` (login abuse), `sam_sync_health.action_taken` | per-feature traces | not alerts in general |

`sendOpsAlert` (`src/lib/ops-alert.ts`) logs only on failure.

**Measurement that is possible now (needs Claude Local, read-only):**
1. Slack `conversations.history` on the ops channel for 2026-11-15 → 2026-11-29 — the only complete record of what
   was posted. Group by the `🚨 <subject>` header (normalise digits/dates) → count per type per day, repeats.
2. `cron_job_runs` per alerting job per day per status (an upper bound on possible sends), `ops_incidents` rows seen
   in 14 days, `ops_alert_state` rows, `cron_jobs` schedules. Queries: see the appendix.

The per-type counts will be added to this file when those results come back; the code-level findings below do not
depend on them.

## Finding 2 — three defects in `sendOpsAlert` affect every alert

- **Every link is deleted.** `htmlToText` strips all tags (`ops-alert.ts:31`), so `<a href>` keeps its text and
  loses the URL. For briefing-watchdog ("View Full Status") and sam-sync-watchdog ("Admin Dashboard", which also
  points at the retired tools.govcongiants.org host) the link was the only "what to do".
- **Bodies are cut at 2,800 chars** (`:42`) with no marker.
- **Default channel is the SEO channel.** With `SLACK_OPS_CHANNEL` unset it falls back to `SEO_SLACK_CHANNEL`, then
  `#seo` (`:55`). Sales, support and ambassador forms also fall back to the ops channel, and the public APEX intro
  form posts **every successful submission** through `sendOpsAlert` (`src/app/api/gov/apex-intro/route.ts:97`).
  Depending on env, ops, SEO, sales and lead posts share one channel.

## Finding 3 — 25 of 34 senders have no memory

Inventory: 33 route/lib files call `sendOpsAlert` (+4 more via the `alert()` wrapper in `src/lib/awards-refresh.ts`),
48 call sites. Only these dedupe: `shouldSendAlert` (institute-gao, ssa/nrc/epa/navy source watches, fco-roster-watch,
check-briefing-health ×2, decision-makers), the watchdog incident store, KV transitions (db-health, data-invariants,
login-abuse), an in-memory map (Ask Mindy provider events), and a per-day claim (MCP credit alerts, off by flag).
Everything else re-posts on every run while its condition holds.

Full call-site table: appendix A.

## Finding 4 — the noisy alerts, cause and fix

Ranked by expected volume. "Fix" is the Part 2 policy applied to that alert.

| # | Alert | Why it is noise | Fix |
|---|---|---|---|
| 1 | **check-data-freshness** (`/api/cron/check-data-freshness`, daily, no dedupe, `route.ts:255`) | Posts daily while ANY check is stale. `dibbs_rfqs_data` (3d) is stale **permanently** because sync-dibbs was deliberately disabled 2026-11-02 (`src/lib/data-sources/live-sync-checks.ts:52-59`). `sam_entities` refresh needs Eric's OK (`:72-81`). Returns 502 when its own Slack post fails (`:297-320`), which opens a second watchdog incident | Condition key per check; known/parked conditions (`refreshWith` says DISABLED) go to the digest, never page; cooldown + one recovered message |
| 2 | **decision-makers source health** (`buyer-contact-run.ts:542`, every 2h) | Deduped, but the fingerprint includes `checkAgeDays` and `remainingNotices`, both of which change daily or per run — the dedupe is defeated | Fingerprint = condition only (`state`); counts go in the body |
| 3 | **check-briefing-health entitlement expiry** (`route.ts:168`, daily, no dedupe) | Any entitlement lapsing within 90 days (`expiry-watch.ts:40`) → the same customer can repeat daily for up to 90 days | Key per entitlement; one alert at horizon entry, then digest |
| 4 | **Daily watchdogs with no memory** — sam-sync-watchdog (`:345`), health-check (`:808`), watch-key-accounts drift (`:230-275`), credential-health (`:44`), seo-health-watchdog (`:37`), briefing-watchdog (`:466/:492`), check-alert-throughput, check-fms-health (`:280`) | Re-post every run while the condition persists | Condition keys + cooldown + recovered message |
| 5 | **Self-alert + watchdog duplicate** — sync-forecasts `:488`, doj `:47`, grant-mcp `:361`, credential-health `:56`, awards-refresh `:119/:140`, institute-gao (502), seo-health-watchdog (500) | The job posts its own alert AND returns non-2xx / `reportCronOutcome('error')`, so dispatcher-watchdog opens a second incident (opened + recovered posts) for the same failure | A job that alerts through the policy reports a handled outcome; the watchdog keeps "job is failing" for jobs that did NOT alert themselves |
| 6 | **Single-transient triggers** — health-check `runTest` no retry (`:70-95`); db-health one slow probe ≥2.5s → degraded + recovered (`:43`); Ask Mindy provider events on any one failure **or successful fallback**, per-instance in-memory cooldown (`provider-events.ts:14,:60`); one failed recompete run = critical (`check-fms-health :218-223`); one GAO poll failure (`gao-instance.ts:106-119`); watchdog overdue/stuck/unclosed open on one observation | One blip = two posts | Severity by persistence: page only after N consecutive observations (or a rate over a window); single blips → log |
| 7 | **Same condition, several checks** — briefing entitlement gap (check-briefing-health `:233` deduped, watch-key-accounts not, throughput-digest); awards upstream stale 10d (awards-refresh `:92` and check-data-freshness `clocks.ts:122`); SAM freshness (sam-sync-watchdog and check-data-freshness); failed awards build (worker `:112` and `awards-build-jobs.ts:304`) | Two or three posts per condition | One owner per condition key; the others drop to log |
| 8 | **Known-blocked sources re-remind every 72h forever** — SSA (blocked by design, `ssa-source-watch :6-8`), NRC (Login.gov gate), Navy (identity unresolved), EPA (fingerprint includes HTTP status on an intermittent source, `:62`), FCO `held_behind_upstream` (dedupeKey embeds counts, `fco-roster-watch.ts:189`) | Known, acknowledged conditions keep paging; count churn re-fires | Known condition → digest only; fingerprint without counts/status codes |
| 9 | **Forecast refused-load / source-failure** — nasa `:35`, hhs `:41`, doj `:42`, sync-forecasts `:387/:464/:495` | Re-fire every daily run while the publisher floor holds or DHS serves its migration notice; `:495` subject says "DHS" though the route also syncs DOE | Condition key per publisher; digest after first page |
| 10 | **dispatcher-watchdog overhead** | Already incident-based (`ops_incidents`), but every incident = opened + recovered post, the daily summary re-lists unchanged incidents (`watchdog-incidents.ts:583-600`), and the legacy fallback posts every pass (8/day) if the store is unreadable (`route.ts:298`) | Keep; fold into the shared policy; fallback degrades to one "store unreadable" alert |
| — | **throughput-digest** (`:489`) and seo-health digest | Post daily **by design**, healthy or not | Not an alert: move into the daily digest |
| — | **data-invariants-watch** | A failed probe reads as `ok:true` (`route.ts:98`) → breach "recovers" then re-breaches (2 posts); KV read failure re-announces every breach | Probe failure = unknown, not ok |

## Finding 5 — "says what to do"

Of 48 call sites (per the inventory): **yes** 15, **partial** 19, **no** 11, n/a 3 (digests, self-test, lead form). The "no" set includes the busiest daily
watchdogs (sam-sync-watchdog, check-fms-health, check-briefing-health status, health-check details omitted). The
health-check result `details` (e.g. "Run: /api/cron/daily-alerts…", `:416`) exist but are not included in the alert.

## What already works (reuse, don't rebuild)

`ops_incidents` + `src/lib/cron/watchdog-incidents.ts` is the model the rest should follow: incident per key,
notify on opened / material change / worsened / recovered, unchanged incidents into one daily summary, CAS writes,
delivery confirmed only after Slack accepts. It cut the watchdog from 32 posts (31 repeating one failure) over
2026-10-01→10-05 to transition-only. Part 2 extends this table (Agent 4 agreed: no second incident table) with
owner, acknowledged, fix PR, resolution, and an append-only fires log for Eric's loop-closing requirements.

## Appendix A — call-site inventory

Cadence sources: `scripts/migrate-crons-phase1.ts`, `supabase/migrations/20260604_cron_dispatcher.sql`, runbooks
and route headers; "unknown" where the `cron_jobs` row is not in the repo.

| file:line | job | trigger | dedupe | cadence | what-to-do |
|---|---|---|---|---|---|
| institute-gao-sync/route.ts:72 | institute-gao-sync | rss_unreachable, derived_pipeline_failure, agency_resolution_degraded (>15 pts), source_advance_without_held, poll_failure | shouldSendAlert; fingerprint holds the date → once/day/kind | `20 12 * * *` | partial |
| nasa-forecast-sync/route.ts:35 | nasa-forecast-sync | insertRefused (publisher floor) | none | daily | yes |
| ssa-forecast-sync/route.ts:45 | ssa-forecast-sync | insertRefused | none | not scheduled | yes |
| hhs-forecast-sync/route.ts:41 | hhs-forecast-sync | insertRefused | none | daily | yes |
| doj-forecast-sync/route.ts:42 | doj-forecast-sync | insertRefused | none | daily | yes |
| sync-forecasts/route.ts:387 | sync-forecasts | source threw / below SOURCE_FLOOR | none | `0 13 * * *` | no |
| sync-forecasts/route.ts:464 | sync-forecasts | new-row guard refused/quarantined | none | same | partial |
| sync-forecasts/route.ts:495 | sync-forecasts | route threw | none | same | no |
| ssa-source-watch/route.ts:95 | ssa-source-watch | blocked / retired / reachable | shouldSendAlert, 72h | `35 14 * * *` | yes |
| nrc-source-watch/route.ts:83 | nrc-source-watch | auth-gated / recovered | shouldSendAlert, 72h | `5 15 * * *` | yes |
| epa-source-watch/route.ts:87 | epa-source-watch | blocked / recovered | shouldSendAlert (incl. status) | `50 14 * * *` | yes |
| data-core/manual-source-watch.ts:46 | navy-source-watch | needsIntervention | shouldSendAlert, 72h | daily | yes |
| fco-roster-watch/route.ts:68 | fco-roster-watch | warn/critical roster events | shouldSendAlert (keys embed counts) | `20 12 * * 1` | partial |
| watch-key-accounts/route.ts:275 | watch-key-accounts | per-account health + fleet drift | none | weekdays | partial |
| health-check/route.ts:808 | health-check-email | any of ~24 tests fails | none | `0 16 * * *` | partial |
| throughput-digest/route.ts:489 | throughput-digest | every run (digest) | n/a | daily | partial |
| briefing-watchdog/route.ts:466 | briefing-watchdog | failure rate ≥5/15%, any no-template user | none | `0 9 * * *` | partial |
| briefing-watchdog/route.ts:492 | briefing-watchdog | exhausted DLQ rows in 24h | none | same | partial |
| briefing-watchdog/route.ts:518 | briefing-watchdog | threw | none | same | partial |
| dispatcher-watchdog/route.ts:410 | dispatcher-watchdog | down / failing (≥2) / stuck / overdue / unclosed | ops_incidents | `0 */3 * * *` (native) | partial |
| dispatcher-watchdog/route.ts:431 | dispatcher-watchdog | legacy fallback (store unreadable) | none | 8/day | partial |
| grant-mcp-pro-credits/route.ts:335 | grant-mcp-pro-credits | self-heal granted ≥1 | none | daily | partial |
| grant-mcp-pro-credits/route.ts:350 | grant-mcp-pro-credits | anomaly (incl. standing payer_unresolved) | none | daily | no |
| grant-mcp-pro-credits/route.ts:387 | grant-mcp-pro-credits | sponsored low/exhausted | per-day claim; off unless MCP_CREDIT_ALERTS | daily | partial |
| check-briefing-health/route.ts:168 | check-briefing-health | entitlement lapsing ≤90d | none | `0 12 * * *` | yes |
| check-briefing-health/route.ts:207 | check-briefing-health | unonboarded payers | shouldSendAlert | same | yes |
| check-briefing-health/route.ts:233 | check-briefing-health | entitlement gap | shouldSendAlert | same | yes |
| check-briefing-health/route.ts:262 | check-briefing-health | delivery status | none | same | no |
| check-fms-health/route.ts:280 | check-fms-health | forecast source / recompete run stale or failed | none | `0 12 * * *` | no |
| db-health-watch/route.ts:193 | db-health-watch | degraded ≥2.5s / down ≥8s, transitions | KV, 30 min | hourly | yes |
| sam-sync-watchdog/route.ts:274 | sam-sync-watchdog | critical score or ≥3 failures | none | `0 15 * * *` | no |
| data-invariants-watch/route.ts:140 | data-invariants-watch | 12 invariants, transitions | KV | daily (PRD) | partial |
| check-data-freshness/route.ts:255 | check-data-freshness | any stale source / clock / live check | none | `5 13 * * *` | yes |
| credential-health/route.ts:44 | credential-health | any credential fail | none | daily | partial |
| seo-health-watchdog/route.ts:37-38 | seo-health-watchdog | seo-health stale/stuck/failed | none | unknown | no |
| seo-health/run.ts:119 | seo-health | every run (digest) | n/a | daily | n/a |
| sync-dibbs/route.ts:227 | sync-dibbs | starved fetch | none | disabled | yes |
| gov-contacts/buyer-contact-run.ts:547 | sync-decision-makers | unmeasured / check >3d | shouldSendAlert (defeated) | `0 */2 * * *` | yes |
| awards-refresh/route.ts:92 | awards-refresh | BQ MAX(action_date) >10d | none | daily | partial |
| awards-refresh/route.ts:119,140 | awards-refresh | enqueue failed / threw | none | daily | no |
| awards-build-jobs.ts:237-304 | awards-refresh | stuck 30m / queued 36h / failed / scan error | none | daily | partial |
| awards-build-jobs.ts:131 | build enqueue | supersede failed | none | event | no |
| awards-build-worker/route.ts:98,112,194,206 | awards-build-worker | cleanup refused / max attempts / coverage removal / size | none | hourly | partial–yes |
| awards-prune/route.ts:59,120,134 | awards-prune | RPC error / abort / pointer moved | none | unknown | partial |
| gov/apex-intro/route.ts:77,89,97 | public form | no DB / insert failed / **every submission** | none | event | n/a |
| login-abuse.ts:58 | 2FA, admin grant | ≥5/email or ≥12/IP in 15 min | KV NX | event | no |
| chat/provider-events.ts:63 | Ask Mindy | any planner/answer failure or fallback | in-memory 15 min per instance | event | no |

Other Slack senders (not `sendOpsAlert`): digests `onboarding-thin-rate`, `email-map-digest`, `seo-report`; form
posts in `lib/sales/contact-sales.ts`, `lib/support/support-request.ts`, `lib/ambassadors/application.ts` (fall back
to the ops channel); admin push buttons; the Slack events bot. No GitHub Actions workflow posts to Slack.
`check-provider-health` sends no alert.

## Appendix B — read-only measurement queries (Claude Local)

```sql
-- B1 dedupe state (latest send per key)
SELECT alert_key, last_sent_at, left(fingerprint,16) fp FROM ops_alert_state ORDER BY last_sent_at DESC;
-- B2 watchdog incidents in the window
SELECT incident_key, kind, status, observations, opened_at, last_seen_at, resolved_at, last_notified_at, last_notified_event
FROM ops_incidents WHERE last_seen_at > now() - interval '14 days' ORDER BY last_seen_at DESC;
-- B3 runs per alerting job per ET day per status
SELECT job_name, (started_at AT TIME ZONE 'America/New_York')::date day_et, status, count(*)
FROM cron_job_runs WHERE started_at > now() - interval '14 days' GROUP BY 1,2,3 ORDER BY 1,2,3;
-- B4 schedules
SELECT job_name, route, cron_expr, enabled, last_status FROM cron_jobs ORDER BY job_name;
```

Plus Slack `conversations.history` for the ops channel (and the SEO channel if `SLACK_OPS_CHANNEL` is unset),
oldest=2026-11-15, read-only, grouped by normalised header.
