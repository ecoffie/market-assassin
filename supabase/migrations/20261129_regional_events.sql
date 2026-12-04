-- Regional events feed: APEX Accelerator / SBA district / state matchmaker events, read from each organizer's own
-- calendar feed (2026-11-29). Design: tasks/events-50-state-feed-design-2026-11-27.md (#2532).
-- Adapters: src/lib/events/regional-adapters.ts · sync plan: src/lib/events/regional-sync.ts.
--
-- ⛔ NOT APPLIED. Apply only with Eric's approval: npm run migrate -- --go --only 20261129_regional_events.sql
-- Idempotent: IF NOT EXISTS throughout. No data is written by this file (the registry is seeded separately, by review).
--
-- Rules the tables encode:
--   * One registry row per ORGANIZER FEED, never per event. Sources are added by a person after opening the page.
--   * An event row exists only when the feed states a start date (event_date NOT NULL). No inferred dates.
--   * An event that disappears from its feed gets removed_at (kept for history, never shown) — never a hard delete.
--   * last_ok_at / last_error / consecutive_failures are internal operations fields (no-date rule for customer text).

CREATE TABLE IF NOT EXISTS regional_event_sources (
  id                    text PRIMARY KEY,                -- stable slug, e.g. 'va-apex-ecenterdirect'
  state                 text NOT NULL CHECK (state ~ '^[A-Z]{2}$'),
  organizer             text NOT NULL,
  organizer_url         text NOT NULL CHECK (organizer_url ~ '^https://'),
  kind                  text NOT NULL CHECK (kind IN ('apex', 'matchmaker', 'industry_day', 'conference')),
  adapter               text NOT NULL CHECK (adapter IN ('ecenterdirect', 'tribe_rest', 'ical', 'static_page')),
  feed_url              text CHECK (feed_url IS NULL OR feed_url ~ '^https://'),  -- NULL only for static_page
  timezone              text NOT NULL DEFAULT 'America/New_York',                  -- for feeds that send UTC instants
  exclude_title_prefixes text[] NOT NULL DEFAULT '{}',   -- e.g. eCenterDirect 'LOCAL EVENT' = third-party listings
  enabled               boolean NOT NULL DEFAULT false,  -- a source starts disabled; enabling is a reviewed act
  last_ok_at            timestamptz,
  last_error            text,
  last_event_count      integer,
  consecutive_failures  integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT regional_event_sources_feed_required CHECK (adapter = 'static_page' OR feed_url IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS regional_events (
  source_id       text NOT NULL REFERENCES regional_event_sources(id) ON DELETE CASCADE,
  external_id     text NOT NULL,                 -- the feed's own event id (or a stable hash of url+start for iCal without UID)
  title           text NOT NULL,
  event_date      date NOT NULL,                 -- the local start date the feed states
  event_end_date  date,
  url             text NOT NULL CHECK (url ~ '^https://'),
  location        text,
  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  removed_at      timestamptz,                   -- set when the event left its feed; reset to NULL if it returns
  PRIMARY KEY (source_id, external_id)
);

-- Server-only tables: RLS on with no client policies, AND the Supabase default client grants revoked (a table
-- that only enables RLS still carries anon/authenticated privileges; scripts/verify-migration.ts fails on that).
ALTER TABLE regional_event_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE regional_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON regional_event_sources, regional_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON regional_event_sources, regional_events TO service_role;

CREATE INDEX IF NOT EXISTS idx_regional_events_date ON regional_events (event_date) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_regional_event_sources_state ON regional_event_sources (state);

COMMENT ON TABLE regional_event_sources IS
  'Organizer calendar feeds (APEX / SBA district / state matchmakers), one row per feed, added by a person after opening the page. Ops fields are internal.';
COMMENT ON TABLE regional_events IS
  'Events read from regional_event_sources feeds. A row exists only with a feed-stated start date. removed_at = left the feed (history), never shown.';
