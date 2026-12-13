-- Ask Mindy eval loop (data-loop plan W3-1, 2026-12-13): the daily quality sample's verdicts, human answer labels and
-- judge-vs-human overrides. ONE migration for all three tables so Eric applies once.
--
-- PRIVACY: no question, answer or evidence text and no email address in any table. `message_id` is a SOFT reference to
-- mindy_chat_messages (no foreign key, no ON DELETE CASCADE): verdicts and calibration metadata outlive the chat row.
-- The two free-text notes (`free_text_reason`, `override_reason`) can hold pasted answer text no scrubber detects, so the
-- 30-day evidence purge (src/lib/chat/evidence-purge.ts) sets them to NULL with the message's evidence.
--
-- Written only by server routes with the service role. Additive and idempotent. RLS enabled and forced, no client
-- policies; table privileges revoked from PUBLIC/anon/authenticated.
-- Apply only with: npm run migrate -- --go --only 20261213_ask_mindy_eval_loop_tables.sql

-- 1 · One row per sampled answer, written by /api/cron/ask-mindy-quality-sample (upsert on message_id).
CREATE TABLE IF NOT EXISTS public.ask_mindy_quality_sample_results (
  id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id                   text        NOT NULL,
  sampled_at               timestamptz NOT NULL DEFAULT now(),
  message_id               uuid        NOT NULL UNIQUE,
  account_label            text        NOT NULL CHECK (account_label ~ '^account_[0-9]+$'),  -- never an address
  evidence_basis           text,
  answering_model          text,
  judge_model              text,
  judge_rubric_hash        text,
  evidence_truncated       boolean     NOT NULL DEFAULT false,
  evidence_result_count    int,
  deterministic_flags      jsonb       NOT NULL DEFAULT '{}'::jsonb,                          -- check id -> count, no text
  invented_entities_count  int,                                                               -- NULL = unknown, never 0
  incomplete_answer        boolean     NOT NULL,
  failed                   boolean     NOT NULL,
  unknown_reason           text        CHECK (unknown_reason IS NULL OR position('@' in unknown_reason) = 0)  -- fixed categories only, never an address
);
CREATE INDEX IF NOT EXISTS idx_ask_mindy_quality_sample_results_sampled ON public.ask_mindy_quality_sample_results (sampled_at DESC);

-- 2 · Human labels (W4 review screen). reviewer_handle is opaque, never an email.
CREATE TABLE IF NOT EXISTS public.ask_mindy_answer_labels (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id           uuid        NOT NULL,
  labelled_at          timestamptz NOT NULL DEFAULT now(),
  reviewer_handle      text        NOT NULL CHECK (position('@' in reviewer_handle) = 0),
  verdict              text        NOT NULL CHECK (verdict IN ('pass', 'fail', 'cannot_verify')),
  taxonomy_version     text,
  failure_class        text,
  earliest_wrong_step  text,
  free_text_reason     text        CHECK (free_text_reason IS NULL OR char_length(free_text_reason) <= 500),
  evidence_truncated   boolean,
  evidence_basis       text,
  answering_model      text,
  harness_version      text,
  source               text        NOT NULL CHECK (source IN ('organic', 'synthetic_internal', 'benchmark_packet')),
  superseded_by        bigint      REFERENCES public.ask_mindy_answer_labels (id)
);
CREATE INDEX IF NOT EXISTS idx_ask_mindy_answer_labels_message ON public.ask_mindy_answer_labels (message_id);

-- 3 · A judge verdict a human label overrode (judge calibration).
CREATE TABLE IF NOT EXISTS public.ask_mindy_label_overrides (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id         uuid        NOT NULL,
  judge_model        text,
  judge_rubric_hash  text,
  judge_verdict      text        CHECK (judge_verdict IS NULL OR judge_verdict IN ('pass', 'fail', 'cannot_verify')),
  human_label_id     bigint      REFERENCES public.ask_mindy_answer_labels (id),
  override_reason    text        CHECK (override_reason IS NULL OR char_length(override_reason) <= 500),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ask_mindy_label_overrides_message ON public.ask_mindy_label_overrides (message_id);

-- Notes-older-than sweep (purge-chat-evidence): index only the rows that still hold a note.
CREATE INDEX IF NOT EXISTS idx_ask_mindy_answer_labels_note_age ON public.ask_mindy_answer_labels (labelled_at) WHERE free_text_reason IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ask_mindy_label_overrides_note_age ON public.ask_mindy_label_overrides (created_at) WHERE override_reason IS NOT NULL;

ALTER TABLE public.ask_mindy_quality_sample_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_answer_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_label_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_quality_sample_results FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_answer_labels FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ask_mindy_label_overrides FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ask_mindy_quality_sample_results FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ask_mindy_answer_labels FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.ask_mindy_label_overrides FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ask_mindy_quality_sample_results TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ask_mindy_answer_labels TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ask_mindy_label_overrides TO service_role;
-- Identity sequences: no client role can read or advance them (service_role inserts need no sequence grant for GENERATED ALWAYS identity).
REVOKE ALL ON SEQUENCE public.ask_mindy_quality_sample_results_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ask_mindy_answer_labels_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.ask_mindy_label_overrides_id_seq FROM PUBLIC, anon, authenticated;
