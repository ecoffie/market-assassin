-- NOT APPLIED.
-- Do not apply this migration, create these roles, set the rotator credential,
-- deploy the route, or set any secret until two independent reviews and Eric's
-- explicit OK on the exact commit. After that, and only then, Release Bay runs:
--   npm run migrate -- --go --only 20261119_scorecard_reader.sql
-- Never a bare --go. The runner wraps this file in one transaction: if any
-- statement or the assertion block at the end fails, nothing is kept (Postgres
-- role creation is transactional too).
--
-- scorecard_reader is a direct SQL login. No password is stored in this file.
-- Eric sets the one-time rotator password himself (runbook: Production setup).
-- Each scorecard run receives a new reader password whose LOGIN validity ends
-- 30 minutes later. VALID UNTIL is checked only when a session authenticates:
-- it does not end a session that is already open (runbook: Sessions).
--
-- PostgREST is not used. authenticator is not granted this role, and the
-- assertion block refuses any role that is a member of these two roles.
--
-- What this migration guarantees (enforced by the assertion block, which fails
-- the migration otherwise):
--   * Neither role is a member of any role, and no role other than the migration
--     role (the creator) is a member of either.
--   * The only privileges granted directly to either role are the ones below:
--     USAGE on schema public, the reader's column SELECTs, and one EXECUTE each.
--   * Counting privileges that come through PUBLIC as well, neither role can use
--     any table-level privilege on any table, view or sequence it can reach, the
--     reader can SELECT exactly the granted columns and no others, and the
--     rotator can use no column at all.
--   * No default privileges name either role, and neither role owns anything.
--   * Both functions and the audit table are owned by the migration role.
-- What it does NOT remove: privileges every login holds through PUBLIC that are
-- not table privileges: CONNECT and TEMP on the database, EXECUTE on functions
-- that never revoked it from PUBLIC, and reading the system catalogs. The
-- assertion block lists any SECURITY DEFINER function either role can execute
-- through PUBLIC as a WARNING in the migration output; the runbook says how the
-- release operator reviews that list.
--
-- The reader's read-only setting (default_transaction_read_only) is a session
-- default it may change. Its write boundary is the ACL above plus RLS.
--
-- Rerunnable: rerunning reconciles drift it owns (memberships it can revoke,
-- direct grants it can revoke, the four policies, function and table owners) and
-- fails on drift it cannot fix (a grant made by another grantor, a PUBLIC table
-- grant, a divergent audit table) instead of silently keeping it.
-- Rollback: supabase/rollbacks/20261119_scorecard_reader.down.sql.

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scorecard_reader') THEN
    CREATE ROLE scorecard_reader LOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      CONNECTION LIMIT 3;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'scorecard_rotator') THEN
    CREATE ROLE scorecard_rotator LOGIN NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
      CONNECTION LIMIT 2;
  END IF;
END $$;

-- ALTER ROLE names only attributes any CREATEROLE role may set. PostgreSQL checks
-- the caller's right to an attribute whenever the clause is NAMED, even as NO...:
-- naming SUPERUSER, REPLICATION or BYPASSRLS fails for the non-superuser migration
-- role on Supabase with 42501 "permission denied to alter role", and naming
-- CREATEDB needs the caller to hold CREATEDB. CREATE ROLE above already leaves
-- all five off, and the assertion block at the end still fails the migration if
-- either role holds any of them.
ALTER ROLE scorecard_reader LOGIN NOINHERIT
  CONNECTION LIMIT 3;
ALTER ROLE scorecard_reader SET default_transaction_read_only = on;
ALTER ROLE scorecard_reader SET statement_timeout = '20s';
ALTER ROLE scorecard_reader SET idle_in_transaction_session_timeout = '15s';
ALTER ROLE scorecard_reader SET idle_session_timeout = '60s';

ALTER ROLE scorecard_rotator LOGIN NOINHERIT
  CONNECTION LIMIT 2;
ALTER ROLE scorecard_rotator SET statement_timeout = '5s';
ALTER ROLE scorecard_rotator SET idle_session_timeout = '60s';

-- ---------------------------------------------------------------------------
-- Reconcile drift: memberships and every direct grant to either role.
-- A revoke this role is not allowed to make is skipped here and then fails the
-- assertion block, so nothing unexpected survives silently.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  m record;
  o record;
  ours oid[] := ARRAY(
    SELECT oid FROM pg_roles WHERE rolname IN ('scorecard_reader', 'scorecard_rotator')
  );
BEGIN
  -- Roles these two are members of, and roles that are members of these two
  -- (except the migration role, which PostgreSQL 16 records as their creator).
  FOR m IN
    SELECT am.roleid::regrole AS granted, am.member::regrole AS member, am.grantor::regrole AS grantor
    FROM pg_auth_members am
    WHERE am.member = ANY (ours)
       OR (am.roleid = ANY (ours) AND am.member <> (SELECT oid FROM pg_roles WHERE rolname = current_user))
  LOOP
    BEGIN
      EXECUTE format('REVOKE %s FROM %s GRANTED BY %s', m.granted, m.member, m.grantor);
    EXCEPTION WHEN insufficient_privilege OR invalid_grant_operation OR undefined_object THEN
      RAISE NOTICE 'scorecard: could not revoke membership % from % (granted by %)', m.granted, m.member, m.grantor;
    END;
  END LOOP;

  -- Tables, views, sequences: table-level and column-level grants.
  FOR o IN
    SELECT DISTINCT c.oid::regclass AS rel, c.relkind
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND (
        EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = ANY (ours))
        OR EXISTS (
          SELECT 1 FROM pg_attribute at, aclexplode(at.attacl) a
          WHERE at.attrelid = c.oid AND a.grantee = ANY (ours)
        )
      )
  LOOP
    BEGIN
      IF o.relkind = 'S' THEN
        EXECUTE format('REVOKE ALL ON SEQUENCE %s FROM scorecard_reader, scorecard_rotator', o.rel);
      ELSE
        EXECUTE format('REVOKE ALL ON TABLE %s FROM scorecard_reader, scorecard_rotator', o.rel);
      END IF;
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'scorecard: could not revoke grants on %', o.rel;
    END;
  END LOOP;

  -- Functions and procedures.
  FOR o IN
    SELECT p.oid::regprocedure AS fn, p.prokind
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = ANY (ours))
  LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON %s %s FROM scorecard_reader, scorecard_rotator',
        CASE o.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END, o.fn);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'scorecard: could not revoke grants on %', o.fn;
    END;
  END LOOP;

  -- Schemas.
  FOR o IN
    SELECT n.nspname AS nsp
    FROM pg_namespace n
    WHERE EXISTS (SELECT 1 FROM aclexplode(n.nspacl) a WHERE a.grantee = ANY (ours))
  LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON SCHEMA %I FROM scorecard_reader, scorecard_rotator', o.nsp);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE 'scorecard: could not revoke grants on schema %', o.nsp;
    END;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- The intended grants.
-- ---------------------------------------------------------------------------
GRANT USAGE ON SCHEMA public TO scorecard_reader;
GRANT USAGE ON SCHEMA public TO scorecard_rotator;

GRANT SELECT (
  source_key,
  name,
  dataset_key,
  source_state,
  watch_cadence_days,
  last_poll,
  last_successful_check,
  last_verified_ingest,
  last_data_advance
) ON TABLE public.data_source_instances TO scorecard_reader;

GRANT SELECT (job_name, enabled)
  ON TABLE public.cron_jobs TO scorecard_reader;

GRANT SELECT (job_name, started_at, finished_at, status, http_status)
  ON TABLE public.cron_job_runs TO scorecard_reader;

GRANT SELECT (created_at, last_modified)
  ON TABLE public.sam_opportunities TO scorecard_reader;

GRANT SELECT (created_at, title, source_agency, source_url)
  ON TABLE public.agency_forecasts TO scorecard_reader;

GRANT SELECT (
  id,
  agency,
  pain_point,
  source,
  source_url,
  institute_source_ids,
  confidence,
  status,
  last_evidence_at,
  created_at
) ON TABLE public.agency_pain_points_db TO scorecard_reader;

GRANT SELECT (
  id,
  source_type,
  document_number,
  source_url,
  publication_date,
  title,
  canonical_agency,
  discovered_at
) ON TABLE public.institute_sources TO scorecard_reader;

-- ---------------------------------------------------------------------------
-- Resolution flags without raw text.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scorecard_institute_resolution(source_ids uuid[])
RETURNS TABLE (
  id uuid,
  discovered_at timestamptz,
  resolution_status text,
  resolution_flag text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s.id,
    s.discovered_at,
    CASE
      WHEN s.raw #>> '{acquisition,resolution_status}' IN ('open', 'closed')
        THEN s.raw #>> '{acquisition,resolution_status}'
      ELSE 'unknown'
    END,
    CASE s.raw #>> '{acquisition,resolution_status}'
      WHEN 'open' THEN 'confirmed_unresolved'
      WHEN 'closed' THEN 'historical'
      ELSE 'unknown'
    END
  FROM public.institute_sources s
  WHERE source_ids IS NOT NULL
    AND s.id = ANY(source_ids);
$$;

-- CREATE OR REPLACE keeps an existing owner; set it explicitly.
ALTER FUNCTION public.scorecard_institute_resolution(uuid[]) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION public.scorecard_institute_resolution(uuid[]) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.scorecard_institute_resolution(uuid[]) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.scorecard_institute_resolution(uuid[]) FROM authenticated;
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION public.scorecard_institute_resolution(uuid[]) TO scorecard_reader;

-- ---------------------------------------------------------------------------
-- Audit table. History is kept by the rollback unless Eric decides otherwise.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.scorecard_credential_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  jti text NOT NULL UNIQUE,
  run_id text NOT NULL,
  actor text NOT NULL,
  event_name text NOT NULL,
  repository text NOT NULL,
  workflow_ref text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE public.scorecard_credential_audit OWNER TO CURRENT_USER;
ALTER TABLE public.scorecard_credential_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.scorecard_credential_audit FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.scorecard_credential_audit FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.scorecard_credential_audit FROM authenticated;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Rotation. A transaction-scoped advisory lock serializes every call BEFORE the
-- replay check and the hourly count, so two concurrent calls cannot both pass
-- the same count. The lock is released when the caller's transaction ends,
-- after the audit row is written.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.scorecard_rotate_reader_password(
  p_jti text,
  p_run_id text,
  p_actor text,
  p_event_name text,
  p_repository text,
  p_workflow_ref text
) RETURNS TABLE (password text, expires_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  pw text;
  exp timestamptz;
  recent integer;
BEGIN
  IF p_jti IS NULL OR length(btrim(p_jti)) < 8 THEN
    RAISE EXCEPTION 'scorecard rotation refused: jti' USING ERRCODE = '22023';
  END IF;
  IF p_run_id IS NULL OR length(btrim(p_run_id)) < 1 THEN
    RAISE EXCEPTION 'scorecard rotation refused: run' USING ERRCODE = '22023';
  END IF;
  IF p_repository IS DISTINCT FROM 'ecoffie/market-assassin' THEN
    RAISE EXCEPTION 'scorecard rotation refused: repository' USING ERRCODE = '42501';
  END IF;
  IF p_event_name NOT IN ('schedule', 'workflow_dispatch') THEN
    RAISE EXCEPTION 'scorecard rotation refused: event' USING ERRCODE = '42501';
  END IF;
  -- Exact match, never a substring: '...@refs/heads/main-x' or another repository's copy must not pass.
  IF p_workflow_ref IS DISTINCT FROM
     'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main' THEN
    RAISE EXCEPTION 'scorecard rotation refused: workflow' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('public.scorecard_rotate_reader_password', 0)
  );

  IF EXISTS (SELECT 1 FROM public.scorecard_credential_audit a WHERE a.jti = p_jti) THEN
    RAISE EXCEPTION 'scorecard rotation refused: replay' USING ERRCODE = '23505';
  END IF;

  SELECT count(*)::integer INTO recent
  FROM public.scorecard_credential_audit a
  WHERE a.created_at > pg_catalog.now() - interval '1 hour';
  IF recent >= 6 THEN
    RAISE EXCEPTION 'scorecard rotation refused: rate' USING ERRCODE = '53300';
  END IF;

  pw := replace(pg_catalog.gen_random_uuid()::text, '-', '')
     || replace(pg_catalog.gen_random_uuid()::text, '-', '');
  exp := pg_catalog.now() + interval '30 minutes';

  EXECUTE format('ALTER ROLE scorecard_reader PASSWORD %L VALID UNTIL %L', pw, exp);

  INSERT INTO public.scorecard_credential_audit
    (jti, run_id, actor, event_name, repository, workflow_ref, expires_at)
  VALUES (
    p_jti,
    p_run_id,
    COALESCE(NULLIF(btrim(p_actor), ''), 'unknown'),
    p_event_name,
    p_repository,
    p_workflow_ref,
    exp
  );

  password := pw;
  expires_at := exp;
  RETURN NEXT;
END;
$fn$;

ALTER FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) OWNER TO CURRENT_USER;
REVOKE ALL ON FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) FROM authenticated;
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) FROM scorecard_reader;
GRANT EXECUTE ON FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) TO scorecard_rotator;

-- ---------------------------------------------------------------------------
-- RLS policies: dropped and recreated so a same-name policy with a different
-- definition cannot survive a rerun.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS scorecard_reader_select ON public.data_source_instances;
CREATE POLICY scorecard_reader_select
  ON public.data_source_instances
  FOR SELECT
  TO scorecard_reader
  USING (true);

DROP POLICY IF EXISTS scorecard_reader_select ON public.institute_sources;
CREATE POLICY scorecard_reader_select
  ON public.institute_sources
  FOR SELECT
  TO scorecard_reader
  USING (true);

-- Production has RLS enabled and forced on these two, with only service_role_full_access.
-- Without a reader policy the column SELECTs above would return zero rows, not an error.
-- service_role_full_access is neither dropped nor altered.
DROP POLICY IF EXISTS scorecard_reader_select ON public.cron_jobs;
CREATE POLICY scorecard_reader_select
  ON public.cron_jobs
  FOR SELECT
  TO scorecard_reader
  USING (true);

DROP POLICY IF EXISTS scorecard_reader_select ON public.cron_job_runs;
CREATE POLICY scorecard_reader_select
  ON public.cron_job_runs
  FOR SELECT
  TO scorecard_reader
  USING (true);

-- ---------------------------------------------------------------------------
-- Assertion block. Fails the migration (and so rolls back every statement
-- above) when either role holds anything not intended.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  bad text[] := '{}';
  warn text[];
  reader oid := (SELECT oid FROM pg_roles WHERE rolname = 'scorecard_reader');
  rotator oid := (SELECT oid FROM pg_roles WHERE rolname = 'scorecard_rotator');
  me oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
  expected_cols text[] := ARRAY[
    'public.data_source_instances.source_key', 'public.data_source_instances.name',
    'public.data_source_instances.dataset_key', 'public.data_source_instances.source_state',
    'public.data_source_instances.watch_cadence_days', 'public.data_source_instances.last_poll',
    'public.data_source_instances.last_successful_check', 'public.data_source_instances.last_verified_ingest',
    'public.data_source_instances.last_data_advance',
    'public.cron_jobs.job_name', 'public.cron_jobs.enabled',
    'public.cron_job_runs.job_name', 'public.cron_job_runs.started_at', 'public.cron_job_runs.finished_at',
    'public.cron_job_runs.status', 'public.cron_job_runs.http_status',
    'public.sam_opportunities.created_at', 'public.sam_opportunities.last_modified',
    'public.agency_forecasts.created_at', 'public.agency_forecasts.title',
    'public.agency_forecasts.source_agency', 'public.agency_forecasts.source_url',
    'public.agency_pain_points_db.id', 'public.agency_pain_points_db.agency',
    'public.agency_pain_points_db.pain_point', 'public.agency_pain_points_db.source',
    'public.agency_pain_points_db.source_url', 'public.agency_pain_points_db.institute_source_ids',
    'public.agency_pain_points_db.confidence', 'public.agency_pain_points_db.status',
    'public.agency_pain_points_db.last_evidence_at', 'public.agency_pain_points_db.created_at',
    'public.institute_sources.id', 'public.institute_sources.source_type',
    'public.institute_sources.document_number', 'public.institute_sources.source_url',
    'public.institute_sources.publication_date', 'public.institute_sources.title',
    'public.institute_sources.canonical_agency', 'public.institute_sources.discovered_at'
  ];
  actual_cols text[];
  resolution oid := 'public.scorecard_institute_resolution(uuid[])'::regprocedure;
  rotate oid := 'public.scorecard_rotate_reader_password(text,text,text,text,text,text)'::regprocedure;
BEGIN
  -- 1. Role attributes.
  IF EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.oid IN (reader, rotator)
      AND (NOT r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
           OR r.rolreplication OR r.rolbypassrls
           OR r.rolconnlimit <> CASE WHEN r.oid = reader THEN 3 ELSE 2 END)
  ) THEN
    bad := bad || 'role attributes are not the narrow login defined above'::text;
  END IF;

  -- 2. Memberships.
  bad := bad || ARRAY(
    SELECT format('membership: %s is a member of %s', am.member::regrole, am.roleid::regrole)
    FROM pg_auth_members am
    WHERE am.member IN (reader, rotator)
       OR (am.roleid IN (reader, rotator) AND am.member <> me)
  );

  -- 3. Direct grants, object by object.
  bad := bad || ARRAY(
    SELECT format('schema grant: %s %s on %I', a.grantee::regrole, a.privilege_type, n.nspname)
    FROM pg_namespace n, aclexplode(n.nspacl) a
    WHERE a.grantee IN (reader, rotator)
      AND NOT (n.nspname = 'public' AND a.privilege_type = 'USAGE')
  );
  bad := bad || ARRAY(
    SELECT format('table grant: %s %s on %s', a.grantee::regrole, a.privilege_type, c.oid::regclass)
    FROM pg_class c, aclexplode(c.relacl) a
    WHERE a.grantee IN (reader, rotator)
  );
  bad := bad || ARRAY(
    SELECT format('column grant: %s %s on %s.%s.%s', a.grantee::regrole, a.privilege_type, n.nspname, c.relname, at.attname)
    FROM pg_attribute at
    JOIN pg_class c ON c.oid = at.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(at.attacl) a
    WHERE a.grantee IN (reader, rotator)
      AND NOT (a.grantee = reader AND a.privilege_type = 'SELECT'
               AND format('%s.%s.%s', n.nspname, c.relname, at.attname) = ANY (expected_cols))
  );
  bad := bad || ARRAY(
    SELECT format('function grant: %s %s on %s', a.grantee::regrole, a.privilege_type, p.oid::regprocedure)
    FROM pg_proc p, aclexplode(p.proacl) a
    WHERE a.grantee IN (reader, rotator)
      AND NOT (a.privilege_type = 'EXECUTE'
               AND ((a.grantee = reader AND p.oid = resolution) OR (a.grantee = rotator AND p.oid = rotate)))
  );
  bad := bad || ARRAY(
    SELECT format('type grant: %s %s on %s', a.grantee::regrole, a.privilege_type, t.oid::regtype)
    FROM pg_type t, aclexplode(t.typacl) a
    WHERE a.grantee IN (reader, rotator)
  );
  bad := bad || ARRAY(
    SELECT format('database grant: %s %s on %I', a.grantee::regrole, a.privilege_type, d.datname)
    FROM pg_database d, aclexplode(d.datacl) a
    WHERE a.grantee IN (reader, rotator)
  );
  bad := bad || ARRAY(
    SELECT format('default privileges: %s', d.defaclobjtype)
    FROM pg_default_acl d
    WHERE d.defaclrole IN (reader, rotator)
       OR EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) a WHERE a.grantee IN (reader, rotator))
  );

  -- 4. Effective privileges, including PUBLIC, on every relation either role can reach.
  bad := bad || ARRAY(
    SELECT format('effective table privilege: %s on %s', r.rolname, c.oid::regclass)
    FROM pg_roles r
    CROSS JOIN pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE r.oid IN (reader, rotator)
      AND c.relkind IN ('r', 'v', 'm', 'f', 'p', 'S')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND has_schema_privilege(r.oid, n.oid, 'USAGE')
      AND (
        CASE WHEN c.relkind = 'S'
          THEN has_sequence_privilege(r.oid, c.oid, 'USAGE, SELECT, UPDATE')
          ELSE has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
        END
      )
  );
  bad := bad || ARRAY(
    SELECT format('effective column privilege: scorecard_rotator on %s', c.oid::regclass)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND has_schema_privilege(rotator, n.oid, 'USAGE')
      AND has_any_column_privilege(rotator, c.oid, 'SELECT, INSERT, UPDATE, REFERENCES')
  );
  bad := bad || ARRAY(
    SELECT format('effective column write privilege: scorecard_reader on %s', c.oid::regclass)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND has_schema_privilege(reader, n.oid, 'USAGE')
      AND has_any_column_privilege(reader, c.oid, 'INSERT, UPDATE, REFERENCES')
  );
  actual_cols := ARRAY(
    SELECT format('%s.%s.%s', n.nspname, c.relname, at.attname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute at ON at.attrelid = c.oid AND at.attnum > 0 AND NOT at.attisdropped
    WHERE c.relkind IN ('r', 'v', 'm', 'f', 'p')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND has_schema_privilege(reader, n.oid, 'USAGE')
      AND has_any_column_privilege(reader, c.oid, 'SELECT')
      AND has_column_privilege(reader, c.oid, at.attnum, 'SELECT')
    ORDER BY 1
  );
  bad := bad || ARRAY(
    SELECT format('effective column SELECT not granted here: scorecard_reader on %s', col)
    FROM unnest(actual_cols) col WHERE col <> ALL (expected_cols)
  );
  bad := bad || ARRAY(
    SELECT format('granted column not readable: %s', col)
    FROM unnest(expected_cols) col WHERE col <> ALL (actual_cols)
  );

  -- 5. Ownership.
  bad := bad || ARRAY(
    SELECT format('owner: %s owns %s', r.rolname, x.what)
    FROM pg_roles r
    JOIN (
      SELECT relowner AS owner, oid::regclass::text AS what FROM pg_class
      UNION ALL SELECT proowner, oid::regprocedure::text FROM pg_proc
      UNION ALL SELECT nspowner, nspname::text FROM pg_namespace
      UNION ALL SELECT typowner, oid::regtype::text FROM pg_type
    ) x ON x.owner = r.oid
    WHERE r.oid IN (reader, rotator)
  );
  IF (SELECT proowner FROM pg_proc WHERE oid = resolution) <> me
     OR (SELECT proowner FROM pg_proc WHERE oid = rotate) <> me
     OR (SELECT relowner FROM pg_class WHERE oid = 'public.scorecard_credential_audit'::regclass) <> me THEN
    bad := bad || 'owner: a scorecard function or the audit table is not owned by the migration role'::text;
  END IF;

  -- 6. Audit table shape (a divergent pre-existing table is not reused).
  IF (
    SELECT string_agg(format('%s %s %s', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull), ', ' ORDER BY a.attnum)
    FROM pg_attribute a
    WHERE a.attrelid = 'public.scorecard_credential_audit'::regclass AND a.attnum > 0 AND NOT a.attisdropped
  ) IS DISTINCT FROM
    'id bigint t, jti text t, run_id text t, actor text t, event_name text t, '
    'repository text t, workflow_ref text t, expires_at timestamp with time zone t, '
    'created_at timestamp with time zone t'
  OR NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
    WHERE i.indrelid = 'public.scorecard_credential_audit'::regclass
      AND i.indisunique AND i.indnatts = 1 AND a.attname = 'jti'
  )
  OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.scorecard_credential_audit'::regclass) THEN
    bad := bad || 'audit table: public.scorecard_credential_audit does not match the expected columns, unique jti, and RLS'::text;
  END IF;

  -- 7. Policies are exactly the four defined above.
  IF (
    SELECT count(*) FROM pg_policies
    WHERE policyname = 'scorecard_reader_select'
      AND schemaname = 'public'
      AND tablename IN ('data_source_instances', 'institute_sources', 'cron_jobs', 'cron_job_runs')
      AND cmd = 'SELECT' AND roles = '{scorecard_reader}' AND qual = 'true'
  ) <> 4 THEN
    bad := bad || 'policies: scorecard_reader_select is not the expected SELECT USING (true) policy on all four tables'::text;
  END IF;
  bad := bad || ARRAY(
    SELECT format('policy: %s on %s.%s also applies to a scorecard role', policyname, schemaname, tablename)
    FROM pg_policies
    WHERE ('scorecard_reader' = ANY (roles) OR 'scorecard_rotator' = ANY (roles))
      AND NOT (policyname = 'scorecard_reader_select' AND schemaname = 'public'
               AND tablename IN ('data_source_instances', 'institute_sources', 'cron_jobs', 'cron_job_runs'))
  );

  -- 8. Row visibility. RLS with no applicable SELECT policy returns ZERO rows, not an error, so the scorecard
  --    would report a measured zero for an unknown. Every table the reader can SELECT (any column) must either
  --    have RLS off, or carry a permissive SELECT/ALL policy for scorecard_reader or PUBLIC whose USING clause is
  --    literally true. A conditional PUBLIC policy (e.g. on auth.uid()) evaluates to null for this role and hides
  --    every row just the same, so it does not count. FORCE RLS is not checked: it only affects the table owner,
  --    and the reader owns nothing (section 5).
  bad := bad || ARRAY(
    SELECT format('rls: %s has row level security and no SELECT USING (true) policy for scorecard_reader or PUBLIC, so the reader would read zero rows', n.nspname || '.' || c.relname)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND has_any_column_privilege(reader, c.oid, 'SELECT')
      AND c.relrowsecurity
      AND NOT EXISTS (
        SELECT 1 FROM pg_policy pol
        WHERE pol.polrelid = c.oid
          AND pol.polpermissive
          AND pol.polcmd IN ('r', '*')
          AND (pol.polroles @> ARRAY[reader] OR pol.polroles @> ARRAY[0::oid])
          AND pg_get_expr(pol.polqual, pol.polrelid) = 'true'
      )
    ORDER BY 1
  );
  -- A RESTRICTIVE policy that applies to the reader (directly or through PUBLIC) is ANDed in and can hide rows
  -- even when a permissive policy passes.
  bad := bad || ARRAY(
    SELECT format('rls: restrictive policy %s on %s applies to scorecard_reader and can hide rows', pol.polname, n.nspname || '.' || c.relname)
    FROM pg_policy pol
    JOIN pg_class c ON c.oid = pol.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relrowsecurity
      AND has_any_column_privilege(reader, c.oid, 'SELECT')
      AND NOT pol.polpermissive
      AND pol.polcmd IN ('r', '*')
      AND (pol.polroles @> ARRAY[reader] OR pol.polroles @> ARRAY[0::oid])
      AND pg_get_expr(pol.polqual, pol.polrelid) IS DISTINCT FROM 'true'
    ORDER BY 1
  );

  IF cardinality(bad) > 0 THEN
    RAISE EXCEPTION 'scorecard privilege assertion failed (% problem(s)): %',
      cardinality(bad), array_to_string(bad[1:25], '; ');
  END IF;

  -- Not a failure: SECURITY DEFINER functions either role can execute through
  -- PUBLIC (or any other path). The release operator reviews this list.
  warn := ARRAY(
    SELECT DISTINCT format('%s can execute SECURITY DEFINER %s', r.rolname, p.oid::regprocedure)
    FROM pg_roles r
    CROSS JOIN pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE r.oid IN (reader, rotator)
      AND p.prosecdef
      AND p.oid NOT IN (resolution, rotate)
      AND n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND has_schema_privilege(r.oid, n.oid, 'USAGE')
      AND has_function_privilege(r.oid, p.oid, 'EXECUTE')
    ORDER BY 1
  );
  IF cardinality(warn) > 0 THEN
    RAISE WARNING 'scorecard: % SECURITY DEFINER function(s) are executable by a scorecard role through PUBLIC: %',
      cardinality(warn), array_to_string(warn[1:50], '; ');
  END IF;
END $$;
