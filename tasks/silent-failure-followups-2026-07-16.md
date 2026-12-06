# Silent-failure sweep — open follow-ups (2026-07-16)

## TL;DR

One session that started as "build a migration runner" turned up **four separate systems that were failing silently and reporting success**. All four are the same shape: *a failure rendered as a legitimate-looking value* — `Success. No rows returned`, `0 row(s)`, `fetchedAll = true`, `OK`.

The repairs are merged. **This doc is the part that is NOT done.** Same class as [`smart-profile-dead-table-findings.md`](./smart-profile-dead-table-findings.md) (2026-07-11) — a missing table returns `{ data: null, error }` rather than throwing, so everything downstream degrades quietly.

Every number below was checked against the live DB on 2026-07-16, not inferred.

---

## Open items, ranked

### 1. ✅ ~~The recompete cron is failing on 18% of NAICS~~ — CLEARED (verified 2026-07-18)

**Resolved.** Live `recompete_naics_sync` on 2026-07-18 (last run 19:29 UTC): `ok` 454, `empty` 23 (legitimately no recompetes), **`error` 0**. All 477 NAICS attempted, zero in error state. The 2026-07-16 cluster was a transient (one run's USASpending fetches died together ~16s apart); the retry queue rotated + healed them exactly as predicted below — no persistent bug.

Instrumentation gap closed anyway so the *next* transient is diagnosable: the catch in `sync-recompete-contracts/route.ts` now unwraps `error.cause` (code/errno) and any HTTP status into the recorded message, instead of logging the bare useless `fetch failed`. Purely additive; can only prove out on a future failure.

**Re-verified and closed 2026-12-06 (Q8, Release Bay ruling).** `main` now has all three safeguards: the catch records `error.cause` (#380), transient USASpending page requests are retried, and a failed shard returns HTTP 500 instead of a silent partial. A read-only check of `recompete_naics_sync` found 478 NAICS states: `ok` 456, `empty` 21, `error` 0 (no fetch failures). One row carries a legacy invalid NAICS value; that is data hygiene, not this bug. Nothing further to do here.

<details><summary>Original 2026-07-16 finding (kept for context)</summary>

`recompete_naics_sync`, live:

| last_result | count |
|---|---|
| `ok` | 64 |
| `error` | 14 |
| **attempted so far** | **78 of 477** |

Of the 14 errors:
- **1 is stale** — `541512: existing-row read failed: Bad Request` @ 22:25, the `.in()` URL overflow fixed by #297 (merged 02:44). It will clear on its next attempt; the queue self-heals by design.
- **13 are `fetch failed`** — and they are **clustered, not random**: six consecutive NAICS at 02:25:52 → 02:27:31, roughly 16s apart, every one failing. Two more at 00:27. That pattern says an entire run's fetches died together (USASpending down / rate-limiting / timeout), not flaky individual calls.

**Why it matters:** those NAICS keep stale rows and log zero changes. The queue rotates them to the back and retries, so this is *self-healing but silently lossy* — nothing escalates if it never succeeds.

**The real blocker: the error message is useless.** `fetch failed` is Node/undici's generic wrapper; the actual reason lives in `error.cause`, which the route discards. **Next step:** log `error.cause` (and any HTTP status) in the catch in `src/app/api/cron/sync-recompete-contracts/route.ts`, let one cycle run, then diagnose. Do not guess at rate-limiting before the cause is visible.

**Effort:** small change, then wait one cycle.

</details>

---

### 2. 🟠 PR #310 — the silent-zero push gate — unmerged

The only change from this session that **prevents** the next occurrence instead of fixing the last one. Adds rule 2 to `scripts/audit-supabase-errors.mjs`: a `{ count }` bound without `{ error }`, so a failed query's `count=null` becomes `0` via `count ?? 0`.

Runs as **step 3/6 of `.githooks/pre-push`** — fires without being invoked.

**Next step:** review + merge.

---

### 3. 🟠 155 grandfathered audit findings — gated, NOT fixed

Baselined so only *new* ones block: **77 swallowed-error** (rule 1, after #311 + the `.mjs` widening) and **78 silent-zero** (rule 2, PR #310). They are still there. Most are probably benign; some are probably real.

**The finding that matters most:** ✅ **FIXED 2026-07-28** — the two sites whose own comments said they were *fixed* while still being violations now genuinely bind + surface the error:

| site | its comment | fix |
|---|---|---|
| `admin/dashboard` getSowCatalogStats | *"With `count \|\| 0` below, all 8 of these silently rendered 0"* | `headCount` now binds `{ count, error }`, logs + returns `null` on error (rendered "unknown", never a fake 0); percentages/complete go null when an operand is null |
| `admin/mrr-goal:210` | *"`count \|\| 0` below was silently reporting 0 sends"* | both counts bind `{ count, error }`, log on error, only assign on success |

Both had been repaired by routing around the **specific cause** (the replica 400s every HEAD — see memory `supabase-read-replica-gotchas`) while leaving the **class** intact. Now the class is closed at these 2 sites; the audit baseline dropped 95→93 as a result. The rest of the silent-zero 78 are overwhelmingly cosmetic admin-display figures (triaged 2026-07-28: none of the count-null sites gate a write/skip/cap — the `=== 0`/`.slice()` hits are all on array `.length`, not the count vars). Drive the baseline down opportunistically; no bulk edit.

**Next step:** triage the silent-zero 78 by the only question that matters — *is the zero load-bearing?* A displayed figure is cosmetic; a zero that drives a decision (`if (n === 0) skip`, `fetchedAll`, a cap check) is a live bug. Drive the baseline down; don't bulk-edit.

---

### 4. 🟠 The 128 baselined migrations are an ASSUMPTION, never verified

`schema_migrations` = 138 rows: **10 actually executed** by the runner, **128 `baselined = TRUE`**.

`baselined = TRUE` means *"adopted as history"* — a claim that the file ran, **not evidence**. Baseline executed no SQL. The whole reason `--except` exists is that this assumption was already proven false once: 10 migrations had never been applied, leaving 16 tables missing that live code was querying.

> **A clean `npm run migrate:status` means the LEDGER is consistent — NOT that the schema is complete.**

**If a table or column turns up missing later, suspect a baselined migration first.** Do not re-run it; write a new migration (the correct way to repair drift).

**Near-miss worth recording:** during this write-up I flagged `grouped_synthetic` as a missing column and was **wrong** — it's a *value* of `quality_flag`, not a column. That migration is fine. The lesson isn't "the ledger is broken," it's that this is now the *first* place to suspect, and suspicion must be checked before it's reported.

**Next step:** none required. Recorded so the assumption is visible instead of forgotten. Optional: a script that verifies each baselined migration's objects actually exist.

---

### 5. 🟡 `NEXT_PUBLIC_SUPABASE_URL` has a trailing newline

Resolves to **41 chars ending in `\n`**; the real URL is 40. Present in **both `.env.local` and Vercel** (Production).

Harmless *today* only because WHATWG URL parsing strips control characters — which is why nothing has broken. It is a latent landmine for any string comparison, cache key, or log line built from it. This is the exact gotcha the global CLAUDE.md warns about (`printf`, not `echo`, when setting env values).

**Next step:** re-set it with `printf 'https://krpyelfrbicmvsmwovti.supabase.co' | vercel env add NEXT_PUBLIC_SUPABASE_URL production`, fix the `.env.local` line, redeploy so the build picks it up.

---

### 6. ✅ ~~Rule 1 excludes `admin/`, `cron/`, `scripts/`~~ — DONE by #311 (another session)

Closed while this doc was being written. **#311** widened rule 1's scope and did it better than planned: it found that `SCAN_ROOTS` never walked `scripts/` **at all**, so dropping the `EXCLUDE` alone — the fix I was going to make — **would have changed nothing**. It also surfaced a scar I hadn't seen: `cron/snapshot-metrics` recorded a fabricated `0` for **nine days** (07-07 → 07-15, 190 emails erased).

**Still open, small:** #311 widened the *directories* but the walk matched only `.ts`/`.tsx`, so every `scripts/*.mjs` stayed invisible — blind a third way. PR #310 adds `.mjs` and surfaces 3 real swallowed-error sites rule 1 could never have seen:

```
scripts/e2e-paid-mfa-gate.mjs:91              (user_profiles)
scripts/populate-dodaac-directory.mjs:74      (dodaac_directory)
scripts/proposal-finetune/build-training-data.mjs:145 (mindy_rag_documents)
```

They're baselined, not fixed.

**Note:** rule 1's docstring still describes the pre-#311 behaviour ("Admin/cron/scripts are excluded…", "the 15 pre-existing sites") — both now stale. Worth a cleanup pass.

---

## Done this session (context for the above)

| # | what | verified how |
|---|---|---|
| #297 | `.in()` URL overflow — the change log could never run for any NAICS >500 contracts (`541512`, `236220`, `541611`, `541715`) | drove the real prod endpoint: `541614` synced **518 rows, 0 failures**; change log now has **32 rows**, was 0 |
| #298 | `npm run demo:reset` — one command for the 7-times-in-25-days reset loop | dry-run against the real demo account |
| #300 | migration runner + **3 months of drift repaired**: 10 migrations never applied, **16 tables missing** that live code queried | live DB **and** PostgREST: 16/16 present; `sam_sync_runs` 11→17 cols; `user_notification_settings` 69→70 |
| #307 | reset script: silent zero **cancelled the delete**; 8 of 23 tables never ran; `opportunity_shares` keys on `sharer_email` and had **never** been cleaned | dry-run: all 16 real tables report true counts |
| #308 | `federal-contacts`: unknown count made the API claim *"we fetched everything"* and report a partial page as complete | truth table; **behavior NOT verified on prod** — endpoint is 401 auth-gated and the null-count path can't be induced |
| #280 | closed — 129,281 real rows now carry an incumbent UEI (was 93 of 9,481 = 0.98%). The 9,388 without one are all explicitly `quality_flag`-quarantined | live DB |
| #309 | (another session) `drain-cta-tags` / `drain-seo-enrich`: a null count means UNKNOWN, not zero | — |
| #311 | (another session) audit stops skipping `admin/`, `cron/`, `scripts/` — see item 6 | — |

**Two sessions were fixing this class in parallel tonight** and neither knew. #310 was originally branched off older `main` and would have **reverted** #311 and #309; it's been rebuilt on top of them. Worth checking `git log origin/main` before assuming a branch is current.

## The pattern, stated once

Four systems, one root cause: **a failure that renders as a plausible value.**

- `Success. No rows returned` → the migration rolled back, or was never pasted
- `0 row(s)` → the table doesn't exist
- `fetchedAll = true` → we have no idea how many rows there are
- `OK — no findings` → the file is in an excluded directory

Each was fixed at the callsite before. Each came back. **The gate (#310) is the only version of this that stops recurring** — everything else in the table above is a repair, not a prevention.

---

## Occurrence #2 of the SAME class — a backfill stamped a fallback sentinel on a transient error (2026-07-26)

Same shape as everything above: **a failure rendered as a legitimate-looking result.** This one is a
NEW sub-class the #310 gate is structurally blind to, so it is written as a RULE (a line-scan can't
catch it — see below).

**What happened.** `scripts/backfill-recompete-map-latlng.ts` recovers each recompete contract's real
city from its task orders (BigQuery, via `getTaskOrders`), stamping `map_loc_source='task_order_city'`
(real city found) or `'state_approx'` (genuinely no task-order city → honest state-centroid fallback).
Mid-drain the **BigQuery daily quota was exhausted** (`Custom quota exceeded for QueryUsagePerDay`).
`getTaskOrders` returns `{ grounded:false, reason:'query_error' }` on a BQ error — the SAME
`grounded:false` shape as a genuine empty (`reason:'no_task_orders'`). The caller
(`resolveRecompeteMapLoc`) branched only on `grounded`, so it stamped **`state_approx` on the errored
lookups** exactly as if the contract had no task orders. ~70K contracts that HAD a real city got the
honest-fallback flag, and the drain reported **"0 failed"** the whole time.

Measured DB state 2026-07-26: 134,177 clean rows — 18,369 `task_order_city` (17%, real city) vs a DRY
sample's 88.7% real-city rate → ~70K of the 89,118 `state_approx` are quota casualties. The resumable
cursor skips stamped rows, so a plain re-run can't fix them.

**The fix (merged this branch, PR `fix/recompete-backfill-fail-loud`):**
- `resolveRecompeteMapLoc` now **THROWS `TaskOrderLookupError` when `reason==='query_error'`** (a
  transient BQ error) → the worker's catch counts it `failed` and **leaves the row NULL** for the next
  run to retry. A genuine empty (`no_task_orders` / `no_incumbent_uei` / `no_piid` /
  `collapsed_vehicle_piid`) still stamps `state_approx`. `getTaskOrders`' own "never throws, degrade to
  ceiling" contract is UNCHANGED (the drawer UI relies on it) — the discriminator was already there in
  `reason`; the caller just wasn't reading it.
- Report is LOUD: a nonzero quota-failure count prints a `🚨` line telling the operator to stop + wait
  for quota if it's high.
- `--reset-approx` (DRY by default, `--go` to write) NULLs `map_loc_source` on every `state_approx` row
  so the fixed drain re-derives them. `task_order_city` rows are LEFT INTACT. `map_lat/map_lng` are not
  touched (state_approx kept the existing centroid; only the flag was ever stamped). **DRY count:
  89,118 to NULL, 18,369 task_order_city intact.**
- Unit test proves both directions: `query_error → throws (row left NULL)`, genuine-empty →
  `state_approx`.

**⚠️ Eric approves the reset write; run the drain only after BQ quota is back.**

### The RULE (why there's no gate for it)

> **A bulk backfill MUST distinguish a transient/quota ERROR (throw → retry, never stamp) from a
> genuine empty result (stamp the fallback). An errored lookup recorded as a real result is data
> corruption — the same class as the value-range false-sentinel (occurrence #1).**

The #310 gate (`audit-supabase-errors.mjs`) can't catch this: there is no swallowed `{ error }` and no
`count ?? 0`. The failure is a *semantic* collapse — a `{ grounded:false }` union whose `reason` field
carries the error-vs-empty discriminator, and the bug is failing to branch on it. A line-scan can't
know that `reason:'query_error'` is fatal while `reason:'no_task_orders'` is fine. So the prevention is
this written rule + the fail-loud test that ships with the fix. When you write ANY drain that calls an
external lookup returning a "not grounded / no data" shape, check whether that shape also encodes
*errored* — and if so, THROW on the error path, never stamp.

---

### 4. ✅ The SAME outage poisoned the response CACHE — empty `[]` cached for 7 days (fixed 2026-07-26)

The fail-loud fix (#492) stopped the drain from *stamping* `state_approx` on a BQ error — but the
recovery re-drain STILL returned 0 real cities. Root cause was one layer down: **`withCache` cached the
degraded empty result.** During the quota outage, `getTaskOrders` → `fetchTaskOrderRows` returned `[]`
(or a degraded lookup did), and `withCache`'s guard `fresh !== null && fresh !== undefined` let a
**truthy empty array through** — so `[]` was written to `mcp_external_cache` (`api_type =
recompete:task-orders`) for the full 7-day TTL. The re-drain then read the cached `[]` and never
re-queried a now-healthy BQ.

**Proof it was the cache, not the data:** BQ directly returned real task-order cities for the very rows
the drain reported empty — 24/26 (92%) of a delivery-order sample, and 4/10 of the front-of-queue rows
(Seattle, Arlington, Bridgeport, Washington). One front row (`19AQMM18F0725`) was even cached CORRECTLY
with 9 Seattle rows, proving the pipeline (join → geocode `precision=city` → `pickDominantCity`) all
work; the misses were cached empties.

**Fix (two parts):**
1. `src/lib/mcp/external-cache.ts` `withCache` — added `isEmptyResult()`; an empty array/object/null is
   now NEVER cached (it's cheap to recompute and is the exact shape a transient failure produces). This
   also makes the code match its own comment, which already CLAIMED "only truthy payloads are cached."
2. `scripts/purge-recompete-taskorder-cache.ts` — one-time purge of the 24,515 poisoned
   `recompete:task-orders` entries so the re-drain fetches fresh. Reversible (cache regenerates).

**Lesson (add to the pattern):** "treat error as empty" has a SECOND hiding place beyond the drain's
stamp — the **cache**. A cache that stores empties turns a transient upstream blip into a 7-day-sticky
wrong answer, and it's invisible because the cache read looks identical to a real hit. Rule: **never
cache an empty result from a fallible upstream.** `[].length === 0` is truthy — a `!== null` guard does
NOT exclude it.
