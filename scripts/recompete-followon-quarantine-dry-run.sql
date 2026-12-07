-- DRY RUN. Proposed remediation for bad usaspending_followon rows. NOTHING IS PERSISTED: the transaction below ends in
-- ROLLBACK. This file has no COMMIT and no apply flag; applying is a separate change the owner approves after reading
-- this output (see the PR). The set it would change is the SAME set scripts/recompete-followon-bad-rows.sql marks
-- disposition = 'flag' (a test pins that equality).
--
-- ⚠ Even as a dry run this file issues an UPDATE, so it takes row locks until the ROLLBACK (bounded by the 60 s timeout
-- below). Running it against production is an owner-approved step, the same as applying it. Agents run only
-- scripts/recompete-followon-bad-rows.sql there.
--
-- Population: data_source IN ('usaspending_followon', 'usaspending-sync') AND predecessor_piid IS NOT NULL (the follow-on
-- capture plus the follow-on links the general USAspending sync re-wrote). Counts are shown per data_source and for 'ALL'.
--
-- Remediation: SET quality_flag = 'followon_state_mismatch' on a follow-on row that
--   * has quality_flag IS NULL (it is live on the map, in MCP find_opportunities, and on the recompete pages), AND
--   * has a parent AT THE SAME AWARDING AGENCY (PIID is not unique across agencies, so the parent is PIID + agency)
--     with the same incumbent name and a different place_of_performance_state, and no parent at that agency with the
--     same name and the SAME state (parent_match = 'same_agency'). Alone or together with total_obligation = 0.
-- It is a flag, not a delete: reversible with UPDATE ... SET quality_flag = NULL WHERE quality_flag =
-- 'followon_state_mismatch'. Every reader keys on quality_flag IS NULL, so the row leaves live results.
--
-- NOT changed, and reported so nothing is hidden from review:
--   already_hidden  rows whose quality_flag is already set ('expired', 'expired_followon_pending*', ...). They are
--                   invisible to every reader already; overwriting would erase the expiry signal and could pull a
--                   pending row out of the sync's retry queue.
--   verify_parent   live rows whose same-name, different-state parent is NOT confirmed at the follow-on's agency: it
--                   exists only at another agency (a PIID string collision) or the follow-on's agency also has a parent
--                   in the follow-on's own state. The parent match itself may be wrong, so nothing is flagged.
--   verify_source   live zero-obligation rows with no name/state candidate. A $0 can be a real award or an old-finder
--                   default for a missing amount; only a USAspending lookup can tell. Not flagged here.
-- Reconciliation: would_flag_total + not_changed_verify_parent = null_flag_name_state_candidates, and that last figure is
-- the null-flag count of the original (PIID-only) name/state bucket. early_start_90d is informational in the read script
-- only; it plays no part here.
--
-- Shape: ONE join of the population to its parents with FILTER aggregates, not a correlated subquery per row per
-- predicate (the per-row EXISTS form timed out on production).
--
-- Output: summary counts and the row identifiers it would change (contract_id, piid, reason). No names, no PII.
BEGIN;

SET LOCAL statement_timeout = '60s';

WITH followons AS (
  SELECT contract_id, piid, predecessor_piid, awarding_agency, incumbent_name, data_source,
         place_of_performance_state, total_obligation, quality_flag
  FROM recompete_opportunities
  WHERE data_source IN ('usaspending_followon', 'usaspending-sync')
    AND predecessor_piid IS NOT NULL
),
joined AS (
  SELECT
    f.contract_id, f.piid, f.data_source, f.quality_flag, f.total_obligation,
    COALESCE(bool_or(pn.same_name AND p.place_of_performance_state <> f.place_of_performance_state), false) AS name_state,
    COALESCE(bool_or(pn.same_name AND pn.same_agency AND p.place_of_performance_state <> f.place_of_performance_state), false) AS same_agency_differs,
    COALESCE(bool_or(pn.same_name AND pn.same_agency AND p.place_of_performance_state = f.place_of_performance_state), false) AS same_agency_matches
  FROM followons f
  LEFT JOIN recompete_opportunities p
    ON p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
  LEFT JOIN LATERAL (
    SELECT upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
             AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL AS same_name,
           p.awarding_agency IS NOT DISTINCT FROM f.awarding_agency AS same_agency
  ) pn ON true
  GROUP BY f.contract_id, f.piid, f.data_source, f.quality_flag, f.total_obligation
),
verdict AS (
  SELECT j.contract_id, j.piid, j.data_source, j.quality_flag, j.name_state,
         COALESCE(j.total_obligation = 0, false) AS is_zero,
         (j.same_agency_differs AND NOT j.same_agency_matches) AS parent_confirmed
  FROM joined j
),
changed AS (
  UPDATE recompete_opportunities r
  SET quality_flag = 'followon_state_mismatch'
  FROM verdict v
  WHERE r.contract_id = v.contract_id
    AND r.data_source IN ('usaspending_followon', 'usaspending-sync')
    AND r.predecessor_piid IS NOT NULL
    AND r.quality_flag IS NULL
    AND v.name_state
    AND v.parent_confirmed
  RETURNING r.contract_id, r.piid
),
pop AS (
  SELECT v.*, v.data_source AS src FROM verdict v
  UNION ALL
  SELECT v.*, 'ALL' AS src FROM verdict v
),
flagged AS (
  SELECT ch.contract_id, ch.piid, v.is_zero, v.src
  FROM changed ch JOIN pop v USING (contract_id)
)
SELECT section, data_source, reason, n, contract_id, piid
FROM (
  SELECT 'would_flag_total' AS section, src AS data_source, NULL::text AS reason, count(*) AS n, NULL::text AS contract_id, NULL::text AS piid
  FROM flagged GROUP BY src
  UNION ALL
  SELECT 'would_flag_by_reason', src, CASE WHEN is_zero THEN 'both' ELSE 'name_state_only' END, count(*), NULL, NULL
  FROM flagged GROUP BY src, 3
  UNION ALL
  SELECT 'null_flag_name_state_candidates', src, NULL, count(*), NULL, NULL
  FROM pop WHERE name_state AND quality_flag IS NULL GROUP BY src
  UNION ALL
  SELECT 'not_changed_already_hidden', src, NULL, count(*), NULL, NULL
  FROM pop WHERE (name_state OR is_zero) AND quality_flag IS NOT NULL GROUP BY src
  UNION ALL
  SELECT 'not_changed_verify_parent', src, NULL, count(*), NULL, NULL
  FROM pop WHERE name_state AND NOT parent_confirmed AND quality_flag IS NULL GROUP BY src
  UNION ALL
  SELECT 'not_changed_verify_source', src, NULL, count(*), NULL, NULL
  FROM pop WHERE is_zero AND NOT name_state AND quality_flag IS NULL GROUP BY src
  UNION ALL
  SELECT 'would_flag_row', src, CASE WHEN is_zero THEN 'both' ELSE 'name_state_only' END, 1, contract_id, piid
  FROM flagged WHERE src <> 'ALL'
) u
ORDER BY array_position(ARRAY['would_flag_total','would_flag_by_reason','null_flag_name_state_candidates','not_changed_already_hidden','not_changed_verify_parent','not_changed_verify_source','would_flag_row'], section),
         data_source, reason, contract_id;

ROLLBACK;
