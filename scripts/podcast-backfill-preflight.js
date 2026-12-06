#!/usr/bin/env node

const { Client } = require('pg');
const { createHash } = require('node:crypto');
const { writeFileSync, readFileSync } = require('node:fs');

const replacement = 'public.replace_podcast_segments(uuid,integer,jsonb,text,text,numeric)';

async function checkAccess(client, afterApply) {
  const { rows: [access] } = await client.query(`
    SELECT jobs.relrowsecurity AS rls,
           jobs.relforcerowsecurity AS forced_rls,
           NOT EXISTS (
             SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS client_role(name)
             WHERE has_table_privilege(client_role.name, jobs.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                OR has_any_column_privilege(client_role.name, jobs.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
           ) AS clients_denied,
           has_table_privilege('service_role', jobs.oid, 'SELECT')
             AND has_table_privilege('service_role', jobs.oid, 'INSERT')
             AND has_table_privilege('service_role', jobs.oid, 'UPDATE') AS worker_job_access,
           (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = current_user) AS migration_role_bypasses_rls,
           owner.rolname AS rpc_owner,
           owner.rolbypassrls OR owner.rolsuper AS rpc_owner_bypasses_rls,
           proc.prosecdef AS rpc_is_security_definer,
           has_function_privilege('service_role', proc.oid, 'EXECUTE') AS worker_can_execute,
           has_table_privilege('service_role', to_regclass('public.podcast_transcript_segments'), 'SELECT') AS worker_segment_read,
           to_regprocedure('public.search_podcast_segments(text,integer)') IS NOT NULL AS search_exists
    FROM pg_class jobs
    LEFT JOIN pg_proc proc ON proc.oid = to_regprocedure($1)
    LEFT JOIN pg_roles owner ON owner.oid = proc.proowner
    WHERE jobs.oid = to_regclass('public.podcast_transcription_jobs')
  `, [replacement]);
  console.log(JSON.stringify(access ?? { jobs_table_exists: false }, null, 2));
  if (!access?.rls || !access.forced_rls || !access.clients_denied || !access.worker_job_access) {
    throw new Error('Jobs table RLS or grants differ from the verified production posture');
  }
  if (afterApply) {
    if (!access.rpc_is_security_definer || !access.rpc_owner_bypasses_rls ||
        !access.worker_can_execute || !access.worker_segment_read || !access.search_exists) {
      throw new Error('Cannot verify RPC-owner access under forced RLS and the worker grants');
    }
  } else if (!access.migration_role_bypasses_rls) {
    throw new Error('Cannot verify that the migration role can own a function that sees jobs under forced RLS');
  }
}

async function takeSnapshot(client, output) {
  const { rows: [{ captured_at }] } = await client.query('SELECT transaction_timestamp() AS captured_at');
  const { rows } = await client.query('SELECT to_jsonb(j) AS job FROM public.podcast_transcription_jobs j ORDER BY id');
  const jobs = rows.map(({ job }) => job);
  const { rows: rag_documents } = await client.query(
    'SELECT id, source_path, encode(sha256(convert_to(full_text, \'UTF8\')), \'hex\') AS full_text_sha256 ' +
    'FROM public.mindy_rag_documents WHERE source_path LIKE \'libsyn:%\' ORDER BY id',
  );
  writeFileSync(output, JSON.stringify({ captured_at, jobs, rag_documents }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  console.log('Snapshot saved with ' + jobs.length + ' jobs and ' + rag_documents.length + ' RAG document hashes.');
}

async function verifyCanary(client, snapshotPath) {
  const { jobs } = JSON.parse(readFileSync(snapshotPath, 'utf8'));
  const { rows } = await client.query(
    'SELECT j.id, j.episode_title, j.segment_count, ' +
    '  encode(sha256(convert_to(j.transcript_text, \'UTF8\')), \'hex\') AS transcript_sha256, ' +
    '  (SELECT count(*)::int FROM public.podcast_transcript_segments s WHERE s.job_id = j.id) AS stored_segments ' +
    'FROM public.podcast_transcription_jobs j WHERE j.status = \'completed\' AND j.segment_status = \'done\'',
  );
  if (rows.length !== 1) throw new Error('Expected exactly one completed canary job before the bulk run');
  const { id, episode_title, segment_count, transcript_sha256, stored_segments } = rows[0];
  const before = jobs.find(job => job.id === id && job.status === 'completed');
  if (!before?.transcript_text || segment_count < 1 || segment_count !== stored_segments ||
      transcript_sha256 !== createHash('sha256').update(before.transcript_text).digest('hex')) {
    throw new Error('Canary segment counts or the existing transcript differ from expectation');
  }
  console.log(JSON.stringify({ id, episode_title, segment_count, stored_segments, transcript_preserved: true }, null, 2));
}

async function main() {
  const [mode, file, ...extra] = process.argv.slice(2);
  const needsFile = mode === '--snapshot' || mode === '--verify-canary';
  if (!['--check-migration-role', '--snapshot', '--check-rpc', '--verify-canary'].includes(mode) ||
      needsFile !== Boolean(file) || extra.length) {
    throw new Error('Usage: podcast-backfill-preflight.js --check-migration-role | --snapshot <file> | --check-rpc | --verify-canary <snapshot>');
  }
  const connectionString = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;
  if (!connectionString) throw new Error('Set DATABASE_URL via the same environment as the migration runner');
  const client = new Client({ connectionString, connectionTimeoutMillis: 10000 });
  try {
    await client.connect();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await client.query('SET LOCAL statement_timeout = \'30s\'');
    await checkAccess(client, mode === '--check-rpc' || mode === '--verify-canary');
    if (mode === '--snapshot') await takeSnapshot(client, file);
    if (mode === '--verify-canary') await verifyCanary(client, file);
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch(error => {
    // Connection errors may include credentials or database endpoint details.
    if (error.code) console.error('Read-only podcast preflight failed (' + error.code + ')');
    else console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { checkAccess, takeSnapshot, verifyCanary };
