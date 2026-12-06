-- ROLLBACK for supabase/migrations/20261205_mindy_chat_sessions_pinned.sql.
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually (psql -v ON_ERROR_STOP=1 -f <this file>) ONLY with Eric's OK.
--
-- ⚠️ DATA LOST: every user's pins. Dropping mindy_chat_sessions.pinned_at erases which conversations were
-- pinned and when; re-applying the forward migration brings the column back EMPTY (everything unpinned).
-- The conversations themselves (titles, messages, updated_at) and every other column are kept.
--
-- Safe for the app: /api/app/chat-sessions detects the missing column — GET falls back to the legacy select and
-- lists every conversation as unpinned (Recents only); PATCH returns 409 `pinning_unavailable`.
--
-- One transaction; every step is IF EXISTS, so it is safe to re-run after a full or partial rollback.
-- DROP COLUMN is catalog-only but takes a brief ACCESS EXCLUSIVE lock; lock_timeout fails fast (nothing changed)
-- instead of queueing writers. Re-run off-peak if it times out.
-- Afterwards the ledger row is gone, so `npm run migrate` sees the forward file as pending again.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX IF EXISTS public.idx_chat_sessions_email_pinned;
ALTER TABLE public.mindy_chat_sessions DROP COLUMN IF EXISTS pinned_at;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261205_mindy_chat_sessions_pinned.sql';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';

COMMIT;
