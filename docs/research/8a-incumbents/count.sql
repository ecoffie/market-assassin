-- Study 9 (Mindy Institute): 8(a) contracts coming back where the incumbent has left 8(a).
-- READ-ONLY. One transaction that is rolled back; it writes nothing.
-- v2 (2026-12-14): fixes from the independent review of v1 (Antigravity). v1's first count is superseded by this one.
--
-- POPULATION: recompetes Mindy serves (quality_flag IS NULL) tagged 8(a) in set_aside_type or set_aside_enriched, whose
-- current period of performance ends in the next 12 months. One row per contract_id. This is a FLOOR of 8(a) recompetes:
-- about a third of recompetes have no set-aside tag at all.
--
-- 8(a) STATUS of the incumbent, from sam_entities as of the day the query runs:
--   still_8a          a dated 8(a) or 8(a) JV certification that expires today or later
--   8a_ended          every dated 8(a) certification expired before today, and none is undated
--   label_only_8a     no dated 8(a) record, but the has/had label certifications[] lists 8(a). certification_records is not
--                     kept current by the syncs, so this is UNKNOWN currency (entered after the backfill, or record lost)
--   no_8a_anywhere    neither the dated record nor the label shows 8(a)
--   cert_undated      an 8(a) record without an expiry date: UNKNOWN
--   cert_not_loaded   certification_records is NULL: UNKNOWN
--   not_in_our_copy   no sam_entities row for the incumbent UEI, or no UEI: UNKNOWN
-- The expiry date is used, not the stored certification_status (computed at import time).
--
-- SIZE for the contract's NAICS, from naics_small_business (SAM's own answer per code):
--   small (Y) / not_small (N) / exception (E: an exception size standard, not a size answer) / unknown (SAM did not say).
-- AWARD FORM: standalone (id ends _-NONE-_-NONE-: no parent vehicle; includes purchase orders) / order (a parent vehicle is
--   named) / unknown; legacy bare-PIID ids fall back to contract_type.
-- FINAL PERIOD: last_period when the potential end is on or before the current end (no options left), options_remaining when
--   options run past the current end (the contract may be extended, not recompeted), unknown when no potential end.
-- REGISTRATION: active / active_no_expiry_date / not_active / unknown (no status). registration_status was computed at
--   import time. Excluded incumbents are counted separately, but exclusion_flag is not written by the current importers,
--   so it only reflects stored flags, not a live SAM Exclusions check.
-- KNOWN DATA LIMITS (v2 review): the USAspending sync may not fill period_of_performance_potential_end, so final_period
--   can be mostly 'unknown'; synced_at is when the SAM row was last touched, not when certification_records was backfilled.

BEGIN READ ONLY;

WITH r AS (
  SELECT DISTINCT ON (contract_id)
         contract_id, piid, incumbent_name, incumbent_uei, awarding_agency, awarding_sub_agency, contract_type,
         naics_code, set_aside_type, set_aside_enriched, total_obligation,
         period_of_performance_current_end, period_of_performance_potential_end
  FROM recompete_opportunities
  WHERE quality_flag IS NULL
    AND (set_aside_type ILIKE '8(a)%' OR set_aside_type IN ('8A', '8AN') OR set_aside_enriched ILIKE '8(a)%')
    AND period_of_performance_current_end > current_date
    AND period_of_performance_current_end <= current_date + INTERVAL '12 months'
  ORDER BY contract_id, period_of_performance_current_end
),
c AS (
  SELECT e.uei, e.registration_status, e.registration_expiry, e.exclusion_flag, e.synced_at,
         e.naics_small_business, e.certification_records,
         ('8(a)' = ANY(COALESCE(e.certifications, '{}'))) AS had_8a_label,
         (SELECT max(NULLIF(x->>'certification_expires_on', '')::date)
            FROM jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
           WHERE x->>'certification_type' ILIKE '8(a)%') AS last_8a_expiry,
         (SELECT count(*)
            FROM jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
           WHERE x->>'certification_type' ILIKE '8(a)%') AS n_8a,
         (SELECT count(*)
            FROM jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
           WHERE x->>'certification_type' ILIKE '8(a)%' AND NULLIF(x->>'certification_expires_on', '') IS NULL) AS n_8a_undated
  FROM sam_entities e
  WHERE e.uei IN (SELECT incumbent_uei FROM r WHERE incumbent_uei IS NOT NULL)
),
j AS (
  SELECT r.*, c.last_8a_expiry, c.synced_at,
         CASE
           WHEN c.uei IS NULL THEN 'not_in_our_copy'
           WHEN c.certification_records IS NULL THEN 'cert_not_loaded'
           WHEN c.n_8a = 0 AND c.had_8a_label THEN 'label_only_8a'
           WHEN c.n_8a = 0 THEN 'no_8a_anywhere'
           WHEN c.last_8a_expiry >= current_date THEN 'still_8a'
           WHEN c.n_8a_undated > 0 THEN 'cert_undated'
           ELSE '8a_ended'
         END AS status_8a,
         CASE c.naics_small_business ->> r.naics_code
           WHEN 'Y' THEN 'small' WHEN 'N' THEN 'not_small' WHEN 'E' THEN 'exception' ELSE 'unknown'
         END AS size_for_naics,
         CASE
           WHEN r.contract_id LIKE 'CONT\_AWD\_%\_-NONE-\_-NONE-' THEN 'standalone'
           WHEN r.contract_id LIKE 'CONT\_AWD\_%' AND split_part(r.contract_id, '_', 6) <> ''
                AND split_part(r.contract_id, '_', -2) = '-NONE-' THEN 'standalone'
           WHEN r.contract_id LIKE 'CONT\_AWD\_%' AND split_part(r.contract_id, '_', 6) <> '' THEN 'order'
           WHEN r.contract_type ILIKE '%ORDER%' AND r.contract_type NOT ILIKE 'PURCHASE ORDER%' THEN 'order'
           WHEN r.contract_type ILIKE 'BPA CALL%' THEN 'order'
           WHEN r.contract_type ILIKE 'DEFINITIVE%' OR r.contract_type ILIKE 'PURCHASE ORDER%' THEN 'standalone'
           ELSE 'unknown'
         END AS award_form,
         CASE
           WHEN r.period_of_performance_potential_end IS NULL THEN 'unknown'
           WHEN r.period_of_performance_potential_end <= r.period_of_performance_current_end THEN 'last_period'
           ELSE 'options_remaining'
         END AS final_period,
         CASE
           WHEN c.uei IS NULL OR c.registration_status IS NULL OR c.registration_status = 'Unknown' THEN 'unknown'
           WHEN c.registration_status = 'Active' AND c.registration_expiry IS NULL THEN 'active_no_expiry_date'
           WHEN c.registration_status = 'Active' AND c.registration_expiry >= current_date THEN 'active'
           ELSE 'not_active'
         END AS registration,
         COALESCE(c.exclusion_flag, false) AS excluded,
         CASE WHEN r.set_aside_type ILIKE '8(a)%' OR r.set_aside_type IN ('8A', '8AN') THEN 'type' ELSE 'enriched_only' END AS tag_source
  FROM r LEFT JOIN c ON c.uei = r.incumbent_uei
)

-- Query 1: each breakdown on its own (GROUPING SETS), so the table stays readable. 'ALL' marks the dimension not split.
SELECT COALESCE(status_8a, 'ALL') AS status_8a,
       COALESCE(award_form, 'ALL') AS award_form,
       COALESCE(final_period, 'ALL') AS final_period,
       COALESCE(size_for_naics, 'ALL') AS size_for_naics,
       COALESCE(registration, 'ALL') AS registration,
       COALESCE(tag_source, 'ALL') AS tag_source,
       count(*) AS contracts,
       count(DISTINCT incumbent_uei) AS incumbents,
       count(*) FILTER (WHERE total_obligation IS NULL) AS no_obligation,
       round(sum(total_obligation)::numeric / 1e6, 1) AS obligated_musd,
       count(DISTINCT incumbent_uei) FILTER (WHERE excluded) AS excluded_incumbents,
       min(synced_at)::date AS oldest_sam_sync, max(synced_at)::date AS newest_sam_sync
FROM j
GROUP BY GROUPING SETS ((), (status_8a), (status_8a, award_form), (status_8a, final_period), (status_8a, award_form, final_period), (status_8a, size_for_naics),
                        (status_8a, registration), (status_8a, tag_source))
ORDER BY 1, 2, 3, 4, 5, 6;

-- Query 2 (run separately, same CTEs): 20 rows for the hand check against SBA's public certification search and SAM.gov.
-- 10 from 8a_ended standalone contracts with no options known to remain (the claim the report would make), 10 from
-- label_only_8a.
-- Replace the final SELECT above with:
-- (SELECT contract_id, piid, incumbent_name, incumbent_uei, awarding_sub_agency, naics_code, period_of_performance_current_end,
--         period_of_performance_potential_end, status_8a, last_8a_expiry, award_form, final_period, size_for_naics, registration
--    FROM j WHERE status_8a = '8a_ended' AND award_form = 'standalone' AND final_period <> 'options_remaining'
--   ORDER BY md5(contract_id) LIMIT 10)
-- UNION ALL
-- (SELECT contract_id, piid, incumbent_name, incumbent_uei, awarding_sub_agency, naics_code, period_of_performance_current_end,
--         period_of_performance_potential_end, status_8a, last_8a_expiry, award_form, final_period, size_for_naics, registration
--    FROM j WHERE status_8a = 'label_only_8a' ORDER BY md5(contract_id) LIMIT 10);

ROLLBACK;
