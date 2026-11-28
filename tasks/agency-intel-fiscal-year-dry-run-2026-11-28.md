# Agency intelligence: `getFullYear()` vs federal fiscal year (dry run, no code change)

**Status:** proposal for Agent 4 / Eric. Code analysis only. No rows were written and no code is changed by this note.
**Context:** #2618 / #2619 moved the award-warehouse READ windows to the shared `currentFederalFiscalYear()`. The `agency-intelligence` sites below were left alone because they WRITE stored rows (`agency_intelligence`, upsert on `agency_name, intelligence_type, title`).
**When they run:** only from the manual admin route `src/app/api/admin/sync-agency-intel/route.ts`; there's no cron. Nothing changes in storage until someone triggers a sync.

## The finding: "→ federal FY" is not one rule here

On 2026-11-28, `new Date().getFullYear()` = **2026**, `currentFederalFiscalYear()` = **2027**, and `lastCompleteFiscalYear()` = **2025** by its own definition (`src/lib/mrr/section-12-rule-of-two.ts`: calendar year − 1, allowing DoD's 90-day reporting lag).

| Site | What the year does | Today (2026) | If switched to federal FY (2027) | Recommendation |
|---|---|---|---|---|
| `fetchers/usaspending.ts:109` (NAICS spending) | Query window `FY-1-10-01 … FY-09-30`; also stamped `fiscal_year` and the title | FY2026 = Oct 2025–Sep 2026, a **complete** year (coincidence of the Oct–Dec calendar). From Jan to Sep the same code queries a **partial** year. | FY2027 = ~2 months of data: **much smaller numbers** stored as "FY2027 spending". New titles mean **new rows** beside FY2026 (the upsert key includes the title). | Use **`lastCompleteFiscalYear()`** for spending patterns (or label explicitly "FY to date"). Never the current FY for a pattern. |
| `fetchers/usaspending.ts:57` (agency patterns, `toptier_agencies`) | **Label only.** The endpoint returns USAspending's own current-FY figures; `fiscalYear` only names the row `FY{n} Contract Spending: …` | Rows labelled **FY2026**, but since Oct 1 the endpoint reports **FY2027**, so the label is wrong | Label FY2027 = correct | **`currentFederalFiscalYear()`**, a label fix. New titles mean new rows; old FY2026 rows remain (decide: keep as history or mark stale). |
| `fetchers/it-dashboard.ts:114, 177` | Stamps `fiscal_year` on current IT investments (label) | 2026 | 2027 | **`currentFederalFiscalYear()`** (label). Same new-row caveat if the title includes the year (it doesn't here, so it's an in-place update of `fiscal_year`). |
| `fetchers/govinfo.ts:282` (GAO, quarantined) | Default only; the fetcher returns `[]` unless `allowLegacyGovInfo` | n/a | n/a | No change needed (quarantined). |
| `fetchers/govinfo.ts:365` | Default `fiscalYear` passed to the GovInfo query | 2026 | 2027 | Check what the query filters on before changing. If it's a publication-year filter, it should stay calendar year. |
| `index.ts:52` (full sync default) | Default `fiscalYear` passed to every fetcher | 2026 | 2027 | Follows the per-fetcher decisions above (pass none; let each fetcher choose). |
| `index.ts:300` (READ: briefing query) | `fiscal_year >= getFullYear() − 1` | `>= 2025` | `>= 2026`, which would **drop FY2025-stamped rows** | Keep it tolerant: `>= currentFederalFiscalYear() − 2` (= 2025 today), so a label change can't hide existing rows. |

## What a real dry run needs (Claude Local, read-only)

1. `select intelligence_type, fiscal_year, count(*) from agency_intelligence group by 1,2 order by 1,2;` gives the rows per label.
2. Per row title containing `FY2026`: the count that a re-sync under each choice would ADD (new title) vs UPDATE (same title).
3. For `usaspending.ts:109`, compare one NAICS (e.g. 541512) totals under FY2025, FY2026 and FY2027 windows from the USAspending API, to show the partial-year drop.

## Proposed change (after Agent 4 / Eric pick per site)

A small PR:
- `lastCompleteFiscalYear()` for `usaspending.ts:109`;
- `currentFederalFiscalYear()` for `usaspending.ts:57` and `it-dashboard.ts`;
- the tolerant read window in `index.ts:300`;
- tests pinning each window for a November and a June date.

No sync is run as part of the PR. The next manual sync applies it, and that sync is an operator decision.
