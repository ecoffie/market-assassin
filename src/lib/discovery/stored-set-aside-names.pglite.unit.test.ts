/**
 * Every set-aside name Mindy itself stores or shows, sent as the set_aside value, filters all three lists to its own
 * category. Signed-in run at 8a473bdb4 (2026-12-23): the model sent set_aside "SB-Total" (the Coming back spelling),
 * the plan said it "names none" and filtered nothing, and SDVOSB rows came back for a small-business question.
 *
 * The names come from the code's own vocabularies, not a hand-picked list, so a spelling the model copies from any
 * Mindy result is covered:
 *   - Coming back values: RECOMPETE_SET_ASIDE_VALUES, plus "Full & Open" (scripts/enrich-recompete-setaside.ts).
 *   - SAM codes: SET_ASIDE_CODES. Map values: SET_GROUPS keys and codes, and the legacy "SDVOSB" key.
 *   - Forecast labels: every agency_forecasts.set_aside_type measured in production (the Forecast filter's fixture).
 *   - SAM descriptions: no product code holds them; SAM_DESCRIPTIONS below are the ones the repo's fixtures carry.
 *   - Each Coming back value and code also as a model would retype it ("SB Total", "sb_total", "INDIAN SB").
 * A name's category, and so the rows each list must return, comes from the canonical labeller (classifySetAside,
 * src/lib/beginner/labels.ts, the one behind every set-aside label Mindy shows), never from the plan under test.
 * Plain-word families (Eric 2026-12-23): women = WOSB + EDWOSB, veteran = VOSB + SDVOSB; a SAM code stays exact.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { buildDiscoveryPlan, contextFor, type Op } from './plan';
import { MCP_POLICY } from './policy';
import { opSql, SqlParams, type ColumnTypes } from './sql';
import { SET_GROUPS, setAsideFilterCodes } from '@/lib/opportunities/map-data';
import { RECOMPETE_SET_ASIDE_VALUES, SET_ASIDE_CODES, type SetAsideKey } from '@/lib/search/query-intent';
import { classifySetAside } from '@/lib/beginner/labels';
import FORECAST_VALUES from '@/lib/opportunities/__fixtures__/forecast-set-aside-values-2026-12-04.json';

const CTX = contextFor(new Date('2026-03-02T12:00:00Z'));
const TYPES: ColumnTypes = { set_aside_code: 'text', set_aside_description: 'text', set_aside_type: 'text', set_aside_enriched: 'text' };
const isSetAsideOp = (o: Op) => (o.op === 'or' ? /set_aside/.test(o.expr) : /set_aside/.test((o as { col?: string }).col ?? ''));

// ── The vocabularies ──────────────────────────────────────────────────────────────────────────────
const RECOMPETE_VALUES = [...Object.values(RECOMPETE_SET_ASIDE_VALUES).flat(), 'Full & Open'];
const SAM_CODES = new Set(Object.values(SET_ASIDE_CODES).flat());
const MAP_KEYS = new Set([...SET_GROUPS.map((g) => g.key), 'SDVOSB']);
const MAP_CODES = SET_GROUPS.flatMap((g) => g.codes).filter((c) => /[A-Z0-9]/.test(c));
const FORECAST_LABELS = (FORECAST_VALUES as Array<[string, number]>).map(([v]) => v);
// Source: src/lib/discovery/*.test.ts, ask-mindy/evidence-checks, fit-scorer, tab-ask-adapters/pipeline fixtures.
const SAM_DESCRIPTIONS = [
  'Total Small Business Set-Aside (FAR 19.5)',
  'Partial Small Business Set-Aside (FAR 19.5)',
  '8(a) Set-Aside (FAR 19.8)',
  'HUBZone Set-Aside (FAR 19.13)',
  'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)',
  'Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)',
  'Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)',
  'No Set aside used',
];
/** How a model retypes a stored spelling: spaces for dashes, underscores, upper and lower case. */
const retyped = (v: string) => [v.replace(/[-_]+/g, ' '), v.replace(/[-\s]+/g, '_').toLowerCase(), v.toUpperCase().replace(/-/g, ' '), v.toLowerCase()];

// ── The category of a stored label (canonical labeller) ─────────────────────────────────────────────
type Cat = SetAsideKey | 'not_reserved';
function kindOf(label: string | null): Cat | null {
  const k = classifySetAside(label);
  if (k === 'open') return 'not_reserved';
  // "other" is several programs; only the Indian Small Business Economic Enterprise one is a plan category (isbee).
  if (k === 'other') return /isbee|indian[\s-]*s(mall\s*)?b(usiness)?\b/i.test(label ?? '') ? 'isbee' : null;
  return (['sb', '8a', 'wosb', 'edwosb', 'sdvosb', 'vosb', 'hubzone'] as const).includes(k as never) ? (k as Cat) : null;
}
/** A SAM code is exact ("WOSBSS", "VSA"); a Map key or any spelled-out name is the plain-word family. */
const isExactCode = (name: string) => SAM_CODES.has(name.trim().toUpperCase()) && !MAP_KEYS.has(name.trim().toUpperCase());
function familyOf(name: string): Set<Cat> | null {
  const k = kindOf(name);
  if (!k) return null;
  if (k === 'wosb' && !isExactCode(name)) return new Set<Cat>(['wosb', 'edwosb']);
  if (k === 'vosb' && !isExactCode(name)) return new Set<Cat>(['vosb', 'sdvosb']);
  return new Set<Cat>([k]);
}

const NAMES = [...new Set([
  ...RECOMPETE_VALUES, ...RECOMPETE_VALUES.flatMap(retyped),
  ...SAM_CODES, ...MAP_KEYS, ...MAP_CODES, ...[...SAM_CODES].map((c) => c.toLowerCase()),
  ...FORECAST_LABELS, ...SAM_DESCRIPTIONS,
])].filter((n) => familyOf(n));

// ── One row per stored label on each list ───────────────────────────────────────────────────────────
const NOTICES: Array<[string, string | null, string | null]> = [
  ...[...new Set([...SAM_CODES, ...MAP_CODES])].map((c) => [`code:${c}`, c, null] as [string, string, null]),
  ...SAM_DESCRIPTIONS.map((d) => [`desc:${d}`, null, d] as [string, null, string]),
  ['not-stated', null, null],
];
const RECOMPETES: Array<[string, string | null, string | null]> = [
  ...RECOMPETE_VALUES.map((v) => [`enriched:${v}`, null, v] as [string, null, string]),
  ['unknown', null, null],
];
const FORECASTS: Array<[string, string | null]> = [...FORECAST_LABELS.map((v) => [`fc:${v}`, v] as [string, string]), ['fc-none', null]];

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

/** The rows a find with this set_aside value admits on each list (Open's Map value expanded as applyMapFilters does). */
async function rowsFor(setAside: string) {
  const p = buildDiscoveryPlan({ query: 'IT services', setAside }, MCP_POLICY, CTX);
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
function expectedFor(name: string) {
  const fam = familyOf(name)!;
  const inFam = (label: string | null) => { const k = kindOf(label); return !!k && fam.has(k); };
  const code = name.trim().toUpperCase();
  return {
    // A SAM code is exact on Open, where SAM codes live; every other name is its category, by code or by description.
    open: sorted(NOTICES.filter(([, c, d]) => (isExactCode(name) ? c === code : inFam(c ?? d))).map((r) => r[0])),
    comingBack: sorted(RECOMPETES.filter(([, t, e]) => inFam(e ?? t)).map((r) => r[0])),
    comingSoon: sorted(FORECASTS.filter(([, v]) => inFam(v)).map((r) => r[0])),
  };
}

describe('every set-aside name Mindy stores or shows filters all three lists to its own category', () => {
  it('the vocabularies reach the test (names and rows are generated, not typed)', () => {
    expect(NAMES.length).toBeGreaterThan(80);
    for (const n of ['SB-Total', 'SB Total', 'SB-Partial', 'Indian-SB', 'Full & Open', 'Set-Aside - Veteran']) expect(NAMES).toContain(n);
  });

  it.each(NAMES)('set_aside %j', async (name) => {
    const got = await rowsFor(name);
    const want = expectedFor(name);
    // Each list holds at least one row of every category, so an empty list here is a dropped filter, not "none".
    expect({ name, ...got }).toEqual({ name, ...want });
  });

  it('"SB-Total" (the value the model sent at 8a473bdb4) returns small-business rows only', async () => {
    const got = await rowsFor('SB-Total');
    const leaks = [...got.open, ...got.comingBack, ...got.comingSoon].filter((id) => /wosb|vosb|sdvosb|veteran|women/i.test(id));
    expect(leaks).toEqual([]);
    expect(got.comingBack).toEqual(['enriched:SB-Partial', 'enriched:SB-Total']);
    expect(got.open).toEqual(expect.arrayContaining(['code:SBA', 'code:SBP', 'desc:Total Small Business Set-Aside (FAR 19.5)']));
    expect(got.comingSoon).toEqual(expect.arrayContaining(['fc:SB', 'fc:Small Business', 'fc:Small Business Set Aside - Total']));
  });
});

describe('values that only look like set-asides are unchanged: no filter on any list, words still searched', () => {
  const ALL = { open: sorted(NOTICES.map((r) => r[0])), comingBack: sorted(RECOMPETES.map((r) => r[0])), comingSoon: sorted(FORECASTS.map((r) => r[0])) };
  it.each(['Buy American', "women's health services", 'Veterans Affairs contracts'])('%j', async (value) => {
    expect(await rowsFor(value)).toEqual(ALL);
    const plan = buildDiscoveryPlan({ query: 'IT services', setAside: value }, MCP_POLICY, CTX);
    expect(plan.notes.join(' ')).toContain(`set_aside "${value}" was not used as a set-aside`);
  });
});

describe('a value Mindy does not recognise is never silent', () => {
  it.each(['SB-Totl', 'Buy American'])('%j: the plan carries it as not applied, for the result to say so', (value) => {
    const plan = buildDiscoveryPlan({ query: 'IT services', setAside: value }, MCP_POLICY, CTX);
    expect(plan.setAsideNotApplied).toBe(value);
    expect(plan.setAsides).toEqual([]);
  });
  // Imported inside the test, so the cases above still run (and fail one by one) on code without it.
  const note = async (plan: ReturnType<typeof buildDiscoveryPlan>) =>
    (await import('@/lib/opportunities/find-opportunities')).setAsideNotAppliedNote(plan);
  it('a recognised name is applied and not flagged', async () => {
    const plan = buildDiscoveryPlan({ query: 'IT services', setAside: 'SB-Total' }, MCP_POLICY, CTX);
    expect(plan.setAsideNotApplied).toBeUndefined();
    expect(await note(plan)).toBe('');
  });
  it('the FIND result says it in words the host repeats', async () => {
    const plan = buildDiscoveryPlan({ query: 'IT services', setAside: 'SB-Totl' }, MCP_POLICY, CTX);
    expect(await note(plan)).toContain('"SB-Totl" is not a set-aside Mindy recognizes, so these results are NOT limited to any set-aside');
  });
  it.each(['Buy American', 'SB-Totl'])('%j: the note asks the customer nothing (Eric 2026-12-23: asking which set-aside is not a pass)', async (value) => {
    const text = await note(buildDiscoveryPlan({ query: 'IT services', setAside: value }, MCP_POLICY, CTX));
    expect(text).toBe(`"${value}" is not a set-aside Mindy recognizes, so these results are NOT limited to any set-aside. Say so.`);
    expect(text).not.toMatch(/\bask\b|\?/i);
  });
});
