-- @title  solicitation_identifier fill by month (awards warehouse)
-- @about  Share of award transactions carrying a solicitation_identifier, by action month and DoD vs civilian. Empty before 2026 = never re-loaded after the 2026-10-04 DDL, not missing at the source (tasks/awards-solicitation-identifier-gap-2026-11-29.md).
-- @param  since date = 2025-07-01
SELECT FORMAT_DATE('%Y-%m', action_date) AS month,
       awarding_agency_code = '097'      AS dod,
       COUNT(*)                          AS n_rows,
       COUNTIF(solicitation_identifier IS NOT NULL) AS with_sol_id,
       ROUND(100 * COUNTIF(solicitation_identifier IS NOT NULL) / COUNT(*), 1) AS pct
FROM `market-assasin.usaspending.awards`
WHERE action_date >= :since
GROUP BY 1, 2
ORDER BY 1, 2
