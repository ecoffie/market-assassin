-- Study 4 v2 HOLDOUT sample (plan-v2.md): same population, filters and seeded order as forecast-sample.sql, with two
-- changes. (1) It returns EVERY eligible number with its rank, not an offset: the table is overwritten in place, so
-- ranks can shift since v1 ran. outcome_v2.py drops every number in v1's sample.csv and takes the first 400 left.
-- (2) The one-row-per-number rule breaks created_at ties on the row id, so two runs pick the same row.
-- READ-ONLY. One transaction that is rolled back; it writes nothing. Run by Eric (production), unmodified.
-- Output holds public values only (publisher, contract number, fiscal year, quarter); no names, no contacts.
--
-- Rule (plan.md): an incumbent contract number, a fiscal year 'FYnnnn' and a quarter 'Q1'..'Q4', planned quarter end
-- before 2026-06-30. No publisher filter: on 2026-12-07 only Navy, HHS, DOJ, ONR and NRL had such rows (#3150).
-- Federal fiscal quarters: Q1 ends Dec 31 of the prior calendar year, Q2 Mar 31, Q3 Jun 30, Q4 Sep 30.
-- One row per normalized contract number (the earliest-created forecast, ties broken by id), seeded order
-- md5(number || publisher), all rows with their rank. Query 2 gives the totals the sample is drawn from (same as v1).

BEGIN READ ONLY;

WITH f AS (
  SELECT source_agency,
         upper(regexp_replace(incumbent_contract_number, '[^A-Za-z0-9]', '', 'g')) AS contract_number,
         fiscal_year, anticipated_quarter, created_at, id,
         substring(fiscal_year FROM '^FY(\d{4})$')::int AS fy
  FROM agency_forecasts
  WHERE incumbent_contract_number IS NOT NULL AND btrim(incumbent_contract_number) <> ''
    AND fiscal_year ~ '^FY\d{4}$' AND anticipated_quarter ~ '^Q[1-4]$'
),
q AS (
  SELECT f.*,
         CASE anticipated_quarter
           WHEN 'Q1' THEN make_date(fy - 1, 12, 31)
           WHEN 'Q2' THEN make_date(fy, 3, 31)
           WHEN 'Q3' THEN make_date(fy, 6, 30)
           WHEN 'Q4' THEN make_date(fy, 9, 30)
         END AS planned_quarter_end
  FROM f WHERE contract_number <> ''
),
one AS (
  SELECT DISTINCT ON (contract_number) *
  FROM q WHERE planned_quarter_end < DATE '2026-06-30'
  ORDER BY contract_number, created_at, id
)
-- Query 1: every eligible number in seeded order (save as holdout.csv; about 1,150 rows)
SELECT row_number() OVER (ORDER BY md5(contract_number || source_agency), contract_number) AS rank,
       source_agency AS publisher, contract_number, fiscal_year, anticipated_quarter, planned_quarter_end,
       created_at::date AS forecast_first_seen
FROM one
ORDER BY rank;

-- Query 2 (run separately, same CTEs): what the sample is drawn from. Replace Query 1 with
-- SELECT source_agency, count(*) AS forecasts_with_quarter, count(DISTINCT contract_number) AS contracts,
--        count(DISTINCT contract_number) FILTER (WHERE planned_quarter_end < DATE '2026-06-30') AS quarter_ended
-- FROM q GROUP BY 1 ORDER BY 2 DESC;

ROLLBACK;
