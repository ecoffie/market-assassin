/**
 * Repair plan for "[object Object]" naics_code rows — runs the REAL plan + apply SQL from
 * scripts/lib/recompete-naics-repair.mjs in an in-process Postgres (PGlite). Never touches a real DB.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
// @ts-expect-error — plain .mjs operational module (no types), shared with the script
import { buildPlan, applyPlan, planHash, ledgerRow } from '../../../scripts/lib/recompete-naics-repair.mjs';

let db: PGlite;

beforeEach(async () => {
  db = new PGlite();
  await db.exec(`CREATE TABLE recompete_opportunities (
    contract_id text PRIMARY KEY, piid text, naics_code text, predecessor_piid text, data_source text, notes text)`);
  await db.exec(`INSERT INTO recompete_opportunities (contract_id, piid, naics_code, predecessor_piid, data_source) VALUES
    ('P1', 'PARENT1', '541611', NULL, 'usaspending'),
    ('P2a', 'PARENT2', '541611', NULL, 'usaspending'),
    ('P2b', 'PARENT2', '236220', NULL, 'usaspending'),
    ('F1', 'FOLLOW1', '[object Object]', 'PARENT1', 'usaspending_followon'),
    ('F2', 'FOLLOW2', '[object Object]', 'PARENT2', 'usaspending_followon'),
    ('F3', 'FOLLOW3', '[object Object]', 'MISSING', 'usaspending_followon'),
    ('F4', 'FOLLOW4', '[object Object]', NULL, 'usaspending_followon'),
    ('OK', 'GOOD', '238220', NULL, 'usaspending')`);
});

describe('recompete naics repair plan (real SQL)', () => {
  it('classifies every bad row; only a single unambiguous parent code is resolvable', async () => {
    const plan = await buildPlan(db);
    expect(plan.total).toBe(4);
    expect(plan.byStatus).toEqual({ resolvable: 1, parent_ambiguous: 1, parent_not_found: 1, no_predecessor: 1 });
    expect(plan.resolvable.map((r: { contract_id: string; new_naics: string }) => [r.contract_id, r.new_naics])).toEqual([['F1', '541611']]);
  });

  it('the plan hash is stable and changes when what would be written changes', async () => {
    const a = await buildPlan(db);
    const b = await buildPlan(db);
    expect(a.hash).toBe(b.hash);
    expect(planHash([{ contract_id: 'F1', new_naics: '999999' }])).not.toBe(a.hash);
  });

  it('applies ONLY resolvable rows, leaves the rest exactly as they were, and is idempotent', async () => {
    const plan = await buildPlan(db);
    expect(await applyPlan(db, plan)).toBe(1);
    const rows = (await db.query<{ contract_id: string; naics_code: string }>(
      'SELECT contract_id, naics_code FROM recompete_opportunities ORDER BY contract_id')).rows;
    const by = Object.fromEntries(rows.map((r) => [r.contract_id, r.naics_code]));
    expect(by.F1).toBe('541611');
    expect([by.F2, by.F3, by.F4]).toEqual(['[object Object]', '[object Object]', '[object Object]']);
    expect(by.OK).toBe('238220');
    expect(await applyPlan(db, plan)).toBe(0); // second run changes nothing
    expect((await buildPlan(db)).total).toBe(3);
  });

  it('a row changed after planning is skipped, never overwritten', async () => {
    const plan = await buildPlan(db);
    await db.exec(`UPDATE recompete_opportunities SET naics_code = '541990' WHERE contract_id = 'F1'`);
    expect(await applyPlan(db, plan)).toBe(0);
    const v = (await db.query<{ naics_code: string }>(`SELECT naics_code FROM recompete_opportunities WHERE contract_id = 'F1'`)).rows[0];
    expect(v.naics_code).toBe('541990');
  });

  it('marks every repaired row with an inference note (existing notes kept); untouched rows get none', async () => {
    await db.exec(`UPDATE recompete_opportunities SET notes = 'prior note' WHERE contract_id = 'F1'`);
    const plan = await buildPlan(db);
    await applyPlan(db, plan, '2026-11-30T12:00:00Z');
    const notes = Object.fromEntries((await db.query<{ contract_id: string; notes: string | null }>(
      'SELECT contract_id, notes FROM recompete_opportunities')).rows.map((r) => [r.contract_id, r.notes]));
    expect(notes.F1).toBe(`prior note | naics_code inferred from parent PARENT1 (was "[object Object]"); repair-recompete-followon-naics plan ${plan.hash} on 2026-11-30`);
    expect(notes.F2).toBeNull();
    expect(notes.P1).toBeNull();
  });

  it('prints a repair-ledger row carrying the plan hash, counts, script and date', async () => {
    const plan = await buildPlan(db);
    const row = ledgerRow(plan, 1, '2026-11-30T12:00:00Z');
    expect(row).toContain('2026-11-30');
    expect(row).toContain(plan.hash);
    expect(row).toContain('1 rows set');
    expect(row).toContain('scripts/repair-recompete-followon-naics.mjs');
  });
});

