# Admin `?password=` sweep: read-only inventory and plan (2026-11-30)

**Ask (Release Bay):** inventory every route that still accepts the shared admin password in the query string, plus its callers. The fixes are auth changes, so each fix PR is **HIGH** and they go **one at a time**.

**Why:** a secret in a URL lands in access logs, proxy logs, analytics and browser history (#2845 fixed `/api/admin/competition-health`). Reviewer A confirmed the old checks weren't bypassable; this is a leak, not an open door.

**Method:** `git grep` on `origin/main` for `searchParams.get('password'|'adminPassword'|'pw'|'key'|'admin_password')` in `src/app/api/**/route.ts`, then each route was classified by whether it also accepts the `x-admin-password` header / an admin session (`verifyAdminAuth`) or the cron bearer. Callers come from a grep for `?password=` / `&password=` URLs. It's static analysis; runtime callers outside the repo (bookmarks, external tools) are unknown.

## Counts

| Group | Routes | Notes |
|---|---|---|
| Admin, query password ONLY | 144 | 111 compare with a plain `!==` against `ADMIN_PASSWORD` (not timing-safe), 17 use `verifyAdminPassword`, 16 other |
| Admin, query OR header/session | 15 | already accept the header; only the query path needs removing |
| Cron | 66 | almost all go through `authorizeCronRequest` (`src/lib/cron/cron-request-auth.ts`), which still accepts `?password=` as a manual-run fallback. The dispatcher already sends `Authorization: Bearer $CRON_SECRET` |
| Other (enterprise, mindy-launch, forecasts, access-codes) | 7 | |
| **Total** | **232** | 128 of them write or send |

## Callers that put the password in a URL

**Admin pages and components (the secret ends up in browser history and logs):**

- `src/app/admin/activation/page.tsx`
- `src/app/admin/codes/page.tsx`
- `src/app/admin/competition-health/page.tsx`
- `src/app/admin/customer-health/page.tsx`
- `src/app/admin/dashboard/page.tsx`
- `src/app/admin/data-inventory/page.tsx`
- `src/app/admin/feedback/page.tsx`
- `src/app/admin/launch-command-center/page.tsx`
- `src/app/admin/map-funnel/page.tsx`
- `src/app/admin/mi-accounts/page.tsx`
- `src/app/admin/observatory/page.tsx`
- `src/app/admin/platform-health/page.tsx`
- `src/app/admin/podcast-highlights/page.tsx`
- `src/app/admin/proposal-ab/page.tsx`
- `src/app/admin/rag-library/page.tsx`
- `src/app/admin/research/page.tsx`
- `src/app/admin/tool-health/page.tsx`
- `src/components/admin/MemberLookup.tsx`
- `src/components/admin/MetricTrends.tsx`

**Scripts (operator-run):**

- `scripts/clickthrough-agency-export.mjs`
- `scripts/ingest-coaching-calls.js`
- `scripts/ingest-proposal-template-corpus.js`
- `scripts/run-cta-backfill-prod.sh`
- `scripts/test-agency-resolver.js`
- `scripts/ingest-govcon-podcast.js (usage hint)`
- `scripts/README-import-forecasts.md (doc example)`

**Cron rows:** `20260921_strip_inline_cron_credentials.sql` already stripped 8 inline `?password=` from `cron_jobs.route`, and `scripts/audit-cron-route-credentials.mjs` guards it. Before the cron change, the executor should re-check: `SELECT job_name FROM cron_jobs WHERE route ILIKE '%password=%';` (expect 0).

**Docs:** about 75 doc/runbook lines show `?password=` examples. They get updated with the route they describe.

## Plan (one HIGH PR at a time, in this order)

1. **Shared helper + pages.** Add `requireAdminRequest(request)` in `src/lib/admin-identity.ts`, a thin wrapper over `verifyAdminAuth(request, request.headers.get('x-admin-password'))` that records `auth.method`. Move the 17 pages and 2 components to send `x-admin-password` (the house convention already used by dashboard, purchases and orbital). Routes keep accepting the query for now, so nothing breaks mid-sweep.
2. **Admin routes called by those pages.** Switch them to `requireAdminRequest` and refuse `?password=` with 400 (the #2845 pattern). Batches of about 10 routes per PR, highest-exposure first (pages operators open daily: dashboard, customer-health, data-inventory, platform-health).
3. **Remaining query-only admin routes,** in batches. This also replaces 111 plain `!==` compares with the timing-safe `verifyAdminPassword` path.
4. **Cron fallback.** Remove `?password=` from `authorizeCronRequest`, so manual runs use the `x-admin-password` header or the bearer. This is one helper change covering ~62 routes, after the `cron_jobs` re-check above. `src/lib/seo-health/auth.ts` already refuses `?password=` and can be the model.
5. **Scripts and docs.** Move the 5 scripts to the header and update the runbook examples.
6. **Ratchet.** A data-integrity gate that fails on a NEW `searchParams.get('password')` in a route (baseline = what's left), so the sweep can't regress.

Each step: tests that the header works, that `?password=` gets 400, and that a wrong or missing header gets 401; plus a caller update in the same PR. Steps 1–5 need Reviewer A plus a second reviewer.

## Appendix: routes

### Admin, query password only
- `/api/admin/abuse-report`
- `/api/admin/access-split`
- `/api/admin/activation`
- `/api/admin/ambassadors`
- `/api/admin/audit-log`
- `/api/admin/backfill-alerts`
- `/api/admin/backfill-client-alert-recipients`
- `/api/admin/backfill-flash-sale`
- `/api/admin/backfill-keywords`
- `/api/admin/backfill-pipeline-deadlines`
- `/api/admin/backfill-sam-extras`
- `/api/admin/backfill-stripe`
- `/api/admin/beta-conversion`
- `/api/admin/bq-health`
- `/api/admin/briefing-dead-letter`
- `/api/admin/briefing-rollout`
- `/api/admin/briefing-status`
- `/api/admin/build-budget-data`
- `/api/admin/build-pain-points`
- `/api/admin/build-psc-crosswalk`
- `/api/admin/build-recompete-data`
- `/api/admin/check-access`
- `/api/admin/churn-risk`
- `/api/admin/coach-activity`
- `/api/admin/competition-health`
- `/api/admin/create-muted-table`
- `/api/admin/create-sam-table`
- `/api/admin/cron-jobs`
- `/api/admin/cta-tagging`
- `/api/admin/customer-health`
- `/api/admin/dashboard`
- `/api/admin/data-health`
- `/api/admin/data-sources`
- `/api/admin/dau-wau-history`
- `/api/admin/debug-profile`
- `/api/admin/debug-sam-pipeline`
- `/api/admin/debug-snapshots`
- `/api/admin/delete-mindy-user`
- `/api/admin/demand-heatmap`
- `/api/admin/drain-signup-queue`
- `/api/admin/email-guard`
- `/api/admin/email-history`
- `/api/admin/enable-briefings-all`
- `/api/admin/engagement-metrics`
- `/api/admin/feature-usage`
- `/api/admin/feedback`
- `/api/admin/forecast-requests`
- `/api/admin/fpds-health`
- `/api/admin/generate-contractor-db-briefing`
- `/api/admin/generate-daily-brief`
- `/api/admin/generate-ma-briefing`
- `/api/admin/generate-recompete-briefing`
- `/api/admin/get-setup-link`
- `/api/admin/grant-briefings`
- `/api/admin/grant-briefings-all`
- `/api/admin/grant-team-access`
- `/api/admin/guardrail-status`
- `/api/admin/heal-pipeline-duplicates`
- `/api/admin/heal-pipeline-values`
- `/api/admin/heal-pursuit-attachments`
- `/api/admin/heal-pursuit-notice-ids`
- `/api/admin/hidden-match-status`
- `/api/admin/insight-engagement`
- `/api/admin/kv`
- `/api/admin/launch-manager-brief`
- `/api/admin/lazy-blueprint-zoom`
- `/api/admin/list-leads`
- `/api/admin/llm-cost`
- `/api/admin/map-funnel`
- `/api/admin/mcp-cohorts`
- `/api/admin/mcp-credit-test-email`
- `/api/admin/mcp-credits`
- `/api/admin/measure-description-backfill`
- `/api/admin/member-contract-wins`
- `/api/admin/metric-trends`
- `/api/admin/metrics-dashboard`
- `/api/admin/mi-account-setup`
- `/api/admin/mi-growth-brief`
- `/api/admin/mi-onboarding`
- `/api/admin/mint-test-session`
- `/api/admin/mrr-goal`
- `/api/admin/observatory`
- `/api/admin/onboarding-funnel`
- `/api/admin/outreach/contacts`
- `/api/admin/outreach/import`
- `/api/admin/outreach/notes`
- `/api/admin/outreach/tags`
- `/api/admin/partner-referrals`
- `/api/admin/platform-health`
- `/api/admin/podcast-highlights`
- `/api/admin/preflight-alerts`
- `/api/admin/proposal-ab`
- `/api/admin/proposal-funnel`
- `/api/admin/provision-team-workspace`
- `/api/admin/provisioning-health`
- `/api/admin/push-qualification-slack`
- `/api/admin/push-upgrade-intent-slack`
- `/api/admin/qualify-customers`
- `/api/admin/rag-library`
- `/api/admin/reembed-uei-capabilities`
- `/api/admin/refetch-pursuit-docs`
- `/api/admin/register-sow-crons`
- `/api/admin/research`
- `/api/admin/reset-to-new-user`
- `/api/admin/run-forecast-scraper`
- `/api/admin/sam-raw-sample`
- `/api/admin/sam-sync-status`
- `/api/admin/seed-canary-vault`
- `/api/admin/send-alert-invite`
- `/api/admin/send-all-briefings`
- `/api/admin/send-all-now`
- `/api/admin/send-live-briefing`
- `/api/admin/send-naics-reminder`
- `/api/admin/set-mindy-password`
- `/api/admin/set-user-profile`
- `/api/admin/setup-forecasts`
- `/api/admin/setup-sam-cache`
- `/api/admin/setup-stripe-cache`
- `/api/admin/signup-health`
- `/api/admin/stripe-lookup`
- `/api/admin/sync-access`
- `/api/admin/sync-agency-intel`
- `/api/admin/sync-fhc-members`
- `/api/admin/sync-recompete`
- `/api/admin/team-pools`
- `/api/admin/test-ai-briefing`
- `/api/admin/test-bid-target`
- `/api/admin/test-briefing`
- `/api/admin/test-sam-awards`
- `/api/admin/test-sam-cache`
- `/api/admin/test-sam-direct`
- `/api/admin/test-sam-entity`
- `/api/admin/test-sam-hierarchy`
- `/api/admin/test-sam-subaward`
- `/api/admin/test-usaspending`
- `/api/admin/test-weekly-briefing`
- `/api/admin/track-click-adoption`
- `/api/admin/trigger-alerts`
- `/api/admin/upgrade-intent`
- `/api/admin/user-audit`
- `/api/admin/user-breakdown`
- `/api/admin/user-health-scores`
- `/api/admin/verify-recompete-data`
- `/api/admin/zero-alert-diagnosis`

### Admin, query or header/session
- `/api/admin/align-treatment-types`
- `/api/admin/backfill-pop-state`
- `/api/admin/backfill-target-counts`
- `/api/admin/backfill-target-opp-counts`
- `/api/admin/classify-customers-v2`
- `/api/admin/data-inventory`
- `/api/admin/debug-coach-clients`
- `/api/admin/kv-health`
- `/api/admin/members`
- `/api/admin/send-profile-reminders`
- `/api/admin/sync-alert-profiles`
- `/api/admin/sync-naics-to-alerts`
- `/api/admin/test-market-intel-pipeline`
- `/api/admin/tool-health`
- `/api/admin/trigger-catchup-briefings`

### Cron
- `/api/cron/awards-build-worker`
- `/api/cron/awards-prune`
- `/api/cron/awards-refresh`
- `/api/cron/backfill-event-offices`
- `/api/cron/backfill-recipient-certs`
- `/api/cron/backfill-sam-attachments`
- `/api/cron/backfill-sam-descriptions`
- `/api/cron/backup-vault-files`
- `/api/cron/bootcamp-lifetime-offer`
- `/api/cron/bootcamp-rollout`
- `/api/cron/check-data-freshness`
- `/api/cron/check-provider-health`
- `/api/cron/daily-alerts`
- `/api/cron/data-invariants-watch`
- `/api/cron/db-health-watch`
- `/api/cron/dispatch`
- `/api/cron/dispatcher-watchdog`
- `/api/cron/doj-forecast-sync`
- `/api/cron/email-map-digest`
- `/api/cron/embed-user-capabilities`
- `/api/cron/epa-source-watch`
- `/api/cron/extract-sam-events`
- `/api/cron/fco-roster-watch`
- `/api/cron/founders-seats-refresh`
- `/api/cron/grant-mcp-pro-credits`
- `/api/cron/health-check`
- `/api/cron/hhs-forecast-sync`
- `/api/cron/indexnow-submit`
- `/api/cron/institute-gao-sync`
- `/api/cron/institute-legislation-sync`
- `/api/cron/mcp-autorecharge`
- `/api/cron/nasa-forecast-sync`
- `/api/cron/navy-source-watch`
- `/api/cron/nrc-source-watch`
- `/api/cron/onboarding-thin-rate`
- `/api/cron/precompute-opp-intel`
- `/api/cron/precompute-today-intel`
- `/api/cron/pursuit-changes`
- `/api/cron/rebuild-capability-profiles`
- `/api/cron/refresh-bq-rollups`
- `/api/cron/refresh-contracts`
- `/api/cron/refresh-dodaac-directory`
- `/api/cron/run-proposal-jobs`
- `/api/cron/sam-sync-watchdog`
- `/api/cron/send-weekly-fast`
- `/api/cron/seo-materialize`
- `/api/cron/seo-report`
- `/api/cron/snapshot-multisite`
- `/api/cron/ssa-forecast-sync`
- `/api/cron/ssa-source-watch`
- `/api/cron/sync-contractor-jobs`
- `/api/cron/sync-dibbs`
- `/api/cron/sync-dod-sbir`
- `/api/cron/sync-forecasts`
- `/api/cron/sync-gov-buyer-data`
- `/api/cron/sync-grants`
- `/api/cron/sync-sam-opportunities`
- `/api/cron/sync-stripe-cache`
- `/api/cron/sync-usaspending-awards`
- `/api/cron/throughput-digest`
- `/api/cron/trial-onboarding`
- `/api/cron/upgrade-drip`
- `/api/cron/warm-contractor-pages`
- `/api/cron/watch-key-accounts`
- `/api/cron/weekly-alerts`
- `/api/cron/zero-alert-nudge`

### Other
- `/api/access-codes`
- `/api/enterprise/change-history`
- `/api/enterprise/recompete-risk`
- `/api/enterprise/uei-financials`
- `/api/forecasts`
- `/api/mindy-launch/send-confirmation`
- `/api/mindy-launch/send-reminder`
