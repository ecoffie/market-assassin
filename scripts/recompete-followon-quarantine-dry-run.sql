-- DRY RUN. Proposed remediation for bad follow-on rows. NOTHING IS PERSISTED: the transaction below ends in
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
-- Ground-truth validation result (seed pr-3147-wrong-state-2026-12-07; 4 x 20 = 80 links verified against USAspending):
--   usaspending-sync:     name_state tripped = 90.0% wrong (18/20) vs not tripped = 64.7% wrong (11/17) -> gap 25.3 pp
--   usaspending_followon: name_state tripped = 100.0% wrong (20/20) vs not tripped = 94.4% wrong (17/18) -> gap  5.6 pp
-- Under the pre-registered decision rule (gap >= 40 pp with unflagged mostly REPLACED), name_state does NOT discriminate
-- for either writer and is demoted to informational-only (like early_start_90d). Those rows are dropped from the flag set.
--
-- Remediation: SET quality_flag = 'followon_state_mismatch' on rows where v.should_flag is true.
-- Under the decision rule, v.should_flag is FALSE for both writers (0 rows flagged; prior 248 live name_state/same_agency
-- rows dropped from the flag set). Any future flag remains a flag, never a delete, and is reversible with:
--   UPDATE recompete_opportunities SET quality_flag = NULL WHERE quality_flag = 'followon_state_mismatch';
-- Every reader keys on quality_flag IS NULL.
--
-- NOT changed, and reported so nothing is hidden from review:
--   informational_name_state_live                   live rows tripping name_state (now informational-only, not flagged)
--   informational_name_state_same_agency_live       subset formerly targeted for flagging (139 sync + 109 original = 248)
--   informational_name_state_unconfirmed_parent_live subset with cross_agency_only or same_agency_conflict (78 + 109 = 187)
--   not_changed_already_hidden                      zero-obligation rows whose quality_flag is already set (5 original)
--   not_changed_verify_source                       live zero-obligation rows (23 original; needs USAspending check)
-- Reconciliation: informational_name_state_same_agency_live + informational_name_state_unconfirmed_parent_live
--   = informational_name_state_live, and would_flag_total = 0. early_start_90d is informational in the read script only.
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
         (j.same_agency_differs AND NOT j.same_agency_matches) AS parent_confirmed,
         -- name_state demoted to informational-only for both writers per ground-truth validation
         -- (seed pr-3147-wrong-state-2026-12-07); zero-only rows stay verify_source (never auto-flagged).
         false AS should_flag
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
    AND v.should_flag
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
  SELECT 'would_flag_total' AS section, p.src AS data_source, NULL::text AS reason,
         count(ch.contract_id) AS n, NULL::text AS contract_id, NULL::text AS piid
  FROM pop p
  LEFT JOIN changed ch ON ch.contract_id = p.contract_id
  GROUP BY p.src
  UNION ALL
  SELECT 'would_flag_by_reason', src, CASE WHEN is_zero THEN 'both' ELSE 'name_state_only' END, count(*), NULL, NULL
  FROM flagged GROUP BY src, 3
  UNION ALL
  SELECT 'informational_name_state_live', src, NULL, count(*) FILTER (WHERE name_state AND quality_flag IS NULL), NULL, NULL
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'informational_name_state_same_agency_live', src, NULL, count(*) FILTER (WHERE name_state AND parent_confirmed AND quality_flag IS NULL), NULL, NULL
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'informational_name_state_unconfirmed_parent_live', src, NULL, count(*) FILTER (WHERE name_state AND NOT parent_confirmed AND quality_flag IS NULL), NULL, NULL
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'not_changed_already_hidden', src, NULL, count(*) FILTER (WHERE is_zero AND quality_flag IS NOT NULL), NULL, NULL
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'not_changed_verify_source', src, NULL, count(*) FILTER (WHERE is_zero AND quality_flag IS NULL), NULL, NULL
  FROM pop GROUP BY src
  UNION ALL
  SELECT 'would_flag_row', src, CASE WHEN is_zero THEN 'both' ELSE 'name_state_only' END, 1, contract_id, piid
  FROM flagged WHERE src <> 'ALL'
) u
ORDER BY array_position(ARRAY['would_flag_total','would_flag_by_reason','informational_name_state_live','informational_name_state_same_agency_live','informational_name_state_unconfirmed_parent_live','not_changed_already_hidden','not_changed_verify_source','would_flag_row'], section),
         data_source, reason, contract_id;

ROLLBACK;
