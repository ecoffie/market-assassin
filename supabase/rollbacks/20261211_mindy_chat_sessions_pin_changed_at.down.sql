-- ROLLBACK for supabase/migrations/20261211_mindy_chat_sessions_pin_changed_at.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- Data lost: only the per-conversation "when was this last pinned or unpinned" stamp. pinned_at (which
-- conversations are pinned, and when) and every other column are untouched, so no user's pins change. Re-applying
-- the forward migration brings the column back EMPTY (NULL), which the compare-and-set treats as "never changed".
--
-- Safe for the app: /api/app/chat-sessions detects the missing column and pins / unpins with the unguarded update,
-- exactly as before the migration (the late-original-pin race is open again until the column is back).
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.
-- DROP COLUMN is catalog-only but takes a brief ACCESS EXCLUSIVE lock; lock_timeout fails fast (nothing changed)
-- instead of queueing writers. Re-run off-peak if it times out.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.mindy_chat_sessions DROP COLUMN IF EXISTS pin_changed_at;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261211_mindy_chat_sessions_pin_changed_at.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
