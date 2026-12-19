-- Mindy Day registration: one mindy_day_registered row per email, enforced by the database (#3439 review).
--
-- src/lib/signup-events.ts recordMindyDayRegistered() looks for a prior row, then inserts. Two overlapping
-- send-confirmation calls for the same email can both see no prior row and both insert. The only email unique
-- index on signup_events (20261114_signup_events_account_verified.sql) covers event_type = 'account_verified',
-- so nothing stopped the second row. This partial unique index makes the losing insert fail with 23505, which
-- recordMindyDayRegistered() already treats as "already recorded".
--
-- SAFE ON EXISTING DATA. Step 1 runs before the index so a duplicate already in the table cannot make the build
-- fail. It deletes nothing: per user_email it keeps the EARLIEST mindy_day_registered row (created_at, then id)
-- and relabels any later one to event_type 'mindy_day_registered_duplicate', recording the kept row's id in
-- metadata.duplicate_of. Registration counts then read one row per email; the relabelled rows stay for audit.
-- (The event is new in #3439, so production should hold zero such rows; the step is a no-op then.)
-- The table lock blocks writes (reads continue) from the relabel until the index is built, so no new duplicate
-- can land in between. The runner wraps the file in BEGIN/COMMIT, so all of it commits or none of it does.
-- Idempotent: re-running relabels nothing and the index already exists.
--
-- NOT applied by the PR that adds it. Eric applies it:
--   npm run migrate -- --go --only 20261215_signup_events_mindy_day_registered_once.sql
-- Rollback: supabase/rollbacks/20261215_signup_events_mindy_day_registered_once.down.sql

-- Fail fast instead of queueing signup traffic behind the lock.
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.signup_events IN SHARE ROW EXCLUSIVE MODE;

-- Step 1 (data-preserving): relabel later duplicates; the earliest row per email stays mindy_day_registered.
WITH ranked AS (
  SELECT id,
         first_value(id) OVER w AS keep_id,
         row_number() OVER w AS rn
  FROM public.signup_events
  WHERE event_type = 'mindy_day_registered'
  WINDOW w AS (PARTITION BY user_email ORDER BY created_at, id)
)
UPDATE public.signup_events s
   SET event_type = 'mindy_day_registered_duplicate',
       metadata = coalesce(s.metadata, '{}'::jsonb) || jsonb_build_object('duplicate_of', r.keep_id::text)
  FROM ranked r
 WHERE s.id = r.id
   AND r.rn > 1;

-- Step 2: at most one mindy_day_registered row per email from now on.
CREATE UNIQUE INDEX IF NOT EXISTS signup_events_mindy_day_registered_once
  ON public.signup_events (user_email)
  WHERE event_type = 'mindy_day_registered';

NOTIFY pgrst, 'reload schema';
