-- Ask Mindy history: compare-and-set guard for pin / unpin (#3025 P1-1, 2026-12-11).
--
-- A pin request that timed out at the gateway keeps running in Postgres (aborting a client request does not cancel
-- its statement). If the client retried and then unpinned, that original statement can commit last and re-pin the
-- conversation. PATCH /api/app/chat-sessions now stamps every pin change with the time the server RECEIVED the
-- request and updates only a row whose pin_changed_at is older (or NULL), so a late original matches no row.
--
-- pin_changed_at is NULL for every existing conversation (never changed under the guard, so the first write always
-- matches). Nullable, no default, no backfill, no index: it is only read in the WHERE of a primary-key update.
--
-- Additive and idempotent. Access is unchanged: the column is read and written only by the service-role API
-- (/api/app/chat-sessions), which scopes every read/write to the verified caller's user_email. RLS state is the same
-- as for 20261205_mindy_chat_sessions_pinned.sql (service_role_full_access only), so the runner's post-apply verify
-- (--allow-rls-only for altered tables) is expected to pass.
--
-- The API tolerates this column being absent (it falls back to the unguarded update), so deploy order does not matter.
-- NOT applied by the PR that adds it. Eric applies it after the backup/PITR check:
--   npm run migrate -- --go --only 20261211_mindy_chat_sessions_pin_changed_at.sql
-- Rollback: supabase/rollbacks/20261211_mindy_chat_sessions_pin_changed_at.down.sql

-- Fail fast instead of queueing app traffic behind the ACCESS EXCLUSIVE lock.
SET LOCAL lock_timeout = '5s';

ALTER TABLE mindy_chat_sessions ADD COLUMN IF NOT EXISTS pin_changed_at TIMESTAMPTZ;

NOTIFY pgrst, 'reload schema';
