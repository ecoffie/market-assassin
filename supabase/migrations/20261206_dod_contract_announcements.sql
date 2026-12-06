-- Department of War daily contract announcements, received by email (2026-12-06).
-- DESIGN ONLY: NOT APPLIED. Apply only after Eric's go and an independent review, with:
--   npm run migrate -- --go --only 20261206_dod_contract_announcements.sql
--
-- Source: the "Contracts for <date>" release (awards of $7.5M or more), delivered by email subscription to Mindy's
-- inbound address and received by POST /api/webhooks/resend-inbound. Parsing: src/lib/dod-contracts/parse.ts.
-- Runbook: docs/runbooks/dod-contract-announcements.md.
--
-- Purpose: an independent record of the same awards USAspending reports, written by the buying command on the day
-- of award, so Mindy can CHECK USAspending (amount, contract number, completion date, competition, offers).
--
-- Rules carried into the schema:
--   * every email is kept (body_text), accepted or quarantined; a quarantined email has NO award rows;
--   * every paragraph is kept with raw_text, and parse_status says how much was found: unknown is never zero,
--     so an unstated field is NULL, never 0 or false;
--   * a multiple-award paragraph keeps every contractor in `contractors`; the ceiling is never credited to one;
--   * ids are deterministic (Message-ID, then announcement + ordinal), so a redelivered email updates rows.
-- Additive and idempotent: new objects only. RLS on with no client policies; service role only.

CREATE TABLE IF NOT EXISTS public.dod_contract_announcements (
  id                   text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  message_id           text NOT NULL,
  provider_email_id    text NOT NULL,
  from_address         text NOT NULL,
  subject              text NOT NULL,
  received_at          timestamptz NOT NULL,
  status               text NOT NULL CHECK (status IN ('accepted', 'quarantined')),
  quarantine_reason    text,
  announcement_date    date,
  body_text            text NOT NULL,
  parser_version       text NOT NULL,
  paragraphs_total     integer CHECK (paragraphs_total >= 0),
  paragraphs_parsed    integer CHECK (paragraphs_parsed >= 0),
  paragraphs_partial   integer CHECK (paragraphs_partial >= 0),
  paragraphs_unparsed  integer CHECK (paragraphs_unparsed >= 0),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'quarantined') = (quarantine_reason IS NOT NULL)),
  -- A quarantined email is never parsed: its paragraph counts are unknown (NULL), never 0.
  CHECK ((status = 'accepted') = (paragraphs_total IS NOT NULL)),
  CHECK (paragraphs_total IS NULL OR (paragraphs_parsed IS NOT NULL AND paragraphs_partial IS NOT NULL AND paragraphs_unparsed IS NOT NULL
         AND paragraphs_total = paragraphs_parsed + paragraphs_partial + paragraphs_unparsed))
);

CREATE UNIQUE INDEX IF NOT EXISTS dod_contract_announcements_message_id_key
  ON public.dod_contract_announcements (message_id) WHERE status = 'accepted' AND message_id <> '';
CREATE INDEX IF NOT EXISTS dod_contract_announcements_date_idx ON public.dod_contract_announcements (announcement_date);

CREATE TABLE IF NOT EXISTS public.dod_contract_awards (
  id                       text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  announcement_id          text NOT NULL REFERENCES public.dod_contract_announcements (id) ON DELETE CASCADE,
  announcement_date        date,
  component                text,
  ordinal                  integer NOT NULL CHECK (ordinal >= 0),
  raw_text                 text NOT NULL,
  parse_status             text NOT NULL CHECK (parse_status IN ('parsed', 'partial', 'unparsed')),
  contractors              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(contractors) = 'array'),
  multiple_award           boolean NOT NULL DEFAULT false,
  amount_usd               numeric CHECK (amount_usd IS NULL OR amount_usd >= 0),
  action                   text CHECK (action IS NULL OR action IN ('modification', 'order', 'award')),
  contract_numbers         text[] NOT NULL DEFAULT '{}',
  primary_contract_number  text,
  modification_number      text,
  work_locations           text,
  completion_date          date,
  contracting_activity     text,
  competed                 boolean,
  offers_received          integer CHECK (offers_received IS NULL OR offers_received >= 0),
  obligated_at_award_usd   numeric CHECK (obligated_at_award_usd IS NULL OR obligated_at_award_usd >= 0),
  parser_version           text NOT NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (announcement_id, ordinal)
);

CREATE INDEX IF NOT EXISTS dod_contract_awards_contract_numbers_idx ON public.dod_contract_awards USING gin (contract_numbers);
CREATE INDEX IF NOT EXISTS dod_contract_awards_date_idx ON public.dod_contract_awards (announcement_date);

COMMENT ON TABLE public.dod_contract_announcements IS
  'Department of War daily contract announcement emails (accepted or quarantined). Source of dod_contract_awards.';
COMMENT ON TABLE public.dod_contract_awards IS
  'One row per announcement paragraph; parse_status says how much was parsed. Independent check on USAspending.';

ALTER TABLE public.dod_contract_announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dod_contract_announcements FORCE ROW LEVEL SECURITY;
ALTER TABLE public.dod_contract_awards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dod_contract_awards FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.dod_contract_announcements FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.dod_contract_awards FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dod_contract_announcements TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.dod_contract_awards TO service_role;

NOTIFY pgrst, 'reload schema';
