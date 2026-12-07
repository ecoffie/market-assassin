-- Counts only. Same-name/different-state and stored-zero rows are leads for verification.
WITH followons AS (
  SELECT piid, predecessor_piid, incumbent_name, place_of_performance_state, total_obligation, quality_flag
  FROM recompete_opportunities
  WHERE data_source = 'usaspending_followon'
),
checks AS (
  SELECT
    f.quality_flag,
    f.total_obligation,
    EXISTS (
      SELECT 1 FROM recompete_opportunities p
      WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
    ) AS parent_found,
    EXISTS (
      SELECT 1 FROM recompete_opportunities p
      WHERE p.piid = f.predecessor_piid AND p.piid IS DISTINCT FROM f.piid
        AND NULLIF(trim(f.incumbent_name), '') IS NOT NULL
        AND upper(trim(p.incumbent_name)) = upper(trim(f.incumbent_name))
        AND p.place_of_performance_state <> f.place_of_performance_state
    ) AS same_name_other_state
  FROM followons f
)
SELECT
  quality_flag,
  count(*) AS followon_rows,
  count(*) FILTER (WHERE NOT parent_found) AS without_parent,
  count(*) FILTER (WHERE same_name_other_state) AS same_name_other_state_candidates,
  count(*) FILTER (WHERE total_obligation = 0) AS stored_zero_source_unverified
FROM checks
GROUP BY quality_flag
ORDER BY quality_flag NULLS FIRST;
