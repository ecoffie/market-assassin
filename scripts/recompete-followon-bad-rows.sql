-- READ ONLY. One SELECT, no writes. Companion of scripts/recompete-followon-dry-run.sql (#3112): that script
-- counts per quality_flag; this one counts each actionable follow-on row ONCE across the population and lists identifiers.
--
-- Population: recompete_opportunities WHERE data_source IN ('usaspending_followon', 'usaspending-sync') AND
-- predecessor_piid IS NOT NULL. The first is the follow-on capture (816 rows); the second is a follow-on link that the
-- general USAspending sync re-wrote (834 rows; it overwrites data_source and keeps predecessor_piid). Every count is shown
-- per data_source and for data_source = 'ALL' (both populations together).
--
-- Ground-truth validation result (seed pr-3147-wrong-state-2026-12-07; 4 x 20 = 80 links verified against USAspending):
--   usaspending-sync:     name_state tripped = 90.0% wrong (18/20) vs not tripped = 64.7% wrong (11/17) -> gap 25.3 pp
--   usaspending_followon: name_state tripped = 100.0% wrong (20/20) vs not tripped = 94.4% wrong (17/18) -> gap  5.6 pp
-- Under the pre-registered decision rule (gap >= 40 pp with unflagged mostly REPLACED), name_state does NOT discriminate
-- for either writer: both flagged and unflagged links are majority NOT_REPLACED because the legacy UEI-anchoring finder
-- mismatched links regardless of state. Therefore, name_state (along with parent_match) is INFORMATIONAL ONLY (like
-- early_start_90d) and dropped from the flag set for both writers.
--
-- Actionable bad bucket (union):
--   zero       : total_obligation = 0 (an unknown that an old finder coerced to 0 is indistinguishable from a real $0).
--                Kept in the union with disposition = 'verify_source' (live) or 'already_hidden' (quality_flag IS NOT NULL);
--                never auto-flagged here because $0 obligation can occur on a real award with non-zero ceiling.
--
-- reason       : zero_only (only actionable bucket remaining after name_state demotion)
-- disposition  : what the fix script does with the row
--                flag           (0 rows: no auto-flag rule survives validation for either writer)
--                already_hidden quality_flag IS NOT NULL -> left as is (every reader filters quality_flag IS NULL)
--                verify_source  quality_flag IS NULL and total_obligation = 0 -> NOT written; needs a USAspending check
--
-- INFORMATIONAL ONLY columns & sections (NOT part of the union, the flag rule, or any disposition):
--   name_state : a parent row (same piid as this row's predecessor_piid, ANY awarding agency) has the same incumbent name
--                (upper/trim) and a DIFFERENT place_of_performance_state. Reported across the full population for
--                reconciliation with #3112 (263 original / 252 sync), never acted on.
--   parent_match : how a name_state row's parent was identified (null when name_state is false):
--                same_agency          a parent at the follow-on's own awarding agency has the same name and a different
--                                     state, and none at that agency has the same name AND the same state
--                same_agency_conflict at the follow-on's agency one same-name parent differs in state and another matches
--                cross_agency_only    the only same-name, different-state parent sits at ANOTHER agency
--   early_start_90d : compares the follow-on's period_of_performance_start with the period_of_performance_current_end of
--                its SAME-AGENCY parents (early / ambiguous / not_early / unknown). Reported, never acted on.
--   piid_in_multiple_agencies : the predecessor PIID string exists at more than one awarding agency in the table.
--   pre_fix_capture : captured before the #3112 merge commit time (2026-12-07 00:00 UTC); informational, not part of the rule.
-- Output holds identifiers and reason codes only: no names, no PII.
--
-- Shape: ONE join of the population to its parents with FILTER aggregates (a hash join on piid), not a correlated
-- subquery per row per predicate. The per-row EXISTS form timed out on production. The 'ALL' rows come from a second
-- copy of the (small) checks set, not a second scan of the table.
SELECT section, data_source, reason, disposition, quality_flag, n, contract_id, piid, name_state, parent_match,
       early_start_90d, piid_in_multiple_agencies, pre_fix_capture
FROM (
  WITH followons AS (
    SELECT contract_id, piid, predecessor_piid, awarding_agency, incumbent_name, data_source,
           place_of_performance_state, total_obligation, quality_flag, followon_captured_at,
           period_of_performance_start
    FROM recompete_opportunities
    WHERE data_source IN ('usaspending_followon', 'usaspending-sync')
      AND predecessor_piid IS NOT NULL
  ),
  joined AS (
    SELECT
      f.contract_id, f.piid, f.data_source, f.quality_flag, f.followon_captured_at, f.total_obligation,
      COALESCE(bool_or(pn.same_name AND p.place_of_performance_state <> f.place_of_performance_state), false) AS name_state,
      COALESCE(bool_or(pn.same_name AND pn.same_agency AND p.place_of_performance_state <> f.place_of_performance_state), false) AS same_agency_differs,
      COALESCE(bool_or(pn.same_name AND pn.same_agency AND p.place_of_performance_state = f.place_of_performance_state), false) AS same_agency_matches,
      count(DISTINCT p.awarding_agency) > 1 AS piid_in_multiple_agencies,
      count(*) FILTER (WHERE pn.same_agency AND p.period_of_performance_current_end IS NOT NULL
                         AND f.period_of_performance_start IS NOT NULL) AS dated_parents,
      count(*) FILTER (WHERE pn.same_agency AND p.period_of_performance_current_end IS NOT NULL
                         AND f.period_of_performance_start IS NOT NULL
                         AND p.period_of_performance_current_end - f.period_of_performance_start > 90) AS early_parents
    FROM followons f
    LEFT JOIN recompete_opportunities p
      ON p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
    LEFT JOIN LATERAL (
      SELECT upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
               AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL AS same_name,
             p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency AS same_agency
    ) pn ON true
    GROUP BY f.contract_id, f.piid, f.data_source, f.quality_flag, f.followon_captured_at, f.total_obligation
  ),
  checks AS (
    SELECT j.contract_id, j.piid, j.data_source, j.quality_flag, j.followon_captured_at,
           j.name_state, j.piid_in_multiple_agencies,
           COALESCE(j.total_obligation = 0, false) AS is_zero,
           CASE WHEN NOT j.name_state THEN NULL
                WHEN j.same_agency_differs AND NOT j.same_agency_matches THEN 'same_agency'
                WHEN j.same_agency_differs THEN 'same_agency_conflict'
                ELSE 'cross_agency_only' END AS parent_match,
           CASE WHEN j.dated_parents = 0 THEN 'unknown'
                WHEN j.early_parents = j.dated_parents THEN 'early'
                WHEN j.early_parents > 0 THEN 'ambiguous'
                ELSE 'not_early' END AS early_start_90d
    FROM joined j
  ),
  pop AS (
    SELECT c.*, c.data_source AS src FROM checks c
    UNION ALL
    SELECT c.*, 'ALL' AS src FROM checks c
  ),
  bad AS (
    SELECT
      c.contract_id, c.piid, c.src, c.data_source, COALESCE(c.quality_flag, '(null)') AS flag,
      c.name_state, c.parent_match, c.early_start_90d, c.piid_in_multiple_agencies,
      'zero_only'::text AS reason,
      CASE WHEN c.quality_flag IS NOT NULL THEN 'already_hidden'
           ELSE 'verify_source' END AS disposition,
      c.followon_captured_at < timestamptz '2026-12-07 00:00:00+00' AS pre_fix_capture
    FROM pop c
    WHERE c.is_zero
  )
  SELECT 'population' AS section, src AS data_source, 'followon_rows' AS reason, NULL::text AS disposition, NULL::text AS quality_flag,
         count(*) AS n, NULL::text AS contract_id, NULL::text AS piid, NULL::boolean AS name_state, NULL::text AS parent_match,
         NULL::text AS early_start_90d, NULL::boolean AS piid_in_multiple_agencies, NULL::boolean AS pre_fix_capture
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'bucket', src, 'zero', NULL, NULL, count(*) FILTER (WHERE is_zero), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM pop GROUP BY src
  UNION ALL
  SELECT 'union', src, 'distinct_bad_rows', NULL, NULL, count(*) FILTER (WHERE is_zero), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM pop GROUP BY src
  UNION ALL
  SELECT 'by_reason', src, reason, NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, reason
  UNION ALL
  SELECT 'by_flag', src, NULL, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, flag
  UNION ALL
  SELECT 'by_reason_flag', src, reason, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, reason, flag
  UNION ALL
  SELECT 'by_disposition', src, NULL, disposition, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, disposition
  UNION ALL
  SELECT 'name_state_population', src, NULL, NULL, COALESCE(quality_flag, '(null)'), count(*), NULL, NULL, name_state, NULL, NULL, NULL, NULL
  FROM pop GROUP BY src, name_state, COALESCE(quality_flag, '(null)')
  UNION ALL
  SELECT 'name_state_by_parent_match', src, NULL, NULL, NULL, count(*), NULL, NULL, true, parent_match, NULL, NULL, NULL
  FROM pop WHERE name_state GROUP BY src, parent_match
  UNION ALL
  SELECT 'name_state_piid_in_multiple_agencies', src, NULL, NULL, NULL, count(*), NULL, NULL, true, NULL, NULL, NULL, NULL
  FROM pop WHERE name_state AND piid_in_multiple_agencies GROUP BY src
  UNION ALL
  SELECT 'early_start_90d_population', src, NULL, NULL, NULL, count(*), NULL, NULL, NULL, NULL, early_start_90d, NULL, NULL
  FROM pop GROUP BY src, early_start_90d
  UNION ALL
  SELECT 'early_start_90d_in_union', src, NULL, NULL, NULL, count(*), NULL, NULL, NULL, NULL, early_start_90d, NULL, NULL
  FROM bad GROUP BY src, early_start_90d
  UNION ALL
  SELECT 'rows', data_source, reason, disposition, flag, 1, contract_id, piid, name_state, parent_match, early_start_90d, piid_in_multiple_agencies, pre_fix_capture
  FROM bad WHERE src = data_source
) u
ORDER BY array_position(ARRAY['population','bucket','union','by_reason','by_flag','by_reason_flag','by_disposition','name_state_population','name_state_by_parent_match','name_state_piid_in_multiple_agencies','early_start_90d_population','early_start_90d_in_union','rows'], section),
         data_source, reason, quality_flag NULLS FIRST, disposition, name_state, parent_match, early_start_90d, contract_id;
