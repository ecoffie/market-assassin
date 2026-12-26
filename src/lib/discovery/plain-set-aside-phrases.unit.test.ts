/**
 * Plain set-aside words mean what a newcomer means, with the same category on Open, Coming back and Coming soon
 * (Eric 2026-12-23: "many of our users are not literate to the nuances of government contracting").
 *   - "women owned" = "women contracts" = "WOSB": WOSB and EDWOSB, by code and by spelled-out name, on every list.
 *   - "veteran owned" = "veteran contracts" = "VOSB": VOSB and SDVOSB, on every list.
 *   - "small business" / "SB": small-business set-asides only (SBA, SB-Total, "Small Business Set Aside - Total", "SB"),
 *     never a women- or veteran-owned row. A category that keeps only the long label is a fail.
 *   - "women's health services" and "Veterans Affairs contracts" only look like set-asides: no filter on any list.
 * Each case runs as the set_aside value and inside the question. The plan's ops are translated by the production
 * translator (opSql) and run on Postgres (PGlite); Open's Map-vocabulary filter is expanded as applyMapFilters does.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { buildDiscoveryPlan, contextFor, type DiscoveryInput, type Op } from './plan';
import { MCP_POLICY, MAPS_POLICY } from './policy';
import { rankRecords } from './rank';
import { opSql, SqlParams, type ColumnTypes } from './sql';
import { setAsideFilterCodes } from '@/lib/opportunities/map-data';

const CTX = contextFor(new Date('2026-03-02T12:00:00Z'));
const TYPES: ColumnTypes = { set_aside_code: 'text', set_aside_description: 'text', set_aside_type: 'text', set_aside_enriched: 'text' };
const isSetAsideOp = (o: Op) => (o.op === 'or' ? /set_aside/.test(o.expr) : /set_aside/.test((o as { col?: string }).col ?? ''));

// SAM notices: code + description as SAM writes them; two rows carry only the spelled-out description.
const NOTICES: Array<[string, string | null, string | null]> = [
  ['sb-total', 'SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
  ['sb-partial', 'SBP', 'Partial Small Business Set-Aside (FAR 19.5)'],
  ['sb-desc-only', null, 'Total Small Business Set-Aside (FAR 19.5)'],
  ['wosb', 'WOSB', 'Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)'],
  ['edwosb', 'EDWOSB', 'Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)'],
  ['wosb-desc-only', null, 'Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)'],
  ['vosb', 'VSA', 'Veteran-Owned Small Business Set-Aside (Department of Veterans Affairs)'],
  ['sdvosb', 'SDVOSBC', 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)'],
  ['eight-a', '8A', '8(a) Set-Aside (FAR 19.8)'],
  ['unrestricted', 'NONE', 'No Set aside used'],
  ['not-stated', null, null],
];
// Recompetes: USASpending values in set_aside_enriched; set_aside_type counts only when nothing was normalized.
const RECOMPETES: Array<[string, string | null, string | null]> = [
  ['sb-total', null, 'SB-Total'],
  ['sb-partial', null, 'SB-Partial'],
  ['wosb', null, 'WOSB'],
  ['edwosb', null, 'EDWOSB'],
  ['raw-wosb-only', 'WOSB', null],
  ['raw-edwosb-only', 'EDWOSB', null],
  ['vosb', null, 'VOSB'],
  ['sdvosb', null, 'SDVOSB'],
  ['eight-a', null, '8(a)'],
  ['full-open', null, 'Full & Open'],
  ['unknown', null, null],
];
// Forecasts: publisher free text, codes and spelled-out names.
const FORECASTS: Array<[string, string | null]> = [
  ['fc-sb-total', 'Small Business Set Aside - Total'],
  ['fc-sb-plain', 'Small Business'],
  ['fc-sb-code', 'SB'],
  ['fc-wosb', 'WOSB'],
  ['fc-wosb-long', 'Women-Owned Small Business'],
  ['fc-edwosb', 'EDWOSB'],
  ['fc-edwosb-long', 'Economically Disadvantaged Women-Owned Small Business'],
  ['fc-vosb', 'VOSB'],
  ['fc-vosb-long', 'Set-Aside - Veteran'],
  ['fc-sdvosb', 'SDVOSB'],
  ['fc-sdvosb-long', 'Set-aside - Service Disabled Veteran Owned Small Business'],
  ['fc-8a', '8(a)'],
  ['fc-otsb', 'Other Than Small Business'],
  ['fc-none', null],
];

const db = new PGlite();
beforeAll(async () => {
  await db.exec('CREATE TABLE notices (id text primary key, set_aside_code text, set_aside_description text)');
  for (const r of NOTICES) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE recompetes (id text primary key, set_aside_type text, set_aside_enriched text)');
  for (const r of RECOMPETES) await db.query('INSERT INTO recompetes VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE forecasts (id text primary key, set_aside_type text)');
  for (const r of FORECASTS) await db.query('INSERT INTO forecasts VALUES ($1, $2)', r);
});

async function admitted(table: string, ops: Op[], extra: string[] = [], extraVals: string[] = []): Promise<string[]> {
  const p = new SqlParams();
  const where = [...ops.filter(isSetAsideOp).map((o) => opSql(o, TYPES, p)), ...extra.map((c) => c.replace(/\$X(\d+)/g, (_, i) => p.bind(extraVals[Number(i)], 'text')))].join(' AND ') || 'TRUE';
  const res = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`, p.values);
  return res.rows.map((r) => r.id);
}

/** The rows a find admits on each list, by set-aside alone. */
async function rows(input: DiscoveryInput) {
  const p = buildDiscoveryPlan(input, MCP_POLICY, CTX);
  // Open's Map-vocabulary value is expanded by applyMapFilters into SAM codes.
  const mapSetAside = p.horizons.open.mapFilters.setAside;
  const codes = mapSetAside ? [...new Set(String(mapSetAside).split(',').flatMap((k) => setAsideFilterCodes(k.trim()) ?? [k.trim()]))] : [];
  const openExtra = codes.length ? [`set_aside_code IN (${codes.map((_, i) => `$X${i}`).join(', ')})`] : [];
  return {
    open: await admitted('notices', p.horizons.open.ops, openExtra, codes),
    comingBack: await admitted('recompetes', p.horizons.recompete.ops),
    comingSoon: await admitted('forecasts', p.horizons.forecast.ops),
  };
}

const sorted = (ids: string[]) => [...ids].sort();
const WOMEN = {
  open: sorted(['wosb', 'edwosb', 'wosb-desc-only']),
  comingBack: sorted(['wosb', 'edwosb', 'raw-wosb-only', 'raw-edwosb-only']),
  comingSoon: sorted(['fc-wosb', 'fc-wosb-long', 'fc-edwosb', 'fc-edwosb-long']),
};
const VETERAN = {
  open: sorted(['vosb', 'sdvosb']),
  comingBack: sorted(['vosb', 'sdvosb']),
  comingSoon: sorted(['fc-vosb', 'fc-vosb-long', 'fc-sdvosb', 'fc-sdvosb-long']),
};
const ALL = { open: sorted(NOTICES.map((r) => r[0])), comingBack: sorted(RECOMPETES.map((r) => r[0])), comingSoon: sorted(FORECASTS.map((r) => r[0])) };
const WOMEN_OR_VETERAN = new Set([...WOMEN.open, ...WOMEN.comingBack, ...WOMEN.comingSoon, ...VETERAN.open, ...VETERAN.comingBack, ...VETERAN.comingSoon]);

describe('plain set-aside words, the same category on all three lists (Eric 2026-12-23)', () => {
  it.each([
    ['set_aside "women owned"', { query: 'IT services', setAside: 'Women Owned' }],
    ['set_aside "women contracts"', { query: 'IT services', setAside: 'women contracts' }],
    ['question "women owned IT services"', { query: 'women owned IT services' }],
    ['question "women contracts IT services"', { query: 'women contracts IT services' }],
  ])('%s: WOSB and EDWOSB, code and spelled-out name, on Open, Coming back and Coming soon', async (_l, input) => {
    expect(await rows(input)).toEqual(WOMEN);
  });

  it.each([
    ['set_aside "veteran owned"', { query: 'IT services', setAside: 'Veteran Owned' }],
    ['set_aside "veteran contracts"', { query: 'IT services', setAside: 'veteran contracts' }],
    ['question "veteran owned IT services"', { query: 'veteran owned IT services' }],
    ['question "veteran contracts IT services"', { query: 'veteran contracts IT services' }],
    // Eric 2026-12-23 14:58Z: the bare code "VOSB" from Ask Mindy includes SDVOSB too.
    ['set_aside "VOSB"', { query: 'IT services', setAside: 'VOSB' }],
  ])('%s: VOSB and SDVOSB on Open, Coming back and Coming soon', async (_l, input) => {
    expect(await rows(input)).toEqual(VETERAN);
  });

  it.each([
    ['set_aside "SB"', { query: 'IT services', setAside: 'SB' }],
    ['set_aside "Small Business"', { query: 'IT services', setAside: 'Small Business' }],
    ['question "small business IT services"', { query: 'small business IT services' }],
  ])('%s: SBA, SB-Total, the code "SB" and the long label; never a women- or veteran-owned row', async (_l, input) => {
    const got = await rows(input);
    expect(got.open).toEqual(expect.arrayContaining(['sb-total', 'sb-partial']));
    expect(got.comingBack).toEqual(sorted(['sb-total', 'sb-partial']));
    expect(got.comingSoon).toEqual(sorted(['fc-sb-total', 'fc-sb-plain', 'fc-sb-code']));
    expect([...got.open, ...got.comingBack, ...got.comingSoon].filter((id) => WOMEN_OR_VETERAN.has(id))).toEqual([]);
    expect(got.open).not.toContain('eight-a');
  });

  it('set_aside "8(A)" matches 8(a) rows on Open, Coming back and Coming soon', async () => {
    expect(await rows({ query: 'IT services', setAside: '8(A)' })).toEqual({ open: ['eight-a'], comingBack: ['eight-a'], comingSoon: ['fc-8a'] });
  });

  it('set_aside "SDVOSB" (the Map\'s legacy key) returns its SDVOSB rows on every list, Coming back included', async () => {
    const got = await rows({ query: 'IT services', setAside: 'SDVOSB' });
    expect(got.open).toEqual(expect.arrayContaining(['sdvosb']));
    expect(got.comingBack).toEqual(expect.arrayContaining(['sdvosb']));
    expect(got.comingSoon).toEqual(expect.arrayContaining(['fc-sdvosb', 'fc-sdvosb-long']));
  });

  it('the Map\'s own "VOSB" checkbox keeps its VA-only meaning (its pins are labelled "VOSB (VA only)")', () => {
    const p = buildDiscoveryPlan({ query: 'IT services', setAside: 'VOSB' }, MAPS_POLICY, CTX);
    expect(p.horizons.open.mapFilters.setAside).toBe('VOSB');
  });

  it.each([
    ['set_aside "women\'s health services"', { query: 'IT services', setAside: "women's health services" }],
    ['set_aside "Veterans Affairs contracts"', { query: 'IT services', setAside: 'Veterans Affairs contracts' }],
    ['question "women\'s health services"', { query: "women's health services" }],
    ['question "Veterans Affairs contracts"', { query: 'Veterans Affairs contracts' }],
  ])('%s: no set-aside filter on any list', async (_l, input) => {
    expect(await rows(input)).toEqual(ALL);
  });

  // "Buy American" is not a set-aside: Open is not emptied, the plan says the value was not used as one, and its words
  // still rank the rows (they filter nothing: required words would empty Open again).
  describe('set_aside "Buy American" (Eric 2026-12-23 14:58Z)', () => {
    const OPEN_COLS = ['title', 'description', 'sow_text', 'department', 'solicitation_number', 'naics_code', 'psc_code', 'set_aside_code', 'set_aside_description'];
    const FULL_TYPES: ColumnTypes = Object.fromEntries(OPEN_COLS.map((c) => [c, 'text'])) as ColumnTypes;
    const OPEN_ROWS: Array<Record<string, string | null>> = [
      { id: 'it-plain', title: 'Information technology services support', naics_code: '541512', set_aside_code: 'SBA' },
      { id: 'zz-it-buy-american', title: 'Information technology services; Buy American Act applies', naics_code: '541512', set_aside_code: 'NONE' },
      { id: 'janitorial', title: 'Janitorial services', naics_code: '561720', set_aside_code: null },
    ];
    beforeAll(async () => {
      await db.exec(`CREATE TABLE notices_full (id text primary key, ${OPEN_COLS.map((c) => `${c} text`).join(', ')})`);
      for (const r of OPEN_ROWS) {
        await db.query(`INSERT INTO notices_full (id, ${OPEN_COLS.join(', ')}) VALUES ($1, ${OPEN_COLS.map((_, i) => `$${i + 2}`).join(', ')})`, [r.id, ...OPEN_COLS.map((c) => r[c] ?? null)]);
      }
    });
    /** Every Open op (text, codes, set-aside), not only the set-aside ones. A Map value would be a code filter: none here. */
    async function openRows(input: DiscoveryInput) {
      const p = buildDiscoveryPlan(input, MCP_POLICY, CTX);
      const params = new SqlParams();
      const where = p.horizons.open.ops.map((o) => opSql(o, FULL_TYPES, params)).join(' AND ') || 'TRUE';
      const mapSetAside = p.horizons.open.mapFilters.setAside;
      const res = await db.query<Record<string, string>>(
        `SELECT * FROM notices_full WHERE ${where}${mapSetAside ? ` AND set_aside_code = '${String(mapSetAside).replace(/'/g, "''")}'` : ''} ORDER BY id`, params.values);
      return { plan: p, rows: res.rows };
    }

    it('Open keeps the rows it has without a set-aside (not emptied), and the plan says the value was not used', async () => {
      const without = await openRows({ query: 'IT services' });
      const withValue = await openRows({ query: 'IT services', setAside: 'Buy American' });
      expect(without.rows.map((r) => r.id)).toEqual(['it-plain', 'zz-it-buy-american']);
      expect(withValue.rows.map((r) => r.id)).toEqual(['it-plain', 'zz-it-buy-american']);
      expect(withValue.plan.setAsides).toEqual([]);
      expect(withValue.plan.notes.some((n) => /"Buy American" was not used as a set-aside/.test(n))).toBe(true);
    });

    it('its words are still searched: the row that says "Buy American" ranks first', async () => {
      const { plan, rows: got } = await openRows({ query: 'IT services', setAside: 'Buy American' });
      const ranked = rankRecords(plan, got, ['title', 'description', 'department']);
      expect(ranked[0].row.id).toBe('zz-it-buy-american');
      expect(ranked[0].matched).toEqual(expect.arrayContaining(['american']));
    });
  });
});
