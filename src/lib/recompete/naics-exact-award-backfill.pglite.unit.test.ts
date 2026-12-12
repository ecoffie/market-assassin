import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyExactAwardPlan, buildExactAwardPlan,
// @ts-expect-error — production CLI module is plain JavaScript
} from '../../../scripts/backfill-recompete-followon-naics.mjs';

const bad = '[object Object]';
const targets = Array.from({ length: 776 }, (_, index) => {
  const awardId = 'P' + String(index).padStart(5, '0');
  return { award_id: awardId, contract_id: `CONT_AWD_${awardId}_9700_-NONE-_-NONE-` };
});
const evidence = targets.map((target, index) => ({
  ...target,
  status: index < 774 ? 'verified_code' : 'no_usable_match',
  source: 'USAspending award detail',
  code: '541611',
}));

let db: PGlite;

async function countCorrupt() {
  const count = await db.query<{ total: number }>(
    'SELECT count(*)::integer AS total FROM recompete_opportunities WHERE naics_code = $1',
    [bad],
  );
  return count.rows[0].total;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS 'SELECT NULL::uuid';
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS 'SELECT NULL::text';
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT NULL::jsonb';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  `);
  for (const file of [
    '20260405_recompete_intelligence.sql',
    '20260619_recompete_quality_flag.sql',
    '20260716_recompete_lead_time_and_grouped_flag.sql',
    '20260728_recompete_followon_link.sql',
    '20260917_preserve_recompete_enrichment.sql',
  ]) {
    await db.exec(readFileSync(`supabase/migrations/${file}`, 'utf8'));
  }
}, 60_000);

afterAll(async () => {
  await db?.close();
});

beforeEach(async () => {
  await db.exec('TRUNCATE recompete_opportunities CASCADE');
  await db.query(`
    INSERT INTO recompete_opportunities
      (contract_id, award_id, incumbent_name, awarding_agency, data_source, naics_code, predecessor_piid)
    SELECT contract_id, award_id, 'Test incumbent', 'DoD', 'usaspending_followon', $3, 'PARENT'
    FROM unnest($1::text[], $2::text[]) AS targets(contract_id, award_id)
  `, [targets.map(row => row.contract_id), targets.map(row => row.award_id), bad]);
  await db.exec(`
    INSERT INTO recompete_opportunities
      (contract_id, award_id, incumbent_name, awarding_agency, data_source, naics_code)
    VALUES ('PREDECESSOR', 'PARENT', 'Test incumbent', 'DoD', 'usaspending', '236220'),
           ('VERIFIED-FOLLOWON', 'OTHER', 'Test incumbent', 'DoD', 'usaspending_followon', '541990')
  `);
});

describe('exact-award NAICS backfill', () => {
  it('writes the 774 exact codes and two NULLs, and refuses a repeat application', async () => {
    const plan = buildExactAwardPlan(targets, evidence);
    const backup = vi.fn(async () => expect(await countCorrupt()).toBe(776));
    expect(await applyExactAwardPlan(db, plan, backup)).toBe(776);
    expect(backup).toHaveBeenCalledExactlyOnceWith(plan);
    expect(await countCorrupt()).toBe(0);
    const { rows } = await db.query(`
      SELECT naics_code, count(*)::integer AS total
      FROM recompete_opportunities
      WHERE predecessor_piid = 'PARENT'
      GROUP BY naics_code ORDER BY naics_code NULLS LAST
    `);
    expect(rows).toEqual([{ naics_code: '541611', total: 774 }, { naics_code: null, total: 2 }]);
    const untouched = await db.query(`
      SELECT contract_id, naics_code FROM recompete_opportunities
      WHERE contract_id IN ('PREDECESSOR', 'VERIFIED-FOLLOWON') ORDER BY contract_id
    `);
    expect(untouched.rows).toEqual([
      { contract_id: 'PREDECESSOR', naics_code: '236220' },
      { contract_id: 'VERIFIED-FOLLOWON', naics_code: '541990' },
    ]);
    await expect(applyExactAwardPlan(db, plan, backup)).rejects.toThrow('target count or identities changed');
    expect(backup).toHaveBeenCalledTimes(1);
  });

  it('refuses identity drift even when the corrupt count is unchanged', async () => {
    const backup = vi.fn();
    await db.query('UPDATE recompete_opportunities SET award_id = $1 WHERE contract_id = $2',
      ['DIFFERENT', targets[0].contract_id]);
    await expect(applyExactAwardPlan(db, buildExactAwardPlan(targets, evidence), backup))
      .rejects.toThrow('target count or identities changed');
    expect(backup).not.toHaveBeenCalled();
    expect(await countCorrupt()).toBe(776);
  });

  it('refuses any corrupt rows outside the approved source', async () => {
    const backup = vi.fn();
    await db.query("UPDATE recompete_opportunities SET naics_code = $1 WHERE contract_id = 'PREDECESSOR'", [bad]);
    await expect(applyExactAwardPlan(db, buildExactAwardPlan(targets, evidence), backup))
      .rejects.toThrow('outside the approved cohort');
    expect(backup).not.toHaveBeenCalled();
    expect(await countCorrupt()).toBe(777);
  });

  it('requires a successful private backup before updating', async () => {
    const backup = vi.fn().mockRejectedValue(new Error('Backup unavailable'));
    await expect(applyExactAwardPlan(db, buildExactAwardPlan(targets, evidence), backup))
      .rejects.toThrow('Backup unavailable');
    expect(await countCorrupt()).toBe(776);
  });

  it('rolls back every change when PostgreSQL skips even one target row', async () => {
    await db.exec(`
      CREATE FUNCTION skip_one_backfill_row() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.award_id = 'P00001' THEN RETURN NULL; END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER skip_one_backfill BEFORE UPDATE ON recompete_opportunities
        FOR EACH ROW EXECUTE FUNCTION skip_one_backfill_row();
    `);
    try {
      await expect(applyExactAwardPlan(db, buildExactAwardPlan(targets, evidence), vi.fn()))
        .rejects.toThrow('Updated rows did not match the approved plan');
      expect(await countCorrupt()).toBe(776);
    } finally {
      await db.exec('DROP TRIGGER skip_one_backfill ON recompete_opportunities; DROP FUNCTION skip_one_backfill_row()');
    }
  });

  it('binds the plan to exact evidence and refuses unresolved lookups', () => {
    const plan = buildExactAwardPlan(targets, evidence);
    expect(buildExactAwardPlan([...targets].reverse(), [...evidence].reverse()).hash).toBe(plan.hash);
    expect(buildExactAwardPlan(targets, [{ ...evidence[0], code: '236220' }, ...evidence.slice(1)]).hash)
      .not.toBe(plan.hash);
    expect(() => buildExactAwardPlan(targets, [{ ...evidence[0], status: 'unavailable' }, ...evidence.slice(1)]))
      .toThrow('Unusable or unfinished USAspending evidence');
  });
});
