# Sub-award data for the non-lab market: sizing and design (design only)

**Status:** design for Agent 4 / Eric. No code, no ingest run, no DDL applied.
**Why now:** teaming answers ("who subs to the prime on this contract", "which primes pay small firms in my NAICS") have no sub-award evidence today. The lab directory work found M&O contractors report almost nothing to FSRS (NTESS/Sandia DE-NA0003525: 0 subawards). Outside the labs, coverage is partial, not absent, so it's worth serving with its coverage stated.

## 1. What already exists (found in the repo, 2026-11-29)

| Piece | State |
|---|---|
| `market-assasin.usaspending.subawards` (BigQuery) | **Exists.** Built by `scripts/usaspending-subaward-ingest/build-derived.sql` from `subawards_raw` (USAspending sub-award bulk CSV, 118 columns, all STRING), partitioned `RANGE_BUCKET(subaward_fy, 2020..2030)`, clustered `prime_uei, subawardee_uei`. |
| Loader | `scripts/usaspending-subaward-ingest/` (`load-to-bq.sh`, `worker.js`, `submit-jobs.js`): a **one-time bulk load**, mirroring the prime-award loader. **No schedule.** `sync-usaspending-awards` has `subawards: false`. |
| Readers | `src/lib/bigquery/subawards.ts` has `getSubawardsPaidOutSummary`, `getSubawardsReceivedSummary`, `getTopSubawardeesForPrime`, `getTopPrimesForSubawardee`, but **no importers**. Nothing serves this table to a customer today. |
| Live API path | `src/lib/sam/subaward-api.ts` (SAM.gov Subaward Reporting API) is used by `/api/teaming-intel` and health-checked hourly. It's a live, key-metered per-query call, not a corpus. |
| Inventory | Not represented as a `source_corpus` in `/admin/data-inventory`. It should be, with its own freshness clock. |

So the gap isn't "ingest from scratch". It's freshness (one load, never refreshed), coverage truth (how complete is it, by prime and agency), and serving (no tool reads it).

## 2. Sizing: read-only queries for Claude Local (run before any build)

```sql
-- a) Freshness and volume
SELECT MIN(subaward_action_date) AS first_action, MAX(subaward_action_date) AS last_action,
       COUNT(*) AS rows, COUNT(DISTINCT prime_award_id) AS primes_with_subs,
       COUNT(DISTINCT subawardee_uei) AS distinct_subs
FROM `market-assasin.usaspending.subawards`;

-- b) Rows per fiscal year (is the table frozen at its load date?)
SELECT subaward_fy, COUNT(*) AS rows, SUM(subaward_amount) AS amount
FROM `market-assasin.usaspending.subawards` GROUP BY 1 ORDER BY 1;

-- c) Reporting coverage: share of large prime contracts (FFATA threshold, >= $30K obligated; take >= $750K to
--    focus on contracts likely to carry a subcontracting plan) that report ANY subaward, by awarding agency.
WITH primes AS (
  SELECT award_id, ANY_VALUE(awarding_agency) AS agency, SUM(obligation_amount) AS obligated
  FROM `market-assasin.usaspending.awards`
  WHERE fiscal_year BETWEEN 2022 AND 2025 AND STARTS_WITH(award_id, 'CONT_AWD_')
  GROUP BY award_id HAVING SUM(obligation_amount) >= 750000
), reported AS (SELECT DISTINCT prime_award_id FROM `market-assasin.usaspending.subawards`)
SELECT agency, COUNT(*) AS large_primes, COUNTIF(r.prime_award_id IS NOT NULL) AS reporting,
       SAFE_DIVIDE(COUNTIF(r.prime_award_id IS NOT NULL), COUNT(*)) AS reporting_share
FROM primes p LEFT JOIN reported r ON r.prime_award_id = p.award_id
GROUP BY agency ORDER BY large_primes DESC LIMIT 30;

-- d) The M&O / lab blind spot, quantified: DOE + NNSA primes and their reported subs
SELECT p.agency, COUNT(*) AS large_primes, COUNTIF(r.prime_award_id IS NOT NULL) AS reporting
FROM (SELECT award_id, ANY_VALUE(awarding_sub_agency) AS agency, SUM(obligation_amount) AS obligated
      FROM `market-assasin.usaspending.awards`
      WHERE fiscal_year BETWEEN 2022 AND 2025 AND awarding_agency = 'Department of Energy'
        AND STARTS_WITH(award_id, 'CONT_AWD_')
      GROUP BY award_id HAVING SUM(obligation_amount) >= 100000000) p
LEFT JOIN (SELECT DISTINCT prime_award_id FROM `market-assasin.usaspending.subawards`) r ON r.prime_award_id = p.award_id
GROUP BY 1;

-- e) Duplicates (the prime warehouse had one duplicated txn; check the sub table the same way)
SELECT COUNT(*) AS dup_keys FROM (
  SELECT prime_award_id, subaward_number, subaward_action_date, subaward_amount, COUNT(*) n
  FROM `market-assasin.usaspending.subawards` GROUP BY 1,2,3,4 HAVING n > 1);
```

## 3. Design (after the sizing confirms value)

**3.1 Freshness: a scheduled incremental load.** Mirror the prime-award weekly ingest:
- download USAspending's sub-award delta for the last N days into a staging table;
- MERGE into `subawards` on a stable key. There's no single unique sub-award key in the CSV, so use `(prime_award_id, subaward_number, subaward_action_date, subaward_amount)` and record it.
- Register it as a `source_corpus` in the data inventory with its own advancement clock (`MAX(subaward_action_date)`).
- Per CLAUDE.md, a new collector route is deployed and returns 200 on prod **before** its `cron_jobs` row is inserted.

**3.2 Serving: one tool, coverage first.** A `get_subcontracting_activity` read (MCP + Ask Mindy, through the shared lib):
- input: a prime award, a prime UEI, or a sub UEI;
- output: top subs or top primes with amounts and the date range;
- **plus a coverage block:** "subaward reporting is self-reported by primes under FFATA; N of M large contracts for this agency report any subaward (FY2022–25)";
- **never "no subcontractors"** when none are reported; the wording is "none reported".
- It reuses `src/lib/bigquery/subawards.ts` (already written, unused) after a review of its SQL (net vs gross, duplicates, the FY window via `currentFederalFiscalYear()`).

**3.3 Labs / M&O:** keep pointing to the lab supplier directory (portals), and state plainly that M&O contractors don't report subawards here.

## 4. Open questions for Eric

1. Is FY2020+ enough history, or should the load reach back further (the table is partitioned from 2020)?
2. Ask Mindy only first, or MCP and Ask Mindy together (it's a catalog change)?
3. Cadence: weekly, like the prime ingest, is the default.
