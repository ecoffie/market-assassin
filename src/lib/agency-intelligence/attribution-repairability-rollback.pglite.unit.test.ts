/**
 * Rollback proof for 20260921_gao_attribution_preserved_source_error.sql, in a disposable in-process
 * Postgres (PGlite). Never touches a real database.
 *
 * Proves for supabase/rollbacks/20260921_gao_attribution_preserved_source_error.down.sql:
 *   - the attribution view returns to the 20260920 shape (same columns, same order, no `repairability`)
 *     and the same rows it returned before the forward migration
 *   - the dependent customer boundary `agency_intelligence_agency_safe` is re-created unchanged
 *   - anon / authenticated still cannot read either view; service_role still can
 *   - the ledger row is deleted; nothing else in the ledger is touched
 *   - it is rerunnable, and the forward migration re-applies after it
 *   - an unexpected dependent object makes it fail as a whole (no CASCADE): nothing changes
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
const EVIDENCE = read('supabase/migrations/20260920_agency_attribution_evidence.sql');
const SAFE = read('supabase/migrations/20260921_agency_intelligence_agency_safe.sql');
const FORWARD = read('supabase/migrations/20260921_gao_attribution_preserved_source_error.sql');
const ROLLBACK = read('supabase/rollbacks/20260921_gao_attribution_preserved_source_error.down.sql');
const LEDGER_ROW = '20260921_gao_attribution_preserved_source_error.sql';

// 20261115_anon_exposed_objects_service_only.sql, for the two views.
const SERVICE_ONLY = ['agency_intelligence_attribution', 'agency_intelligence_agency_safe']
  .map((v) => `REVOKE ALL ON TABLE public.${v} FROM PUBLIC, anon, authenticated; GRANT SELECT ON TABLE public.${v} TO service_role;`)
  .join('\n');

const SETUP = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE TABLE public.schema_migrations (version text PRIMARY KEY, checksum text, applied_at timestamptz DEFAULT now(), baselined boolean DEFAULT false);
CREATE TABLE public.agency_intelligence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_name text NOT NULL, intelligence_type text NOT NULL, title text NOT NULL, source_url text
);
INSERT INTO public.agency_intelligence (agency_name, intelligence_type, title, source_url) VALUES
  ('General Government', 'gao_high_risk', 'Budget Issues: Reprogramming', 'https://www.govinfo.gov/app/details/GAOREPORTS-AIMD-98-1'),
  ('Department of Homeland Security', 'gao_high_risk', 'General Services Administration: Building Security', 'https://www.govinfo.gov/app/details/GAOREPORTS-GGD-00-2'),
  ('General Services Administration', 'gao_high_risk', 'General Services Administration: Building Security', 'https://www.govinfo.gov/app/details/GAOREPORTS-GGD-00-2'),
  ('Department of Energy', 'gao_high_risk', 'Nuclear Waste: Cleanup Costs', 'https://www.govinfo.gov/app/details/GAOREPORTS-RCED-99-3'),
  ('Department of Defense', 'contract_pattern', 'Spending pattern', NULL);
`;

const db = new PGlite();
const columns = async (view: string) =>
  (await db.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = '${view}' ORDER BY ordinal_position`)).rows.map((r) => r.column_name);
const rows = async (view: string) =>
  (await db.query<{ j: string }>(`SELECT coalesce(string_agg(row_to_json(t)::text, '|' ORDER BY t.id), '') AS j FROM public.${view} t`)).rows[0].j;
const canSelect = async (role: string, view: string) =>
  (await db.query<{ ok: boolean }>(`SELECT has_table_privilege('${role}', 'public.${view}', 'SELECT') AS ok`)).rows[0].ok;
const ledger = async () => (await db.query<{ version: string }>('SELECT version FROM public.schema_migrations ORDER BY version')).rows.map((r) => r.version);
const applyForward = async () => {
  await db.exec(FORWARD);
  await db.query('INSERT INTO public.schema_migrations (version) VALUES ($1) ON CONFLICT DO NOTHING', [LEDGER_ROW]);
};

let before: { attrCols: string[]; attrRows: string; safeCols: string[]; safeRows: string };

beforeAll(async () => {
  await db.exec(SETUP);
  await db.exec(EVIDENCE);
  await db.exec(SAFE);
  await db.exec(SERVICE_ONLY);
  await db.query(`INSERT INTO public.schema_migrations (version) VALUES ('20260920_agency_attribution_evidence.sql'), ('20260921_agency_intelligence_agency_safe.sql')`);
  before = {
    attrCols: await columns('agency_intelligence_attribution'),
    attrRows: await rows('agency_intelligence_attribution'),
    safeCols: await columns('agency_intelligence_agency_safe'),
    safeRows: await rows('agency_intelligence_agency_safe'),
  };
  await applyForward();
});

describe('20260921 GAO disposition rollback', () => {
  it('the forward migration appended repairability (so the rollback has something to undo)', async () => {
    expect(await columns('agency_intelligence_attribution')).toEqual([...before.attrCols, 'repairability']);
  });

  it('restores the 20260920 view exactly: same columns in the same order, same rows', async () => {
    await db.exec(ROLLBACK);
    expect(await columns('agency_intelligence_attribution')).toEqual(before.attrCols);
    expect(await columns('agency_intelligence_attribution')).not.toContain('repairability');
    expect(await rows('agency_intelligence_attribution')).toBe(before.attrRows);
  });

  it('re-creates the customer boundary view unchanged', async () => {
    expect(await columns('agency_intelligence_agency_safe')).toEqual(before.safeCols);
    expect(await rows('agency_intelligence_agency_safe')).toBe(before.safeRows);
  });

  it('keeps both views service-only (a re-created view would otherwise get default grants)', async () => {
    for (const v of ['agency_intelligence_attribution', 'agency_intelligence_agency_safe']) {
      expect(await canSelect('anon', v)).toBe(false);
      expect(await canSelect('authenticated', v)).toBe(false);
      expect(await canSelect('service_role', v)).toBe(true);
    }
  });

  it('deletes only its own ledger row and keeps the base table intact', async () => {
    expect(await ledger()).toEqual(['20260920_agency_attribution_evidence.sql', '20260921_agency_intelligence_agency_safe.sql']);
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.agency_intelligence')).rows[0].n).toBe(5);
  });

  it('is rerunnable, and the forward migration re-applies after it', async () => {
    await db.exec(ROLLBACK);
    expect(await columns('agency_intelligence_attribution')).toEqual(before.attrCols);
    await applyForward();
    expect(await columns('agency_intelligence_attribution')).toEqual([...before.attrCols, 'repairability']);
    expect(await ledger()).toContain(LEDGER_ROW);
  });

  it('an unexpected dependent object makes the whole rollback fail and change nothing (no CASCADE)', async () => {
    await db.exec('CREATE VIEW public.someone_elses_view AS SELECT id FROM public.agency_intelligence_attribution');
    await expect(db.exec(ROLLBACK)).rejects.toThrow();
    await db.exec('ROLLBACK').catch(() => undefined);   // clear the aborted transaction if PGlite left it open
    expect(await columns('agency_intelligence_attribution')).toEqual([...before.attrCols, 'repairability']);
    expect(await columns('agency_intelligence_agency_safe')).toEqual(before.safeCols);
    expect(await ledger()).toContain(LEDGER_ROW);
    await db.exec('DROP VIEW public.someone_elses_view');
  });
});
