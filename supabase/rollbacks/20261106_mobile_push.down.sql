-- ROLLBACK for supabase/migrations/20261106_mobile_push.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- ⚠️ DATA LOST: every registered app device token (mobile_push_tokens) and the push history
-- (mobile_push_log). Users re-register automatically the next time they open the app signed in
-- (NativeBridge), so the only lasting loss is the per-day "already pushed" record.
--
-- Safe for the app:
--   * /api/app/push-token returns 500 "Could not register device"; NativeBridge ignores it.
--   * /api/cron/send-mobile-push throws on the first read and reports an error outcome; it sends nothing.
--   * Nothing on the website reads these tables.
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS public.mobile_push_log;
DROP TABLE IF EXISTS public.mobile_push_tokens;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261106_mobile_push.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
