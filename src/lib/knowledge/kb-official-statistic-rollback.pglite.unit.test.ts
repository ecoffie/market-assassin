/**
 * Rollback proof for 20261128_kb_rule_claims_official_statistic.sql (#2581, Reviewer B), in a disposable
 * in-process Postgres (PGlite). Never touches a real database.
 *
 * Proves for supabase/rollbacks/20261128_kb_rule_claims_official_statistic.down.sql:
 *   - the three CHECK constraints return to their 20261127 definitions, byte for byte
 *   - a KB-S / part E / official_statistic row makes the rollback refuse as a whole (no data deleted)
 *   - the ledger row is deleted; nothing else in the ledger or the table is touched
 *   - it is rerunnable, and the forward migration re-applies after it
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const BASE = read('supabase/migrations/20261127_kb_rule_claims.sql');
const FORWARD = read('supabase/migrations/20261128_kb_rule_claims_official_statistic.sql');
const ROLLBACK = read('supabase/rollbacks/20261128_kb_rule_claims_official_statistic.down.sql');
const LEDGER_ROW = '20261128_kb_rule_claims_official_statistic.sql';

const db = new PGlite();
const checks = async () =>
  (await db.query<{ conname: string; def: string }>(
    `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.kb_rule_claims'::regclass AND conname IN ('kb_rule_claims_claim_id_check', 'kb_rule_claims_part_check', 'kb_rule_claims_legal_status_check')
      ORDER BY conname`)).rows;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const insertClaim = (id: string, part: string, legal: string) => db.query(
  `INSERT INTO public.kb_rule_claims (claim_id, kb_doc, entry_no, part, claim, legal_status, verified, verified_on, recheck_interval_days, status, search_text)
   VALUES ($1, 'doc.md', 1, $2, 'c', $3, true, '2026-11-28', 30, 'current', 's')`, [id, part, legal]); // date-ok: fixed literal verified_on, no clock read (expires 2027-12-31)

let before: Array<{ conname: string; def: string }>;

beforeAll(async () => {
  await db.exec('CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false)');
  await db.exec(BASE.replace(/NOTIFY pgrst[^;]*;/g, ''));
  await insertClaim('KB-1', 'A', 'final_rule');
  await db.query(`INSERT INTO public.schema_migrations (version) VALUES ('20261127_kb_rule_claims.sql')`);
  before = await checks();
  await db.exec(FORWARD.replace(/NOTIFY pgrst[^;]*;/g, ''));
  await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1)', [LEDGER_ROW]);
});

const rollback = () => db.exec(ROLLBACK.replace(/NOTIFY pgrst[^;]*;/g, ''));

describe('20261128 kb official-statistic rollback', () => {
  it('the forward migration changed all three constraints (so the rollback has something to undo)', async () => {
    const after = await checks();
    expect(after).toHaveLength(3);
    after.forEach((c, i) => expect(c.def).not.toBe(before[i].def));
  });

  it('refuses as a whole while any row uses KB-S / part E / official_statistic, and deletes nothing', async () => {
    await insertClaim('KB-S1', 'E', 'official_statistic');
    const mid = await checks();
    await expect(rollback()).rejects.toThrow(/refusing rollback: 1 kb_rule_claims row/);
    await db.exec('ROLLBACK').catch(() => undefined);
    expect(await checks()).toEqual(mid);
    expect(await ledger()).toContain(LEDGER_ROW);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.kb_rule_claims')).rows[0].n).toBe(2);
    await db.query(`DELETE FROM public.kb_rule_claims WHERE claim_id = 'KB-S1'`); // the deliberate step the header asks for
  });

  it('restores the 20261127 constraints exactly and deletes only its own ledger row', async () => {
    await rollback();
    expect(await checks()).toEqual(before);
    expect(await ledger()).toEqual(['20261127_kb_rule_claims.sql']);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.kb_rule_claims')).rows[0].n).toBe(1);
    await expect(insertClaim('KB-S2', 'E', 'official_statistic')).rejects.toThrow();
  });

  it('is rerunnable, and the forward migration re-applies after it', async () => {
    await rollback();
    expect(await checks()).toEqual(before);
    await db.exec(FORWARD.replace(/NOTIFY pgrst[^;]*;/g, ''));
    await expect(insertClaim('KB-S3', 'E', 'official_statistic')).resolves.toBeDefined();
  });
});
