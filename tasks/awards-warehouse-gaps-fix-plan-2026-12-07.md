# Awards warehouse gaps: fix plan (2026-12-07)

**For:** Max (release coordinator), to sequence and assign. **From:** the GovCon-Bench session.
**Status:** plan only. Nothing was queried or written. Every item below that writes production BigQuery
needs Eric's explicit approval and goes through review (HIGH: bulk writes / schema).

Why now: the GovCon-Bench recompete-timing test (T6) and the outcome loop both read
`market-assasin.usaspending.awards`. The gaps below make recent DoD numbers low and block
"end date as it stood" timing at fleet scale. Sources are the existing notes in `tasks/`; read them,
don't re-derive.

## Status check first (read-only, one cheap pass)

Several notes are dated before later merges. Before anyone builds, confirm current state with the
read-only SQL already written in each note (Claude Local or a reviewer, dry-run first):

| Item | Note's last status | What changed on `main` since | Confirm with |
|---|---|---|---|
| A. DoD laggard catch-up | proposed 2026-11-29 | `ingest-window.ts` now has `MAX_LAGGARD_CATCHUP_DAYS = 120` + `LAGGARD_AGENCY_FILTERS` (catch-up rule, "uncovered → non-green") | Is it wired into the weekly workflow, and did the last runs pull DoD Aug–Nov? C1/C2 in `awards-dod-publication-lag-2026-11-29.md` §5 |
| B. Completeness hard gate | "built, not merged" (2026-10-04) | `completeness-gate.ts`, `completeness-gate-run.ts`, `scripts/awards-completeness-gate.ts` exist on `main` | Does the weekly run fail (not just warn) on a historical-month hole? |
| C. Duplicate `txn_id` rows | open (2026-11-28) | read-side guards only (`find_capable_contractors`, #2616) | step 1 SQL in `awards-warehouse-duplicate-txn-2026-11-28.md` |
| D. `solicitation_identifier` empty before 2026 | open (2026-11-29) | none known | C1 in `awards-solicitation-identifier-gap-2026-11-29.md` §4 |

## Work items, in order

### 1. DoD backlog must not be lost (A + B). Highest priority.
- USAspending had published ~3% of a normal DoD month for Aug 2026 at last check; the DoD frontier sat at
  2026-07-26 for four weekly runs. When the backlog lands, a capped window drops it silently
  (same mechanism as the Jan–May 2026 1.2M-row hole).
- Done = the catch-up runs every week for capped cohorts, a cohort it can't cover ends the run non-green
  and writes a `data_sources` debt row, and a read-only check shows DoD Aug–Nov counts tracking USAspending.
- Until confirmed: the weekly `--from=2026-07-12` backfill in the note's §4 step 4 (Eric's approval).

### 2. Customer honesty for recent DoD
- Award answers about recent DoD activity say the data is not yet published past the cohort frontier
  (`cohort-completeness.ts` already computes it). Wording by Agent 1; no literal date in quotable claims.
- Unknown is never zero: a recent DoD month must never read as "no awards".

### 3. Duplicate transactions (C)
- Size it, find the load path, key the MERGE on `txn_id`, dry-run a de-duplication with row counts,
  then rebuild `recipients`, `players_naics_recipients`, `top_contractors_by_dimension`.

### 4. `solicitation_identifier` backfill (D)
- Note's order: May 4 → Jun 13, 2026 dip first (~0.7M txns), then FY2025, then FY2024, via `repull_window`
  (all award types; `idv_fy_backfill` is IDV-only). Each: dry run → Eric's go → apply → fill check.
- Unblocks the pursuit ↔ award join (19% of pursuits today, DoD 0.5%).

### 5. NEW: per-modification potential end date and IDV ordering end
- `awards` keeps `pop_end_date` (current end) per transaction but not
  `period_of_performance_potential_end_date` or `ordering_period_end_date`. Both are in the source files.
- Needed for recompete timing at fleet scale (how the option end moved over time; IDV ordering windows).
- Additive columns through `src/lib/awards-ingest/awards-schema.ts` (all four writers + parity test, so the
  full rebuild can't drop them), then backfill with the same windowed `repull_window` runs as item 4 —
  do items 4 and 5 in the same passes to pay the re-pull once.
- Schema change + bulk write: HIGH. Wait for the T6 result (below) before prioritising it above 3.

## Evidence that motivates item 5 (GovCon-Bench T6, in progress)
First cut on 82 hand-confirmed recompetes (ledger `docs/benchmarks/GOVCON-BENCH-LEDGER.md`, T6): the follow-on
starts a median 0 days from the recorded end, 66% within 30 days, but that end already includes every
extension (hindsight). The proper test (end date as it stood 90/180/365 days earlier, from public
USAspending modification files, `scripts/incumbent-eval/timing-history.mts`) is running now. If it shows the
as-of end date predicts the follow-on start, the recompete map should time on it, which needs item 5's
history at fleet scale (current end is already there; potential end is not).

## Owners (proposed; Max to confirm)
- Items 1, 3, 4, 5: awards loader lane (`scripts/usaspending-ingest/`, `src/lib/awards-ingest/`).
- Item 2: Agent 1 (customer surfaces).
- Read-only status checks: Claude Local / a reviewer.
- Approvals: Eric for every production write and the schema change; two reviewers for HIGH.
