-- ROLLBACK for supabase/migrations/20261119_scorecard_reader.sql
-- Not a migration: lives outside supabase/migrations so the runner never applies it.
-- Run manually as the migration role (psql -v ON_ERROR_STOP=1 -f <this file>), ONLY after
-- Eric's OK, and only after SCORECARD_ROTATOR_URL has been removed from the server.
--
-- One transaction: if any statement fails, nothing is changed and the ledger row stays.
--
-- Re-runnable. Every step is guarded (IF EXISTS, to_regclass, to_regprocedure, pg_roles), so
-- running it again after a full or a partial rollback (one that stopped part-way, or a hand-run
-- subset of these steps) finishes the remaining steps and changes nothing else. The order is
-- chosen so each step still works when an earlier one already ran:
--   1. both roles lose LOGIN and their open sessions end (step 1 of revocation; a terminated
--      backend cannot reconnect because LOGIN is gone)
--   2. the four scorecard_reader_select policies are dropped
--   3. both functions are dropped (that removes their EXECUTE grants)
--   4. every remaining direct grant to either role, and every membership, is revoked
--   5. anything still owned by or granted to either role is dropped with DROP OWNED BY
--   6. both roles are dropped
--
-- Audit history is KEPT. public.scorecard_credential_audit (run id, actor, expiry; never a
-- password) stays after the rollback, owned by the migration role and readable by nobody else.
-- Delete it only if Eric decides to, with the separate statement at the bottom.
--
-- If DROP ROLE fails with "role ... cannot be dropped because some objects depend on it":
-- the error DETAIL names each object. A dependency in THIS database is removed by step 5, so it
-- comes from another database in the cluster (privileges or objects there). Connect to that
-- database as the migration role and run, for each role:
--   REASSIGN OWNED BY scorecard_reader TO CURRENT_USER;  DROP OWNED BY scorecard_reader;
-- then re-run this file. Never drop the objects the DETAIL names without reading them first.
--
-- Afterwards the ledger row is gone, so `npm run migrate` sees the migration as pending again.

BEGIN;

-- 1. No new logins, and end the sessions already open (VALID UNTIL only stops new logins).
DO $$
DECLARE
  r text;
  s record;
BEGIN
  FOREACH r IN ARRAY ARRAY['scorecard_reader', 'scorecard_rotator'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('ALTER ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
  -- Ending another role's session needs pg_signal_backend (or the privileges of that role).
  -- Without it this warns instead of failing: with LOGIN gone those sessions still end by
  -- themselves within idle_session_timeout (60s) or at their next statement_timeout.
  FOR s IN
    SELECT a.pid, a.usename FROM pg_stat_activity a
    WHERE a.usename IN ('scorecard_reader', 'scorecard_rotator') AND a.pid <> pg_backend_pid()
  LOOP
    BEGIN
      PERFORM pg_terminate_backend(s.pid);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE WARNING 'scorecard rollback: could not end session % of %; it ends within 60s', s.pid, s.usename;
    END;
  END LOOP;
END $$;

-- 2. Policies.
DO $$
BEGIN
  IF to_regclass('public.data_source_instances') IS NOT NULL THEN
    DROP POLICY IF EXISTS scorecard_reader_select ON public.data_source_instances;
  END IF;
  IF to_regclass('public.institute_sources') IS NOT NULL THEN
    DROP POLICY IF EXISTS scorecard_reader_select ON public.institute_sources;
  END IF;
  IF to_regclass('public.cron_jobs') IS NOT NULL THEN
    DROP POLICY IF EXISTS scorecard_reader_select ON public.cron_jobs;
  END IF;
  IF to_regclass('public.cron_job_runs') IS NOT NULL THEN
    DROP POLICY IF EXISTS scorecard_reader_select ON public.cron_job_runs;
  END IF;
END $$;

-- 3. Functions.
DROP FUNCTION IF EXISTS public.scorecard_rotate_reader_password(text, text, text, text, text, text);
DROP FUNCTION IF EXISTS public.scorecard_institute_resolution(uuid[]);

-- 4. Remaining direct grants and memberships (the column SELECTs, schema USAGE, anything added
--    by hand). Uses the same catalog walk as the migration's reconcile step.
DO $$
DECLARE
  o record;
  ours oid[] := ARRAY(
    SELECT oid FROM pg_roles WHERE rolname IN ('scorecard_reader', 'scorecard_rotator')
  );
BEGIN
  IF cardinality(ours) = 0 THEN
    RETURN;
  END IF;

  FOR o IN
    SELECT am.roleid::regrole AS granted, am.member::regrole AS member, am.grantor::regrole AS grantor
    FROM pg_auth_members am
    WHERE am.member = ANY (ours)
       OR (am.roleid = ANY (ours) AND am.member <> (SELECT oid FROM pg_roles WHERE rolname = current_user))
  LOOP
    EXECUTE format('REVOKE %s FROM %s GRANTED BY %s', o.granted, o.member, o.grantor);
  END LOOP;

  FOR o IN
    SELECT DISTINCT c.oid::regclass AS rel, c.relkind
    FROM pg_class c
    WHERE EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = ANY (ours))
       OR EXISTS (
         SELECT 1 FROM pg_attribute at, aclexplode(at.attacl) a
         WHERE at.attrelid = c.oid AND a.grantee = ANY (ours)
       )
  LOOP
    FOR i IN 1 .. cardinality(ours) LOOP
      EXECUTE format('REVOKE ALL ON %s %s FROM %s',
        CASE WHEN o.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, o.rel, ours[i]::regrole);
    END LOOP;
  END LOOP;

  FOR o IN
    SELECT p.oid::regprocedure AS fn, p.prokind
    FROM pg_proc p
    WHERE EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = ANY (ours))
  LOOP
    FOR i IN 1 .. cardinality(ours) LOOP
      EXECUTE format('REVOKE ALL ON %s %s FROM %s',
        CASE o.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, o.fn, ours[i]::regrole);
    END LOOP;
  END LOOP;

  FOR o IN
    SELECT n.nspname AS nsp
    FROM pg_namespace n
    WHERE EXISTS (SELECT 1 FROM aclexplode(n.nspacl) a WHERE a.grantee = ANY (ours))
  LOOP
    FOR i IN 1 .. cardinality(ours) LOOP
      EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %s', o.nsp, ours[i]::regrole);
    END LOOP;
  END LOOP;
END $$;

-- 5 and 6. Anything still owned by or granted to either role in this database, then the roles.
--    The migration assertion refuses objects owned by these roles, so DROP OWNED BY normally
--    finds only leftover privileges (database CONNECT/TEMP grants, default privileges).
DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['scorecard_reader', 'scorecard_rotator'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('DROP OWNED BY %I', r);
      EXECUTE format('DROP ROLE %I', r);
    END IF;
  END LOOP;
END $$;

DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN
    DELETE FROM public.schema_migrations WHERE version = '20261119_scorecard_reader.sql';
  END IF;
END $$;

COMMIT;

-- Only if Eric decides the audit history should go (separate, deliberate step):
--   DROP TABLE IF EXISTS public.scorecard_credential_audit;
