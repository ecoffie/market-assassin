-- Verbatim pilot_standard_evidence view from 83b96dc3e (chain tip fixed, OR-join still present).
-- The chain_real filter ORs r.id = t.id with one-sided predicates, which nested-loops.
CREATE VIEW public.pilot_standard_evidence WITH (security_invoker = true) AS
WITH RECURSIVE chain AS (
  SELECT id, id AS root_id, ARRAY[id] AS seen
  FROM public.pilot_outcomes
  WHERE supersedes_id IS NULL
  UNION ALL
  SELECT child.id, chain.root_id, chain.seen || child.id
  FROM public.pilot_outcomes child
  JOIN chain ON child.supersedes_id = chain.id
  WHERE NOT (child.id = ANY (chain.seen))
),
-- The terminal row of a chain is the one nothing supersedes. Walk from the root first.
-- A cycle has no null supersedes_id, so it is not in chain and is not counted.
tip AS (
  SELECT c.root_id, t.id AS tip_id
  FROM chain c
  JOIN public.pilot_outcomes t ON t.id = c.id
  WHERE NOT EXISTS (
    SELECT 1 FROM public.pilot_outcomes child WHERE child.supersedes_id = t.id
  )
),
-- One real candidate per chain, chosen before any grouping by standard. If the tip is
-- real, that tip is the candidate (its standard, not an earlier standard in the chain).
-- If the tip is not real, the highest-id real in the chain remains: a demo correction
-- alone does not hide a real outcome. Latest means the highest id.
chain_real AS (
  SELECT DISTINCT ON (tip.root_id)
    tip.root_id,
    r.id,
    r.result,
    r.pilot_id,
    r.standard_ref,
    root.pilot_id AS root_pilot_id,
    root.deliverable_ref AS root_deliverable_ref,
    root.standard_ref AS root_standard_ref,
    root.observed_at AS root_observed_at
  FROM tip
  JOIN public.pilot_outcomes t ON t.id = tip.tip_id
  JOIN chain c ON c.root_id = tip.root_id
  JOIN public.pilot_outcomes r ON r.id = c.id
  JOIN public.pilot_outcomes root ON root.id = tip.root_id
  WHERE r.evidence_class = 'real'
    AND r.preset_id IS NULL
    AND (
      (t.evidence_class = 'real' AND t.preset_id IS NULL AND r.id = t.id)
      OR t.evidence_class <> 'real'
      OR t.preset_id IS NOT NULL
    )
  ORDER BY tip.root_id, r.id DESC
),
-- Copies of one import key collapse after the tip is chosen. Group by the chosen
-- real row's standard and pilot. Drop not_applicable only after that choice, so an
-- older pass is not restored.
counted_real AS (
  SELECT id
  FROM (
    SELECT DISTINCT ON (
      CASE WHEN root_deliverable_ref IS NULL THEN root_id END,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_pilot_id END,
      root_deliverable_ref,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_standard_ref END,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_observed_at END,
      pilot_id,
      standard_ref
    )
      id, result
    FROM chain_real
    ORDER BY
      CASE WHEN root_deliverable_ref IS NULL THEN root_id END,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_pilot_id END,
      root_deliverable_ref,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_standard_ref END,
      CASE WHEN root_deliverable_ref IS NOT NULL THEN root_observed_at END,
      pilot_id,
      standard_ref,
      id DESC
  ) latest
  WHERE result <> 'not_applicable'
)
SELECT
  o.standard_ref,
  p.agency,
  count(*) FILTER (WHERE o.evidence_class = 'real')                  AS outcomes,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND o.result IN ('pass', 'agree')
                     AND (o.outcome_type <> 'buyer_decision'
                          OR (o.reviewed_by IS NOT NULL AND btrim(o.reviewed_by) <> ''
                              AND lower(btrim(o.reviewed_by)) <> lower(btrim(o.recorded_by))))) AS supporting,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND o.result IN ('fail', 'disagree')
                     AND (o.outcome_type <> 'buyer_decision'
                          OR (o.reviewed_by IS NOT NULL AND btrim(o.reviewed_by) <> ''
                              AND lower(btrim(o.reviewed_by)) <> lower(btrim(o.recorded_by))))) AS contradicting,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND (o.result = 'unknown'
                          OR (o.outcome_type = 'buyer_decision'
                              AND (o.reviewed_by IS NULL OR btrim(o.reviewed_by) = ''
                                   OR lower(btrim(o.reviewed_by)) = lower(btrim(o.recorded_by)))
                              AND o.result IN ('pass', 'agree', 'fail', 'disagree')))) AS unknown,
  count(DISTINCT o.pilot_id) FILTER (WHERE o.evidence_class = 'real') AS pilots,
  min(o.observed_at) FILTER (WHERE o.evidence_class = 'real')        AS first_observed,
  max(o.observed_at) FILTER (WHERE o.evidence_class = 'real')        AS last_observed,
  count(*) FILTER (WHERE o.evidence_class = 'unclassified')          AS unclassified
FROM public.pilot_outcomes o
JOIN public.pilots p ON p.pilot_id = o.pilot_id
JOIN chain ON chain.id = o.id
JOIN public.pilot_outcomes root ON root.id = chain.root_id
WHERE o.result <> 'not_applicable'
  AND o.preset_id IS NULL
  AND o.evidence_class IN ('real', 'unclassified')
  AND NOT EXISTS (
    SELECT 1 FROM public.pilot_outcomes s
    WHERE s.supersedes_id = o.id
      AND s.preset_id IS NULL
      AND s.evidence_class = o.evidence_class
      AND s.evidence_class IN ('real', 'unclassified'))
  -- Legacy duplicates stay in the table. The view counts the earliest source id for an import key.
  -- A real row is counted only when it is the latest real in its group (highest id) and that
  -- latest result is not not_applicable. Unclassified legacy corrections may still be counted
  -- with the earliest source. A demo correction alone does not hide a real outcome.
  AND (
    o.evidence_class = 'real'
    OR o.deliverable_ref IS NULL
    OR o.supersedes_id IS NOT NULL
    OR o.id = (
      SELECT min(d.id) FROM public.pilot_outcomes d
      WHERE d.pilot_id = o.pilot_id
        AND d.deliverable_ref = o.deliverable_ref
        AND d.standard_ref = o.standard_ref
        AND d.observed_at = o.observed_at
        AND d.supersedes_id IS NULL))
  AND (
    o.evidence_class <> 'real'
    OR o.id IN (SELECT id FROM counted_real))
GROUP BY o.standard_ref, p.agency;
