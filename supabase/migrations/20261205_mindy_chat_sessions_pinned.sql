-- Ask Mindy history: pinned conversations (2026-12-05).
--
-- The /app Ask Mindy sidebar splits history into "Pinned" and "Recents", like Claude's sidebar.
-- pinned_at is NULL for an unpinned conversation and the pin time for a pinned one (Pinned is
-- sorted by pinned_at desc). Nullable, no default: every existing conversation stays unpinned.
--
-- Additive and idempotent. Access is unchanged: it is read and written only by the service-role API
-- (/api/app/chat-sessions), which scopes every read/write to the verified caller's user_email.
-- Live state (read 2026-12-05, not visible in the checked-in migrations): RLS is ENABLED with one
-- policy, service_role_full_access (service_role, ALL), and no anon/authenticated grants, so the
-- runner's post-apply verify (--allow-rls-only for altered tables) is expected to pass.
--
-- The API tolerates this column being absent (it lists everything as unpinned and PATCH reports
-- the missing column), so deploy order does not matter.

-- Fail fast instead of queueing app traffic behind the ACCESS EXCLUSIVE lock (Codex review).
SET LOCAL lock_timeout = '5s';

ALTER TABLE mindy_chat_sessions ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ;

-- Serves the per-user pin count (the 20-pin cap check in PATCH).
CREATE INDEX IF NOT EXISTS idx_chat_sessions_email_pinned
  ON mindy_chat_sessions(user_email, pinned_at DESC)
  WHERE pinned_at IS NOT NULL;

NOTIFY pgrst, 'reload schema';
