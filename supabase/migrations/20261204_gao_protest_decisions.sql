-- GAO bid protest decisions: bulk seed from the public CC-BY dataset (2026-12-04).
-- DESIGN ONLY: NOT APPLIED. Apply only after Eric's go and an independent review, with:
--   npm run migrate -- --go --only 20261204_gao_protest_decisions.sql
--
-- Source: https://github.com/KMisener90/GAO-Bid-Protest-Dataset (CC BY 4.0; the author claims no rights in
-- the GAO decisions themselves). Attribution: every row carries source_dataset + source_version (the commit
-- hash the file came from) + source_license, as the dataset README asks.
-- Loader: scripts/load-gao-protest-dataset.mts (dry run by default). Parsing: src/lib/gao-protests/dataset.ts.
--
-- Scope of this table: what the file actually holds. One row per published decision: case name, the B-number
-- field as published and its well-formed identifiers, published date, and the decision text. The file has NO
-- protester, agency, solicitation or outcome columns, so this table has none either. Those come from a later,
-- separately reviewed extraction step; they are never filled with a guess or a default.
--
-- Rules carried into the schema:
--   * unknown is never empty: a decision with no text is text_status='missing' with raw_text NULL;
--   * partial text is labelled, never passed off as a decision: text_status says whether the "Matter of:"
--     opening was found ('decision_found'), the source lost the opening ('opening_missing', 1,023 of 5,659
--     measured 2026-12-04, not recoverable from any other row), or the page is unclassified
--     ('unrecognized_page', 22). decision_text is set ONLY for 'decision_found', never the page navigation;
--   * text_truncation_suspected covers both ends: a cut tail (cell limit) or a missing opening;
--   * malformed identifiers are counted (malformed_b_number_tokens), never coerced into b_numbers;
--   * the id is deterministic, so re-running the loader updates rows instead of duplicating them.
-- Additive and idempotent: new objects only. RLS on with no client policies; service role only.

CREATE TABLE IF NOT EXISTS public.gao_protest_decisions (
  id                         text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{32}$'),
  case_name                  text NOT NULL,
  b_number_field             text NOT NULL,          -- as published, e.g. 'B-421654.2, B-421654.3'
  b_numbers                  text[] NOT NULL DEFAULT '{}'
                               CHECK (array_position(b_numbers, NULL) IS NULL),
  primary_b_number           text CHECK (primary_b_number IS NULL OR primary_b_number ~ '^B-[0-9]{6}$'),
  malformed_b_number_tokens  integer NOT NULL DEFAULT 0 CHECK (malformed_b_number_tokens >= 0),
  published_date             date NOT NULL,
  source_url                 text CHECK (source_url IS NULL OR source_url LIKE 'https://www.gao.gov/products/%'),
  raw_text                   text,                   -- rejoined source text, page chrome included
  decision_text              text,                   -- from "Matter of:" onward; NULL when not located
  text_status                text NOT NULL CHECK (text_status IN ('decision_found', 'opening_missing', 'unrecognized_page', 'missing')),
  raw_fragment_count         integer NOT NULL CHECK (raw_fragment_count >= 0),
  text_truncation_suspected  boolean NOT NULL DEFAULT false,
  source_dataset             text NOT NULL,
  source_version             text NOT NULL,
  source_license             text NOT NULL,
  loaded_at                  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gao_protest_decisions_text_consistent CHECK (
    (text_status = 'decision_found' AND raw_text IS NOT NULL AND decision_text IS NOT NULL AND raw_fragment_count > 0)
    OR (text_status IN ('opening_missing', 'unrecognized_page') AND raw_text IS NOT NULL AND decision_text IS NULL AND raw_fragment_count > 0)
    OR (text_status = 'missing' AND raw_text IS NULL AND decision_text IS NULL AND raw_fragment_count = 0)
  ),
  CONSTRAINT gao_protest_decisions_primary_in_list CHECK (
    (primary_b_number IS NULL) = (cardinality(b_numbers) = 0)
  )
);

COMMENT ON TABLE public.gao_protest_decisions IS
  'Published GAO bid protest decisions, seeded from KMisener90/GAO-Bid-Protest-Dataset (CC BY 4.0). No outcome, agency or protester fields: those need a separate extraction step.';

CREATE INDEX IF NOT EXISTS idx_gao_protest_decisions_b_numbers ON public.gao_protest_decisions USING gin (b_numbers);
CREATE INDEX IF NOT EXISTS idx_gao_protest_decisions_primary ON public.gao_protest_decisions (primary_b_number);
CREATE INDEX IF NOT EXISTS idx_gao_protest_decisions_text_status ON public.gao_protest_decisions (text_status);
CREATE INDEX IF NOT EXISTS idx_gao_protest_decisions_published ON public.gao_protest_decisions (published_date DESC);

ALTER TABLE public.gao_protest_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gao_protest_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.gao_protest_decisions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.gao_protest_decisions TO service_role;

-- PostgREST caches the schema: reload it so the new table is visible to the API (the loader pre-flight reads it).
NOTIFY pgrst, 'reload schema';
