-- ROLLBACK for supabase/migrations/20261003_briefings_enabled_default_false.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Restores the previous column default (true). Catalog-only; no rows are read or rewritten, so rows
-- created while the default was false keep the value they were written with. Safe to re-run.
ALTER TABLE IF EXISTS user_notification_settings ALTER COLUMN briefings_enabled SET DEFAULT true;
