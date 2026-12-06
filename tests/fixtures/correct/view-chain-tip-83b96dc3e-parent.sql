-- Verbatim pilot_standard_evidence view from 83b96dc3e^ (PR #2844 before the chain-tip fix).
-- DISTINCT ON groups by the candidate standard before the chain is reduced to one tip.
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
real_rows AS (
  SELECT c.id,
         c.result,
         c.pilot_id,
         c.standard_ref,
         chain.root_id,
         root.pilot_id AS root_pilot_id,
         root.deliverable_ref AS root_deliverable_ref,
         root.standard_ref AS root_standard_ref,
         root.observed_at AS root_observed_at
  FROM public.pilot_outcomes c
  JOIN chain ON chain.id = c.id
  JOIN public.pilot_outcomes root ON root.id = chain.root_id
  WHERE c.evidence_class = 'real'
    AND c.preset_id IS NULL
),
-- Latest is the highest id. DISTINCT ON keeps that row per group before not_applicable
-- is dropped, so a newer not_applicable correction does not fall back to an older pass.
-- Copies of one import key share a group. A chain with no import key groups on its own
-- root, so a demo row between two reals does not leave both reals counted. A different
-- standard or pilot on the correction stays its own outcome.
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
    FROM real_rows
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
