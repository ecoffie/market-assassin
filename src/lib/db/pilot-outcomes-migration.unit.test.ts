/**
 * Behaviour of supabase/migrations/20261130_pilot_outcomes.sql against a throwaway in-process Postgres.
 * The file is NOT applied to any shared or production database.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync('supabase/migrations/20261130_pilot_outcomes.sql', 'utf8');

const OLD_SHAPE = `
CREATE TABLE public.pilots (
  pilot_id text PRIMARY KEY,
  agency text NOT NULL,
  buyer_org_key text NOT NULL,
  buyer_kind text NOT NULL DEFAULT 'government_buyer',
  product text NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.pilot_outcomes (
  id bigserial PRIMARY KEY,
  pilot_id text NOT NULL REFERENCES public.pilots (pilot_id),
  observed_at timestamptz NOT NULL,
  deliverable_ref text,
  outcome_type text NOT NULL,
  standard_ref text NOT NULL,
  result text NOT NULL,
  ground_truth_source text,
  defect_class text,
  supersedes_id bigint REFERENCES public.pilot_outcomes (id),
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);`;

let pg: PGlite | undefined;
afterEach(async () => { await pg?.close(); pg = undefined; });

async function fresh(): Promise<PGlite> {
  pg = new PGlite();
  await pg.exec(MIGRATION);
  return pg;
}

async function upgraded(): Promise<PGlite> {
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  `);
  await pg.exec(OLD_SHAPE);
  await pg.exec(`
    INSERT INTO public.pilots (pilot_id, agency, buyer_org_key, product)
    VALUES ('acc-orlando-mrr-2026', 'ACC', 'N00189', 'mrr');
    INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
    VALUES
      ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
      ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    GRANT ALL ON TABLE public.pilot_outcomes TO service_role;
    GRANT UPDATE (recorded_by) ON TABLE public.pilot_outcomes TO service_role;
  `);
  await pg.exec(MIGRATION);
  return pg;
}

async function rejects(db: PGlite, sql: string): Promise<string> {
  try {
    await db.exec(sql);
    return '';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('pilot outcomes migration', () => {
  it('a fresh database has the columns, the evidence view, and only the intended service-role grants', async () => {
    const db = await fresh();
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'pilot_outcomes'
         AND column_name IN ('report_version', 'preset_id', 'reviewed_by', 'evidence_class')
       ORDER BY column_name`);
    expect(cols.rows.map((r) => r.column_name)).toEqual(['evidence_class', 'preset_id', 'report_version', 'reviewed_by']);
    const view = await db.query(`SELECT count(*)::int AS n FROM public.pilot_standard_evidence`);
    expect(view.rows[0]).toEqual({ n: 0 });
    const grants = await db.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee = 'service_role' AND table_name = 'pilot_outcomes' ORDER BY privilege_type`);
    expect(grants.rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
    const anon = await db.query<{ privilege_type: string }>(
      `SELECT privilege_type FROM information_schema.role_table_grants
       WHERE grantee IN ('anon', 'authenticated', 'PUBLIC') AND table_name = 'pilot_outcomes'`);
    expect(anon.rows).toEqual([]);
  });

  it('replaying the migration on a fresh database does not fail', async () => {
    const db = await fresh();
    await db.exec(MIGRATION);
    const cols = await db.query(`SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_name = 'pilot_outcomes' AND column_name = 'reviewed_by'`);
    expect(cols.rows[0]).toEqual({ n: 1 });
  });

  it('an existing table without the new columns gains them, keeps both duplicate rows, and still installs the view', async () => {
    const db = await upgraded();
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'pilot_outcomes' AND column_name IN ('report_version', 'preset_id', 'reviewed_by')
       ORDER BY column_name`);
    expect(cols.rows.map((r) => r.column_name)).toEqual(['preset_id', 'report_version', 'reviewed_by']);
    const kept = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(kept.rows[0].n).toBe(2);
    const open = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.pilot_outcomes WHERE supersedes_id IS NULL`);
    expect(open.rows[0].n).toBe(1);
    const evidence = await db.query<{ unclassified: number; supporting: number }>(
      `SELECT unclassified::int, supporting::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows[0]).toEqual({ unclassified: 1, supporting: 0 });
  });

  it('a correction may reuse the import key, and a second source row with that key may not', async () => {
    const db = await upgraded();
    const source = await db.query<{ id: string }>(
      `SELECT o.id FROM public.pilot_outcomes o
       WHERE NOT EXISTS (SELECT 1 FROM public.pilot_outcomes s WHERE s.supersedes_id = o.id)`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'unknown', 'reviewer', 'real', ${source.rows[0].id})`);
    const dup = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder', 'real')`);
    expect(dup).toMatch(/duplicate key|uq_pilot_outcomes_import_key/);
    const n = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(n.rows[0].n).toBe(3);
  });

  it('a blank or self reviewer is rejected, and an unreviewed buyer decision is unknown rather than supporting', async () => {
    const db = await fresh();
    await db.exec(`INSERT INTO public.pilots (pilot_id, agency, buyer_org_key, product)
      VALUES ('acc-orlando-mrr-2026', 'ACC', 'N00189', 'mrr')`);
    const blank = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', '   ', 'real')`);
    expect(blank).toMatch(/pilot_outcomes_second_reviewer/);
    const self = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', 'recorder', 'real')`);
    expect(self).toMatch(/pilot_outcomes_second_reviewer/);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', 'real')`);
    const row = await db.query<{ supporting: number; unknown: number; contradicting: number }>(
      `SELECT supporting::int, unknown::int, contradicting::int FROM public.pilot_standard_evidence`);
    expect(row.rows[0]).toEqual({ supporting: 0, unknown: 1, contradicting: 0 });
  });

  it('a demo correction does not hide a real outcome, and an unclassified legacy row is not supporting', async () => {
    const db = await fresh();
    await db.exec(`INSERT INTO public.pilots (pilot_id, agency, buyer_org_key, product)
      VALUES ('acc-orlando-mrr-2026', 'ACC', 'N00189', 'mrr')`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'acceptance_check', 'MRR-§12', 'pass', 'automated_check', 'recorder', 'real')`);
    const real = await db.query<{ id: string }>(`SELECT id FROM public.pilot_outcomes`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, recorded_by, preset_id, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'correction', 'MRR-§12', 'unknown', 'recorder', 'acc-orlando', 'demo', ${real.rows[0].id})`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'acceptance_check', 'CHECK:legacy', 'pass', 'automated_check', 'recorder', 'unclassified')`);
    const rows = await db.query<{ standard_ref: string; supporting: number; unclassified: number }>(
      `SELECT standard_ref, supporting::int, unclassified::int FROM public.pilot_standard_evidence ORDER BY standard_ref`);
    expect(rows.rows).toEqual([
      { standard_ref: 'CHECK:legacy', supporting: 0, unclassified: 1 },
      { standard_ref: 'MRR-§12', supporting: 1, unclassified: 0 },
    ]);
  });

  it('service_role keeps only select and insert, and anon cannot read the table', async () => {
    const db = await upgraded();
    const privs = await db.query<{ privilege_type: string }>(
      `SELECT DISTINCT privilege_type FROM information_schema.column_privileges
       WHERE grantee = 'service_role' AND table_name = 'pilot_outcomes' ORDER BY privilege_type`);
    expect(privs.rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
    const denied = await rejects(db, `SET ROLE anon; SELECT * FROM public.pilot_outcomes`);
    expect(denied).toMatch(/permission denied/);
  });
});
