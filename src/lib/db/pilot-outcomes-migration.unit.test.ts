/**
 * Behaviour of the pilot-outcomes migrations against a throwaway in-process Postgres.
 * 20261130 is main's file, unchanged. 20261201 is the upgrade. Neither file is applied
 * to any shared or production database.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';

const MAIN = readFileSync('supabase/migrations/20261130_pilot_outcomes.sql', 'utf8');
const UPGRADE = readFileSync('supabase/migrations/20261201_pilot_outcomes_upgrade.sql', 'utf8');

let pg: PGlite | undefined;
afterEach(async () => { await pg?.close(); pg = undefined; });

async function open(): Promise<PGlite> {
  pg = new PGlite();
  // Main's file revokes from these roles. Supabase already has them; PGlite does not.
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  `);
  return pg;
}

/** The schema main's applied migration actually creates, including its view. */
async function mainSchema(): Promise<PGlite> {
  const db = await open();
  await db.exec(MAIN);
  return db;
}

async function fresh(): Promise<PGlite> {
  const db = await mainSchema();
  await db.exec(UPGRADE);
  return db;
}

async function rejects(db: PGlite, sql: string): Promise<string> {
  try {
    await db.exec(sql);
    return '';
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const PILOT = `INSERT INTO public.pilots (pilot_id, agency, buyer_org_key, product)
  VALUES ('acc-orlando-mrr-2026', 'ACC', 'N00189', 'mrr')`;

describe('pilot outcomes migration', () => {
  it('leaves the already-applied 20261130 file as main wrote it', () => {
    expect(MAIN).not.toContain('evidence_class');
    expect(MAIN).not.toContain('DROP VIEW');
    expect(MAIN).toContain('CREATE OR REPLACE VIEW public.pilot_standard_evidence');
    expect(UPGRADE).toContain('DROP VIEW IF EXISTS public.pilot_standard_evidence');
    expect(UPGRADE).not.toContain('UPDATE public.pilot_outcomes');
    expect(UPGRADE).not.toContain('DROP TRIGGER IF EXISTS trg_pilot_outcomes_append_only');
  });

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

  it('replaying the upgrade on a fresh database does not fail', async () => {
    const db = await fresh();
    await db.exec(UPGRADE);
    const cols = await db.query(`SELECT count(*)::int AS n FROM information_schema.columns
      WHERE table_name = 'pilot_outcomes' AND column_name = 'reviewed_by'`);
    expect(cols.rows[0]).toEqual({ n: 1 });
  });

  it('upgrades the schema main\'s real file created, keeps both duplicate rows, and counts the earliest once', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const kept = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(kept.rows[0].n).toBe(2);
    const open = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.pilot_outcomes WHERE supersedes_id IS NULL`);
    expect(open.rows[0].n).toBe(2);
    const evidence = await db.query<{ unclassified: number; supporting: number }>(
      `SELECT unclassified::int, supporting::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows[0]).toEqual({ unclassified: 1, supporting: 0 });
    const rewritten = await rejects(db, `UPDATE public.pilot_outcomes SET recorded_by = 'other' WHERE id = 1`);
    expect(rewritten).toMatch(/append-only/);
  });

  it('a correction may reuse the import key, and a second source row with that key may not', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const source = await db.query<{ id: string }>(`SELECT id FROM public.pilot_outcomes`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'unknown', 'reviewer', 'real', ${source.rows[0].id})`);
    const dup = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder', 'real')`);
    expect(dup).toMatch(/duplicate key|uq_pilot_outcomes_import_key/);
    const n = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(n.rows[0].n).toBe(2);
  });

  it('upgrades when a legacy duplicate already has a correction pointing at it, and does not rewrite those rows', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    const ids = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id`);
    const duplicateId = ids.rows[1].id;
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'unknown', 'reviewer', ${duplicateId})`);
    await db.exec(UPGRADE);
    const rows = await db.query<{ id: string; supersedes_id: string | null }>(
      `SELECT id::text, supersedes_id::text FROM public.pilot_outcomes ORDER BY id`);
    expect(rows.rows).toEqual([
      { id: ids.rows[0].id, supersedes_id: null },
      { id: ids.rows[1].id, supersedes_id: null },
      { id: ids.rows[2].id, supersedes_id: null },
      { id: String(Number(ids.rows[2].id) + 1), supersedes_id: duplicateId },
    ]);
    const evidence = await db.query<{ unclassified: number; supporting: number }>(
      `SELECT unclassified::int, supporting::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows[0]).toEqual({ unclassified: 2, supporting: 0 });
  });

  it('counts one current real outcome when each legacy copy of an import key has its own real correction', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const ids = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id`);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-02T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'pass', 'automated_check', 'reviewer', 'real', ${ids.rows[0].id});
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, defect_class, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-03T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'fail', 'independent_review', 'wrong', 'reviewer', 'real', ${ids.rows[1].id});
    `);
    const kept = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(kept.rows[0].n).toBe(4);
    const evidence = await db.query<{ supporting: number; contradicting: number; outcomes: number; unclassified: number }>(
      `SELECT supporting::int, contradicting::int, outcomes::int, unclassified::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows[0]).toEqual({ supporting: 0, contradicting: 1, outcomes: 1, unclassified: 1 });
  });

  it('keeps a real correction when a later correction of the other copy uses a different standard', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const ids = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id`);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-02T00:00:00Z', 'run-1', 'correction', 'MRR-§9', 'pass', 'automated_check', 'reviewer', 'real', ${ids.rows[0].id});
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, defect_class, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-03T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'fail', 'independent_review', 'wrong', 'reviewer', 'real', ${ids.rows[1].id});
    `);
    const evidence = await db.query<{ standard_ref: string; supporting: number; contradicting: number }>(
      `SELECT standard_ref, supporting::int, contradicting::int
       FROM public.pilot_standard_evidence
       WHERE standard_ref IN ('MRR-§9', 'MRR-§12')
       ORDER BY standard_ref`);
    expect(evidence.rows).toEqual([
      { standard_ref: 'MRR-§12', supporting: 0, contradicting: 1 },
      { standard_ref: 'MRR-§9', supporting: 1, contradicting: 0 },
    ]);
  });

  it('a real §12 corrected through a demo by a real §9 counts only the §9 tip', async () => {
    const db = await fresh();
    await db.exec(PILOT);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-chain', 'acceptance_check', 'MRR-§12', 'pass', 'automated_check', 'recorder', 'real')`);
    const first = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, preset_id, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-chain', 'correction', 'MRR-§12', 'unknown', 'recorder', 'acc-orlando', 'demo', ${first.rows[0].id})`);
    const demo = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id DESC LIMIT 1`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-chain', 'correction', 'MRR-§9', 'pass', 'automated_check', 'reviewer', 'real', ${demo.rows[0].id})`);
    const evidence = await db.query<{ standard_ref: string; supporting: number; contradicting: number }>(
      `SELECT standard_ref, supporting::int, contradicting::int
       FROM public.pilot_standard_evidence
       WHERE standard_ref IN ('MRR-§9', 'MRR-§12')
       ORDER BY standard_ref`);
    expect(evidence.rows).toEqual([{ standard_ref: 'MRR-§9', supporting: 1, contradicting: 0 }]);
  });

  it('a longer cross-standard chain that ends not_applicable counts no earlier real', async () => {
    const db = await fresh();
    await db.exec(PILOT);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-long', 'acceptance_check', 'MRR-§12', 'pass', 'automated_check', 'recorder', 'real')`);
    const step1 = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id DESC LIMIT 1`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-long', 'correction', 'MRR-§5', 'pass', 'automated_check', 'reviewer', 'real', ${step1.rows[0].id})`);
    const step2 = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id DESC LIMIT 1`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by, preset_id, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-long', 'correction', 'MRR-§5', 'unknown', 'recorder', 'acc-orlando', 'demo', ${step2.rows[0].id})`);
    const step3 = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id DESC LIMIT 1`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'run-long', 'correction', 'MRR-§9', 'not_applicable', 'automated_check', 'reviewer', 'real', ${step3.rows[0].id})`);
    const evidence = await db.query<{ supporting: number; outcomes: number }>(
      `SELECT coalesce(sum(supporting), 0)::int AS supporting, coalesce(sum(outcomes), 0)::int AS outcomes
       FROM public.pilot_standard_evidence
       WHERE standard_ref IN ('MRR-§12', 'MRR-§5', 'MRR-§9')`);
    expect(evidence.rows[0]).toEqual({ supporting: 0, outcomes: 0 });
  });

  it('a later real correction replaces a real outcome across an intervening demo correction', async () => {
    const db = await fresh();
    await db.exec(PILOT);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'acceptance_check', 'MRR-§12', 'pass', 'automated_check', 'recorder', 'real')`);
    const root = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, recorded_by, preset_id, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'correction', 'MRR-§12', 'unknown', 'recorder', 'acc-orlando', 'demo', ${root.rows[0].id})`);
    const demo = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id DESC LIMIT 1`);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, defect_class, recorded_by, evidence_class, supersedes_id)
      VALUES ('acc-orlando-mrr-2026', now(), 'correction', 'MRR-§12', 'fail', 'independent_review', 'wrong', 'reviewer', 'real', ${demo.rows[0].id})`);
    const evidence = await db.query<{ supporting: number; contradicting: number; outcomes: number }>(
      `SELECT supporting::int, contradicting::int, outcomes::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows).toEqual([{ supporting: 0, contradicting: 1, outcomes: 1 }]);
  });

  it('a latest not_applicable real correction removes the older applicable correction', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const ids = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id`);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-02T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'pass', 'automated_check', 'reviewer', 'real', ${ids.rows[0].id});
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-03T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'not_applicable', 'automated_check', 'reviewer', 'real', ${ids.rows[1].id});
    `);
    const evidence = await db.query<{ supporting: number; outcomes: number }>(
      `SELECT coalesce(sum(supporting), 0)::int AS supporting, coalesce(sum(outcomes), 0)::int AS outcomes
       FROM public.pilot_standard_evidence WHERE standard_ref = 'MRR-§12'`);
    expect(evidence.rows[0]).toEqual({ supporting: 0, outcomes: 0 });
  });

  it('two real pass corrections of legacy copies of one import key count once', async () => {
    const db = await mainSchema();
    await db.exec(`
      ${PILOT};
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder'),
        ('acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-1', 'acceptance_check', 'MRR-§12', 'unknown', 'recorder');
    `);
    await db.exec(UPGRADE);
    const ids = await db.query<{ id: string }>(`SELECT id::text FROM public.pilot_outcomes ORDER BY id`);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      VALUES
        ('acc-orlando-mrr-2026', '2026-11-02T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'pass', 'automated_check', 'reviewer', 'real', ${ids.rows[0].id}),
        ('acc-orlando-mrr-2026', '2026-11-03T00:00:00Z', 'run-1', 'correction', 'MRR-§12', 'pass', 'automated_check', 'reviewer', 'real', ${ids.rows[1].id});
    `);
    const evidence = await db.query<{ supporting: number; outcomes: number }>(
      `SELECT supporting::int, outcomes::int FROM public.pilot_standard_evidence`);
    expect(evidence.rows).toEqual([{ supporting: 1, outcomes: 1 }]);
  });

  it('re-applies after a view that depends on pilot_outcomes_import_root_id', async () => {
    const db = await mainSchema();
    await db.exec(`
      CREATE FUNCTION public.pilot_outcomes_import_root_id(start_id bigint) RETURNS bigint
      LANGUAGE sql AS $$ SELECT start_id $$;
      DROP VIEW public.pilot_standard_evidence;
      CREATE VIEW public.pilot_standard_evidence AS
        SELECT public.pilot_outcomes_import_root_id(id) AS root_id FROM public.pilot_outcomes;
    `);
    await db.exec(UPGRADE);
    const cols = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'pilot_standard_evidence' AND column_name = 'supporting'`);
    expect(cols.rows.map((r) => r.column_name)).toEqual(['supporting']);
  });

  it('indexes source import keys without making legacy duplicates unique', async () => {
    const db = await fresh();
    const idx = await db.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_pilot_outcomes_source_key'`);
    expect(idx.rows).toHaveLength(1);
    expect(idx.rows[0].indexdef).toMatch(/supersedes_id IS NULL/);
    expect(idx.rows[0].indexdef).not.toMatch(/UNIQUE/i);
  });

  it('returns the evidence view quickly after analyze at 2,000, 5,000, and 10,000 rows', async () => {
    const boundMs: Record<number, number> = { 2000: 2_000, 5000: 3_000, 10000: 5_000 };
    for (const total of [2000, 5000, 10000]) {
      const db = await mainSchema();
      const legacy = Math.round(total * 3 / 4);
      await db.exec(PILOT);
      await db.exec(`
        INSERT INTO public.pilot_outcomes
          (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, recorded_by)
        SELECT 'acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-' || g,
               'acceptance_check', 'MRR-§12', 'unknown', 'recorder'
        FROM generate_series(1, ${legacy}) AS g;
      `);
      await db.exec(UPGRADE);
      await db.exec(`
        INSERT INTO public.pilot_outcomes
          (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
        SELECT pilot_id, observed_at, deliverable_ref, 'correction', standard_ref, 'pass',
               'automated_check', 'reviewer', 'real', id
        FROM public.pilot_outcomes
        WHERE supersedes_id IS NULL AND id % 3 = 1;
      `);
      const seeded = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
      expect(seeded.rows[0].n).toBeGreaterThanOrEqual(total);
      await db.exec('ANALYZE public.pilot_outcomes');
      const started = Date.now();
      const evidence = await db.query(`SELECT count(*)::int AS n FROM public.pilot_standard_evidence`);
      expect(Date.now() - started).toBeLessThan(boundMs[total]);
      expect(Number(evidence.rows[0].n)).toBeGreaterThan(0);
      await db.close();
      pg = undefined;
    }
  }, 120_000);

  it('returns the evidence view in under a second at 10,000 real rows with corrections', async () => {
    const db = await mainSchema();
    await db.exec(PILOT);
    await db.exec(UPGRADE);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      SELECT 'acc-orlando-mrr-2026', '2026-11-01T00:00:00Z', 'run-' || g,
             'acceptance_check',
             (ARRAY['MRR-§5','MRR-§9','MRR-§11','MRR-§12','MRR-§16'])[1 + (g % 5)],
             'pass', 'automated_check', 'recorder', 'real'
      FROM generate_series(1, 10000) AS g;
    `);
    await db.exec(`
      INSERT INTO public.pilot_outcomes
        (pilot_id, observed_at, deliverable_ref, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class, supersedes_id)
      SELECT pilot_id, observed_at, deliverable_ref, 'correction', standard_ref, 'pass',
             'automated_check', 'reviewer', 'real', id
      FROM public.pilot_outcomes
      WHERE supersedes_id IS NULL AND id % 3 = 1;
    `);
    const seeded = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_outcomes`);
    expect(seeded.rows[0].n).toBe(13334);
    await db.exec('ANALYZE public.pilot_outcomes');
    const started = Date.now();
    const evidence = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.pilot_standard_evidence`);
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(1_000);
    expect(evidence.rows[0].n).toBe(5);
  }, 60_000);

  it('rejects a blank reviewer, a self reviewer, and a reviewer who is the recorder in another case', async () => {
    const db = await fresh();
    await db.exec(PILOT);
    const blank = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', '   ', 'real')`);
    expect(blank).toMatch(/pilot_outcomes_second_reviewer/);
    const self = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', 'recorder', 'real')`);
    expect(self).toMatch(/pilot_outcomes_second_reviewer/);
    const spaced = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'REC', ' rec', 'real')`);
    expect(spaced).toMatch(/pilot_outcomes_second_reviewer/);
    const cased = await rejects(db, `INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, reviewed_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'rec', 'REC', 'real')`);
    expect(cased).toMatch(/pilot_outcomes_second_reviewer/);
    await db.exec(`INSERT INTO public.pilot_outcomes
      (pilot_id, observed_at, outcome_type, standard_ref, result, ground_truth_source, recorded_by, evidence_class)
      VALUES ('acc-orlando-mrr-2026', now(), 'buyer_decision', 'MRR-§12', 'pass', 'buyer_feedback', 'recorder', 'real')`);
    const row = await db.query<{ supporting: number; unknown: number; contradicting: number }>(
      `SELECT supporting::int, unknown::int, contradicting::int FROM public.pilot_standard_evidence`);
    expect(row.rows[0]).toEqual({ supporting: 0, unknown: 1, contradicting: 0 });
  });

  it('a demo correction does not hide a real outcome, and an unclassified legacy row is not supporting', async () => {
    const db = await fresh();
    await db.exec(PILOT);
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
    const db = await mainSchema();
    await db.exec(`
      GRANT ALL ON TABLE public.pilot_outcomes TO service_role;
      GRANT UPDATE (recorded_by) ON TABLE public.pilot_outcomes TO service_role;
    `);
    await db.exec(UPGRADE);
    const privs = await db.query<{ privilege_type: string }>(
      `SELECT DISTINCT privilege_type FROM information_schema.column_privileges
       WHERE grantee = 'service_role' AND table_name = 'pilot_outcomes' ORDER BY privilege_type`);
    expect(privs.rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);
    const denied = await rejects(db, `SET ROLE anon; SELECT * FROM public.pilot_outcomes`);
    expect(denied).toMatch(/permission denied/);
  });
});
