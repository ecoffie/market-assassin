/**
 * Repair plan for "[object Object]" naics_code rows. Runs the REAL plan + apply SQL from
 * scripts/lib/recompete-naics-repair.mjs in an in-process Postgres (PGlite), against a recompete_opportunities
 * table built from the REAL migrations (not a hand-written table, which once hid a missing column). Only the
 * Supabase `auth` schema and roles those migrations reference are stubbed. Never touches a real database.
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PGlite } from '@electric-sql/pglite';
import {
  buildPlan, applyPlan, planHash, ledgerRow, provenanceRecord, writeProvenanceFile,
// @ts-expect-error — plain .mjs operational module (no types), shared with the script
} from '../../../scripts/lib/recompete-naics-repair.mjs';

const MIGRATIONS = [
  '20260405_recompete_intelligence.sql',
  '20260619_recompete_quality_flag.sql',
  '20260726_recompete_map_loc_source.sql',
  '20260728_recompete_followon_link.sql',
];
const SUPABASE_STUBS = `
  CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT NULL::jsonb';
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;`;

let db: PGlite;
const NOW = '2026-11-30T12:00:00Z';

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  for (const f of MIGRATIONS) await db.exec(readFileSync(join(process.cwd(), 'supabase/migrations', f), 'utf8'));
}, 60_000);

beforeEach(async () => {
  await db.exec('DELETE FROM recompete_opportunities');
  await db.exec(`INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, naics_code, predecessor_piid, data_source) VALUES
    ('P1', 'PARENT1', 'A', 'DoD', '541611', NULL, 'usaspending'),
    ('P2a', 'PARENT2', 'A', 'DoD', '541611', NULL, 'usaspending'),
    ('P2b', 'PARENT2', 'A', 'DoD', '236220', NULL, 'usaspending'),
    ('F1', 'FOLLOW1', 'B', 'DoD', '[object Object]', 'PARENT1', 'usaspending_followon'),
    ('F2', 'FOLLOW2', 'B', 'DoD', '[object Object]', 'PARENT2', 'usaspending_followon'),
    ('F3', 'FOLLOW3', 'B', 'DoD', '[object Object]', 'MISSING', 'usaspending_followon'),
    ('F4', 'FOLLOW4', 'B', 'DoD', '[object Object]', NULL, 'usaspending_followon'),
    ('OK', 'GOOD', 'C', 'DoD', '238220', NULL, 'usaspending')`);
});

describe('recompete naics repair plan (real SQL, real table DDL)', () => {
  it('the real table has no notes/provenance column (so provenance must live outside it)', async () => {
    const cols = (await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'recompete_opportunities'`)).rows.map((r) => r.column_name);
    expect(cols).toContain('predecessor_piid');
    expect(cols).not.toContain('notes');
  });

  it('classifies every bad row; only a single unambiguous parent code is resolvable', async () => {
    const plan = await buildPlan(db);
    expect(plan.total).toBe(4);
    expect(plan.byStatus).toEqual({ resolvable: 1, parent_ambiguous: 1, parent_not_found: 1, no_predecessor: 1 });
    expect(plan.resolvable.map((r: { contract_id: string; new_naics: string }) => [r.contract_id, r.new_naics])).toEqual([['F1', '541611']]);
  });

  it('the plan hash is stable and changes when what would be written changes', async () => {
    const a = await buildPlan(db);
    expect((await buildPlan(db)).hash).toBe(a.hash);
    expect(planHash([{ contract_id: 'F1', new_naics: '999999' }])).not.toBe(a.hash);
  });

  it('applies ONLY resolvable rows (naics_code only), leaves the rest as they were, and is idempotent', async () => {
    const plan = await buildPlan(db);
    expect(await applyPlan(db, plan)).toBe(1);
    const by = Object.fromEntries((await db.query<{ contract_id: string; naics_code: string }>(
      'SELECT contract_id, naics_code FROM recompete_opportunities')).rows.map((r) => [r.contract_id, r.naics_code]));
    expect(by.F1).toBe('541611');
    expect([by.F2, by.F3, by.F4]).toEqual(['[object Object]', '[object Object]', '[object Object]']);
    expect(by.OK).toBe('238220');
    expect(await applyPlan(db, plan)).toBe(0);
    expect((await buildPlan(db)).total).toBe(3);
  });

  it('a row changed after planning is skipped, never overwritten', async () => {
    const plan = await buildPlan(db);
    await db.exec(`UPDATE recompete_opportunities SET naics_code = '541990' WHERE contract_id = 'F1'`);
    expect(await applyPlan(db, plan)).toBe(0);
    expect((await db.query<{ naics_code: string }>(`SELECT naics_code FROM recompete_opportunities WHERE contract_id = 'F1'`)).rows[0].naics_code).toBe('541990');
  });
});

describe('provenance lives outside the table', () => {
  it('writes tasks/repairs/<date>-recompete-naics-<hash>.json with every row before/after', async () => {
    const plan = await buildPlan(db);
    const base = mkdtempSync(join(tmpdir(), 'naics-repair-'));
    const rel = writeProvenanceFile(plan, NOW, base);
    expect(rel).toBe(join('tasks', 'repairs', `2026-11-30-recompete-naics-${plan.hash}.json`));
    const rec = JSON.parse(readFileSync(join(base, rel), 'utf8'));
    expect(rec).toEqual(provenanceRecord(plan, NOW));
    expect(rec.plan_hash).toBe(plan.hash);
    expect(rec.rows).toEqual([{
      contract_id: 'F1', child_awarding_agency: 'DoD', parent_piid: 'PARENT1', parent_awarding_agency: 'DoD',
      prior_naics: '[object Object]', new_naics: '541611',
    }]);
  });

  it('THROWS when the file cannot be written (so the script updates nothing)', async () => {
    const plan = await buildPlan(db);
    const base = mkdtempSync(join(tmpdir(), 'naics-repair-'));
    writeFileSync(join(base, 'tasks'), 'a file where the directory should be');
    expect(() => writeProvenanceFile(plan, NOW, base)).toThrow();
  });

  it('the ledger row names the plan hash, counts, script, date and provenance file', async () => {
    const plan = await buildPlan(db);
    const row = ledgerRow(plan, 1, NOW, 'tasks/repairs/x.json');
    for (const s of ['2026-11-30', plan.hash, '1 rows set', 'scripts/repair-recompete-followon-naics.mjs', 'tasks/repairs/x.json']) {
      expect(row).toContain(s);
    }
  });
});

describe('a parent counts only at the child\'s own awarding agency (JOB 41 cross-agency matches)', () => {
  beforeEach(async () => {
    await db.exec('DELETE FROM recompete_opportunities');
    await db.exec(`INSERT INTO recompete_opportunities (contract_id, piid, incumbent_name, awarding_agency, naics_code, predecessor_piid, data_source) VALUES
      ('DHS_P', 'SHARED1', 'A', 'Department of Homeland Security', '812930', NULL, 'usaspending'),
      ('DOC_C', 'C1', 'B', 'Department of Commerce', '[object Object]', 'SHARED1', 'usaspending_followon'),
      ('USDA_P', 'SHARED2', 'A', 'Department of Agriculture', '541611', NULL, 'usaspending'),
      ('INT_P', 'SHARED2', 'A', 'Department of the Interior', '236220', NULL, 'usaspending'),
      ('USDA_C', 'C3', 'B', 'Department of Agriculture', '[object Object]', 'SHARED2', 'usaspending_followon')`);
  });

  it('a child whose only matching parent is at ANOTHER agency is parent_cross_agency, never resolved', async () => {
    const plan = await buildPlan(db);
    const by = Object.fromEntries(plan.rows.map((r: { contract_id: string; status: string; new_naics: string | null }) => [r.contract_id, r]));
    expect(by.DOC_C.status).toBe('parent_cross_agency');
    expect(by.DOC_C.new_naics).toBeNull();
  });

  it('when the PIID exists at both agencies, only the same-agency parent code is used (no ambiguity from the other)', async () => {
    const plan = await buildPlan(db);
    expect(plan.resolvable.map((r: { contract_id: string; new_naics: string }) => [r.contract_id, r.new_naics])).toEqual([['USDA_C', '541611']]);
    expect(plan.byStatus).toEqual({ parent_cross_agency: 1, resolvable: 1 });
  });

  it('apply never writes a cross-agency code', async () => {
    const plan = await buildPlan(db);
    await applyPlan(db, plan);
    const doc = (await db.query<{ naics_code: string }>(`SELECT naics_code FROM recompete_opportunities WHERE contract_id = 'DOC_C'`)).rows[0];
    expect(doc.naics_code).toBe('[object Object]');
  });

  it('each provenance row records the child and parent awarding agency, and they are equal (auditable)', async () => {
    const plan = await buildPlan(db);
    const rec = provenanceRecord(plan, NOW);
    expect(rec.rows).toEqual([expect.objectContaining({
      contract_id: 'USDA_C', child_awarding_agency: 'Department of Agriculture', parent_awarding_agency: 'Department of Agriculture',
    })]);
    for (const r of rec.rows) expect(r.parent_awarding_agency).toBe(r.child_awarding_agency);
  });
});

