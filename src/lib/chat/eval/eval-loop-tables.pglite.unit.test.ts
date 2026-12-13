/**
 * 20261213_ask_mindy_eval_loop_tables.sql in a disposable in-process Postgres (PGlite; never a real database). Proves it
 * re-applies cleanly (idempotent), keeps rows, carries no text/email column, keeps message_id a soft reference, enforces
 * the verdict / source / account-label / reviewer-handle checks, and ends with RLS enabled and forced.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync(join(process.cwd(), 'supabase/migrations/20261213_ask_mindy_eval_loop_tables.sql'), 'utf8');
const ROLES = 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;';
const TABLES = ['ask_mindy_answer_labels', 'ask_mindy_label_overrides', 'ask_mindy_quality_sample_results'];
const MSG = '00000000-0000-4000-8000-000000000001';

async function fresh() {
  const db = new PGlite();
  await db.exec(ROLES);
  await db.exec(SQL);
  return db;
}

describe('20261213 Ask Mindy eval-loop tables', () => {
  it('applies twice without error and keeps rows', async () => {
    const db = await fresh();
    await db.exec(`INSERT INTO public.ask_mindy_quality_sample_results (run_id, message_id, account_label, incomplete_answer, failed) VALUES ('r1', '${MSG}', 'account_1', false, false)`);
    await db.exec(SQL);
    expect((await db.query('SELECT run_id, account_label FROM public.ask_mindy_quality_sample_results')).rows).toEqual([{ run_id: 'r1', account_label: 'account_1' }]);
    const rls = await db.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1) ORDER BY relname`, [TABLES]);
    expect(rls.rows).toEqual(TABLES.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })));
    await db.close();
  });

  it('has exactly the planned columns: no question, answer, evidence or email column', async () => {
    const db = await fresh();
    const cols = await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns WHERE table_name = ANY($1) ORDER BY table_name, column_name`, [TABLES]);
    const by = (t: string) => cols.rows.filter((c) => c.table_name === t).map((c) => c.column_name);
    expect(by('ask_mindy_quality_sample_results')).toEqual(['account_label', 'answering_model', 'deterministic_flags', 'evidence_basis', 'evidence_result_count',
      'evidence_truncated', 'failed', 'id', 'incomplete_answer', 'invented_entities_count', 'judge_model', 'judge_rubric_hash', 'message_id', 'run_id', 'sampled_at', 'unknown_reason']);
    expect(by('ask_mindy_answer_labels')).toEqual(['answering_model', 'earliest_wrong_step', 'evidence_basis', 'evidence_truncated', 'failure_class', 'free_text_reason',
      'harness_version', 'id', 'labelled_at', 'message_id', 'reviewer_handle', 'source', 'superseded_by', 'taxonomy_version', 'verdict']);
    expect(by('ask_mindy_label_overrides')).toEqual(['created_at', 'human_label_id', 'id', 'judge_model', 'judge_rubric_hash', 'judge_verdict', 'message_id', 'override_reason']);
    for (const c of cols.rows) expect(c.column_name).not.toMatch(/email|question|answer_text|content|evidence_text/);
    await db.close();
  });

  it('message_id is a soft reference: no foreign key to the chat tables, so no cascade', async () => {
    const db = await fresh();
    const fks = await db.query<{ conrelid: string; ref: string }>(
      `SELECT conrelid::regclass::text AS conrelid, confrelid::regclass::text AS ref FROM pg_constraint WHERE contype = 'f' AND conrelid::regclass::text = ANY($1) ORDER BY 1, 2`,
      [TABLES]);
    expect(fks.rows.map((r) => r.ref)).toEqual(['ask_mindy_answer_labels', 'ask_mindy_answer_labels']); // superseded_by, human_label_id only
    await db.close();
  });

  it('service_role inserts work (identity sequences are not granted to it); client roles hold no table or sequence privilege', async () => {
    const db = await fresh();
    await db.exec('SET ROLE service_role');
    await db.exec(`INSERT INTO public.ask_mindy_quality_sample_results (run_id, message_id, account_label, incomplete_answer, failed, unknown_reason) VALUES ('r', '${MSG}', 'account_1', false, false, 'judge failed')`);
    await db.exec(`INSERT INTO public.ask_mindy_answer_labels (message_id, reviewer_handle, verdict, source) VALUES ('${MSG}', 'rev_1', 'pass', 'organic')`);
    await db.exec(`INSERT INTO public.ask_mindy_label_overrides (message_id, human_label_id) VALUES ('${MSG}', 1)`);
    await expect(db.exec(`INSERT INTO public.ask_mindy_quality_sample_results (run_id, message_id, account_label, incomplete_answer, failed, unknown_reason) VALUES ('r2', '00000000-0000-4000-8000-000000000002', 'account_1', false, false, 'judge failed: owner@customer.invalid')`)).rejects.toThrow(/check/i);
    await db.exec('RESET ROLE');
    for (const role of ['anon', 'authenticated']) {
      for (const seq of TABLES.map((t) => `public.${t}_id_seq`)) {
        const r = await db.query<{ u: boolean; s: boolean }>(`SELECT has_sequence_privilege('${role}', '${seq}', 'USAGE') AS u, has_sequence_privilege('${role}', '${seq}', 'SELECT') AS s`);
        expect(r.rows[0]).toEqual({ u: false, s: false });
      }
      for (const t of TABLES) expect((await db.query<{ p: boolean }>(`SELECT has_table_privilege('${role}', 'public.${t}', 'SELECT') AS p`)).rows[0].p).toBe(false);
    }
    await db.close();
  });

  it('indexes the notes-older-than sweep, only over rows that still hold a note', async () => {
    const db = await fresh();
    const idx = await db.query<{ indexdef: string }>(`SELECT indexdef FROM pg_indexes WHERE indexname IN ('idx_ask_mindy_answer_labels_note_age','idx_ask_mindy_label_overrides_note_age') ORDER BY indexname`);
    expect(idx.rows).toHaveLength(2);
    for (const r of idx.rows) expect(r.indexdef).toMatch(/WHERE \(?\(?\w+ IS NOT NULL/);
    await db.close();
  });

  it('enforces verdict, source, account label, reviewer handle and note length', async () => {
    const db = await fresh();
    const label = (verdict: string, source: string, handle = 'rev_1', note = 'short') =>
      db.exec(`INSERT INTO public.ask_mindy_answer_labels (message_id, reviewer_handle, verdict, source, free_text_reason) VALUES ('${MSG}', '${handle}', '${verdict}', '${source}', '${note}')`);
    await expect(label('cannot_verify', 'benchmark_packet')).resolves.toBeDefined();
    await expect(label('unknown', 'organic')).rejects.toThrow(/check/i);
    await expect(label('pass', 'production')).rejects.toThrow(/check/i);
    await expect(label('pass', 'organic', 'reviewer@example.invalid')).rejects.toThrow(/check/i);
    await expect(label('pass', 'organic', 'rev_1', 'x'.repeat(501))).rejects.toThrow(/check/i);
    await expect(db.exec(`INSERT INTO public.ask_mindy_quality_sample_results (run_id, message_id, account_label, incomplete_answer, failed) VALUES ('r', '${MSG}', 'owner@example.invalid', false, false)`)).rejects.toThrow(/check/i);
    await db.close();
  });
});
