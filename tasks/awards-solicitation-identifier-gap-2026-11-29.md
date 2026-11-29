# `awards.solicitation_identifier` is empty before 2026: never backfilled, not missing at the source

**Status:** investigation note (read-only), 2026-11-29. Nothing was written.

**Evidence sources:**
- the `bq-awards-idv-migration.yml` and `bq-awards-ingest.yml` run logs (GitHub Actions);
- `tasks/idv-vehicle-foundation/` (README, PRODUCTION-LEDGER);
- Claude Local's fill rates relayed by Agent 4.

**Why it matters:** the outcome loop (#2625 §9) joins pursuits to awards on the solicitation number. The warehouse join reaches 19% of pursuits (DoD 0.5%) because this column is empty for most rows.

## 1. What was reported

`awards.solicitation_identifier`:
- is 0% filled for every 2024–2025 transaction;
- appears from January 2026, at 20–30% for civilian and 6–26% for DoD per month;
- dips in May 2026 (1.1% civilian, 0.4% DoD).

## 2. Cause: the column is one of the 7 IDV identity columns, and only some windows were re-loaded after it was added

`solicitation_identifier` is in `IDV_IDENTITY_COLUMNS` (`src/lib/awards-ingest/awards-schema.ts`). The DDL that added the 7 columns ran on **2026-10-04** (`bq-awards-idv-migration.yml`, step `ddl`).

A row has a value only if some load wrote it **after** that DDL:

| Action dates | Written after the DDL by | Identity columns |
|---|---|---|
| ≤ 2026-01-19 (all of 2024–2025) | nothing | **NULL**: the per-FY step `idv_fy_backfill` (FY2016–2025) **never ran** |
| 2026-01-20 → 2026-03-21 | `repull_window`, 2026-10-04 14:07 UTC, all award types, 1,177,309 txns | written |
| 2026-03-22 → 2026-05-03 | `repull_window`, 2026-10-04 15:24 UTC, all award types, 813,220 txns | written |
| 2026-05-04 → about 06-13 | nothing: the first post-DDL weekly run (2026-10-11) failed, and 10-18 started at **2026-06-14** | **mostly NULL**: this is the May dip |
| ≥ about 2026-06-14 | the weekly MERGE (writes identity columns since the DDL) | written |

The 2026-01 and 2026-06 boundaries line up with the reported fill rates exactly.

**The column exists in the source files for older years too.** `load-to-bq.sh` loads all archive files (FY2015 onward) under one shared 297-column header, and `build-derived.sql` selects `solicitation_identifier` from it. How often older rows carry a VALUE isn't measured here (the dry-run ingest downloads nothing). The first approved re-pull window answers it before the next. The empty years were never re-loaded with the column.

The 20–30% fill **within** covered months is a separate question: how often USAspending itself has a value. That's measured in §4 (C2), not assumed.

## 3. Can it be backfilled? Yes, with the tooling that already exists

Two options, both production BigQuery writes, so both need Eric's approval:

1. **The full archive rebuild** (`load-to-bq.sh` → `build-derived.sql`). It already selects the identity columns.
   - It now refuses conflicting duplicates and collapses identical ones (#2656). It rolls nothing back thanks to its stale-archive guard, but it's the heavy path: a fresh full archive, about 137 GB raw.
2. **Windowed re-pulls through the existing `repull_window` step:**
   - May 4 → Jun 13, 2026 (the dip): one run, about 0.7M txns at recent monthly volumes.
   - FY2025, then FY2024 (what #2625 needs first): about 4–5M txns per FY. Monthly or quarterly windows keep each run inside the 90-minute poll budget, which handled 1.18M txns in about 70 minutes on 2026-10-04.
   - The `idv_fy_backfill` step is **IDV-only** (`--idv-only`), so it does **not** fill contract-award rows. Use `repull_window` (all award types) for those.

**Recommended order:** May dip first (small, removes the 2026 hole), then FY2025, then FY2024. Each step: dry run → Eric's go → apply → read-only fill check (§4).

## 4. Read-only checks for Claude Local

```sql
-- C1. Fill by action month, split DoD / civilian (confirms the table in §2)
SELECT FORMAT_DATE('%Y-%m', action_date) AS m,
       awarding_agency_code = '097' AS dod,
       COUNT(*) AS n,
       ROUND(100 * COUNTIF(solicitation_identifier IS NOT NULL) / COUNT(*), 1) AS pct_filled
FROM `market-assasin.usaspending.awards`
WHERE action_date >= '2025-07-01'
GROUP BY 1, 2 ORDER BY 1, 2;

-- C2. Source fill inside a covered window: of the rows the 2026-10-04 re-pull wrote, how many had a value at all?
--     (If ~25% here too, the in-window rate is USAspending's own fill, not a load defect.)
SELECT award_or_idv_flag, COUNT(*) AS n,
       ROUND(100 * COUNTIF(solicitation_identifier IS NOT NULL) / COUNT(*), 1) AS pct
FROM `market-assasin.usaspending.awards`
WHERE action_date BETWEEN '2026-02-01' AND '2026-02-28'
GROUP BY 1;
```

## 5. Effect on #2625

The PRD's step 1 stands: the SAM Award Notice join (solicitation number 100% filled) is the primary link, and the warehouse is corroboration only where the identifier exists. The backfill in §3 raises the warehouse share, but the PRD doesn't depend on it.
