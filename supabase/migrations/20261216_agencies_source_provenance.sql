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
--   NULL            legacy row written before this column existed, where auto-seeding
--                   cannot be proven from the row alone — treated as chosen so
--                   existing customer-configured lists keep the hard filter.
--
-- No heuristic backfill is performed here: deriveAgenciesFromProfile writes dynamic
-- spend-ranked lists (no fixed placeholder set), so guessing provenance on existing
-- rows would fabricate provenance. Only rows proven to be auto-seeded should ever be
-- updated to 'auto_seeded'.
--
-- Apply (after owner approval):
--   npm run migrate -- --go --only 20261216_agencies_source_provenance.sql

ALTER TABLE user_notification_settings
  ADD COLUMN IF NOT EXISTS agencies_source text
    CHECK (agencies_source IN ('user_confirmed', 'auto_seeded'));

COMMENT ON COLUMN user_notification_settings.agencies_source IS
  'How agencies came to be set: user_confirmed | auto_seeded. '
  'NULL = historical row whose provenance cannot be proven auto-seeded (treated as chosen). '
  'Only user_confirmed (and legacy NULL) lists enforce the hard agency boundary; '
  'auto_seeded lists keep soft ranking boost only.';

CREATE INDEX IF NOT EXISTS idx_uns_agencies_source
  ON user_notification_settings (agencies_source);
