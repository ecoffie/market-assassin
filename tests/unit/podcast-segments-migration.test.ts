import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const readMigration = (name: string) => readFileSync(join('supabase/migrations', name + '.sql'), 'utf8');
const migration = readMigration('20261206_podcast_transcript_segments');
const signature = 'public.replace_podcast_segments(uuid,integer,jsonb,text,text,numeric)';
const preflight = createRequire(import.meta.url)('../../scripts/podcast-backfill-preflight.js');
const fixtureText = 'Stored podcast transcript';
const segments = [
  { start: 1.25, end: 2, text: 'mentor' },
  { start: 2, end: 3, text: 'protege joined the venture' },
];
let db: PGlite;

async function asRole<T>(role: 'anon' | 'authenticated' | 'service_role', fn: () => Promise<T>) {
  await db.exec('SET ROLE ' + role);
  try {
    return await fn();
  } finally {
    await db.exec('RESET ROLE');
  }
}

async function addJob(completed: boolean) {
  const { rows: [{ id }] } = await db.query<{ id: string }>(`
    INSERT INTO podcast_transcription_jobs
      (source_path, episode_title, episode_url, audio_url, duration_seconds, status,
       attempts, segment_status, segment_attempts, transcript_text, transcript_chars)
    VALUES ('libsyn:episode', 'Episode', 'https://example.test/ep', 'https://example.test/audio', 60,
            $1, 2, $2, 2, $3, char_length($3)) RETURNING id
  `, [completed ? 'completed' : 'in_progress', completed ? 'in_progress' : null, completed ? fixtureText : null]);
  return id;
}

async function save(jobId: string, options: { payload?: unknown; attempt?: number; transcript?: string } = {}) {
  return asRole('service_role', async () => {
    const { rows } = await db.query<{
      segment_count: number;
    }>('SELECT * FROM ' + signature.slice(0, signature.indexOf('(')) + '($1,$2,$3,$4,$5,$6)', [
      jobId, options.attempt ?? 2, JSON.stringify(options.payload === undefined ? segments : options.payload),
      'test', options.transcript ?? null, options.transcript ? 0.001 : null,
    ]);
    return rows;
  });
}

beforeEach(async () => {
  db = new PGlite();
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;');
  await db.exec(readMigration('20260526_mindy_rag_library'));
  await db.exec(readMigration('20260526_mindy_rag_chunks'));
  await db.exec(readMigration('20260527_podcast_transcription_jobs'));
  await db.exec(`
    ALTER TABLE podcast_transcription_jobs ENABLE ROW LEVEL SECURITY;
    ALTER TABLE podcast_transcription_jobs FORCE ROW LEVEL SECURITY;
    CREATE POLICY podcast_jobs_service ON podcast_transcription_jobs FOR ALL TO service_role USING (true);
    GRANT SELECT, INSERT, UPDATE ON podcast_transcription_jobs TO service_role;
  `);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await db.close();
});

describe('podcast segments migration', () => {
  it('reapplies under legacy default grants and preserves forced parent RLS', async () => {
    const before = await db.query(`
      SELECT relrowsecurity, relforcerowsecurity, relacl FROM pg_class
        WHERE oid = 'public.podcast_transcription_jobs'::regclass
    `);
    await db.exec(`
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO PUBLIC, anon, authenticated, service_role;
      ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
    `);
    await db.exec(migration);
    await db.exec(migration);
    expect((await db.query(`
      SELECT relrowsecurity, relforcerowsecurity, relacl FROM pg_class
        WHERE oid = 'public.podcast_transcription_jobs'::regclass
    `)).rows).toEqual(before.rows);
    expect((await db.query("SELECT roles FROM pg_policies WHERE policyname = 'podcast_jobs_service'")).rows)
      .toEqual([{ roles: ['service_role'] }]);

    for (const role of ['anon', 'authenticated'] as const) {
      const { rows } = await db.query(`
        SELECT has_table_privilege($1, 'podcast_transcript_segments', 'SELECT,INSERT,UPDATE,DELETE') AS segments,
               has_sequence_privilege($1, 'podcast_transcript_segments_id_seq', 'USAGE,SELECT,UPDATE') AS sequence,
               has_function_privilege($1, $2, 'EXECUTE') AS replacement
      `, [role, signature]);
      expect(rows).toEqual([{ segments: false, sequence: false, replacement: false }]);
      await asRole(role, () => expect(db.query("SELECT * FROM search_podcast_segments('mentor')"))
        .rejects.toMatchObject({ code: '42501' }));
    }
    expect((await db.query(`
      SELECT has_table_privilege('service_role', 'podcast_transcript_segments', 'SELECT') AS segments_read,
             has_table_privilege('service_role', 'podcast_transcript_segments', 'INSERT,UPDATE,DELETE') AS segments_write,
             has_sequence_privilege('service_role', 'podcast_transcript_segments_id_seq', 'USAGE') AS sequence
    `)).rows).toEqual([{ segments_read: true, segments_write: false, sequence: true }]);
  });

  it('requires a replacement owner who can see jobs under forced RLS', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(preflight.checkAccess(db, false)).resolves.toBeUndefined();
    await db.exec(migration);
    const id = await addJob(true);
    await db.exec(`
      CREATE ROLE podcast_rpc_owner NOLOGIN;
      GRANT USAGE ON SCHEMA public TO podcast_rpc_owner;
      ALTER TABLE public.podcast_transcription_jobs OWNER TO podcast_rpc_owner;
      GRANT SELECT, INSERT, DELETE ON public.podcast_transcript_segments TO podcast_rpc_owner;
      GRANT USAGE ON SEQUENCE public.podcast_transcript_segments_id_seq TO podcast_rpc_owner;
      ALTER FUNCTION public.replace_podcast_segments(UUID, INT, JSONB, TEXT, TEXT, NUMERIC)
        OWNER TO podcast_rpc_owner;
    `);
    await expect(preflight.checkAccess(db, true)).rejects.toThrow('Cannot verify RPC-owner access');
    await expect(save(id)).rejects.toMatchObject({ code: 'PPC01' });
    await db.exec('ALTER ROLE podcast_rpc_owner BYPASSRLS; DISCARD PLANS;');
    await expect(preflight.checkAccess(db, true)).resolves.toBeUndefined();
    await expect(save(id)).resolves.toEqual([{ segment_count: segments.length }]);
    expect((await db.query('SELECT transcript_text, segment_status FROM podcast_transcription_jobs')).rows)
      .toEqual([{ transcript_text: fixtureText, segment_status: 'done' }]);
    const { rows: [hit] } = await asRole('service_role',
      () => db.query<{ start_s: string; context_after: string }>("SELECT * FROM search_podcast_segments('mentor')"));
    expect(Number(hit.start_s)).toBe(1.25);
    expect(hit.context_after).toBe(segments[1].text);
    expect((await asRole('service_role',
      () => db.query('SELECT * FROM search_podcast_segments($1)', ['"mentor protege"']))).rows).toEqual([]);
  });

  it('rejects invalid inputs and rolls back late segment and completion failures', async () => {
    await db.exec(migration);
    const id = await addJob(false);
    await db.query(`
      INSERT INTO podcast_transcript_segments (job_id, seg_index, start_s, end_s, text)
      VALUES ($1, 0, 0, 1, 'previous segment')
    `, [id]);
    const transcript = 'Hi.';
    await expect(save(id, { attempt: 1, transcript })).rejects.toMatchObject({ code: 'PPC01' });

    for (const payload of [null, {}, [], [{ start: '0', end: 1, text: 'bad' }],
      [{ start: -0.001, end: 1, text: 'bad' }], [{ start: 1.004, end: 1.003, text: 'bad' }],
      [{ start: 0, end: 10_000_000, text: 'bad' }]]) {
      await expect(save(id, { payload, transcript })).rejects.toMatchObject({ code: '22023' });
    }
    await expect(db.query(`
      INSERT INTO podcast_transcript_segments (job_id, seg_index, start_s, end_s, text)
      VALUES ($1, 1, 1, 0, 'reversed')
    `, [id])).rejects.toMatchObject({ code: '23514' });

    await db.exec(`
      ALTER TABLE podcast_transcript_segments ADD CHECK (text <> 'force segment failure');
      ALTER TABLE podcast_transcription_jobs ADD CHECK (segment_count <> 3);
    `);
    const failedInsert = [...segments, { start: 3, end: 4, text: 'force segment failure' }];
    const failedCompletion = [...segments, { start: 3, end: 4, text: 'valid segment' }];
    for (const payload of [failedInsert, failedCompletion]) {
      await expect(save(id, { payload, transcript })).rejects.toMatchObject({ code: '23514' });
      expect((await db.query('SELECT text FROM podcast_transcript_segments')).rows).toEqual([{ text: 'previous segment' }]);
      expect((await db.query('SELECT status, transcript_text FROM podcast_transcription_jobs')).rows)
        .toEqual([{ status: 'in_progress', transcript_text: null }]);
    }

    await db.exec(`
      INSERT INTO mindy_rag_documents (source_path, filename, file_extension, full_text)
        VALUES ('libsyn:episode', 'fixture.md', 'md', 'original RAG');
      INSERT INTO mindy_rag_chunks (document_id, chunk_index, chunk_text)
        SELECT id, 0, 'original chunk' FROM mindy_rag_documents;
    `);
    await expect(save(id, { transcript })).resolves.toEqual([{ segment_count: 2 }]);
    expect((await db.query('SELECT transcript_text FROM podcast_transcription_jobs')).rows).toEqual([{ transcript_text: transcript }]);
    expect((await db.query('SELECT full_text FROM mindy_rag_documents')).rows).toEqual([{ full_text: 'original RAG' }]);
    expect((await db.query('SELECT chunk_text FROM mindy_rag_chunks')).rows).toEqual([{ chunk_text: 'original chunk' }]);
  });

  it('checks a private snapshot against the canary and executes the documented schema rollback', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await db.exec(migration);
    const id = await addJob(true);
    const directory = mkdtempSync(join(tmpdir(), 'podcast-backfill-test-'));
    const snapshot = join(directory, 'snapshot.json');
    try {
      await preflight.takeSnapshot(db, snapshot);
      expect(statSync(snapshot).mode & 0o777).toBe(0o600);
      await expect(preflight.takeSnapshot(db, snapshot)).rejects.toMatchObject({ code: 'EEXIST' });
      await expect(preflight.verifyCanary(db, snapshot)).rejects.toThrow('exactly one');
      await save(id);
      await expect(preflight.verifyCanary(db, snapshot)).resolves.toBeUndefined();
      await db.exec("UPDATE podcast_transcription_jobs SET transcript_text = 'changed outside the canary'");
      await expect(preflight.verifyCanary(db, snapshot)).rejects.toThrow('differ from expectation');

      const runbook = readFileSync('docs/runbooks/PODCAST-SEGMENTS-BACKFILL.md', 'utf8');
      const rollback = runbook.match(/```sql\n([\s\S]*?)\n```/)?.[1];
      expect(rollback).toBeDefined();
      await db.exec(rollback!);
      const { rows } = await db.query(`
        SELECT to_regclass('podcast_transcript_segments') AS segments,
               to_regclass('podcast_transcription_jobs_segment_status_idx') AS segment_index,
               to_regprocedure($1) AS replacement,
               (SELECT relforcerowsecurity FROM pg_class WHERE oid = 'podcast_transcription_jobs'::regclass) AS forced_rls
      `, [signature]);
      expect(rows).toEqual([{ segments: null, segment_index: null, replacement: null, forced_rls: true }]);
      expect((await db.query('SELECT id FROM podcast_transcription_jobs')).rows).toEqual([{ id }]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
