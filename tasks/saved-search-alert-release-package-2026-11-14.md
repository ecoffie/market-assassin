# Saved-search alert release package — method, aggregates, steps (Agent 3, 2026-11-14)

**Status: prepared, NOT approved.** `SAVED_SEARCH_OPEN_CANONICAL` stays off. No migration applied, no notice sent,
no watch modified.

> **Public summary only.** This repo is public. The full package has the per-watch tables, owner numbering, saved
> criteria, live per-watch counts, per-customer actions and unsent notice drafts. It now lives in private ops notes
> (`govcon-proposals/ops-notes/saved-search-alert-2043/`), moved there on 2026-12-05 at Reviewer B's request on
> #2043. This file keeps only the method, aggregate counts and release steps.

## 1. What the three changes fix (and why they barely overlap)

Three changes can each be reviewed and released separately:
- **#2043, alert parity** (flag-gated): changes how saved-search TEXT and AGENCY are read. The alert cron uses the
  Map's evaluator instead of the legacy substring matcher.
- **#2040 remediation**: fixes stored filter KEYS the cron ignores (multi set-aside, notice type, contract value, FSC).
- **C1 / #2045, agency matching.**

| | Watches | Owners |
|---|---|---|
| Changed by evaluator parity (#2043) | 36 | 21 |
| #2040 remediation (11 pause + 15 correct) | 26 | 17 |
| In both | 2 | — |
| **Any change (union)** | **60** | **34** |

**The overlap is not additive.** When one watch is touched by both PRs, each PR measured itself with the other's
filter still ignored. Rule: **every number quoted to a customer is measured on the merged code with both changes**, via
the prod preview (`?mode=preview&openEngine=canonical`), never from either PR alone.

**#2043 depends on #2040 for full parity.** The Map API, like the cron, does not read `setAsideMulti`. The parity
tests pass because both sides ignore that key. One meaning across Map and alerts needs #2040's key translation to land
first.

## 2. Combined impact: #2040 + #2043 together (aggregates)

**Method (read-only).** A local scratch merge of `main` + #2040 + #2043, never pushed. For each watch it runs the
Open horizon through the alert cron's exact query (`savedSearchOpenEvaluation`, 30-day posted window):
- **today**: legacy evaluator on the stored filters
- **#2043 only**: canonical evaluator on the stored filters
- **#2040 only**: legacy evaluator on #2040's corrected filters
- **both**: canonical evaluator on the corrected filters

"Coming Soon" (forecasts) is unchanged by both PRs. The forecast query reads only `q`, `agency`, `naics` and `state`,
which neither PR touches.

| Outcome after both | Watches |
|---|---|
| Paused (#2040) | 11 |
| Goes silent on Open | 3 |
| Expands, UNEXPECTED (held for a decision) | 3 |
| 0 → matches | 4 |
| More matches | 1 |
| Changed (gains and losses) | 12 |
| Narrower | 14 |
| No visible change | 7 |
| No visible change (Open off; Coming Soon only) | 5 |
| **Total** | **60** |

27 of the 34 owners have a customer-visible change. Notices to 2 owners are held until the unexpected expansions are
decided.

> ⚠️ **Offline-script figures are provisional** (#3029 items 5–6). `scripts/audit-saved-search-parity.ts` compares at
> most 2,000 ids per search, so it can call two different results identical. `scripts/eval-saved-search-relevance.ts`
> scores an unlabelled stratum as zero relevant, which biases its precision and recall. Do not put any figure from these
> scripts in a customer notice until both are fixed. Customer-facing numbers come only from the prod preview on the
> deployed code.

## 3. Release sequence (each step needs its own approval)

1. **#2040**: merge, then run its corrections: dry run → approval → write, with a per-record snapshot first.
2. **C1 / #2045**: after compatibility review and Eric's approval, merge and deploy. It narrows Map / MCP / Ask Mindy
   agency results immediately. With the #2043 flag off, alerts are unaffected.
3. **C2** (related-market presentation): decide before notices, so no owner gets a second notice.
4. **#2043**: merge (inert, flag off). Apply `20261114_saved_search_open_engine.sql` with the runner
   (`npm run migrate -- --go --only <file>`), then `db:check` the column.
5. **Prod preview** on the deployed code (`?mode=preview&openEngine=canonical`). Every changed watch must match the
   private recount within normal daily drift; re-investigate any outlier before notices. Regenerate notice numbers from
   this preview. ⚠️ Fix #3029 item 2 first: the preview's `openMatches` counts the capped 200-row window.
6. Resolve the held unexpected expansions: disclose, change the rule, or notify explicitly.
7. Send notices (drafts held privately), one per affected owner, only after step 5's numbers are final.
8. Flip `SAVED_SEARCH_OPEN_CANONICAL`. The first run per search re-baselines (stores matches as seen, sends nothing).

## 4. Rollback

| What changes | Snapshot before (read-only export, kept privately) | Rollback |
|---|---|---|
| Evaluator engine for all alerting searches (#2043 flag) | `id, last_seen_notice_ids, last_alerted_at, total_alerts_sent, open_engine` for every alerting search, right before the flip | Flag off → let the cron re-baseline (canonical → legacy, sends nothing) → optionally `supabase/rollbacks/20261114_saved_search_open_engine.down.sql`. That file is transactional and refuses while any enabled search is still canonical-written. |
| #2040 stored-filter corrections | Full `filters` JSON per watch | Restore the exact JSON per id |
| #2040 pauses | `alerts_enabled`, `alert_frequency` per watch | Re-enable per id (this restores whole-market alerts) |
| C1 agency matching | none (no data written) | Revert the PR and redeploy |
| Notices | n/a | Cannot be recalled. Send only after the preview numbers are final. |

**Roll back if any of these happens:**
- a transitioned search sends on day 1
- any owner's send volume spikes
- an existing search returns `search_needs_refinement`
- an owner reports missing notices that the Map shows
