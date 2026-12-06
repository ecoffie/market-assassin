# Live USAspending vs the award warehouse: source-policy audit

**Status:** read-only audit (2026-11-29), requested by Agent 4 for Eric. No code changes.

**Eric's question:** last night his Claude sessions got award data from the **live** USAspending API through Mindy tools, not from our BigQuery warehouse. He expected live to be the last resort.

**Short answer:**
- Most of the tools he hit call live USAspending **by design**. For several of them the warehouse can't answer the question today:
  - it has no recipient business-size type;
  - it has no competition fields;
  - it has no award-level potential end date;
  - its IDV rows are doubtful.
- The warehouse is **not yet a cleaner source than live in general.** Its built corrections are narrow:
  - duplicate prevention;
  - one pinned cleanup;
  - parent/merged recipient rollups;
  - the DoD catch-up.
- **No NAICS or location corrections exist.** The four disagreements measured tonight were mostly warehouse defects relative to the source.
- **Recommendation:** migrate the paths where the warehouse holds the same fields at a usable grain, behind a parity oracle. Use warehouse-first plus a labelled live fallback where it partly does. Keep live where it is the only source.

**Code reference:** HEAD `e47c1044` (contains #2666). Line references come from the audit.

## 1. What the warehouse actually corrects today (built and applied, not proposed)

| Correction | Status | Where |
|---|---|---|
| Duplicate prevention in the weekly MERGE | **Built, on main.** Matches on `txn_id` within the located FY partitions, with a whole-table ASSERT in the same transaction. **Prevents new duplicates; doesn't remove old ones.** | `src/lib/awards-ingest/merge-sql.ts`; `scripts/ingest-usaspending-awards.ts` |
| Rebuild duplicate guard | **Proposed, not merged** | #2656 |
| A1b cleanup (2026-10-04) | **Applied.** 631 pinned rows deleted: 126 stale same-txn copies, 473 short-agency-code twins, 32 resolved individually. 2 ambiguous rows left. | `src/lib/awards-ingest/a1b-cleanup.ts`; `docs/REPAIR-LEDGER.md` |
| The remaining 140 duplicate pairs ($38,462,048.71 double-counted) | **Not cleaned yet.** The pinned cleanup is #2670; its dry run is pending with Claude Local. `recipients*` tables inherit them. Only some read paths dedupe (`QUALIFY ROW_NUMBER() OVER (PARTITION BY txn_id)`: `src/lib/bigquery/recipients.ts`, `src/lib/mrr/office-awards.ts`). | #2670 |
| `solicitation_identifier` | **Partly filled.** It's an IDV identity column added 2026-10-04. Filled for re-pulled windows (Jan 20 – May 3 2026; the May 4 – Jun 13 dip, 148,118 rows filled on 2026-11-29) and post-DDL weekly windows. **Empty before 2026.** | `tasks/awards-solicitation-identifier-gap-2026-11-29.md` (#2675) |
| NAICS correction | **Not built.** Copied as reported. | `merge-sql.ts`, `build-derived.sql` |
| Place-of-performance correction | **Not built.** Copied as reported. | same |
| Agency-code normalization | **No general rewrite.** Prevention only: all-STRING staging, plus the completeness gate failing a run on malformed staged codes. Historical bad codes were removed only by A1b's pinned deletes. | `staging-schema.ts`, `completeness-gate.ts` |
| Recipient parent / merged rollups | **Built, applied as derived tables** (`recipients_rollup`, `recipients_rollup_merged`), rebuilt after every MERGE. `awards` rows themselves are unchanged. | `rebuild-recipients-from-awards.sql` |
| DoD lag | **Built.** The window anchors on DoD's dense frontier. The DoD-only catch-up (#2666, merged) first runs on the next Sunday ingest. The completeness gate fails on a WAREHOUSE_HOLE. A1 restored about 1.14M Jan–May 2026 DoD rows. | `ingest-window.ts`, #2666 |

**Structural limits of the warehouse:**
- It's transaction grain: totals need a net `SUM(obligation_amount)` per award, deduplicated by `txn_id`.
- The full rebuild drops rows with no recipient UEI and rows outside FY2015–2030.
- It's weekly, and DoD runs about 90+ days behind.
- `vehicle-spend-mix.ts` records that the warehouse "carries no IDV rows (verified 2026-11-14: award_or_idv_flag and idv_type_code are empty)". The ingest requests IDV types, so this conflict is **unresolved and should be measured** (query W1 in §4).

**Fields it lacks entirely:**
- competition: extent competed, offers, other-than-full-and-open, fair opportunity (#2643 proposes them; not applied);
- recipient business categories and recipient type/size;
- subawards;
- award-level potential end date;
- funding account, congressional district, outlays;
- a set-aside **code** (it has the description only);
- per-transaction descriptions (it carries the base-transaction description);
- agency budgetary resources;
- SBA goaling categories.

## 2. Four measured disagreements (live vs warehouse)

| # | What | Live USAspending | Warehouse | Which is right, and why |
|---|---|---|---|---|
| 1 | DoD transactions dated Aug 2026 | 11,142 (public `spending_by_transaction_count`, read 2026-11-29) | 8,017 (Claude Local) | **Live.** The warehouse window skipped Aug 1–4 (2,217 source rows) after DoD's frontier stalled; #2666 fixes this going forward. |
| 2 | 140 duplicated transactions | each counted once | **$38,462,048.71 counted twice** (Claude Local, 2026-11-29) | **Live.** It's a warehouse load defect. #2670 is pinned to remove it. |
| 3 | `solicitation_identifier`, action dates 2026-05-04 → 06-13 | present in the source (a re-pull of the window filled 148,118 rows) | 753,323 rows with none before that re-pull | **Live.** The column was added later and that window was never re-loaded. Fixed on 2026-11-29 for this window only; before 2026 is still empty. |
| 4 | Cole Engineering Services, FY2024 obligations | $89,406,657.66 (`get_recipient_annual_obligations`, parent-level, award types A–D) | $107,598,563.25 (`get_contractor_award_history`, UEI `KPTFNV8G23L1`) | **Warehouse** (resolved, see §2a). Live's own transactions for the UEI total $107,598,563.25 over 52 transactions. The live tool's parent-level filter drops 21 of them. |

### 2a. Example 4 resolved: the live tool undercounts when a recipient's parent link changes (2026-11-29)

**The warehouse side is clean.** Claude Local's W2 found 52 rows = 52 distinct `txn_id`s, all with a NULL IDV flag and no `CONT_IDV_` award ids, totalling $107,598,563.25. So it's not duplicates and not IDV.

Public USAspending API, FY2024 (2023-10-01 → 2024-09-30), award types A–D, read 2026-11-29:

| Live query | Transactions | FY2024 total |
|---|---|---|
| `spending_by_transaction`, `recipient_search_text` = UEI | 52 | **$107,598,563.25** (= warehouse) |
| `spending_over_time`, `recipient_id` = child level (`…-C`) | n/a | **$107,598,563.25** |
| `spending_over_time` / `spending_by_transaction`, `recipient_id` = parent level (`…-P`), which the tool uses | 31 | **$89,406,657.66** |

**The 21 missing transactions ($18,191,905.59):**
- They are the **same UEI**, and all dated **2023-10-26 → 2024-02-23**.
- Every transaction under the parent id is dated **2024-03-06 or later**.
- Largest: W900KK22F0107 P00011 (2023-11-30, $5,572,206), W900KK22F0020 P00009 (2024-01-09, $3,369,085), W900KK23F0139 P00001 (2023-11-30, $3,098,339).

**Cause:** USAspending's parent-level recipient id only covers transactions recorded while the parent link existed. When a company's parent link starts (or changes) mid-year, the parent-level query silently drops the earlier transactions.

**`get_recipient_annual_obligations` therefore undercounts.** It's the tool meant for revenue-share work, and it was $18.19M (17%) low here.

**Fix options** (a separate PR; MCP tool and app together, rule 9):
- **(a)** Warehouse first: sum `obligation_amount` over the UEI and its children via `recipients_rollup` / `recipients_rollup_merged`, deduplicated by `txn_id`.
- **(b)** Live fallback: sum the child-level (`-C`) series of the parent and of each child listed by `/recipient/{parent}/`, never the parent-level (`-P`) series alone.

### 2b. W1: the warehouse does hold IDV rows

FY2026 counts (Claude Local):

| award_or_idv_flag | has idv_type_code | rows |
|---|---|---|
| AWARD | false | 3,720,389 |
| NULL | false | 1,542,194 (28%) |
| IDV | true | 220,330 |

- `vehicle-spend-mix.ts`'s note "the warehouse carries no IDV rows" is **stale**: it needs a code fix, not in this PR.
- The 28% NULL flag is most likely rows loaded before the 2026-10-04 DDL and never re-pulled. **W3** below confirms it by action month.

### 2c. W3: the NULL IDV flag is a pre-DDL load gap (Claude Local, 2026-11-29)

In FY2026, `award_or_idv_flag` is NULL for:
- **100%** of Oct–Dec 2025 rows;
- **51%** of January 2026;
- about **0%** from February.

**1,538,595 of the 1,542,194** NULL-flag FY2026 rows fall in those four months: transactions loaded before the 2026-10-04 identity DDL and never re-pulled. That's the same mechanism as the `solicitation_identifier` gap.
- May–June still has **2,941** unflagged rows after the 1b re-pull.
- August and September are thin (200,308 / 247,367), consistent with the DoD lag.

**Proposed type-column backfill:** Oct 1 2025 → Jan 19 2026. The 2026-10-04 `repull_window` already covered Jan 20 onward.
- It needs **sizing only for now; nothing is written.**
- The GitHub `repull_window` gate refuses windows before 2026-01-20, so this would run locally on the data-repair contract (`scripts/repairs/awards-window-repull.ts --from … --to … --dry`, #2670), one month per apply.

| Window | USAspending source transactions (contracts + IDVs, read 2026-11-29) |
|---|---|
| 2025-10-01 → 10-31 | 392,379 |
| 2025-11-01 → 11-30 | 371,021 |
| 2025-12-01 → 12-31 | 506,576 |
| 2026-01-01 → 01-19 | 276,956 |
| **Total** | **1,546,932** |

The total is close to the 1,538,595 NULL-flag rows: the backfill is essentially "re-load those four months".

Read-only sizing for Claude Local:

```sql
-- W4. Per month: rows, NULL-flag rows, NULL solicitation_identifier rows, distinct txns, Oct 2025 – Jan 2026
SELECT FORMAT_DATE('%Y-%m', action_date) AS m,
       COUNT(*) AS n_rows, COUNT(DISTINCT txn_id) AS txns,
       COUNTIF(award_or_idv_flag IS NULL) AS null_flag,
       COUNTIF(solicitation_identifier IS NULL) AS null_sol_id
FROM `market-assasin.usaspending.awards`
WHERE action_date BETWEEN '2025-10-01' AND '2026-01-19'
GROUP BY 1 ORDER BY 1;
```

Compare `txns` with the source column above. A shortfall means the backfill also inserts missing transactions, not just fills the type and identity columns.

**What the four show:** in three of them the warehouse was **behind or doubled** relative to the source. In the fourth, **live was wrong**: the live recipient-parent path undercounts. The weekly warehouse isn't a correctness upgrade by default. It earns its place where it adds something:
- parent/merged recipient rollups;
- deterministic net totals with a `txn_id` dedupe on read;
- no API rate limits or timeouts;
- one consistent snapshot across a whole report.

## 3. Path-by-path recommendation

**Rule 9:** any migration lands in the MCP tool **and** the app surface together, behind a parity oracle (warehouse vs live on a fixed sample, differences classified) before the switch.

| Path | Fetches (live) | Warehouse holds it? | Freshness: live / warehouse | Recommendation |
|---|---|---|---|---|
| `get_agency_spending_detail` (+ `get_sba_goaling_share`, `get_agency_intel` spending) | `spending_by_category` by agency / sub-agency, set-aside code buckets, **`recipient_type_names: small_business`**; server-side aggregation | **Partly.** Agency, sub-agency, FY, obligations: yes. Small-business recipient share: **no** (no recipient type). Set-aside: description only. | live / weekly | **KEEP live.** The small-business share is the point of these tools, and the warehouse can't compute it. Revisit if recipient business categories are ingested. |
| `get_recipient_annual_obligations` | `/recipient/` parent resolve, then `spending_over_time` by FY, award types A–D | **Yes** (FY, net obligations per UEI; parent/merged via `recipients_rollup*`). Null-UEI rows are excluded. | live / weekly | **MIGRATE to warehouse-first (priority).** §2a measured the live parent-level path dropping $18.19M (17%) of Cole's FY2024: transactions from before its parent link existed. Live fallback must sum child-level (`-C`) series, never the parent-level series alone. |
| `search_idv_contracts` | `spending_by_award` with IDV or contract codes; lifetime award amounts, outlays | Task-order mode: yes, aggregated per award. IDV mode: **doubtful** (IDV rows reported absent). Outlays: no. | live / weekly | **KEEP live for IDV mode.** Task-order mode: **HYBRID** (warehouse first, live for what's missing, labelled). The scoped vehicle path already reads Supabase. |
| `search_past_contracts` | `spending_by_award` (keywords match description, award id, recipient); `/awards/last_updated/`; optional status per row | **Mostly**, after aggregating transactions to awards with a `txn_id` dedupe. Keyword semantics differ (base-transaction description only). DoD is ~90+ days behind. | live / weekly | **HYBRID.** Warehouse first for structured filters (NAICS / PSC / agency / recipient / place), with net totals and dedupe. Live for free-text keyword search and the recent DoD window, labelled "live USAspending". |
| `get_award_detail` | `/awards/{id}/` | **Partly.** Missing: competition fields, potential end date, funding account, congressional district. | live / weekly | **KEEP live.** It's a single-record lookup of the authoritative award, with fields the warehouse lacks. Already cache-friendly. |
| `get_solicitation_incumbent` | SAM side cache-first; USAspending `spending_by_award` title keywords, then `/awards/{id}/` | `solicitation_identifier` exists but is empty before 2026 | live / weekly | **HYBRID once backfilled.** Exact `solicitation_identifier` match in the warehouse first (after the FY2025/FY2024 backfills Eric approved), then the live title search, labelled. |
| `get_vehicle_spend_mix` | BigQuery first; live only for the IDV type label (7-day cache) | totals yes; IDV type no | — | **Already warehouse-first.** Keep. |
| `spend-query` (market report category totals) | `spending_by_category` (agency, sub-agency, recipient, funding agency) over the 3-FY window | **Yes**: agency, sub-agency, recipient UEI, NAICS, PSC, place state, set-aside description. Scope resolution is already BigQuery. | live / weekly | **MIGRATE, with a parity oracle.** The warehouse holds every field. It must read with a `txn_id` dedupe until #2670 lands, and label the recent DoD months as lagged. This is the largest volume of live calls with the clearest warehouse equivalent. |
| `competition-facts` | `/awards/{id}/` latest transaction: extent competed, offers, fair opportunity, business categories (7-day cache) | **No** (no competition columns until #2643) | live (cached) / — | **KEEP live now. MIGRATE after #2643 is applied and backfilled** (#2669 already maps the same classifier onto warehouse columns). |
| `value-range` | none at runtime (Supabase RPCs) | — | — | Already DB. |

About 40 other `src/` files call USAspending live (briefings, recompete sync, agency hierarchy, budget intel, admin routes); the audit lists them. They're outside this pass. Budget-authority and agency-reference calls have **no** warehouse equivalent.

## 4. Read-only checks for Claude Local (to settle the open points)

```sql
-- W1. Does the warehouse hold IDV rows at all? (vehicle-spend-mix says no; the ingest requests IDV types)
SELECT award_or_idv_flag, idv_type_code IS NOT NULL AS has_idv_type, COUNT(*) AS n_rows
FROM `market-assasin.usaspending.awards`
WHERE fiscal_year = 2026
GROUP BY 1, 2 ORDER BY 3 DESC;

-- W3. The 28% NULL award_or_idv_flag in FY2026: pre-DDL loads? (expect NULLs concentrated outside the re-pulled windows)
SELECT FORMAT_DATE('%Y-%m', action_date) AS m, COUNTIF(award_or_idv_flag IS NULL) AS null_flag, COUNT(*) AS n_rows
FROM `market-assasin.usaspending.awards`
WHERE fiscal_year = 2026
GROUP BY 1 ORDER BY 1;

-- W2 (RESULT: 52 rows / 52 txns / NULL flag / $107,598,563.25 — clean; the live tool was wrong, see §2a).
-- W2. Cole Engineering FY2024: why is the warehouse $18.19M above live?
--     Split by award vs IDV, duplicate txns, and award_id prefix.
SELECT award_or_idv_flag,
       STARTS_WITH(award_id, 'CONT_IDV_') AS idv_award_id,
       COUNT(*) AS n_rows, COUNT(DISTINCT txn_id) AS txns,
       ROUND(SUM(obligation_amount), 2) AS obligated
FROM `market-assasin.usaspending.awards`
WHERE recipient_uei = 'KPTFNV8G23L1' AND fiscal_year = 2024
GROUP BY 1, 2 ORDER BY 1, 2;
```

**Reading W2:**
- If the IDV-type rows hold about $18.19M, the difference is the live A–D filter versus a warehouse that includes IDV obligations. The fix is a type filter, not a data repair.
- If `n_rows > txns`, it's duplicates (#2670).
- Otherwise, compare per-award totals against `/awards/{id}/` for the five largest awards.

## 5. Suggested order (each step a separate reviewed PR)

1. ~~W1 and W2~~: done. The warehouse holds IDV rows, and example 4 was a live-tool undercount. Next: W3 (read-only), plus fixing `get_recipient_annual_obligations` (warehouse-first; child-level live fallback) and the stale `vehicle-spend-mix` IDV note.
2. **spend-query → warehouse**, behind a parity oracle (category totals for a fixed set of NAICS / agency scopes, warehouse vs live, differences classified), app and MCP together.
3. **search_past_contracts → HYBRID** (warehouse for structured filters, live for keywords and recent DoD, labelled).
4. **competition-facts and get_solicitation_incumbent → warehouse-first**, after #2643's columns and the `solicitation_identifier` FY2025/FY2024 backfills land.
5. Keep `get_agency_spending_detail` / SBA goaling / agency-intel and `get_award_detail` live. Document the reason in each tool's description so a host doesn't treat live as a fallback failure.
