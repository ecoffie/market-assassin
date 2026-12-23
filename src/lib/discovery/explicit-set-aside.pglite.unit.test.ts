/**
 * A plain-English set-aside ARGUMENT must filter, not empty, every horizon (DISCOVERY_PLAN_VERSION 8).
 *
 * Customer failure (2026-12-23, Ask Mindy standard chat on the #3613 preview and on production): "What types of federal
 * contracts are available for small IT consulting firms?" called find_opportunities with set_aside "Small Business" and
 * showed 0 open and 0 coming back. Measured on production the same morning: query "IT services" + set_aside "Small
 * Business" = 0 open; the same words in the query ("small business set-aside IT services") = 89 open. Two causes:
 *   - Open: the raw argument went to applyMapFilters as a SAM code, `set_aside_code.in.(Small Business)`: no row has it.
 *   - Coming back: the filter read SAM text on `set_aside_type`; recompete rows carry USASpending values ("SB-Total") in
 *     `set_aside_enriched` (scripts/enrich-recompete-setaside.ts), so the 'sb' key matched nothing either.
 *
 * The set-aside ops are translated by the production translator (opSql) and run on real Postgres (PGlite), so the
 * predicate under test is the one the database evaluates. The Map's own vocabulary (group keys, SAM codes) must keep its
 * pre-v8 path. Never touches a real database.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { buildDiscoveryPlan, contextFor, explicitSetAsideKey, type DiscoveryPlan, type Op } from './plan';
import { MCP_POLICY, MAPS_POLICY } from './policy';
import { opSql, SqlParams, type ColumnTypes } from './sql';

// A fixed plan clock (fiscal-year window only); set-aside ops do not depend on it.
const CTX = contextFor(new Date('2026-03-02T12:00:00Z'));
const plan = (setAside: string, query = 'IT services'): DiscoveryPlan => buildDiscoveryPlan({ query, setAside }, MCP_POLICY, CTX);
const setAsideOps = (ops: Op[], cols: RegExp): Op[] => ops.filter((o) => (o.op === 'or' ? cols.test(o.expr) : cols.test((o as { col: string }).col)));

const db = new PGlite();
const TYPES: ColumnTypes = { set_aside_code: 'text', set_aside_description: 'text', set_aside_type: 'text', set_aside_enriched: 'text' };

// SAM vocabulary (sam_opportunities): code + description as SAM writes them.
const NOTICES: Array<[string, string | null, string | null]> = [
  ['sb-total', 'SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
  ['sb-total-alt', 'SBA', 'Small Business Set Aside - Total'],
  ['sb-partial', 'SBP', 'Partial Small Business Set-Aside (FAR 19.5)'],
  ['sdvosb', 'SDVOSBC', 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)'],
  ['eight-a', '8A', '8(a) Set-Aside (FAR 19.8)'],
  ['unrestricted', 'NONE', 'No Set aside used'],
  ['not-stated', null, null],
];
// USASpending vocabulary (recompete_opportunities): set_aside_type is the raw sync field (NULL on the live rows when the
// enrichment shipped); set_aside_enriched carries the normalized value.
const RECOMPETES: Array<[string, string | null, string | null]> = [
  ['sb-total', null, 'SB-Total'],
  ['sb-partial', null, 'SB-Partial'],
  ['eight-a', null, '8(a)'],
  ['sdvosb', null, 'SDVOSB'],
  ['full-open', null, 'Full & Open'],
  ['unknown', null, null],
  // A populated raw field: the normalized category decides, and a raw value only counts when nothing was normalized.
  ['raw-sdvosb', 'SDVOSB', 'SDVOSB'],
  ['raw-edwosb-only', 'EDWOSB', null],
  ['raw-wosb-only', 'WOSB', null],
  ['raw-sb-only', 'SB-Total', null],
  ['raw-sb-enriched-open', 'SB-Total', 'Full & Open'],
  ['raw-sam-text-only', 'SMALL BUSINESS SET ASIDE - TOTAL', null],
];

// agency_forecasts.set_aside_type is publisher free text (spellings from forecast-set-aside-filter.ts).
const FORECASTS: Array<[string, string | null]> = [
  ['fc-sb-total', 'Small Business Set Aside - Total'],
  ['fc-sb-plain', 'Small Business'],
  ['fc-sdvosb', 'SDVOSB'],
  ['fc-sdvosb-long', 'Set-aside - Service Disabled Veteran Owned Small Business'],
  ['fc-wosb', 'WOSB'],
  ['fc-otsb', 'Other Than Small Business'],
  ['fc-none', null],
];

beforeAll(async () => {
  await db.exec('CREATE TABLE forecasts (id text primary key, set_aside_type text)');
  for (const r of FORECASTS) await db.query('INSERT INTO forecasts VALUES ($1, $2)', r);
  await db.exec('CREATE TABLE notices (id text primary key, set_aside_code text, set_aside_description text)');
  for (const r of NOTICES) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE recompetes (id text primary key, set_aside_type text, set_aside_enriched text)');
  for (const r of RECOMPETES) await db.query('INSERT INTO recompetes VALUES ($1, $2, $3)', r);
});

async function admitted(table: 'notices' | 'recompetes' | 'forecasts', ops: Op[]): Promise<string[]> {
  const p = new SqlParams();
  const where = ops.map((o) => opSql(o, TYPES, p)).join(' AND ') || 'TRUE';
  const res = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`, p.values);
  return res.rows.map((r) => r.id);
}

describe('plain-English set-aside argument (customer failure: "small IT consulting firms" -> 0 open, 0 coming back)', () => {
  it('Open: "Small Business" filters small-business notices instead of becoming a raw code that matches none', async () => {
    const p = plan('Small Business');
    expect(p.setAsides).toEqual(['sb']);
    expect(p.horizons.open.mapFilters.setAside).toBeUndefined();
    const ops = setAsideOps(p.horizons.open.ops, /set_aside_code|set_aside_description/);
    expect(ops).toHaveLength(1);
    expect(await admitted('notices', ops)).toEqual(['sb-partial', 'sb-total', 'sb-total-alt']);
  });

  it('Coming back: "Small Business" admits SB-Total and SB-Partial recompetes, never 8(a), SDVOSB, Full & Open or unknown', async () => {
    const ops = setAsideOps(plan('Small Business').horizons.recompete.ops, /set_aside/);
    expect(ops).toHaveLength(1);
    expect(await admitted('recompetes', ops)).toEqual(['raw-sb-only', 'sb-partial', 'sb-total']);
  });

  it.each([
    ['small business', 'sb', ['raw-sb-only', 'sb-partial', 'sb-total']],
    ['8(a)', '8a', ['eight-a']],
    ['Service-Disabled Veteran-Owned', 'sdvosb', ['raw-sdvosb', 'sdvosb']],
    // Plain words name the family (Eric 2026-12-23): "Veteran Owned" includes SDVOSB, "Women Owned" includes EDWOSB.
    ['Veteran Owned', 'vosb', ['raw-sdvosb', 'sdvosb']],
    ['Women Owned', 'wosb', ['raw-edwosb-only', 'raw-wosb-only']],
  ])('Coming back: %s resolves to %s and admits only its own recompetes', async (arg, key, ids) => {
    const p = plan(arg);
    expect(p.setAsides).toEqual([key]);
    expect(await admitted('recompetes', setAsideOps(p.horizons.recompete.ops, /set_aside/))).toEqual(ids);
  });

  it('a set-aside named in the query text reaches Coming back the same way (it was 0 there too)', async () => {
    const p = buildDiscoveryPlan({ query: 'small business set-aside IT services' }, MCP_POLICY, CTX);
    expect(p.setAsides).toEqual(['sb']);
    expect(await admitted('recompetes', setAsideOps(p.horizons.recompete.ops, /set_aside/))).toEqual(['raw-sb-only', 'sb-partial', 'sb-total']);
  });

  it('Coming soon reads the argument as the same category (Eric 2026-12-23), never "Other Than Small Business" or SDVOSB', async () => {
    expect(await admitted('forecasts', setAsideOps(plan('Small Business').horizons.forecast.ops, /set_aside/))).toEqual(['fc-sb-plain', 'fc-sb-total']);
  });
});

describe('the Map vocabulary keeps its own path (applyMapFilters expands group keys and SAM codes)', () => {
  // On the Map its own boxes keep their meaning. Outside it, a Map key is its category on every list
  // (stored-set-aside-names.pglite.unit.test.ts): "SB" is small business by code and by description, "VOSB" veteran owned.
  it.each(['SB', '8A', 'WOSB', 'HZ', 'SDVOSB', 'SDVOSB_ONLY', 'NONE', 'SB,8A', 'SDVOSBC', 'SBA,SBP'])('%s is not re-read as a key on the Map', (v) => {
    expect(explicitSetAsideKey(v)).toBeNull();
    const p = buildDiscoveryPlan({ query: 'IT services', setAside: v }, MAPS_POLICY, CTX);
    expect(p.setAsides).toEqual([]);
    expect(p.horizons.open.mapFilters.setAside).toBe(v);
  });
  it.each([['SB', ['sb']], ['8A', ['8a']], ['WOSB', ['wosb']], ['HZ', ['hubzone']], ['SDVOSB', ['sdvosb']], ['SDVOSB_ONLY', ['sdvosb']], ['NONE', []]])('%s outside the Map is its category', (v, keys) => {
    const p = plan(v as string);
    expect(p.setAsides).toEqual(keys);
    expect(p.horizons.open.mapFilters.setAside).toBeUndefined();
  });
  it.each(['SB,8A', 'SDVOSBC', 'SBA,SBP'])('%s (SAM codes, or a list) stays a Map value outside the Map too', (v) => {
    const p = plan(v);
    expect(p.setAsides).toEqual([]);
    expect(p.horizons.open.mapFilters.setAside).toBe(v);
  });

  it.each(['Other Than Small Business', 'Full and Open', 'Full & Open', 'unrestricted', 'No set-aside'])('"%s" says the buy is not reserved: never a key', (v) => {
    expect(explicitSetAsideKey(v)).toBeNull();
  });

  it('"SB" admits small-business rows on Coming back and Coming soon, never SDVOSB or WOSB because the letters SB appear', async () => {
    const p = plan('SB');
    expect({
      comingBack: await admitted('recompetes', setAsideOps(p.horizons.recompete.ops, /set_aside/)),
      comingSoon: await admitted('forecasts', setAsideOps(p.horizons.forecast.ops, /set_aside/)),
    }).toEqual({
      comingBack: ['raw-sb-only', 'sb-partial', 'sb-total'],
      comingSoon: ['fc-sb-plain', 'fc-sb-total'],
    });
  });

  it('an unrecognized value is never a guessed key, and filters nothing (Eric 2026-12-23)', () => {
    expect(explicitSetAsideKey('Buy American')).toBeNull();
    const p = plan('Buy American');
    expect(p.horizons.open.mapFilters.setAside).toBeUndefined();
    expect(p.notes).toContain('set_aside "Buy American" was not used as a set-aside (it names none): its words rank results, they filter nothing');
  });
});
