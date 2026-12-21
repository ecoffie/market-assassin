-- AGENCIES PROVENANCE — distinguish customer-chosen target agencies from auto-seeded lists.
--
-- WHY THIS EXISTS (PR #3506 review, 2026-12-16):
-- When a user saves a profile (NAICS or keywords) without setting target agencies,
-- POST /api/alerts/preferences and POST /api/app/profile auto-seed up to 10 buying
-- agencies via deriveAgenciesFromProfile(..., 10). Those users never chose an agency
-- boundary; applying a hard agency filter to auto-seeded lists would silently narrow
-- their briefings, alerts, and opportunity feed to 10 agencies.
--
-- Values:
--   user_confirmed  the customer explicitly chose or edited their agencies list
--                   (hard agency filter applies)
--   auto_seeded     Mindy auto-filled the top buying agencies on profile save without
--                   agencies (keep soft-boost behavior; DO NOT hard-filter)
--   NULL            NULL = provenance unknown → NOT enforced (keeps soft ranking boost;
--                   never assumes a pre-migration row was customer-chosen).
--
-- No broad backfill is performed here: deriveAgenciesFromProfile writes dynamic
-- spend-ranked lists (no fixed placeholder set), so guessing provenance on existing
-- rows would fabricate provenance. Only rows proven to be customer-chosen should be
-- updated to 'user_confirmed' (e.g. single-row scripts/set-agencies-source.ts).
--
-- Apply (after owner approval):
--   npm run migrate -- --go --only 20261216_agencies_source_provenance.sql

ALTER TABLE user_notification_settings
  ADD COLUMN IF NOT EXISTS agencies_source text
    CHECK (agencies_source IN ('user_confirmed', 'auto_seeded'));

COMMENT ON COLUMN user_notification_settings.agencies_source IS
  'How agencies came to be set: user_confirmed | auto_seeded. '
  'NULL = provenance unknown → NOT enforced. '
  'Only user_confirmed lists enforce the hard agency boundary; '
  'auto_seeded and NULL rows keep soft ranking boost only.';

CREATE INDEX IF NOT EXISTS idx_uns_agencies_source
  ON user_notification_settings (agencies_source);
