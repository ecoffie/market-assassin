-- READ ONLY. One SELECT, no writes. Companion of scripts/recompete-followon-dry-run.sql (#3112): that script
-- counts per quality_flag; this one counts each bad follow-on row ONCE across both buckets and lists identifiers.
--
-- Population: recompete_opportunities WHERE data_source IN ('usaspending_followon', 'usaspending-sync') AND
-- predecessor_piid IS NOT NULL. The first is the follow-on capture; the second is a follow-on link that the general
-- USAspending sync re-wrote (it overwrites data_source and keeps predecessor_piid). Every count is shown per data_source
-- and for data_source = 'ALL' (both populations together). A row is bad if it is in either bucket:
--   name_state : a parent row (same piid as this row's predecessor_piid, ANY awarding agency) has the same incumbent
--                name (upper/trim) and a DIFFERENT place_of_performance_state. Same predicate as the #3112 script, so
--                its 263 reconciles. It is the CANDIDATE bucket; whether the parent match is trustworthy is parent_match.
--   zero       : total_obligation = 0 (an unknown that an old finder coerced to 0 is indistinguishable from a real $0).
-- The buckets overlap; the union is taken over row identity (contract_id is UNIQUE), so no row is counted twice.
--
-- reason       : name_state_only | zero_only | both
-- parent_match : how the candidate's parent was identified (null when the row is not a name_state candidate). PIIDs are
--                not unique across agencies, so the parent is identified by PIID PLUS awarding agency:
--                same_agency          a parent at the follow-on's own awarding agency has the same name and a different
--                                     state, and none at that agency has the same name AND the same state  -> trustworthy
--                same_agency_conflict at the follow-on's agency one same-name parent differs in state and another matches
--                                     the follow-on's state                                                -> ambiguous
--                cross_agency_only    the only same-name, different-state parent sits at ANOTHER agency (a PIID string
--                                     collision, not evidence about this contract)                         -> ambiguous
-- disposition  : what the fix script does with the row
--                flag           quality_flag IS NULL and parent_match = same_agency -> flagged by the fix script
--                already_hidden quality_flag IS NOT NULL                            -> left as is (every reader filters quality_flag IS NULL)
--                verify_parent  quality_flag IS NULL, name_state candidate whose parent_match is ambiguous -> NOT written;
--                               the parent must be confirmed first (also wins over a zero amount on the same row)
--                verify_source  quality_flag IS NULL and zero only                  -> NOT written; needs a USAspending check of the amount
-- early_start_90d : INFORMATIONAL ONLY. Not part of the union, the flag rule or any disposition. Compares the follow-on's
--                period_of_performance_start with the period_of_performance_current_end of its SAME-AGENCY parents (same
--                predecessor PIID and awarding agency, different PIID from the follow-on), counting only parents that have
--                an end date:
--                early       every dated same-agency parent ends more than 90 days after the follow-on starts
--                ambiguous   some, not all, dated same-agency parents do
--                not_early   none does
--                unknown     the follow-on has no start date, or no same-agency parent has an end date
--                About half of all follow-ons are 'early' (overlapping awards, extensions, moved end dates), so it does not
--                separate good rows from bad ones. It is reported, never acted on.
-- piid_in_multiple_agencies : the predecessor PIID string exists at more than one awarding agency in the table.
--                Informational; the flag rule uses parent_match, which already resolves such a PIID by agency.
-- pre_fix_capture : captured before the #3112 merge commit time (2026-12-07 00:00 UTC); informational, not part of the rule.
-- Output holds identifiers and reason codes only: no names, no PII.
--
-- Shape: ONE join of the population to its parents with FILTER aggregates (a hash join on piid), not a correlated
-- subquery per row per predicate. The per-row EXISTS form timed out on production. The 'ALL' rows come from a second
-- copy of the (small) checks set, not a second scan of the table.
SELECT section, data_source, reason, disposition, quality_flag, n, contract_id, piid, parent_match, early_start_90d,
       piid_in_multiple_agencies, pre_fix_capture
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
      c.contract_id, c.piid, c.src, c.data_source, COALESCE(c.quality_flag, '(null)') AS flag, c.parent_match, c.name_state,
      c.early_start_90d, c.piid_in_multiple_agencies,
      CASE WHEN c.name_state AND c.is_zero THEN 'both'
           WHEN c.name_state THEN 'name_state_only'
           ELSE 'zero_only' END AS reason,
      CASE WHEN c.quality_flag IS NOT NULL THEN 'already_hidden'
           WHEN c.parent_match = 'same_agency' THEN 'flag'
           WHEN c.name_state THEN 'verify_parent'
           ELSE 'verify_source' END AS disposition,
      c.followon_captured_at < timestamptz '2026-12-07 00:00:00+00' AS pre_fix_capture
    FROM pop c
    WHERE c.name_state OR c.is_zero
  )
  SELECT 'population' AS section, src AS data_source, 'followon_rows' AS reason, NULL::text AS disposition, NULL::text AS quality_flag,
         count(*) AS n, NULL::text AS contract_id, NULL::text AS piid, NULL::text AS parent_match,
         NULL::text AS early_start_90d, NULL::boolean AS piid_in_multiple_agencies, NULL::boolean AS pre_fix_capture
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'bucket', src, 'name_state', NULL, NULL, count(*) FILTER (WHERE name_state), NULL, NULL, NULL, NULL, NULL, NULL FROM pop GROUP BY src
  UNION ALL
  SELECT 'bucket', src, 'zero', NULL, NULL, count(*) FILTER (WHERE is_zero), NULL, NULL, NULL, NULL, NULL, NULL FROM pop GROUP BY src
  UNION ALL
  SELECT 'union', src, 'distinct_bad_rows', NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src
  UNION ALL
  SELECT 'by_reason', src, reason, NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, reason
  UNION ALL
  SELECT 'by_flag', src, NULL, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, flag
  UNION ALL
  SELECT 'by_reason_flag', src, reason, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, reason, flag
  UNION ALL
  SELECT 'by_disposition', src, NULL, disposition, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY src, disposition
  UNION ALL
  SELECT 'by_parent_match', src, NULL, NULL, NULL, count(*), NULL, NULL, parent_match, NULL, NULL, NULL
  FROM bad WHERE name_state GROUP BY src, parent_match
  UNION ALL
  SELECT 'name_state_piid_in_multiple_agencies', src, NULL, NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL, NULL
  FROM bad WHERE name_state AND piid_in_multiple_agencies GROUP BY src
  UNION ALL
  SELECT 'early_start_90d_population', src, NULL, NULL, NULL, count(*), NULL, NULL, NULL, early_start_90d, NULL, NULL
  FROM pop GROUP BY src, early_start_90d
  UNION ALL
  SELECT 'early_start_90d_in_union', src, NULL, NULL, NULL, count(*), NULL, NULL, NULL, early_start_90d, NULL, NULL
  FROM bad GROUP BY src, early_start_90d
  UNION ALL
  SELECT 'rows', data_source, reason, disposition, flag, 1, contract_id, piid, parent_match, early_start_90d, piid_in_multiple_agencies, pre_fix_capture
  FROM bad WHERE src = data_source
) u
ORDER BY array_position(ARRAY['population','bucket','union','by_reason','by_flag','by_reason_flag','by_disposition','by_parent_match','name_state_piid_in_multiple_agencies','early_start_90d_population','early_start_90d_in_union','rows'], section),
         data_source, reason, quality_flag NULLS FIRST, disposition, parent_match, early_start_90d, contract_id;
