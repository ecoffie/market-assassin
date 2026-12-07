-- DRY RUN. Proposed remediation for bad usaspending_followon rows. NOTHING IS PERSISTED: the transaction below ends in
-- ROLLBACK. This file has no COMMIT and no apply flag; applying is a separate change the owner approves after reading
-- this output (see the PR). The set it would change is the SAME set scripts/recompete-followon-bad-rows.sql marks
-- disposition = 'flag' (a test pins that equality).
--
-- Remediation: SET quality_flag = 'followon_state_mismatch' on a follow-on row that
--   * has quality_flag IS NULL (it is live on the map, in MCP find_opportunities, and on the recompete pages), AND
--   * has a parent with the same incumbent name in a different place_of_performance_state (the name_state bucket,
--     alone or together with total_obligation = 0).
-- It is a flag, not a delete: reversible with UPDATE ... SET quality_flag = NULL WHERE quality_flag =
-- 'followon_state_mismatch'. Every reader keys on quality_flag IS NULL, so the row leaves live results.
--
-- NOT changed, and reported so nothing is hidden from review:
--   already_hidden  rows whose quality_flag is already set ('expired', 'expired_followon_pending*', ...). They are
--                   invisible to every reader already; overwriting would erase the expiry signal and could pull a
--                   pending row out of the sync's retry queue.
--   verify_source   zero-obligation rows with no name/state mismatch. A $0 can be a real award or an old-finder
--                   default for a missing amount; only a USAspending lookup can tell. Not flagged here.
--
-- Output: summary counts and the row identifiers it would change (contract_id, piid, reason). No names, no PII.
BEGIN;

SET LOCAL statement_timeout = '60s';

WITH followons AS (
  SELECT contract_id, piid, predecessor_piid, incumbent_name, place_of_performance_state,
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
    COALESCE(f.total_obligation = 0, false) AS is_zero
  FROM followons f
),
changed AS (
  UPDATE recompete_opportunities r
  SET quality_flag = 'followon_state_mismatch'
  FROM checks c
  WHERE r.contract_id = c.contract_id
    AND r.data_source = 'usaspending_followon'
    AND r.quality_flag IS NULL
    AND c.name_state
  RETURNING r.contract_id, r.piid
)
SELECT section, reason, n, contract_id, piid
FROM (
  SELECT 'would_flag_total' AS section, NULL::text AS reason, count(*) AS n, NULL::text AS contract_id, NULL::text AS piid
  FROM changed
  UNION ALL
  SELECT 'would_flag_by_reason',
         CASE WHEN c.is_zero THEN 'both' ELSE 'name_state_only' END, count(*), NULL, NULL
  FROM changed ch JOIN checks c USING (contract_id)
  GROUP BY 2
  UNION ALL
  SELECT 'not_changed_already_hidden', NULL, count(*), NULL, NULL
  FROM checks WHERE (name_state OR is_zero) AND quality_flag IS NOT NULL
  UNION ALL
  SELECT 'not_changed_verify_source', NULL, count(*), NULL, NULL
  FROM checks WHERE is_zero AND NOT name_state AND quality_flag IS NULL
  UNION ALL
  SELECT 'would_flag_row',
         CASE WHEN c.is_zero THEN 'both' ELSE 'name_state_only' END, 1, ch.contract_id, ch.piid
  FROM changed ch JOIN checks c USING (contract_id)
) u
ORDER BY array_position(ARRAY['would_flag_total','would_flag_by_reason','not_changed_already_hidden','not_changed_verify_source','would_flag_row'], section),
         reason, contract_id;

ROLLBACK;
