-- Upgrade after 20261130_pilot_outcomes.sql. Neither file is applied in production.
-- scripts/migrate.ts will not re-run a file once it is in the ledger. Apply only after
-- Eric's go, in this order:
--   npm run migrate:status
--   npm run migrate -- --go --only 20261130_pilot_outcomes.sql,20261201_pilot_outcomes_upgrade.sql
--
-- This file does not UPDATE or DELETE pilot_outcomes, and it does not drop the append-only
-- triggers. Legacy rows stay as they were written. A later copy of an import key is not
-- turned into a correction.

-- Supabase roles, created only when this file is applied somewhere they do not already exist.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;

ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS report_version int;
ALTER TABLE public.pilot_outcomes DROP CONSTRAINT IF EXISTS pilot_outcomes_report_version_chk;
ALTER TABLE public.pilot_outcomes ADD CONSTRAINT pilot_outcomes_report_version_chk
  CHECK (report_version IS NULL OR report_version > 0);

ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS preset_id text;
ALTER TABLE public.pilot_outcomes DROP CONSTRAINT IF EXISTS pilot_outcomes_preset_id_chk;
ALTER TABLE public.pilot_outcomes ADD CONSTRAINT pilot_outcomes_preset_id_chk
  CHECK (preset_id IS NULL OR preset_id ~ '^[a-z0-9][a-z0-9-]{1,31}$');

ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS reviewed_by text;

-- New column. A constant default fills existing rows without an UPDATE, so the append-only
-- trigger does not fire. Legacy provenance was never recorded, so it stays unclassified.
-- A writer has to set evidence_class = 'real' before the view counts a real outcome.
ALTER TABLE public.pilot_outcomes
  ADD COLUMN IF NOT EXISTS evidence_class text NOT NULL DEFAULT 'unclassified';
ALTER TABLE public.pilot_outcomes DROP CONSTRAINT IF EXISTS pilot_outcomes_evidence_class_chk;
ALTER TABLE public.pilot_outcomes ADD CONSTRAINT pilot_outcomes_evidence_class_chk
  CHECK (evidence_class IN ('real', 'demo', 'unclassified'));

-- Identity, not the raw string: " rec" and "REC" are the same reviewer.
ALTER TABLE public.pilot_outcomes DROP CONSTRAINT IF EXISTS pilot_outcomes_second_reviewer;
ALTER TABLE public.pilot_outcomes ADD CONSTRAINT pilot_outcomes_second_reviewer CHECK (
  reviewed_by IS NULL
  OR (
    btrim(reviewed_by) <> ''
    AND lower(btrim(reviewed_by)) <> lower(btrim(recorded_by))
  )
);

-- False on every row that already exists (constant default, no UPDATE). The insert trigger
-- sets it true for rows created after this upgrade, so the unique index never sees a legacy
-- duplicate. A legacy duplicate that already has a correction keeps both rows.
ALTER TABLE public.pilot_outcomes
  ADD COLUMN IF NOT EXISTS import_identity_enforced boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.pilot_outcomes_enforce_import_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
BEGIN
  NEW.import_identity_enforced := true;
  IF NEW.deliverable_ref IS NOT NULL AND NEW.supersedes_id IS NULL AND EXISTS (
    SELECT 1 FROM public.pilot_outcomes d
    WHERE d.pilot_id = NEW.pilot_id
      AND d.deliverable_ref = NEW.deliverable_ref
      AND d.standard_ref = NEW.standard_ref
      AND d.observed_at = NEW.observed_at
      AND d.supersedes_id IS NULL
  ) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "uq_pilot_outcomes_import_key"'
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_pilot_outcomes_import_identity ON public.pilot_outcomes;
CREATE TRIGGER trg_pilot_outcomes_import_identity
  BEFORE INSERT ON public.pilot_outcomes
  FOR EACH ROW EXECUTE FUNCTION public.pilot_outcomes_enforce_import_identity();

DROP INDEX IF EXISTS public.uq_pilot_outcomes_import_key;
CREATE UNIQUE INDEX uq_pilot_outcomes_import_key
  ON public.pilot_outcomes (pilot_id, deliverable_ref, standard_ref, observed_at)
  WHERE deliverable_ref IS NOT NULL
    AND supersedes_id IS NULL
    AND import_identity_enforced;

-- CREATE OR REPLACE cannot rename view columns. Main's view has "pilots" where an inserted
-- "unclassified" column would land, which fails with:
--   cannot change name of view column "pilots" to "unclassified"
-- Drop the view before the function: an earlier apply of this upgrade created a view that
-- depends on pilot_outcomes_import_root_id, and dropping the function first aborts.
-- The chain walk is one recursive CTE: each row is resolved to its source once.
-- Latest means the highest id. It is chosen before not_applicable rows are dropped, and
-- across an intervening demo correction. A demo correction with no later real does not hide
-- the real row it corrects.
DROP VIEW IF EXISTS public.pilot_standard_evidence;
DROP FUNCTION IF EXISTS public.pilot_outcomes_import_root_id(bigint);
CREATE INDEX IF NOT EXISTS idx_pilot_outcomes_source_key
  ON public.pilot_outcomes (pilot_id, deliverable_ref, standard_ref, observed_at)
  WHERE supersedes_id IS NULL;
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

REVOKE ALL ON TABLE public.pilots FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.pilot_outcomes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.pilot_standard_evidence FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.pilot_outcomes_id_seq FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pilot_outcomes_append_only() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pilots_touch_updated_at() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pilot_outcomes_enforce_import_identity() FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.pilots TO service_role;
GRANT SELECT, INSERT ON TABLE public.pilot_outcomes TO service_role;
GRANT SELECT ON TABLE public.pilot_standard_evidence TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.pilot_outcomes_id_seq TO service_role;

NOTIFY pgrst, 'reload schema';

ANALYZE public.pilot_outcomes;
