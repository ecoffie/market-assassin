/**
 * Applies the unapplied scorecard migration to a local Postgres and checks
 * the effective privileges. Refuses a Supabase or pooler host so this cannot
 * run against production.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { assertReadOnlySession } from './scorecard-db.mjs';

const url = process.env.SCORECARD_CI_DATABASE_URL || '';
if (!url || /supabase|pooler/i.test(url)) {
  console.error('scorecard privilege ci: refusing this database host');
  process.exit(2);
}

const STUBS = `
CREATE TABLE IF NOT EXISTS public.data_source_instances (
  source_key text PRIMARY KEY,
  name text,
  dataset_key text,
  source_state text,
  watch_cadence_days integer,
  last_poll timestamptz,
  last_successful_check timestamptz,
  last_verified_ingest timestamptz,
  last_data_advance timestamptz
);
ALTER TABLE public.data_source_instances ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.institute_sources (
  id uuid PRIMARY KEY,
  source_type text,
  document_number text,
  source_url text,
  publication_date date,
  title text,
  canonical_agency text,
  discovered_at timestamptz,
  raw jsonb
);
ALTER TABLE public.institute_sources ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS public.cron_jobs (job_name text PRIMARY KEY, enabled boolean, route text);
CREATE TABLE IF NOT EXISTS public.cron_job_runs (
  job_name text, started_at timestamptz, finished_at timestamptz, status text, http_status integer, error text
);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
-- Production shape: RLS enabled and forced, one service_role_full_access policy, no policy for any scorecard role.
ALTER TABLE public.cron_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cron_jobs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access ON public.cron_jobs;
CREATE POLICY service_role_full_access ON public.cron_jobs FOR ALL TO service_role USING (true) WITH CHECK (true);
ALTER TABLE public.cron_job_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cron_job_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS service_role_full_access ON public.cron_job_runs;
CREATE POLICY service_role_full_access ON public.cron_job_runs FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE TABLE IF NOT EXISTS public.sam_opportunities (created_at timestamptz, last_modified timestamptz, synced_at timestamptz);
CREATE TABLE IF NOT EXISTS public.agency_forecasts (
  created_at timestamptz, title text, source_agency text, source_url text, updated_at timestamptz
);
CREATE TABLE IF NOT EXISTS public.agency_pain_points_db (
  id uuid PRIMARY KEY,
  agency text,
  pain_point text,
  source text,
  source_url text,
  institute_source_ids uuid[],
  confidence text,
  status text,
  last_evidence_at timestamptz,
  created_at timestamptz
);
`;

function appliedSql() {
  const sql = readFileSync(new URL('../supabase/migrations/20261119_scorecard_reader.sql', import.meta.url), 'utf8');
  return sql;
}

async function connect(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  return client;
}

async function canLogin(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function expect42501(client, sql) {
  await client.query('BEGIN');
  await client.query('SET TRANSACTION READ WRITE');
  let code = 'ok';
  try {
    await client.query(sql);
  } catch (err) {
    code = err.code;
  }
  await client.query('ROLLBACK');
  if (code !== '42501') {
    console.error(`scorecard privilege ci: expected 42501 and got ${code}`);
    process.exit(1);
  }
}

async function main() {
  const admin = await connect(url);
  await supabaseMigrationRole(admin);
  await admin.query(STUBS);
  await admin.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        CREATE ROLE anon NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
    END $$;
  `);
  await admin.query(appliedSql());
  await admin.query(`
    INSERT INTO public.data_source_instances (source_key, name, dataset_key, source_state, watch_cadence_days)
    VALUES ('ci-source', 'CI', 'ci', 'current', 1)
    ON CONFLICT (source_key) DO NOTHING
  `);
  await admin.query(`
    INSERT INTO public.institute_sources (id, source_type, title, raw)
    VALUES
      ('11111111-1111-4111-8111-111111111111', 'gao_report', 'public title',
       '{"acquisition":{"resolution_status":"PRIVATE_RECOMMENDATION_SENTINEL","recommendation":"PRIVATE_RECOMMENDATION_SENTINEL"}}'::jsonb),
      ('22222222-2222-4222-8222-222222222222', 'gao_report', 'open title',
       '{"acquisition":{"resolution_status":"open","recommendation":"PRIVATE_RECOMMENDATION_SENTINEL"}}'::jsonb)
    ON CONFLICT (id) DO NOTHING
  `);
  await admin.query(`
    INSERT INTO public.cron_jobs (job_name, enabled, route) VALUES ('ci-job', true, '/private') ON CONFLICT DO NOTHING;
    INSERT INTO public.cron_job_runs (job_name, started_at, status, http_status) VALUES ('ci-job', now(), 'ok', 200);
    INSERT INTO public.sam_opportunities (created_at) VALUES (now());
    INSERT INTO public.agency_forecasts (created_at, title) VALUES (now(), 'ci');
    INSERT INTO public.agency_pain_points_db (id, agency, created_at)
      VALUES ('33333333-3333-4333-8333-333333333333', 'ci', now()) ON CONFLICT DO NOTHING;
  `);

  const first = await admin.query(
    `SELECT password, expires_at FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)`,
    ['ci-jti-1', 'ci-run-1', 'ci', 'schedule', 'ecoffie/market-assassin', 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
  );
  const password = first.rows[0].password;
  const expires = new Date(first.rows[0].expires_at).getTime() - Date.now();
  if (expires < 20 * 60 * 1000 || expires > 35 * 60 * 1000) {
    console.error('scorecard privilege ci: expiry was not about 30 minutes');
    process.exit(1);
  }
  const base = new URL(url);
  const readerUrl = (pw) => {
    const next = new URL(url);
    next.username = 'scorecard_reader';
    next.password = pw;
    next.hostname = base.hostname;
    return next.toString();
  };

  const reader = await connect(readerUrl(password));
  const gate = await assertReadOnlySession(reader);
  if (!gate.ok) {
    console.error(`scorecard privilege ci: ${gate.reason}`);
    process.exit(1);
  }
  const seen = await reader.query('SELECT count(*)::int AS n FROM public.data_source_instances');
  const sources = await reader.query('SELECT count(*)::int AS n FROM public.institute_sources');
  if (seen.rows[0].n !== 1 || sources.rows[0].n !== 2) {
    console.error('scorecard privilege ci: RLS hid a row the reader must count');
    process.exit(1);
  }
  // Every table the reader is granted must show the reader its rows: RLS that hides them reads as zero.
  for (const table of ['cron_jobs', 'cron_job_runs', 'sam_opportunities', 'agency_forecasts', 'agency_pain_points_db']) {
    const visible = await reader.query(`SELECT count(*)::int AS n FROM public.${table}`);
    if (visible.rows[0].n < 1) die(`RLS hid every row of ${table} from the reader`);
  }
  for (const sql of [
    'SELECT raw FROM public.institute_sources',
    'SELECT route FROM public.cron_jobs',
    'SELECT error FROM public.cron_job_runs',
  ]) {
    let code = 'ok';
    try {
      await reader.query(sql);
    } catch (err) {
      code = err.code;
    }
    if (code !== '42501') {
      console.error(`scorecard privilege ci: denied column returned ${code}`);
      process.exit(1);
    }
  }
  const flags = await reader.query(
    `SELECT * FROM public.scorecard_institute_resolution($1::uuid[])`,
    [['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']],
  );
  const dumped = JSON.stringify(flags.rows);
  if (dumped.includes('PRIVATE_RECOMMENDATION_SENTINEL')) {
    console.error('scorecard privilege ci: resolution output contained raw text');
    process.exit(1);
  }
  const odd = flags.rows.find((row) => row.id === '11111111-1111-4111-8111-111111111111');
  const open = flags.rows.find((row) => row.id === '22222222-2222-4222-8222-222222222222');
  const columns = Object.keys(flags.rows[0] || {}).sort().join(',');
  if (columns !== 'discovered_at,id,resolution_flag,resolution_status') {
    console.error('scorecard privilege ci: resolution returned unexpected columns');
    process.exit(1);
  }
  if (odd?.resolution_status !== 'unknown' || odd?.resolution_flag !== 'unknown') {
    console.error('scorecard privilege ci: a non-open status was not unknown');
    process.exit(1);
  }
  if (open?.resolution_status !== 'open' || open?.resolution_flag !== 'confirmed_unresolved') {
    console.error('scorecard privilege ci: an open status was not mapped');
    process.exit(1);
  }
  const grants = await admin.query(`
    SELECT r.rolname,
           has_function_privilege(r.oid, p.oid, 'EXECUTE') AS can_execute
    FROM pg_roles r
    JOIN pg_proc p ON p.proname = 'scorecard_institute_resolution'
    JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
    WHERE r.rolname IN ('scorecard_reader', 'anon', 'authenticated', 'scorecard_rotator')
  `);
  const byRole = Object.fromEntries(grants.rows.map((row) => [row.rolname, row.can_execute]));
  if (byRole.scorecard_reader !== true || byRole.anon !== false || byRole.authenticated !== false || byRole.scorecard_rotator !== false) {
    console.error('scorecard privilege ci: resolution execute grants were wrong');
    process.exit(1);
  }
  await reader.query('SET default_transaction_read_only = off');
  for (const sql of [
    `INSERT INTO public.cron_jobs (job_name, enabled) VALUES ('x', true)`,
    `UPDATE public.cron_jobs SET enabled = false WHERE job_name = 'x'`,
    `DELETE FROM public.cron_jobs WHERE job_name = 'x'`,
    `TRUNCATE public.cron_jobs`,
  ]) {
    await expect42501(reader, sql);
  }
  let setRoleDenied = false;
  try {
    await reader.query('SET ROLE postgres');
  } catch {
    setRoleDenied = true;
  }
  if (!setRoleDenied) {
    console.error('scorecard privilege ci: SET ROLE was allowed');
    process.exit(1);
  }
  await reader.end();

  const second = await admin.query(
    `SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)`,
    ['ci-jti-2', 'ci-run-2', 'ci', 'workflow_dispatch', 'ecoffie/market-assassin', 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
  );
  if (await canLogin(readerUrl(password))) {
    console.error('scorecard privilege ci: old password still worked after rotation');
    process.exit(1);
  }
  const rotated = await connect(readerUrl(second.rows[0].password));
  await rotated.query('SELECT 1');
  await rotated.end();

  let replayed = false;
  try {
    await admin.query(
      `SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)`,
      ['ci-jti-2', 'ci-run-3', 'ci', 'schedule', 'ecoffie/market-assassin', 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
    );
  } catch (err) {
    replayed = /replay/.test(err.message);
  }
  if (!replayed) {
    console.error('scorecard privilege ci: a replayed jti was accepted');
    process.exit(1);
  }

  // The workflow ref must be EXACTLY this repository's workflow on main, never a substring match.
  for (const [jti, ref] of [
    ['ci-jti-wf-1', 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main-x'],
    ['ci-jti-wf-2', 'someone/fork/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
    ['ci-jti-wf-3', '.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
  ]) {
    let refused = '';
    try {
      await admin.query(
        `SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)`,
        [jti, 'ci-run-wf', 'ci', 'schedule', 'ecoffie/market-assassin', ref],
      );
    } catch (err) {
      refused = String(err.message);
    }
    if (!refused.includes('refused: workflow')) die(`workflow ref ${ref} was not refused (${refused || 'accepted'})`);
  }

  await admin.query(`ALTER ROLE scorecard_rotator PASSWORD 'ci-rotator-not-production'`);
  const rotatorUrl = new URL(url);
  rotatorUrl.username = 'scorecard_rotator';
  rotatorUrl.password = 'ci-rotator-not-production';
  const rotator = await connect(rotatorUrl.toString());
  const rotatorRole = await admin.query(`
    SELECT rolsuper, rolbypassrls, rolcreaterole
    FROM pg_roles WHERE rolname = 'scorecard_rotator'
  `);
  const shape = rotatorRole.rows[0];
  if (!shape || shape.rolsuper || shape.rolbypassrls || shape.rolcreaterole) {
    console.error('scorecard privilege ci: rotator is not a narrow login');
    process.exit(1);
  }
  let rotatorReadDenied = false;
  try {
    await rotator.query('SELECT count(*) FROM public.institute_sources');
  } catch (err) {
    rotatorReadDenied = err.code === '42501';
  }
  if (!rotatorReadDenied) {
    console.error('scorecard privilege ci: rotator could read institute_sources');
    process.exit(1);
  }
  await expect42501(rotator, `INSERT INTO public.cron_jobs (job_name, enabled) VALUES ('rotator', true)`);
  await expect42501(rotator, `SELECT id FROM public.scorecard_institute_resolution(NULL::uuid[])`);
  const spun = await rotator.query(
    `SELECT password, expires_at FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)`,
    ['ci-jti-3', 'ci-run-4', 'ci', 'schedule', 'ecoffie/market-assassin', 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main'],
  );
  const currentPassword = spun.rows[0]?.password;
  if (!spun.rows[0]?.expires_at || !currentPassword) {
    console.error('scorecard privilege ci: rotator could not rotate');
    process.exit(1);
  }
  await rotator.end();
  const beforeExpiry = await connect(readerUrl(currentPassword));
  await beforeExpiry.query('SELECT 1');
  await beforeExpiry.end();

  await admin.query(`ALTER ROLE scorecard_reader VALID UNTIL '2000-01-01'`);
  if (await canLogin(readerUrl(currentPassword))) {
    console.error('scorecard privilege ci: an expired login still worked');
    process.exit(1);
  }
  await concurrentRotations(admin, url);
  await rerunAndDrift(admin);
  await rollbackChecks(admin, readerUrl);
  await admin.end();
  console.log('scorecard privilege ci: read-only grants, rotation, replay, expiry, concurrency, drift, and rollback passed');
}

/**
 * Supabase's migration role (`postgres`) has CREATEROLE but is NOT a superuser, and a CI
 * superuser hides every statement that only a superuser may run. A first apply as that kind of
 * role must work in a scratch database. Two shapes are tried: the Supabase one (CREATEROLE
 * CREATEDB REPLICATION BYPASSRLS, no SUPERUSER) and the narrowest one (CREATEROLE alone).
 * Everything this creates is dropped before the superuser checks below run.
 */
const MIGRATOR_SHAPES = [
  ['ci_supabase_migrator', 'LOGIN CREATEROLE CREATEDB REPLICATION BYPASSRLS NOSUPERUSER'],
  ['ci_minimal_migrator', 'LOGIN CREATEROLE NOSUPERUSER'],
];

async function supabaseMigrationRole(admin) {
  await admin.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$;
  `);
  const preexisting = (await admin.query(
    `SELECT count(*)::int AS n FROM pg_roles WHERE rolname IN ('scorecard_reader', 'scorecard_rotator')`,
  )).rows[0].n;
  if (preexisting !== 0) die('scorecard roles already exist: the first-apply check needs a clean cluster');

  for (const [role, attributes] of MIGRATOR_SHAPES) {
    const password = `ci-migrator-${role}-not-production`;
    const database = `${role}_db`;
    await admin.query(`CREATE ROLE ${role} ${attributes} PASSWORD '${password}'`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${role}`);
    const shape = (await admin.query(
      `SELECT rolsuper FROM pg_roles WHERE rolname = $1`, [role],
    )).rows[0];
    if (!shape || shape.rolsuper) die(`${role} must not be a superuser`);

    const scratch = new URL(url);
    scratch.username = role;
    scratch.password = password;
    scratch.pathname = `/${database}`;
    const migrator = await connect(scratch.toString());
    await migrator.query(STUBS);
    const outcome = await applyMigration(migrator);
    if (outcome !== 'ok') die(`first apply as non-superuser ${role} failed: ${outcome.slice(0, 200)}`);
    const roles = (await migrator.query(`
      SELECT rolname, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
      FROM pg_roles WHERE rolname IN ('scorecard_reader', 'scorecard_rotator') ORDER BY rolname
    `)).rows;
    const narrow = roles.length === 2 && roles.every((r) => r.rolcanlogin
      && !r.rolsuper && !r.rolcreatedb && !r.rolcreaterole && !r.rolreplication && !r.rolbypassrls);
    if (!narrow) die(`roles created as ${role} were not narrow logins: ${JSON.stringify(roles)}`);
    if (await applyMigration(migrator) !== 'ok') die(`second apply as non-superuser ${role} failed`);
    await migrator.end();

    await admin.query(`DROP DATABASE ${database}`);
    await admin.query('DROP ROLE scorecard_reader');
    await admin.query('DROP ROLE scorecard_rotator');
    await admin.query(`DROP ROLE ${role}`);
  }
}

const WORKFLOW_REF = 'ecoffie/market-assassin/.github/workflows/daily-acquisition-scorecard.yml@refs/heads/main';

function die(message) {
  console.error(`scorecard privilege ci: ${message}`);
  process.exit(1);
}

/** The migration as the runner applies it: one transaction. Returns the error message or 'ok'. */
async function applyMigration(client) {
  try {
    await client.query(`BEGIN;\n${appliedSql()}\nCOMMIT;`);
    return 'ok';
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return String(err.message);
  }
}

function rollbackSql() {
  return readFileSync(new URL('../supabase/rollbacks/20261119_scorecard_reader.down.sql', import.meta.url), 'utf8');
}

/**
 * Finding 2: with five rotations in the last hour, two concurrent calls must
 * not both pass the count. B must wait on A's advisory lock and then be
 * refused as rate, so exactly one succeeds and the hour holds six rows.
 */
async function concurrentRotations(admin, databaseUrl) {
  await admin.query('DELETE FROM public.scorecard_credential_audit');
  for (let i = 0; i < 5; i += 1) {
    await admin.query(
      `INSERT INTO public.scorecard_credential_audit (jti, run_id, actor, event_name, repository, workflow_ref, expires_at)
       VALUES ($1, 'fill', 'ci', 'schedule', 'ecoffie/market-assassin', $2, now())`,
      [`ci-fill-${i}-xxxxxxxx`, WORKFLOW_REF],
    );
  }
  const a = await connect(databaseUrl);
  const b = await connect(databaseUrl);
  const rotate = (client, jti) => client.query(
    'SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)',
    [jti, 'ci-race', 'ci', 'schedule', 'ecoffie/market-assassin', WORKFLOW_REF],
  ).then(() => 'ok', (err) => String(err.message));
  await a.query('BEGIN');
  await b.query('BEGIN');
  const first = await rotate(a, 'ci-race-a-xxxxxxxx');
  let bDone = false;
  const pending = rotate(b, 'ci-race-b-xxxxxxxx').then((result) => { bDone = true; return result; });
  await new Promise((resolve) => setTimeout(resolve, 700));
  const bWaited = !bDone;
  await a.query('COMMIT');
  const second = await pending;
  await b.query(second === 'ok' ? 'COMMIT' : 'ROLLBACK');
  await a.end();
  await b.end();
  const n = (await admin.query(
    `SELECT count(*)::int AS n FROM public.scorecard_credential_audit WHERE created_at > now() - interval '1 hour'`,
  )).rows[0].n;
  if (first !== 'ok' || !bWaited || !/rate/.test(second) || n !== 6) {
    die(`concurrent rotations were not serialized (a=${first}, waited=${bWaited}, b=${second.slice(0, 60)}, rows=${n})`);
  }
  await admin.query('DELETE FROM public.scorecard_credential_audit');
}

/** Findings 1 and 4: rerunning reconciles drift it owns and fails on drift it cannot fix. */
async function rerunAndDrift(admin) {
  if (await applyMigration(admin) !== 'ok') die('the migration did not apply a second time');

  await admin.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stray_role') THEN CREATE ROLE stray_role NOLOGIN; END IF;
    END $$;
    GRANT SELECT ON public.cron_jobs TO scorecard_reader;
    GRANT INSERT ON public.cron_job_runs TO scorecard_rotator;
    GRANT SELECT (raw) ON public.institute_sources TO scorecard_reader;
    GRANT pg_read_all_data TO scorecard_reader;
    GRANT scorecard_reader TO stray_role;
    GRANT EXECUTE ON FUNCTION public.scorecard_institute_resolution(uuid[]) TO scorecard_rotator;
    ALTER FUNCTION public.scorecard_rotate_reader_password(text,text,text,text,text,text) OWNER TO stray_role;
    DROP POLICY scorecard_reader_select ON public.institute_sources;
    CREATE POLICY scorecard_reader_select ON public.institute_sources FOR SELECT TO scorecard_reader USING (false);
  `);
  const reconciled = await applyMigration(admin);
  if (reconciled !== 'ok') die(`reconcilable drift failed the migration: ${reconciled.slice(0, 200)}`);
  const after = (await admin.query(`
    SELECT
      has_table_privilege('scorecard_reader', 'public.cron_jobs', 'SELECT') AS reader_table,
      has_column_privilege('scorecard_reader', 'public.cron_jobs', 'route', 'SELECT') AS reader_route,
      has_column_privilege('scorecard_reader', 'public.institute_sources', 'raw', 'SELECT') AS reader_raw,
      has_table_privilege('scorecard_rotator', 'public.cron_job_runs', 'INSERT') AS rotator_insert,
      has_function_privilege('scorecard_rotator', 'public.scorecard_institute_resolution(uuid[])', 'EXECUTE') AS rotator_resolution,
      (SELECT count(*)::int FROM pg_auth_members am
         WHERE am.member = 'scorecard_reader'::regrole OR am.member = 'stray_role'::regrole) AS memberships,
      (SELECT proowner::regrole::text FROM pg_proc
         WHERE oid = 'public.scorecard_rotate_reader_password(text,text,text,text,text,text)'::regprocedure) AS owner,
      (SELECT qual FROM pg_policies WHERE tablename = 'institute_sources' AND policyname = 'scorecard_reader_select') AS qual
  `)).rows[0];
  if (after.reader_table || after.reader_route || after.reader_raw || after.rotator_insert || after.rotator_resolution
      || after.memberships !== 0 || after.owner !== 'postgres' || after.qual !== 'true') {
    die(`drift survived a rerun: ${JSON.stringify(after)}`);
  }

  const ATTRIBUTES = 'role attributes are not the narrow login defined above';
  const refusals = [
    ...[
      ['reader with CREATEDB', 'ALTER ROLE scorecard_reader CREATEDB'],
      ['reader with CREATEROLE', 'ALTER ROLE scorecard_reader CREATEROLE'],
      ['reader with REPLICATION', 'ALTER ROLE scorecard_reader REPLICATION'],
      ['reader with BYPASSRLS', 'ALTER ROLE scorecard_reader BYPASSRLS'],
      ['reader with SUPERUSER', 'ALTER ROLE scorecard_reader SUPERUSER'],
      ['rotator with CREATEDB', 'ALTER ROLE scorecard_rotator CREATEDB'],
      ['rotator with BYPASSRLS', 'ALTER ROLE scorecard_rotator BYPASSRLS'],
      ['rotator with SUPERUSER', 'ALTER ROLE scorecard_rotator SUPERUSER'],
    ].map(([label, drift]) => [`${label} (attribute drift)`, drift, ATTRIBUTES]),
    ['a PUBLIC table grant', 'GRANT SELECT ON public.cron_jobs TO PUBLIC', 'effective table privilege'],
    ['a PUBLIC column grant', 'GRANT SELECT (error) ON public.cron_job_runs TO PUBLIC', 'effective column'],
    ['a divergent audit table', 'ALTER TABLE public.scorecard_credential_audit ADD COLUMN password text', 'audit table'],
    ['an object owned by the reader', 'CREATE TABLE public.ci_owned (x int); ALTER TABLE public.ci_owned OWNER TO scorecard_reader', 'owner'],
    ['RLS with no policy on a granted table', 'ALTER TABLE public.sam_opportunities ENABLE ROW LEVEL SECURITY', 'rls: public.sam_opportunities'],
    ['RLS with only a conditional PUBLIC policy',
      `ALTER TABLE public.agency_pain_points_db ENABLE ROW LEVEL SECURITY;
       CREATE POLICY ci_cond ON public.agency_pain_points_db FOR SELECT USING (current_setting('ci.user', true) = 'x')`,
      'rls: public.agency_pain_points_db'],
    ['a restrictive reader policy on a cron table',
      'CREATE POLICY ci_restrict_cron ON public.cron_jobs AS RESTRICTIVE FOR SELECT TO scorecard_reader USING (false)',
      'restrictive policy ci_restrict_cron'],
    ['a restrictive PUBLIC policy',
      'CREATE POLICY ci_restrict ON public.data_source_instances AS RESTRICTIVE FOR SELECT USING (false)',
      'restrictive policy ci_restrict'],
  ];
  for (const [label, drift, expected] of refusals) {
    await admin.query('BEGIN');
    await admin.query(drift);
    let message = 'ok';
    try {
      await admin.query(appliedSql());
    } catch (err) {
      message = String(err.message);
    }
    await admin.query('ROLLBACK');
    if (!message.includes('scorecard privilege assertion failed') || !message.includes(expected)) {
      die(`${label} did not fail the migration (${message.slice(0, 160)})`);
    }
  }
  // The production failure: forced RLS on the cron tables and no reader policy. The migration creates that
  // policy itself, so apply it with those statements removed and the earlier policies dropped.
  const withoutCronPolicies = appliedSql().replace(
    /DROP POLICY IF EXISTS scorecard_reader_select ON public\.cron_job(?:s|_runs);\nCREATE POLICY scorecard_reader_select\n  ON public\.cron_job(?:s|_runs)\n[^;]*;\n/g,
    '',
  );
  if (withoutCronPolicies === appliedSql()) die('the cron reader policies were not found in the migration');
  await admin.query('BEGIN');
  await admin.query(`DROP POLICY scorecard_reader_select ON public.cron_jobs;
    DROP POLICY scorecard_reader_select ON public.cron_job_runs`);
  let noCronPolicy = 'ok';
  try {
    await admin.query(withoutCronPolicies);
  } catch (err) {
    noCronPolicy = String(err.message);
  }
  await admin.query('ROLLBACK');
  if (!noCronPolicy.includes('scorecard privilege assertion failed')
      || !noCronPolicy.includes('rls: public.cron_jobs') || !noCronPolicy.includes('rls: public.cron_job_runs')) {
    die(`forced RLS with no reader policy on the cron tables did not fail the migration (${noCronPolicy.slice(0, 200)})`);
  }
  await admin.query('BEGIN');
  await admin.query(`ALTER TABLE public.agency_forecasts ENABLE ROW LEVEL SECURITY;
    CREATE POLICY ci_public_read ON public.agency_forecasts FOR SELECT USING (true)`);
  let allowed = 'ok';
  try {
    await admin.query(appliedSql());
  } catch (err) {
    allowed = String(err.message);
  }
  await admin.query('ROLLBACK');
  if (allowed !== 'ok') die(`RLS with a PUBLIC USING (true) policy failed the migration (${allowed.slice(0, 160)})`);
  await admin.query('DROP ROLE IF EXISTS stray_role');
}

/** Finding 4: the rollback ends sessions, keeps audit history, and is safe to run again. */
async function rollbackChecks(admin, readerUrl) {
  await admin.query(
    'SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)',
    ['ci-before-rollback', 'ci-run-rb', 'ci', 'schedule', 'ecoffie/market-assassin', WORKFLOW_REF],
  );
  const pw = (await admin.query(
    'SELECT password FROM public.scorecard_rotate_reader_password($1,$2,$3,$4,$5,$6)',
    ['ci-open-session', 'ci-run-rb', 'ci', 'schedule', 'ecoffie/market-assassin', WORKFLOW_REF],
  )).rows[0].password;
  const open = await connect(readerUrl(pw));
  open.on('error', () => {});
  await open.query('SELECT 1');

  await admin.query(rollbackSql());
  let sessionEnded = false;
  try {
    await open.query('SELECT 1');
  } catch {
    sessionEnded = true;
  }
  await open.end().catch(() => {});
  if (!sessionEnded) die('an open reader session survived the rollback');

  const gone = async () => (await admin.query(`
    SELECT
      (SELECT count(*)::int FROM pg_roles WHERE rolname IN ('scorecard_reader', 'scorecard_rotator')) AS roles,
      to_regprocedure('public.scorecard_rotate_reader_password(text,text,text,text,text,text)') IS NULL
        AND to_regprocedure('public.scorecard_institute_resolution(uuid[])') IS NULL AS functions_gone,
      (SELECT count(*)::int FROM pg_policies WHERE policyname = 'scorecard_reader_select') AS policies,
      (SELECT count(*)::int FROM public.scorecard_credential_audit) AS audit_rows
  `)).rows[0];
  const first = await gone();
  if (first.roles !== 0 || !first.functions_gone || first.policies !== 0 || first.audit_rows !== 2) {
    die(`rollback left state behind or lost audit history: ${JSON.stringify(first)}`);
  }

  await admin.query(rollbackSql());
  const second = await gone();
  if (JSON.stringify(second) !== JSON.stringify(first)) die('a second rollback changed state');

  if (await applyMigration(admin) !== 'ok') die('the migration did not apply again after a rollback');
  await admin.query(`
    BEGIN;
    ALTER ROLE scorecard_reader NOLOGIN;
    DROP POLICY IF EXISTS scorecard_reader_select ON public.data_source_instances;
    DROP FUNCTION IF EXISTS public.scorecard_rotate_reader_password(text, text, text, text, text, text);
    COMMIT;
  `);
  await admin.query(rollbackSql());
  const partial = await gone();
  if (JSON.stringify(partial) !== JSON.stringify(first)) die(`a rollback after a partial rollback did not finish: ${JSON.stringify(partial)}`);

  if (await applyMigration(admin) !== 'ok') die('the migration did not apply over kept audit history');
}

main().catch((err) => {
  const text = String(err.message || err.code || 'failed').replace(/postgres(?:ql)?:\/\/\S+/gi, '[redacted]');
  console.error(`scorecard privilege ci: ${text.slice(0, 240)}`);
  process.exit(1);
});
