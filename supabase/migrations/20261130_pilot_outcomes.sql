-- Pilot outcomes: what every pilot taught us, kept so pilots FEED the Institute's standards (Release Bay / Eric,
-- 2026-11-30). DESIGN ONLY: NOT APPLIED. Apply only after Eric's go, with:
--   npm run migrate -- --go --only 20261130_pilot_outcomes.sql
-- Design record: tasks/pilot-outcome-table-design-2026-11-30.md.
--
-- Shape:
--   pilots                   one row per pilot (an ACC office running Market Research Reports, an association cohort, …)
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

CREATE TABLE IF NOT EXISTS public.pilots (
  pilot_id       text PRIMARY KEY CHECK (pilot_id ~ '^[a-z0-9][a-z0-9-]{2,63}$'),  -- e.g. 'acc-orlando-mrr-2026'
  buyer_org_key  text NOT NULL,             -- office identifier (SAM office code / USASpending agency code), not a person
  buyer_kind     text NOT NULL CHECK (buyer_kind IN ('government_buyer', 'association', 'contractor', 'internal')),
  product        text NOT NULL CHECK (product IN ('mrr', 'competition_health', 'ask_mindy', 'alerts', 'other')),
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
  deliverable_ref     text,                  -- report id / requirement hash; never raw requirement text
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
  created_at          timestamptz NOT NULL DEFAULT now(),
  -- A claim of correctness needs ground truth: pass/fail/agree/disagree must say where the truth came from.
  CONSTRAINT pilot_outcomes_truth_required CHECK (
    result IN ('unknown', 'not_applicable') OR ground_truth_source IS NOT NULL),
  CONSTRAINT pilot_outcomes_defect_on_failure CHECK (
    result NOT IN ('fail', 'disagree') OR defect_class IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_pilot_outcomes_standard ON public.pilot_outcomes (standard_ref, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_pilot_outcomes_pilot ON public.pilot_outcomes (pilot_id, observed_at DESC);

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

-- What feeds a standard: the CURRENT evidence (rows not superseded), bucketed. Unknown is never folded into a pass.
CREATE OR REPLACE VIEW public.pilot_standard_evidence WITH (security_invoker = true) AS
SELECT
  o.standard_ref,
  count(*)                                                        AS outcomes,
  count(*) FILTER (WHERE o.result IN ('pass', 'agree'))           AS supporting,
  count(*) FILTER (WHERE o.result IN ('fail', 'disagree'))        AS contradicting,
  count(*) FILTER (WHERE o.result = 'unknown')                    AS unknown,
  count(DISTINCT o.pilot_id)                                      AS pilots,
  min(o.observed_at)                                              AS first_observed,
  max(o.observed_at)                                              AS last_observed
FROM public.pilot_outcomes o
WHERE o.result <> 'not_applicable'
  AND NOT EXISTS (SELECT 1 FROM public.pilot_outcomes s WHERE s.supersedes_id = o.id)
GROUP BY o.standard_ref;

ALTER TABLE public.pilots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pilot_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pilots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.pilot_outcomes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.pilot_standard_evidence FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.pilot_outcomes_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.pilot_outcomes_append_only() FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.pilots TO service_role;
GRANT SELECT, INSERT ON TABLE public.pilot_outcomes TO service_role;
GRANT SELECT ON TABLE public.pilot_standard_evidence TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.pilot_outcomes_id_seq TO service_role;

COMMENT ON TABLE public.pilot_outcomes IS
  'Append-only pilot evidence, one row per outcome tied to the standard it tests (OBS-nnn / MRR-§n / CHECK:id). Unknown is never a pass; agree/disagree needs a ground-truth source. Design: tasks/pilot-outcome-table-design-2026-11-30.md.';

NOTIFY pgrst, 'reload schema';
