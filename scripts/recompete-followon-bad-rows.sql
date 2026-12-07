-- READ ONLY. One SELECT, no writes. Companion of scripts/recompete-followon-dry-run.sql (#3112): that script
-- counts per quality_flag; this one counts each bad follow-on row ONCE across both buckets and lists identifiers.
--
-- Population: recompete_opportunities WHERE data_source = 'usaspending_followon'. A row is bad if it is in either bucket:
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
-- piid_in_multiple_agencies : the predecessor PIID string exists at more than one awarding agency in the table.
--                Informational; the flag rule uses parent_match, which already resolves such a PIID by agency. The Dec 7
--                production figure of 131 (name/state candidates with no same-agency differing-state parent) is the
--                count of parent_match = 'cross_agency_only' over ALL candidates, flagged or not.
-- pre_fix_capture : captured before the #3112 merge commit time (2026-12-07 00:00 UTC); informational, not part of the rule.
-- Output holds identifiers and reason codes only: no names, no PII.
SELECT section, reason, disposition, quality_flag, n, contract_id, piid, parent_match, piid_in_multiple_agencies, pre_fix_capture
FROM (
  WITH followons AS (
    SELECT contract_id, piid, predecessor_piid, awarding_agency, incumbent_name,
           place_of_performance_state, total_obligation, quality_flag, followon_captured_at
    FROM recompete_opportunities
    WHERE data_source = 'usaspending_followon'
  ),
  checks AS (
    SELECT
      f.contract_id, f.piid, f.quality_flag, f.followon_captured_at,
      EXISTS (
        SELECT 1 FROM recompete_opportunities p
        WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
          AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL
          AND upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
          AND p.place_of_performance_state <> f.place_of_performance_state
      ) AS name_state,
      EXISTS (
        SELECT 1 FROM recompete_opportunities p
        WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
          AND p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency
          AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL
          AND upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
          AND p.place_of_performance_state <> f.place_of_performance_state
      ) AS same_agency_differs,
      EXISTS (
        SELECT 1 FROM recompete_opportunities p
        WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
          AND p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency
          AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL
          AND upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
          AND p.place_of_performance_state = f.place_of_performance_state
      ) AS same_agency_matches,
      (SELECT count(DISTINCT p.awarding_agency) FROM recompete_opportunities p
        WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid) > 1 AS piid_in_multiple_agencies,
      COALESCE(f.total_obligation = 0, false) AS is_zero
    FROM followons f
  ),
  matched AS (
    SELECT c.*,
      CASE WHEN NOT c.name_state THEN NULL
           WHEN c.same_agency_differs AND NOT c.same_agency_matches THEN 'same_agency'
           WHEN c.same_agency_differs THEN 'same_agency_conflict'
           ELSE 'cross_agency_only' END AS parent_match
    FROM checks c
  ),
  bad AS (
    SELECT
      m.contract_id, m.piid, COALESCE(m.quality_flag, '(null)') AS flag, m.parent_match, m.name_state,
      m.piid_in_multiple_agencies,
      CASE WHEN m.name_state AND m.is_zero THEN 'both'
           WHEN m.name_state THEN 'name_state_only'
           ELSE 'zero_only' END AS reason,
      CASE WHEN m.quality_flag IS NOT NULL THEN 'already_hidden'
           WHEN m.parent_match = 'same_agency' THEN 'flag'
           WHEN m.name_state THEN 'verify_parent'
           ELSE 'verify_source' END AS disposition,
      m.followon_captured_at < timestamptz '2026-12-07 00:00:00+00' AS pre_fix_capture
    FROM matched m
    WHERE m.name_state OR m.is_zero
  )
  SELECT 'population' AS section, 'followon_rows' AS reason, NULL::text AS disposition, NULL::text AS quality_flag,
         count(*) AS n, NULL::text AS contract_id, NULL::text AS piid, NULL::text AS parent_match, NULL::boolean AS piid_in_multiple_agencies, NULL::boolean AS pre_fix_capture
  FROM checks
  UNION ALL
  SELECT 'bucket', 'name_state', NULL, NULL, count(*) FILTER (WHERE name_state), NULL, NULL, NULL, NULL, NULL FROM checks
  UNION ALL
  SELECT 'bucket', 'zero', NULL, NULL, count(*) FILTER (WHERE is_zero), NULL, NULL, NULL, NULL, NULL FROM checks
  UNION ALL
  SELECT 'union', 'distinct_bad_rows', NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL FROM bad
  UNION ALL
  SELECT 'by_reason', reason, NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY reason
  UNION ALL
  SELECT 'by_flag', NULL, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY flag
  UNION ALL
  SELECT 'by_reason_flag', reason, NULL, flag, count(*), NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY reason, flag
  UNION ALL
  SELECT 'by_disposition', NULL, disposition, NULL, count(*), NULL, NULL, NULL, NULL, NULL FROM bad GROUP BY disposition
  UNION ALL
  SELECT 'by_parent_match', NULL, NULL, NULL, count(*), NULL, NULL, parent_match, NULL, NULL
  FROM bad WHERE name_state GROUP BY parent_match
  UNION ALL
  SELECT 'name_state_piid_in_multiple_agencies', NULL, NULL, NULL, count(*), NULL, NULL, NULL, NULL, NULL
  FROM bad WHERE name_state AND piid_in_multiple_agencies
  UNION ALL
  SELECT 'rows', reason, disposition, flag, 1, contract_id, piid, parent_match, piid_in_multiple_agencies, pre_fix_capture FROM bad
) u
ORDER BY array_position(ARRAY['population','bucket','union','by_reason','by_flag','by_reason_flag','by_disposition','by_parent_match','name_state_piid_in_multiple_agencies','rows'], section),
         reason, quality_flag NULLS FIRST, disposition, parent_match, contract_id;
