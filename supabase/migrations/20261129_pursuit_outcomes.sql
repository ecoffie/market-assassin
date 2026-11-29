-- Pursuit Outcome Loop, step 1 (tasks/PRD-pursuit-outcome-loop.md §6).
-- One row per pursuit: what happened to its solicitation (won / lost / awarded_other / cancelled / no_award_yet /
-- not_established), with the evidence behind it. Written lazily when the customer opens a pursuit; never a backfill.
--
-- NOT APPLIED. Apply only with Eric's explicit OK, and only as:
--   npm run migrate -- --go --only 20261129_pursuit_outcomes.sql
-- then verify against the live DB.
--
-- Additive and idempotent: IF NOT EXISTS everywhere, no change to user_pipeline, no data written.

CREATE TABLE IF NOT EXISTS public.pursuit_outcomes (
  pursuit_id            uuid PRIMARY KEY REFERENCES public.user_pipeline(id) ON DELETE CASCADE,
  outcome               text NOT NULL CHECK (outcome IN ('won','lost','awarded_other','cancelled','no_award_yet','not_established')),
  evidence_class        text NOT NULL CHECK (evidence_class IN ('CONFIRMED','SUPPORTED','CANDIDATE','NONE')),
  -- The normalized solicitation number that was matched (null when identity was not established).
  solicitation_key      text,
  -- [{source, award_id, notice_id, piid, recipient_uei, recipient_name, award_date, amount, matched_on, evidence_class, url}]
  awards                jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Which customer UEI matched (won), null otherwise.
  customer_uei_matched  text,
  -- {notice_id, posted_date, basis: 'notice_type' | 'title'}
  cancellation          jsonb,
  -- Why not_established (no_solicitation_identity | not_a_solicitation_number | source_unavailable | ...), or a note.
  reason                text,
  checked_at            timestamptz NOT NULL,
  -- {sam_opportunities_synced_at, usaspending_awards_max_action_date, corroboration}
  source_watermark      jsonb,
  -- The customer confirmed won/lost (re-checks stop once confirmed).
  confirmed_by_user     boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pursuit_outcomes_outcome ON public.pursuit_outcomes (outcome);

COMMENT ON TABLE public.pursuit_outcomes IS
  'Outcome Loop step 1: per-pursuit award outcome from official records (SAM Award Notices primary, warehouse awards corroboration). Lazy per pursuit; no fleet backfill. no_award_yet is never a loss.';

-- Access: server-only. The API reads and writes with the service role after the same owner/workspace check as
-- PATCH /api/pipeline. Unlike user_pipeline's legacy permissive policy, there is NO anon/authenticated policy here:
-- with RLS on and no policy, those roles see no rows, and they also lose table privileges outright.
ALTER TABLE public.pursuit_outcomes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pursuit_outcomes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pursuit_outcomes TO service_role;

NOTIFY pgrst, 'reload schema';
