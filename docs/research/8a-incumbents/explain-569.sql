-- Study 9 follow-up: explain the 569 'no_8a_anywhere' contracts (incumbent shows no 8(a) in our SAM copy, dated or label).
-- READ-ONLY. One transaction that is rolled back; it writes nothing. Run by Eric (production): Query A as is; Queries
-- B and C by replacing Query A with the commented SELECT (same CTEs); Query D on its own.
-- Same population and status rules as count.sql v2.1 (CTEs r, c, j copied; added: period_of_performance_start,
-- certifications[], number of certification records).
--
-- Candidate explanations, each counted on its own (they overlap; none is proven by a count):
--   jv_name            incumbent name looks like a joint venture (JV / JOINT VENTURE). An 8(a) JV holds its own
--                      certification only while approved; the members' records are not on the JV's UEI.
--   started_pre_2021   award started before 2021: the firm may have left 8(a) before our copy's dated records begin.
--   no_cert_records    certification_records is an empty array: SAM lists no SBA certification of any kind now.
--   other_certs_only   certification records exist (HUBZone, WOSB, SDVOSB...) but none is 8(a).
--   not_small          SAM says the firm is not small for the contract's NAICS (grown or acquired).
--   order_under_vehicle  an order under a parent vehicle (the 8(a) tag may come from the vehicle's set-aside).
--   enriched_only      the 8(a) tag comes only from set_aside_enriched (our enrichment), not the award record.
-- none_of_the_five_signals: none of jv_name, started_pre_2021, not_small, order_under_vehicle, enriched_only. It leaves
-- out no_cert_records and other_certs_only on purpose: those two split every row of the 569 between them.
-- Query A: the counts. Query B: the 15 parent vehicles holding the most of the 569. Query C: 20 rows for a hand check
-- on SBA's public certification search and SAM.gov. Query D: how far back our copy's dated 8(a) records go
-- (all of sam_entities, not just this population), to test started_pre_2021.

BEGIN READ ONLY;

WITH r AS (
  SELECT DISTINCT ON (contract_id)
         contract_id, piid, incumbent_name, incumbent_uei, awarding_agency, awarding_sub_agency, contract_type,
         naics_code, set_aside_type, set_aside_enriched, total_obligation, period_of_performance_start,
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
         e.naics_small_business, e.certification_records, e.certifications,
         jsonb_array_length(COALESCE(e.certification_records, '[]'::jsonb)) AS n_cert_records,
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
  SELECT r.*, c.last_8a_expiry, c.synced_at, c.n_cert_records, c.certifications,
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

, k AS (
  SELECT j.*,
         (incumbent_name ~* '(\mJV\M|JOINT VENTURE)') AS jv_name,
         (period_of_performance_start < DATE '2021-01-01') AS started_pre_2021,
         (n_cert_records = 0) AS no_cert_records,
         (n_cert_records > 0) AS other_certs_only,
         (size_for_naics = 'not_small') AS not_small,
         (award_form = 'order') AS order_under_vehicle,
         (tag_source = 'enriched_only') AS enriched_only,
         CASE WHEN award_form = 'order' THEN split_part(contract_id, '_', 5) END AS parent_piid
  FROM j WHERE status_8a = 'no_8a_anywhere'
)

-- Query A
SELECT x.explanation, count(*) FILTER (WHERE x.hit) AS contracts,
       count(DISTINCT incumbent_uei) FILTER (WHERE x.hit) AS incumbents,
       round(sum(total_obligation) FILTER (WHERE x.hit)::numeric / 1e6, 1) AS obligated_musd,
       count(*) AS of_contracts, count(*) FILTER (WHERE period_of_performance_start IS NULL) AS no_start_date
FROM k, LATERAL (VALUES ('jv_name', jv_name), ('started_pre_2021', started_pre_2021), ('no_cert_records', no_cert_records),
                        ('other_certs_only', other_certs_only), ('not_small', not_small),
                        ('order_under_vehicle', order_under_vehicle), ('enriched_only', enriched_only),
                        ('none_of_the_five_signals', NOT (COALESCE(jv_name, false) OR COALESCE(started_pre_2021, false) OR not_small
                                               OR order_under_vehicle OR enriched_only))) AS x(explanation, hit)
GROUP BY x.explanation ORDER BY contracts DESC;

-- Query B (run separately, same CTEs): replace Query A with
-- SELECT parent_piid, count(*) AS contracts, count(DISTINCT incumbent_uei) AS incumbents,
--        round(sum(total_obligation)::numeric / 1e6, 1) AS obligated_musd, min(awarding_sub_agency) AS an_agency
-- FROM k WHERE parent_piid IS NOT NULL GROUP BY parent_piid ORDER BY obligated_musd DESC NULLS LAST LIMIT 15;

-- Query C (run separately, same CTEs): replace Query A with
-- SELECT contract_id, piid, incumbent_name, incumbent_uei, awarding_sub_agency, naics_code, period_of_performance_start,
--        period_of_performance_current_end, award_form, size_for_naics, tag_source, n_cert_records, certifications
-- FROM k ORDER BY md5(contract_id) LIMIT 20;

-- Query D (run separately, no CTEs needed): how many dated 8(a) records our copy holds, by the year they expire.
-- SELECT extract(year FROM NULLIF(x->>'certification_expires_on', '')::date) AS expiry_year, count(*) AS records,
--        count(DISTINCT e.uei) AS firms
-- FROM sam_entities e, jsonb_array_elements(COALESCE(e.certification_records, '[]'::jsonb)) x
-- WHERE x->>'certification_type' ILIKE '8(a)%' GROUP BY 1 ORDER BY 1;

ROLLBACK;
