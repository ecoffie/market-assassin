-- READ ONLY. One SELECT, no writes. Companion of scripts/recompete-followon-dry-run.sql (#3112): that script
-- counts per quality_flag; this one counts each bad follow-on row ONCE across both buckets and lists identifiers.
--
-- Population: recompete_opportunities WHERE data_source = 'usaspending_followon'. A row is bad if it is in either bucket:
--   name_state : a parent row (same piid as this row's predecessor_piid) has the same incumbent name (upper/trim) and a
--                DIFFERENT place_of_performance_state. Same predicate as the #3112 script, so its count reconciles.
--   zero       : total_obligation = 0 (an unknown that an old finder coerced to 0 is indistinguishable from a real $0).
-- The buckets overlap; the union is taken over row identity (contract_id is UNIQUE), so no row is counted twice.
--
-- reason       : name_state_only | zero_only | both
-- disposition  : what the fix script does with the row
--                flag          quality_flag IS NULL and name_state            -> flagged by recompete-followon-quarantine-dry-run.sql
--                already_hidden quality_flag IS NOT NULL                       -> left as is (every reader filters quality_flag IS NULL)
--                verify_source  quality_flag IS NULL and zero only             -> NOT written; needs a USAspending check of the amount
-- parent_same_agency : false = the matching parent shares the piid string but sits at another awarding agency
--                (PIIDs are not unique across agencies); such a row rests on a possible identifier collision.
-- pre_fix_capture : captured before the #3112 merge commit time (2026-12-07 00:00 UTC); informational, not part of the rule.
-- Output holds identifiers and reason codes only: no names, no PII.
SELECT section, reason, disposition, quality_flag, n, contract_id, piid, parent_same_agency, pre_fix_capture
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
          AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL
          AND upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
          AND p.place_of_performance_state <> f.place_of_performance_state
          AND p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency
      ) AS name_state_same_agency,
      COALESCE(f.total_obligation = 0, false) AS is_zero
    FROM followons f
  ),
  bad AS (
    SELECT
      c.contract_id, c.piid, COALESCE(c.quality_flag, '(null)') AS flag,
      CASE WHEN c.name_state AND c.is_zero THEN 'both'
           WHEN c.name_state THEN 'name_state_only'
           ELSE 'zero_only' END AS reason,
      CASE WHEN c.quality_flag IS NOT NULL THEN 'already_hidden'
           WHEN c.name_state THEN 'flag'
           ELSE 'verify_source' END AS disposition,
      CASE WHEN c.name_state THEN c.name_state_same_agency END AS parent_same_agency,
      c.followon_captured_at < timestamptz '2026-12-07 00:00:00+00' AS pre_fix_capture
    FROM checks c
    WHERE c.name_state OR c.is_zero
  )
  SELECT 'population' AS section, 'followon_rows' AS reason, NULL::text AS disposition, NULL::text AS quality_flag,
         count(*) AS n, NULL::text AS contract_id, NULL::text AS piid, NULL::boolean AS parent_same_agency, NULL::boolean AS pre_fix_capture
  FROM checks
  UNION ALL
  SELECT 'bucket', 'name_state', NULL, NULL, count(*) FILTER (WHERE name_state), NULL, NULL, NULL, NULL FROM checks
  UNION ALL
  SELECT 'bucket', 'zero', NULL, NULL, count(*) FILTER (WHERE is_zero), NULL, NULL, NULL, NULL FROM checks
  UNION ALL
  SELECT 'union', 'distinct_bad_rows', NULL, NULL, count(*), NULL, NULL, NULL, NULL FROM bad
  UNION ALL
  SELECT 'by_reason', reason, NULL, NULL, count(*), NULL, NULL, NULL, NULL FROM bad GROUP BY reason
  UNION ALL
  SELECT 'by_flag', NULL, NULL, flag, count(*), NULL, NULL, NULL, NULL FROM bad GROUP BY flag
  UNION ALL
  SELECT 'by_reason_flag', reason, NULL, flag, count(*), NULL, NULL, NULL, NULL FROM bad GROUP BY reason, flag
  UNION ALL
  SELECT 'by_disposition', NULL, disposition, NULL, count(*), NULL, NULL, NULL, NULL FROM bad GROUP BY disposition
  UNION ALL
  SELECT 'name_state_cross_agency_parent', NULL, NULL, NULL, count(*), NULL, NULL, NULL, NULL
  FROM bad WHERE parent_same_agency = false
  UNION ALL
  SELECT 'rows', reason, disposition, flag, 1, contract_id, piid, parent_same_agency, pre_fix_capture FROM bad
) u
ORDER BY array_position(ARRAY['population','bucket','union','by_reason','by_flag','by_reason_flag','by_disposition','name_state_cross_agency_parent','rows'], section),
         reason, quality_flag NULLS FIRST, disposition, contract_id;
