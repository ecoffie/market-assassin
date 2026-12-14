-- Study 9 (Mindy Institute): 8(a) contracts coming back where the incumbent has left 8(a).
-- READ-ONLY. Run as one transaction that is rolled back; it writes nothing.
--
-- Population: recompetes Mindy serves (quality_flag IS NULL) whose current award is an 8(a) set-aside and whose
-- period of performance ends in the next 12 months. One row per contract_id.
--
-- Incumbent status, from Mindy's copy of SAM.gov registrations (sam_entities), as of the day the query runs:
--   still_8a           an 8(a) certification (8(a) or 8(a) JV) whose expiry date is today or later
--   8a_ended           every 8(a) certification on the record has an expiry date before today
--   no_8a_on_record    the record exists and carries no 8(a) certification at all
--   not_in_our_copy    no sam_entities row for the incumbent UEI (or no UEI on the recompete): UNKNOWN, never "still 8(a)"
--   cert_not_loaded    the row exists but certification_records is NULL (not backfilled): UNKNOWN
-- The expiry date is used, not the stored certification_status, because the status was computed at import time.
--
-- Size, separately: small_for_naics = SAM marks the firm small for the contract's NAICS (small_business_naics);
-- 'unknown' when the contract has no NAICS or the firm's small_business_naics is NULL.
--
-- Registration: active_registration = registration_status 'Active' and not past registration_expiry.

BEGIN READ ONLY;

WITH r AS (
  SELECT DISTINCT ON (contract_id)
         contract_id, piid, incumbent_name, incumbent_uei, awarding_agency, awarding_sub_agency,
         naics_code, set_aside_type, set_aside_enriched, total_obligation, period_of_performance_current_end
  FROM recompete_opportunities
  WHERE quality_flag IS NULL
    AND (set_aside_type ILIKE '8(a)%' OR set_aside_enriched ILIKE '8(a)%')
    AND period_of_performance_current_end > current_date
    AND period_of_performance_current_end <= current_date + INTERVAL '12 months'
  ORDER BY contract_id, period_of_performance_current_end
),
c AS (
  SELECT e.uei,
         e.registration_status, e.registration_expiry, e.small_business_naics, e.certification_records,
         (SELECT max((x->>'certification_expires_on')::date)
            FROM jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
           WHERE x->>'certification_type' ILIKE '8(a)%') AS last_8a_expiry,
         (SELECT count(*)
            FROM jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
           WHERE x->>'certification_type' ILIKE '8(a)%') AS n_8a
  FROM sam_entities e
  WHERE e.uei IN (SELECT incumbent_uei FROM r WHERE incumbent_uei IS NOT NULL)
),
j AS (
  SELECT r.*,
         CASE
           WHEN c.uei IS NULL THEN 'not_in_our_copy'
           WHEN c.certification_records IS NULL THEN 'cert_not_loaded'
           WHEN c.n_8a = 0 THEN 'no_8a_on_record'
           WHEN c.last_8a_expiry >= current_date THEN 'still_8a'
           WHEN c.last_8a_expiry < current_date THEN '8a_ended'
           ELSE 'cert_undated'
         END AS status_8a,
         c.last_8a_expiry,
         CASE
           WHEN c.uei IS NULL OR r.naics_code IS NULL OR c.small_business_naics IS NULL THEN 'unknown'
           WHEN c.small_business_naics @> ARRAY[r.naics_code] THEN 'small'
           ELSE 'not_small'
         END AS size_for_naics,
         CASE
           WHEN c.uei IS NULL THEN 'unknown'
           WHEN c.registration_status = 'Active' AND (c.registration_expiry IS NULL OR c.registration_expiry >= current_date) THEN 'active'
           ELSE 'not_active'
         END AS registration
  FROM r LEFT JOIN c ON c.uei = r.incumbent_uei
)

-- Query 1: the counts.
SELECT status_8a, size_for_naics, registration, count(*) AS contracts,
       round(sum(total_obligation)::numeric / 1e6, 1) AS obligated_musd
FROM j GROUP BY 1, 2, 3 ORDER BY 1, 2, 3;

-- Query 2 (run separately, same CTEs): 20 rows for the hand check against live SAM.gov, 10 from 8a_ended (the claim the
-- report would make) and 10 from the other groups. Replace the final SELECT above with:
-- (SELECT contract_id, piid, incumbent_name, incumbent_uei, awarding_sub_agency, naics_code,
--         period_of_performance_current_end, status_8a, last_8a_expiry, size_for_naics, registration
--    FROM j WHERE status_8a = '8a_ended' ORDER BY md5(contract_id) LIMIT 10)
-- UNION ALL
-- (SELECT contract_id, piid, incumbent_name, incumbent_uei, awarding_sub_agency, naics_code,
--         period_of_performance_current_end, status_8a, last_8a_expiry, size_for_naics, registration
--    FROM j WHERE status_8a <> '8a_ended' ORDER BY md5(contract_id) LIMIT 10);

ROLLBACK;
