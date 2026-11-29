# DoD transactions after July 2026: a source-side lag, plus a loader gap that will drop the backlog

**Status:** investigation note (read-only), 2026-11-29. Nothing was written to BigQuery or Supabase.

**Evidence sources:**
- the public USAspending API (the same `spending_by_transaction_count` call the ingest's completeness gate makes);
- the `bq-awards-ingest.yml` GitHub Actions run logs;
- Claude Local's warehouse counts relayed by Agent 4.

## 1. What was reported

Claude Local's warehouse counts of DoD transactions by action month:

| Month | Rows |
|---|---|
| 2026-07 | 286,264 |
| 2026-08 | 8,017 |
| 2026-09 | 652 |
| 2026-10 | 18 |
| 2026-11 | 33 |

The question was whether this is the normal 90-day DoD lag or a stalled loader.

## 2. The source has the same shape, so the warehouse mirrors USAspending

USAspending `POST /api/v2/search/spending_by_transaction_count/`, DoD awarding toptier, contracts + IDVs, read 2026-11-29 (about 8:30 PM ET):

| Action month | USAspending source | Warehouse (Claude Local) |
|---|---|---|
| 2026-06 | 339,354 | (OK in the gate: 336,680 = 99.2%) |
| 2026-07 | 287,929 | 286,264 (99.4%) |
| 2026-08 | **11,142** | 8,017 |
| 2026-09 | **652** | 652 |
| 2026-10 | (request failed; not measured) | 18 |

**USAspending itself has published only about 3% of a normal DoD month for August.** By the usual ~90-day DoD delay, August actions should mostly be public by now (Aug 31 + 90 days ≈ Nov 29). The publication delay is currently about **4 months**, not 3.

DoD's dense frontier measured by the weekly ingest:

| Run (UTC) | DoD dense frontier |
|---|---|
| 2026-09-23 | 2026-06-21 |
| 2026-10-18 | 2026-06-28 |
| 2026-10-25 | 2026-07-19 |
| 2026-11-01 | 2026-07-26 |
| 2026-11-08 | 2026-07-26 |
| 2026-11-15 | 2026-07-26 |
| 2026-11-22 | 2026-07-26 |

The frontier hasn't moved in four weeks, and those windows still reached back to 2026-07-12. **So the loader didn't stall: the source stopped advancing for DoD.**

Why USAspending stopped advancing (FPDS release, a DoD process change, or the fiscal-year rollover) isn't established here. Don't guess it in customer copy.

The roughly 3,100-row gap in August between source and warehouse is the small loader issue in §3.

## 3. The loader gap that WILL lose data once DoD resumes

`src/lib/awards-ingest/ingest-window.ts` starts each weekly window at the earlier of two values:
- global `MAX(action_date)` − 100 days, and
- DoD frontier − 14 days.

The DoD term may move the start back at most **21 days** (`MAX_LAGGARD_EXTENSION_DAYS`). Beyond that it's reported as `cappedLaggards` and **not re-pulled**.

The 2026-11-22 run log shows it:

```
WARNING: laggard cohort(s) 097 end more than 21 days before the weekly window — NOT re-pulled here
DoD (097) dense frontier: 2026-07-26 · window anchor: global
planned pull window: action_date 2026-08-05 → 2026-11-22
```

What happens next, every week:
- The window start moves forward 7 days while DoD's frontier sits at 2026-07-26.
- When USAspending publishes the DoD backlog, every DoD action dated before that week's start (2026-07-27 onward, eventually all of August and September) falls **outside every future weekly window**. It never loads.
- It's the same mechanism that caused the January–May 2026 hole (1.2M DoD rows, repaired by the `repull_window` backfill on 2026-10-04).
- The run still ends **green**. The cap is only a log line, so nobody is told.
- The ~3,100 missing August rows are the first symptom: DoD actions dated Aug 1–4, published after the Nov 15 run, fell before the Nov 22 window's start (Aug 5).

## 4. Proposal

### Code (draft PR next, after review of this note)

1. **Laggard catch-up pull:** when a cohort is capped, make a second, **DoD-only** bulk download for `[frontier − 14 days, window start − 1 day]` (the bulk API takes an `agencies` filter).
   - Its size is bounded by what USAspending has actually published late. That's about 3K rows today, and a full DoD month (~350K) when the backlog lands, which is well inside the workflow's poll budget.
   - It's MERGEd through the same identity-asserted transaction.
2. **Make the cap loud:** if a capped cohort remains after the catch-up (for example, the catch-up itself failed), end the run with a non-zero status, and record a `data_sources` debt row the admin inventory shows.
3. **Customer-facing honesty** (Agent 1's surfaces): award answers for recent DoD activity should carry the cohort frontier ("DoD awards after late July 2026 are not yet published by USAspending").
   - The no-date rule applies to claim text, so the wording must avoid a literal date in quotable claims. Agent 1 to word it.
   - `cohort-completeness.ts` already computes the frontier.

### Operational (Eric's approval; production BigQuery write)

4. Until (1) ships, run the existing backfill from the frontier each week after the scheduled ingest:
   - command: `npx tsx scripts/ingest-usaspending-awards.ts --from=2026-07-12` (dry run, eyeball), then `--apply`;
   - this is the `repull_window` step in `bq-awards-idv-migration.yml`, or a `workflow_dispatch` of the ingest with `--from`;
   - today it moves a few thousand rows.

## 5. Read-only checks for Claude Local (to confirm §3 before the code PR)

```sql
-- C1. DoD rows by week around the frontier (the dense-frontier input)
SELECT DATE_TRUNC(action_date, WEEK(MONDAY)) AS wk, COUNT(*) AS n
FROM `market-assasin.usaspending.awards`
WHERE awarding_agency_code = '097' AND action_date BETWEEN '2026-07-01' AND '2026-09-30'
GROUP BY 1 ORDER BY 1;

-- C2. DoD rows dated Aug 1–4 (the first rows the capped window cannot reach)
SELECT action_date, COUNT(*) FROM `market-assasin.usaspending.awards`
WHERE awarding_agency_code = '097' AND action_date BETWEEN '2026-08-01' AND '2026-08-04'
GROUP BY 1 ORDER BY 1;
```

Compare C2 with USAspending's count for the same days. A shortfall there confirms §3.

The source counts (same API, read 2026-11-29) split August into the two sides of the Nov 22 window start:

| DoD action dates | USAspending source |
|---|---|
| 2026-07-27 → 07-31 | 5,258 |
| 2026-08-01 → 08-04 (before the Nov 22 window start) | **2,217** |
| 2026-08-05 → 08-31 | 8,925 |

The warehouse's August total of 8,017 sits below the 8,925 for Aug 5–31 alone. That fits the window: Aug 1–4 should be close to absent (C2 will show it), and the rest was published after the Nov 22 run.
