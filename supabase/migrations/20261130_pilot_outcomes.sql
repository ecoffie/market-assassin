-- Pilot outcomes: what every pilot taught us, kept so pilots FEED the Institute's standards (Release Bay / Eric,
-- 2026-11-30). DESIGN ONLY: NOT APPLIED. Apply only after Eric's go, with:
--   npm run migrate -- --go --only 20261130_pilot_outcomes.sql
-- Design record: tasks/pilot-outcome-table-design-2026-11-30.md.
--
-- Shape:
--   pilots                   one row per pilot, keyed by agency (ACC, VA, Navy: government buyers only)
--   pilot_outcomes           APPEND-ONLY evidence: one row per observed outcome, each tied to the standard it tests
--                            (an Observatory metric like OBS-001, an MRR section like MRR-§12, or an acceptance check id)
--   pilot_standard_evidence  per standard: how many pilot outcomes agree, disagree, or are unknown
--
-- Rules carried into the schema:
--   * unknown is never a pass: result 'unknown' is its own bucket, and a pass/agree with no ground truth is refused;
--   * an agree/disagree claim names where the ground truth came from (the CO's determination, the award record, …);
--   * corrections are NEW rows (supersedes_id), never edits: the evidence trail cannot be rewritten;
--   * no customer PII: buyer_org_key is an office identifier (e.g. a SAM office code), not a person.
-- Additive and idempotent: new objects only. RLS on with no client policies; service role only.

-- Eric, 2026-11-30: market-research pilots are GOVERNMENT-ONLY (ACC, VA, Navy to start), so the store is keyed by
-- agency, then pilot. `agency` is a short code ('ACC', 'VA', 'NAVY'); adding an agency needs no migration.
CREATE TABLE IF NOT EXISTS public.pilots (
  pilot_id       text PRIMARY KEY CHECK (pilot_id ~ '^[a-z0-9][a-z0-9-]{2,63}$'),  -- e.g. 'acc-orlando-mrr-2026'
  agency         text NOT NULL CHECK (agency ~ '^[A-Z][A-Z0-9-]{1,15}$'),         -- 'ACC' | 'VA' | 'NAVY' | …
  buyer_org_key  text NOT NULL,             -- the office within the agency (SAM office code), not a person
  buyer_kind     text NOT NULL DEFAULT 'government_buyer' CHECK (buyer_kind = 'government_buyer'),
  product        text NOT NULL CHECK (product IN ('mrr', 'competition_health', 'ask_mindy', 'other')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'paused', 'ended')),
  started_on     date,
  ended_on       date CHECK (ended_on IS NULL OR started_on IS NULL OR ended_on >= started_on),
  success_criteria text,                    -- what "the pilot worked" means, written BEFORE outcomes arrive
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pilot_outcomes (
  id                  bigserial PRIMARY KEY,
  pilot_id            text NOT NULL REFERENCES public.pilots (pilot_id),
  observed_at         timestamptz NOT NULL,
  deliverable_ref     text,                  -- the MRR run id (isSafeMrrRunId) / report id; never raw requirement text
  report_version      int CHECK (report_version IS NULL OR report_version > 0),  -- MRR_REPORT_VERSION that produced it
  preset_id           text CHECK (preset_id IS NULL OR preset_id ~ '^[a-z0-9][a-z0-9-]{1,31}$'),  -- set only for a demo preset
  -- real = confirmed requirement evidence; demo = a preset run; unclassified = legacy rows whose provenance was not recorded
  evidence_class      text NOT NULL DEFAULT 'unclassified' CHECK (evidence_class IN ('real', 'demo', 'unclassified')),
  outcome_type        text NOT NULL CHECK (outcome_type IN (
                        'acceptance_check',  -- a deterministic check on a delivered artifact (e.g. MRR §12 rule)
                        'buyer_decision',    -- what the buyer actually decided vs what Mindy indicated
                        'correction',        -- the buyer or a reviewer found Mindy wrong
                        'time_to_deliver',   -- elapsed effort, for the value case
                        'adoption')),        -- the buyer used / reused the output
  standard_ref        text NOT NULL CHECK (standard_ref ~ '^(OBS-[0-9]{3}|MRR-§[0-9]{1,2}|CHECK:[a-z0-9-]+|NONE)$'),
  result              text NOT NULL CHECK (result IN ('pass', 'fail', 'agree', 'disagree', 'unknown', 'not_applicable')),
  mindy_value         jsonb,                 -- what Mindy said (a determination, a count, a %)
  ground_truth_value  jsonb,                 -- what turned out to be true
  ground_truth_source text CHECK (ground_truth_source IS NULL OR ground_truth_source IN (
                        'contracting_officer_determination', 'award_record', 'solicitation_document',
                        'buyer_feedback', 'independent_review', 'automated_check')),
  defect_class        text,                  -- for fail/disagree/correction: the class, so a repair can cite it
  evidence_ref        text,                  -- where the proof lives (a repair-ledger row, an artifact id)
  supersedes_id       bigint REFERENCES public.pilot_outcomes (id),
  recorded_by         text NOT NULL,         -- the session or role that recorded it
  reviewed_by         text,                  -- a SECOND person for staff-entered buyer decisions (Agent 2, 2026-11-30)
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- A claim of correctness needs ground truth: pass/fail/agree/disagree must say where the truth came from.
  CONSTRAINT pilot_outcomes_truth_required CHECK (
    result IN ('unknown', 'not_applicable') OR ground_truth_source IS NOT NULL),
  CONSTRAINT pilot_outcomes_defect_on_failure CHECK (
    result NOT IN ('fail', 'disagree') OR defect_class IS NOT NULL),
  -- A reviewer is a second person. Blank and whitespace are not a review.
  CONSTRAINT pilot_outcomes_second_reviewer CHECK (
    reviewed_by IS NULL OR (btrim(reviewed_by) <> '' AND reviewed_by <> recorded_by))
);
-- CREATE TABLE IF NOT EXISTS does nothing when an earlier pilot_outcomes already exists, so the columns the
-- view needs are added explicitly. Nullable, no fabricated default, except evidence_class which is unclassified
-- until a reliable record says otherwise.
ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS report_version int CHECK (report_version IS NULL OR report_version > 0);
ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS preset_id text CHECK (preset_id IS NULL OR preset_id ~ '^[a-z0-9][a-z0-9-]{1,31}$');
ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS reviewed_by text;
ALTER TABLE public.pilot_outcomes ADD COLUMN IF NOT EXISTS evidence_class text NOT NULL DEFAULT 'unclassified' CHECK (evidence_class IN ('real', 'demo', 'unclassified'));
ALTER TABLE public.pilot_outcomes DROP CONSTRAINT IF EXISTS pilot_outcomes_second_reviewer;
ALTER TABLE public.pilot_outcomes ADD CONSTRAINT pilot_outcomes_second_reviewer CHECK (
  reviewed_by IS NULL OR (btrim(reviewed_by) <> '' AND reviewed_by <> recorded_by));
-- The append-only trigger blocks the one-time backfill and duplicate link, so it is dropped and restored below.
DROP TRIGGER IF EXISTS trg_pilot_outcomes_append_only ON public.pilot_outcomes;
DROP TRIGGER IF EXISTS trg_pilot_outcomes_no_truncate ON public.pilot_outcomes;
-- A named preset is a demo. A missing preset is not backfilled to "real": that provenance was never recorded.
UPDATE public.pilot_outcomes SET evidence_class = 'demo'
  WHERE preset_id IS NOT NULL AND evidence_class IS DISTINCT FROM 'demo';
-- Existing duplicate import keys stay in the table. Each later copy points at the previous row, so the evidence
-- is kept and only the earliest row remains the source import.
WITH ranked AS (
  SELECT id,
         lag(id) OVER (PARTITION BY pilot_id, deliverable_ref, standard_ref, observed_at ORDER BY id) AS prev_id,
         row_number() OVER (PARTITION BY pilot_id, deliverable_ref, standard_ref, observed_at ORDER BY id) AS n
  FROM public.pilot_outcomes
  WHERE deliverable_ref IS NOT NULL AND supersedes_id IS NULL
)
UPDATE public.pilot_outcomes o SET supersedes_id = ranked.prev_id
FROM ranked WHERE o.id = ranked.id AND ranked.n > 1;
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM public.pilot_outcomes
    WHERE deliverable_ref IS NOT NULL AND supersedes_id IS NULL
    GROUP BY pilot_id, deliverable_ref, standard_ref, observed_at
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'pilot_outcomes import key is not unique; duplicate source rows were not reconciled';
  END IF;
END $$;
-- Source-import identity only. A review or correction (supersedes_id set) may reuse the same observed_at.
DROP INDEX IF EXISTS public.uq_pilot_outcomes_import_key;
CREATE UNIQUE INDEX uq_pilot_outcomes_import_key
  ON public.pilot_outcomes (pilot_id, deliverable_ref, standard_ref, observed_at)
  WHERE deliverable_ref IS NOT NULL AND supersedes_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_pilot_outcomes_standard ON public.pilot_outcomes (standard_ref, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pilot_outcomes_pilot ON public.pilot_outcomes (pilot_id, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pilots_agency ON public.pilots (agency, pilot_id);

-- Append-only: corrections are new rows that point at what they supersede.
CREATE OR REPLACE FUNCTION public.pilot_outcomes_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
BEGIN
  RAISE EXCEPTION 'pilot_outcomes is append-only: record a new row with supersedes_id instead of %', TG_OP;
END
$fn$;
DROP TRIGGER IF EXISTS trg_pilot_outcomes_append_only ON public.pilot_outcomes;
CREATE TRIGGER trg_pilot_outcomes_append_only BEFORE UPDATE OR DELETE ON public.pilot_outcomes
  FOR EACH ROW EXECUTE FUNCTION public.pilot_outcomes_append_only();
-- TRUNCATE skips row triggers; a statement trigger closes that hole too.
DROP TRIGGER IF EXISTS trg_pilot_outcomes_no_truncate ON public.pilot_outcomes;
CREATE TRIGGER trg_pilot_outcomes_no_truncate BEFORE TRUNCATE ON public.pilot_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION public.pilot_outcomes_append_only();
-- One correction per row: a row can be superseded once (a later correction supersedes the correction).
CREATE UNIQUE INDEX IF NOT EXISTS uq_pilot_outcomes_supersedes ON public.pilot_outcomes (supersedes_id) WHERE supersedes_id IS NOT NULL;

-- pilots.updated_at tracks real edits.
CREATE OR REPLACE FUNCTION public.pilots_touch_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $fn$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS trg_pilots_touch_updated_at ON public.pilots;
CREATE TRIGGER trg_pilots_touch_updated_at BEFORE UPDATE ON public.pilots
  FOR EACH ROW EXECUTE FUNCTION public.pilots_touch_updated_at();

-- Confirmed real evidence only. A demo preset, or a legacy row whose provenance was never recorded, is not supporting.
-- A successor hides a row only when that successor is itself confirmed real evidence, so a demo correction cannot
-- suppress a real outcome.
CREATE OR REPLACE VIEW public.pilot_standard_evidence WITH (security_invoker = true) AS
SELECT
  o.standard_ref,
  p.agency,
  count(*) FILTER (WHERE o.evidence_class = 'real')                  AS outcomes,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND o.result IN ('pass', 'agree')
                     AND (o.outcome_type <> 'buyer_decision'
                          OR (o.reviewed_by IS NOT NULL AND btrim(o.reviewed_by) <> ''))) AS supporting,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND o.result IN ('fail', 'disagree')
                     AND (o.outcome_type <> 'buyer_decision'
                          OR (o.reviewed_by IS NOT NULL AND btrim(o.reviewed_by) <> ''))) AS contradicting,
  count(*) FILTER (WHERE o.evidence_class = 'real'
                     AND (o.result = 'unknown'
                          OR (o.outcome_type = 'buyer_decision'
                              AND (o.reviewed_by IS NULL OR btrim(o.reviewed_by) = '')
                              AND o.result IN ('pass', 'agree', 'fail', 'disagree')))) AS unknown,
  count(*) FILTER (WHERE o.evidence_class = 'unclassified')          AS unclassified,
  count(DISTINCT o.pilot_id) FILTER (WHERE o.evidence_class = 'real') AS pilots,
  min(o.observed_at) FILTER (WHERE o.evidence_class = 'real')        AS first_observed,
  max(o.observed_at) FILTER (WHERE o.evidence_class = 'real')        AS last_observed
FROM public.pilot_outcomes o
JOIN public.pilots p ON p.pilot_id = o.pilot_id
WHERE o.result <> 'not_applicable'
  AND o.preset_id IS NULL
  AND o.evidence_class IN ('real', 'unclassified')
  AND NOT EXISTS (
    SELECT 1 FROM public.pilot_outcomes s
    WHERE s.supersedes_id = o.id
      AND s.preset_id IS NULL
      AND s.evidence_class = o.evidence_class
      AND s.evidence_class IN ('real', 'unclassified'))
GROUP BY o.standard_ref, p.agency;

-- Supabase roles, created only when this file is applied somewhere they do not already exist.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
END $$;

ALTER TABLE public.pilots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_outcomes ENABLE ROW LEVEL SECURITY;
-- House convention: FORCE, so not even the table owner bypasses RLS (20261129_orbital_status.sql).
ALTER TABLE public.pilots FORCE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_outcomes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pilots FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.pilot_outcomes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.pilot_standard_evidence FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON SEQUENCE public.pilot_outcomes_id_seq FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pilot_outcomes_append_only() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.pilots_touch_updated_at() FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.pilots TO service_role;
GRANT SELECT, INSERT ON TABLE public.pilot_outcomes TO service_role;
GRANT SELECT ON TABLE public.pilot_standard_evidence TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.pilot_outcomes_id_seq TO service_role;

COMMENT ON TABLE public.pilot_outcomes IS
  'Append-only pilot evidence, one row per outcome tied to the standard it tests (OBS-nnn / MRR-§n / CHECK:id). Unknown is never a pass; agree/disagree needs a ground-truth source. Design: tasks/pilot-outcome-table-design-2026-11-30.md.';

NOTIFY pgrst, 'reload schema';
