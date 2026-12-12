# Mindy Institute study: DoD contract announcements vs USAspending

**Status:** collecting data (2026-12-07). **Owner:** GovCon-Bench session. Becomes an Institute paper
(`src/content/institute/`) once the numbers are in; publishing is Eric's call.

## Question
DoD announces every award of $7.5M and up on war.gov, usually the same business day. The same awards reach
USAspending later. How much later, and how much is missing in between? Any tool built only on USAspending is blind
for that gap. Mindy reads the announcements directly (inbound intake, in quarantine since 2026-12-07).

## What we measure (FY2015 to now)
1. **Delay:** days from announcement to the first USAspending transaction for the same contract number
   (median and distribution; by year, by military department, by contract type).
2. **Coverage over time:** share of announced contracts present in USAspending 30 / 90 / 180 / 365 days later, and
   share never matched (with the reason when known: classified, number typo, order under an IDV, not yet posted).
3. **Value:** announced amount (often a ceiling) vs dollars obligated in USAspending.
4. **Recent blind spot:** for the last 12 months, the dollars announced but not yet in USAspending, by month.

Unknown is never zero: an unmatched contract is reported as unmatched, never as a zero-dollar award.

## Data
- `raw/FY<yyyy>.jsonl.gz`: war.gov announcement text, one entry per paragraph, from
  `scripts/dod-announcements/fetch-war-gov.mts` (run on a normal machine; war.gov blocks cloud IPs).
- Contract numbers, companies, amounts and service extracted by `scripts/dod-announcements/parse.mts` (planned).
- USAspending side: one read-only query on `market-assasin.usaspending.awards` (FY2015+), run by Codex Local with
  the read-only service account, dry run first, 10 GB byte cap, same procedure as GovCon-Bench T6.

## Charts (planned)
- Delay distribution (histogram of days, one bar per week) with the median marked.
- Coverage curve: % of announced contracts visible in USAspending by days since announcement, one line per year.
- Monthly bars, last 12 months: dollars announced vs dollars visible in USAspending today.

## Parsed (2026-12-07)
`scripts/dod-announcements/parse.mts` on the 3,000 announcements (2014-10-01 to 2026-12-04, PR #3155):
42,223 award paragraphs, 41,188 with a DoD contract number (97.5%; the 1,035 without are kept and counted),
27,791 distinct primary contract numbers. Kinds: 22,521 new, 15,114 modifications, 4,588 orders. Output
`awards.csv.gz`; warehouse parameters `bq-input.json` (parallel arrays `ann_row`, `ann_piids`, `ann_dates`, plus `piids`).

## Warehouse match (read-only, Codex Local; dry run first, `maximum_bytes_billed` 10 GB per query)
Q1: one row per announcement, nearest USAspending transaction for the same contract number.
```sql
WITH ann AS (
  SELECT r AS ann_row, p AS piid, PARSE_DATE('%Y-%m-%d', d) AS ann_date
  FROM UNNEST(@ann_row) r WITH OFFSET o1
  JOIN UNNEST(@ann_piids) p WITH OFFSET o2 ON o1 = o2
  JOIN UNNEST(@ann_dates) d WITH OFFSET o3 ON o1 = o3),
tx AS (
  SELECT piid, action_date, obligation_amount, awarding_agency_code
  FROM `market-assasin.usaspending.awards`
  WHERE piid IN UNNEST(@piids))
SELECT ann.ann_row, ann.piid, ann.ann_date,
  COUNT(tx.action_date) AS n_txn,
  MIN(tx.action_date) AS first_action, MAX(tx.action_date) AS last_action,
  MIN(ABS(DATE_DIFF(tx.action_date, ann.ann_date, DAY))) AS nearest_gap_days,
  COUNTIF(ABS(DATE_DIFF(tx.action_date, ann.ann_date, DAY)) <= 30) AS n_txn_30d,
  SUM(IF(ABS(DATE_DIFF(tx.action_date, ann.ann_date, DAY)) <= 30, tx.obligation_amount, 0)) AS obligated_30d,
  SUM(tx.obligation_amount) AS obligated_total,
  STRING_AGG(DISTINCT tx.awarding_agency_code) AS agency_codes
FROM ann LEFT JOIN tx USING (piid)
GROUP BY ann.ann_row, ann.piid, ann.ann_date
ORDER BY ann.ann_row;
```
Q2: the warehouse's DoD frontier, so "not there yet" is read against how current the warehouse is.
```sql
SELECT DATE_TRUNC(action_date, MONTH) AS month, COUNT(*) AS txns, SUM(obligation_amount) AS obligated
FROM `market-assasin.usaspending.awards`
WHERE awarding_agency_code = '097' AND action_date >= '2024-10-01'
GROUP BY 1 ORDER BY 1;
```
Output: `bq-match.csv` (Q1, NULL as empty), `bq-frontier.csv` (Q2), `bq-run.json` (identity, job ids, bytes processed/billed, rows).
An announcement with no transaction is a row with `n_txn = 0`, never dropped.
