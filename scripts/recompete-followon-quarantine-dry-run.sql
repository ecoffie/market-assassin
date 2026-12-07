-- DRY RUN. Proposed remediation for bad usaspending_followon rows. NOTHING IS PERSISTED: the transaction below ends in
-- ROLLBACK. This file has no COMMIT and no apply flag; applying is a separate change the owner approves after reading
-- this output (see the PR). The set it would change is the SAME set scripts/recompete-followon-bad-rows.sql marks
-- disposition = 'flag' (a test pins that equality).
--
-- ⚠ Even as a dry run this file issues an UPDATE, so it takes row locks until the ROLLBACK (bounded by the 60 s timeout
-- below). Running it against production is an owner-approved step, the same as applying it. Agents run only
-- scripts/recompete-followon-bad-rows.sql there.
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
-- the null-flag count of the original (PIID-only) name/state bucket, i.e. the 218 of the Dec 7 production read.
--
-- Output: summary counts and the row identifiers it would change (contract_id, piid, reason). No names, no PII.
BEGIN;

SET LOCAL statement_timeout = '60s';

WITH followons AS (
  SELECT contract_id, piid, predecessor_piid, awarding_agency, incumbent_name, place_of_performance_state,
         total_obligation, quality_flag
  FROM recompete_opportunities
  WHERE data_source = 'usaspending_followon'
),
checks AS (
  SELECT
    f.contract_id, f.piid, f.quality_flag,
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
    COALESCE(f.total_obligation = 0, false) AS is_zero
  FROM followons f
),
verdict AS (
  SELECT c.*, (c.same_agency_differs AND NOT c.same_agency_matches) AS parent_confirmed
  FROM checks c
),
changed AS (
  UPDATE recompete_opportunities r
  SET quality_flag = 'followon_state_mismatch'
  FROM verdict v
  WHERE r.contract_id = v.contract_id
    AND r.data_source = 'usaspending_followon'
    AND r.quality_flag IS NULL
    AND v.name_state
    AND v.parent_confirmed
  RETURNING r.contract_id, r.piid
)
SELECT section, reason, n, contract_id, piid
FROM (
  SELECT 'would_flag_total' AS section, NULL::text AS reason, count(*) AS n, NULL::text AS contract_id, NULL::text AS piid
  FROM changed
  UNION ALL
  SELECT 'would_flag_by_reason',
         CASE WHEN v.is_zero THEN 'both' ELSE 'name_state_only' END, count(*), NULL, NULL
  FROM changed ch JOIN verdict v USING (contract_id)
  GROUP BY 2
  UNION ALL
  SELECT 'null_flag_name_state_candidates', NULL, count(*), NULL, NULL
  FROM verdict WHERE name_state AND quality_flag IS NULL
  UNION ALL
  SELECT 'not_changed_already_hidden', NULL, count(*), NULL, NULL
  FROM verdict WHERE (name_state OR is_zero) AND quality_flag IS NOT NULL
  UNION ALL
  SELECT 'not_changed_verify_parent', NULL, count(*), NULL, NULL
  FROM verdict WHERE name_state AND NOT parent_confirmed AND quality_flag IS NULL
  UNION ALL
  SELECT 'not_changed_verify_source', NULL, count(*), NULL, NULL
  FROM verdict WHERE is_zero AND NOT name_state AND quality_flag IS NULL
  UNION ALL
  SELECT 'would_flag_row',
         CASE WHEN v.is_zero THEN 'both' ELSE 'name_state_only' END, 1, ch.contract_id, ch.piid
  FROM changed ch JOIN verdict v USING (contract_id)
) u
ORDER BY array_position(ARRAY['would_flag_total','would_flag_by_reason','null_flag_name_state_candidates','not_changed_already_hidden','not_changed_verify_parent','not_changed_verify_source','would_flag_row'], section),
         reason, contract_id;

ROLLBACK;
