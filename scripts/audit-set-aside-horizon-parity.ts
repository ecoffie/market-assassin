#!/usr/bin/env npx tsx
/**
 * audit-set-aside-horizon-parity — every supported set-aside spelling must filter all three discovery
 * horizons (Open, Coming back, Coming soon) without cross-category leaks or silent drops.
 *
 * PR #3653 (5e95b22 -> 2f3cb11 -> d898364) passed `verify` while leaving four real Postgres failures:
 *   1. Open: `set_aside: "Veteran Owned"` admitted `SDVOSBC` via `%VETERAN-OWNED%` / `%VOSB%`.
 *   2. Coming back: Map tokens `"SDVOSB"` and `"8(A)"` fell through to raw `set_aside_type ILIKE`,
 *      missing `set_aside_enriched` (0 enriched rows admitted).
 *   3. Coming soon: plain-English `"Small Business"` ran `set_aside_type ILIKE '%Small Business%'`,
 *      admitting `"Other Than Small Business"` and `"Service Disabled Veteran Owned Small Business"`
 *      while dropping `"SB"`, and SAM codes (`"SBA"`, `"SDVOSBC"`, `"HZC"`, `"8(A)"`, `"EDWOSB"`)
 *      degraded to raw ILIKE.
 *   4. Query-text + explicit `setAside` (`query: "8a IT", setAside: "SB"`): Coming back and Coming
 *      soon silently dropped `input.setAside` while Open applied both.
 *
 * Trigger: runs on real Postgres (PGlite) whenever the diff against `--base` touches set-aside logic
 * under discovery/search/opportunities/recompete, or unconditionally with `--all`. An unreadable base
 * fails closed. `--self-test` verifies the evaluator passes the reference planner and fails on the SAVED broken
 * planner (set-aside-horizon-parity/broken-plans-d898364.json). Neither one reads the live planner, so fixing the
 * product cannot turn the self-test red.
 *
 * Expectations follow Eric's rule (2026-12-23): "Women Owned" includes EDWOSB, like "WOSB"; "Veteran Owned" and
 * "VOSB" include SDVOSB. A SAM code ("EDWOSB", "VSA", "SDVOSBC") is exact.
 *
 * Run:  npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --self-test
 *       npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --base HEAD^1
 *       npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --all
 *       ... --all --planner=broken     (the saved broken planner: exits 1)
 *       ... --all --planner=reference  (the reference planner: exits 0)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { buildDiscoveryPlan, contextFor, type DiscoveryInput, type Op } from '@/lib/discovery/plan';
import { MCP_POLICY } from '@/lib/discovery/policy';
import { setAsideFilterCodes } from '@/lib/opportunities/map-data';
import { compliantReferencePlan, type SetAsidePlanView } from './set-aside-horizon-parity/reference-planner';

export { compliantReferencePlan };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXED_CTX = contextFor(new Date('2026-03-02T12:00:00Z'));

const SET_ASIDE_PATHS = /^src\/lib\/(?:discovery|search|opportunities|recompete)\/.*\.[cm]?[jt]s$/;
const TEST_OR_FIXTURE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\/__fixtures__\//;
const SET_ASIDE_TOKEN_RE = /set_aside|setAside|SET_ASIDE|SET_GROUPS|forecastSetAside|recompeteSetAside/;

export type HorizonTable = 'notices' | 'recompetes' | 'forecasts';

export interface HorizonExpectation {
  mustAdmit: string[];
  mustReject: string[];
}

export interface MatrixCase {
  label: string;
  input: DiscoveryInput;
  open: HorizonExpectation;
  recompete: HorizonExpectation;
  forecast: HorizonExpectation;
}

export interface MatrixFailure {
  label: string;
  horizon: HorizonTable | 'plan';
  reason: string;
}

const NOTICES: Array<[string, string | null, string | null]> = [
  ['sb-total', 'SBA', 'Total Small Business Set-Aside (FAR 19.5)'],
  ['sb-total-alt', 'SBA', 'Small Business Set Aside - Total'],
  ['sb-partial', 'SBP', 'Partial Small Business Set-Aside (FAR 19.5)'],
  ['sdvosb', 'SDVOSBC', 'Service-Disabled Veteran-Owned Small Business (SDVOSB) Set-Aside (FAR 19.14)'],
  ['vosb', 'VSA', 'Veteran-Owned Small Business Set-Aside (VA)'],
  ['eight-a', '8A', '8(a) Set-Aside (FAR 19.8)'],
  ['hubzone', 'HZC', 'HUBZone Set-Aside (FAR 19.13)'],
  ['wosb', 'WOSB', 'Women-Owned Small Business (WOSB) Program Set-Aside (FAR 19.15)'],
  ['edwosb', 'EDWOSB', 'Economically Disadvantaged WOSB (EDWOSB) Program Set-Aside (FAR 19.15)'],
  ['unrestricted', 'NONE', 'No Set aside used'],
  ['not-stated', null, null],
];

const RECOMPETES: Array<[string, string | null, string | null]> = [
  ['sb-total', null, 'SB-Total'],
  ['sb-partial', null, 'SB-Partial'],
  ['raw-sb-only', 'SB-Total', null],
  ['raw-sb-enriched-open', 'SB-Total', 'Full & Open'],
  ['sdvosb', null, 'SDVOSB'],
  ['raw-sdvosb', 'SDVOSB', 'SDVOSB'],
  ['vosb', null, 'VOSB'],
  ['eight-a', null, '8(a)'],
  ['raw-eight-a', '8(a)', '8(a)'],
  ['hubzone', null, 'HUBZone'],
  ['wosb', null, 'WOSB'],
  ['raw-wosb-only', 'WOSB', null],
  ['edwosb', null, 'EDWOSB'],
  ['raw-edwosb-only', 'EDWOSB', null],
  ['full-open', null, 'Full & Open'],
  ['unknown', null, null],
];

const FORECASTS: Array<[string, string | null]> = [
  ['fc-sb-total', 'Small Business Set Aside - Total'],
  ['fc-sb-plain', 'Small Business'],
  ['fc-sb-code', 'SB'],
  ['fc-sdvosb', 'SDVOSB'],
  ['fc-sdvosb-long', 'Set-aside - Service Disabled Veteran Owned Small Business'],
  ['fc-vosb', 'Set-Aside - Veteran'],
  ['fc-8a', '8(a)'],
  ['fc-hz', 'HUBZone'],
  ['fc-wosb', 'WOSB'],
  ['fc-wosb-long', 'Women-Owned Small Business'],
  ['fc-edwosb', 'Economically Disadvantaged Women-Owned Small Business'],
  ['fc-otsb', 'Other Than Small Business'],
  ['fc-none', null],
];

const ALL_NOTICE_IDS = NOTICES.map(([id]) => id);
const ALL_RECOMPETE_IDS = RECOMPETES.map(([id]) => id);
const ALL_FORECAST_IDS = FORECASTS.map(([id]) => id);

const except = (all: string[], keep: string[]): string[] => all.filter((id) => !keep.includes(id));

/** "women owned" (Eric 2026-12-23): WOSB and EDWOSB on every list. */
const WOMEN_ROWS = {
  open: { mustAdmit: ['wosb', 'edwosb'], mustReject: except(ALL_NOTICE_IDS, ['wosb', 'edwosb']) },
  recompete: { mustAdmit: ['wosb', 'raw-wosb-only', 'edwosb', 'raw-edwosb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['wosb', 'raw-wosb-only', 'edwosb', 'raw-edwosb-only']) },
  forecast: { mustAdmit: ['fc-wosb', 'fc-wosb-long', 'fc-edwosb'], mustReject: except(ALL_FORECAST_IDS, ['fc-wosb', 'fc-wosb-long', 'fc-edwosb']) },
};
/** "veteran owned" (Eric 2026-12-23): VOSB and SDVOSB on every list. */
const VETERAN_ROWS = {
  open: { mustAdmit: ['vosb', 'sdvosb'], mustReject: except(ALL_NOTICE_IDS, ['vosb', 'sdvosb']) },
  recompete: { mustAdmit: ['vosb', 'sdvosb', 'raw-sdvosb'], mustReject: except(ALL_RECOMPETE_IDS, ['vosb', 'sdvosb', 'raw-sdvosb']) },
  forecast: { mustAdmit: ['fc-vosb', 'fc-sdvosb', 'fc-sdvosb-long'], mustReject: except(ALL_FORECAST_IDS, ['fc-vosb', 'fc-sdvosb', 'fc-sdvosb-long']) },
};
/** No set-aside filter: every row on every list. */
const FILTER_OFF = {
  open: { mustAdmit: ALL_NOTICE_IDS, mustReject: [] },
  recompete: { mustAdmit: ALL_RECOMPETE_IDS, mustReject: [] },
  forecast: { mustAdmit: ALL_FORECAST_IDS, mustReject: [] },
};

export const SET_ASIDE_MATRIX: MatrixCase[] = [
  // Plain-English, Map group key, and SAM code for Small Business
  ...(['Small Business', 'SB'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    open: { mustAdmit: ['sb-total', 'sb-total-alt', 'sb-partial'], mustReject: except(ALL_NOTICE_IDS, ['sb-total', 'sb-total-alt', 'sb-partial']) },
    recompete: { mustAdmit: ['sb-total', 'sb-partial', 'raw-sb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['sb-total', 'sb-partial', 'raw-sb-only']) },
    forecast: { mustAdmit: ['fc-sb-total', 'fc-sb-plain', 'fc-sb-code'], mustReject: except(ALL_FORECAST_IDS, ['fc-sb-total', 'fc-sb-plain', 'fc-sb-code']) },
  })),
  {
    label: 'setAside=SBA',
    input: { query: 'IT services', setAside: 'SBA' },
    open: { mustAdmit: ['sb-total', 'sb-total-alt'], mustReject: except(ALL_NOTICE_IDS, ['sb-total', 'sb-total-alt', 'sb-partial']) },
    recompete: { mustAdmit: ['sb-total', 'raw-sb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['sb-total', 'sb-partial', 'raw-sb-only']) },
    forecast: { mustAdmit: ['fc-sb-total', 'fc-sb-plain', 'fc-sb-code'], mustReject: except(ALL_FORECAST_IDS, ['fc-sb-total', 'fc-sb-plain', 'fc-sb-code']) },
  },
  // SDVOSB strict variants
  ...(['Service-Disabled Veteran-Owned', 'SDVOSB_ONLY', 'SDVOSBC'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    open: { mustAdmit: ['sdvosb'], mustReject: except(ALL_NOTICE_IDS, ['sdvosb']) },
    recompete: { mustAdmit: ['sdvosb', 'raw-sdvosb'], mustReject: except(ALL_RECOMPETE_IDS, ['sdvosb', 'raw-sdvosb']) },
    forecast: { mustAdmit: ['fc-sdvosb', 'fc-sdvosb-long'], mustReject: except(ALL_FORECAST_IDS, ['fc-sdvosb', 'fc-sdvosb-long']) },
  })),
  // Legacy Map SDVOSB key (may include VOSB on legacy surfaces; must admit enriched SDVOSB and reject other categories)
  {
    label: 'setAside=SDVOSB',
    input: { query: 'IT services', setAside: 'SDVOSB' },
    open: { mustAdmit: ['sdvosb'], mustReject: except(ALL_NOTICE_IDS, ['sdvosb', 'vosb']) },
    recompete: { mustAdmit: ['sdvosb', 'raw-sdvosb'], mustReject: except(ALL_RECOMPETE_IDS, ['sdvosb', 'raw-sdvosb', 'vosb']) },
    forecast: { mustAdmit: ['fc-sdvosb', 'fc-sdvosb-long'], mustReject: except(ALL_FORECAST_IDS, ['fc-sdvosb', 'fc-sdvosb-long', 'fc-vosb']) },
  },
  // "Veteran Owned", "VOSB" and "veteran contracts" include SDVOSB (Eric 2026-12-23), as a value or in the question
  ...(['Veteran Owned', 'VOSB', 'veteran contracts'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    ...VETERAN_ROWS,
  })),
  { label: 'query="veteran contracts IT services"', input: { query: 'veteran contracts IT services' }, ...VETERAN_ROWS },
  // SAM code VSA is exact: Veteran-Owned only
  ...(['VSA'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    open: { mustAdmit: ['vosb'], mustReject: except(ALL_NOTICE_IDS, ['vosb']) },
    recompete: { mustAdmit: ['vosb'], mustReject: except(ALL_RECOMPETE_IDS, ['vosb']) },
    forecast: { mustAdmit: ['fc-vosb'], mustReject: except(ALL_FORECAST_IDS, ['fc-vosb']) },
  })),
  // 8(a)
  ...(['8(a)', '8A', '8(A)'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    open: { mustAdmit: ['eight-a'], mustReject: except(ALL_NOTICE_IDS, ['eight-a']) },
    recompete: { mustAdmit: ['eight-a', 'raw-eight-a'], mustReject: except(ALL_RECOMPETE_IDS, ['eight-a', 'raw-eight-a']) },
    forecast: { mustAdmit: ['fc-8a'], mustReject: except(ALL_FORECAST_IDS, ['fc-8a']) },
  })),
  // HUBZone
  ...(['HUBZone', 'HZ', 'HZC'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    open: { mustAdmit: ['hubzone'], mustReject: except(ALL_NOTICE_IDS, ['hubzone']) },
    recompete: { mustAdmit: ['hubzone'], mustReject: except(ALL_RECOMPETE_IDS, ['hubzone']) },
    forecast: { mustAdmit: ['fc-hz'], mustReject: except(ALL_FORECAST_IDS, ['fc-hz']) },
  })),
  // "Women Owned", the Map group WOSB and "women contracts" include EDWOSB (Eric 2026-12-23), as a value or in the question
  ...(['Women Owned', 'WOSB', 'women contracts'] as const).map((setAside) => ({
    label: `setAside=${setAside}`,
    input: { query: 'IT services', setAside },
    ...WOMEN_ROWS,
  })),
  { label: 'query="women contracts IT services"', input: { query: 'women contracts IT services' }, ...WOMEN_ROWS },
  // SAM code EDWOSB
  {
    label: 'setAside=EDWOSB',
    input: { query: 'IT services', setAside: 'EDWOSB' },
    open: { mustAdmit: ['edwosb'], mustReject: except(ALL_NOTICE_IDS, ['edwosb']) },
    recompete: { mustAdmit: ['edwosb', 'raw-edwosb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['edwosb', 'raw-edwosb-only']) },
    forecast: { mustAdmit: ['fc-edwosb'], mustReject: except(ALL_FORECAST_IDS, ['fc-edwosb', 'fc-wosb', 'fc-wosb-long']) },
  },
  // Query-text set-aside combined with explicit Map-vocab setAside: never silently drop input.setAside
  {
    label: 'query="8a IT" + setAside=SB',
    input: { query: '8a IT', setAside: 'SB' },
    open: { mustAdmit: [], mustReject: ALL_NOTICE_IDS },
    recompete: { mustAdmit: [], mustReject: ALL_RECOMPETE_IDS },
    forecast: { mustAdmit: [], mustReject: ALL_FORECAST_IDS },
  },
  // Words that only look like a set-aside leave the filter off on every list (Eric 2026-12-23), as a value or in the question
  ...(["women's health services", 'Veterans Affairs contracts'] as const).flatMap((phrase) => [
    { label: `setAside=${phrase}`, input: { query: 'IT services', setAside: phrase }, ...FILTER_OFF },
    { label: `query="${phrase}"`, input: { query: phrase }, ...FILTER_OFF },
  ]),
];

export const NON_RESERVED_PHRASES = [
  'Other Than Small Business',
  'Full and Open',
  'Full & Open',
  'unrestricted',
  'No set-aside',
] as const;

// ── Self-contained PostgREST -> parameterized SQL translator for set-aside predicates ─────────
// Supports [not.]and(...) / [not.]or(...) and col.[not.]op.value including in.(...) so the check
// runs identically across main and any branch regardless of sql.ts grammar extensions.
type Leaf = { col: string; not: boolean; op: string; val: string; list?: string[] };
type Node = { lg: 'and' | 'or'; not: boolean; items: Node[] } | Leaf;
const ALLOWED_COLS = new Set(['set_aside_code', 'set_aside_description', 'set_aside_type', 'set_aside_enriched', 'id', 'notice_id', 'contract_id']);
const LEAF_OPS = new Set(['eq', 'like', 'ilike', 'imatch', 'match', 'is', 'in']);

function readPostgrestVal(s: string, start: number): [string, number] {
  let j = start;
  let val = '';
  if (s[j] === '"') {
    j++;
    while (j < s.length && s[j] !== '"') {
      if (s[j] === '\\') { val += s[j + 1] ?? ''; j += 2; }
      else { val += s[j++]; }
    }
    if (s[j] !== '"') throw new Error(`unterminated quoted value at ${start}`);
    return [val, j + 1];
  }
  while (j < s.length && s[j] !== ',' && s[j] !== ')') val += s[j++];
  return [val, j];
}

function parseList(s: string, i: number): [Node[], number] {
  const items: Node[] = [];
  for (;;) {
    const [node, j] = parseItem(s, i);
    items.push(node);
    i = j;
    if (s[i] === ',') { i++; continue; }
    return [items, i];
  }
}

function parseItem(s: string, i: number): [Node, number] {
  for (const not of [false, true]) {
    for (const lg of ['and', 'or'] as const) {
      const head = `${not ? 'not.' : ''}${lg}(`;
      if (s.startsWith(head, i)) {
        const [items, j] = parseList(s, i + head.length);
        if (s[j] !== ')') throw new Error(`unbalanced '(' at ${i}`);
        return [{ lg, not, items }, j + 1];
      }
    }
  }
  const col = /^[a-z_][a-z0-9_]*/.exec(s.slice(i));
  if (!col || s[i + col[0].length] !== '.') throw new Error(`bad column at ${i}: ${s.slice(i, i + 40)}`);
  let j = i + col[0].length + 1;
  let not = false;
  if (s.startsWith('not.', j)) { not = true; j += 4; }
  const opm = /^[a-z]+/.exec(s.slice(j));
  if (!opm || !LEAF_OPS.has(opm[0]) || s[j + opm[0].length] !== '.') throw new Error(`unsupported op at ${j}`);
  j += opm[0].length + 1;
  if (opm[0] === 'in') {
    if (s[j] !== '(') throw new Error(`in. needs '(' at ${j}`);
    j++;
    const list: string[] = [];
    for (;;) {
      const [v, next] = readPostgrestVal(s, j);
      list.push(v);
      j = next;
      if (s[j] === ',') { j++; continue; }
      if (s[j] === ')') { j++; break; }
      throw new Error(`unterminated in.( list at ${j}`);
    }
    return [{ col: col[0], not, op: 'in', val: '', list }, j];
  }
  const [val, next] = readPostgrestVal(s, j);
  return [{ col: col[0], not, op: opm[0], val }, next];
}

function bind(params: string[], val: string): string {
  params.push(val);
  return `$${params.length}::text`;
}

function nodeToSql(n: Node, params: string[]): string {
  if ('lg' in n) {
    const inner = `(${n.items.map((x) => nodeToSql(x, params)).join(n.lg === 'and' ? ' AND ' : ' OR ')})`;
    return n.not ? `NOT ${inner}` : inner;
  }
  if (!ALLOWED_COLS.has(n.col)) throw new Error(`disallowed column: ${n.col}`);
  const c = `"${n.col}"`;
  if (n.op === 'is') {
    if (n.val !== 'null') throw new Error(`unsupported is.${n.val}`);
    return n.not ? `${c} IS NOT NULL` : `${c} IS NULL`;
  }
  if (n.op === 'in') {
    const expr = `${c} IN (${(n.list ?? []).map((v) => bind(params, v)).join(', ')})`;
    return n.not ? `NOT (${expr})` : expr;
  }
  const v = n.op === 'like' || n.op === 'ilike' ? n.val.replace(/\*/g, '%') : n.val;
  const sqlOp = ({ eq: '=', like: 'LIKE', ilike: 'ILIKE', imatch: '~*', match: '~' } as Record<string, string>)[n.op];
  const expr = `${c} ${sqlOp} ${bind(params, v)}`;
  return n.not ? `NOT (${expr})` : expr;
}

export function opToSql(o: Op, params: string[]): string {
  switch (o.op) {
    case 'or': {
      const [nodes, end] = parseList(o.expr, 0);
      if (end !== o.expr.length) throw new Error(`trailing logic list input at ${end}`);
      return `(${nodes.map((n) => nodeToSql(n, params)).join(' OR ')})`;
    }
    case 'is': {
      if (!ALLOWED_COLS.has(o.col)) throw new Error(`disallowed column: ${o.col}`);
      return `"${o.col}" IS NULL`;
    }
    case 'eq': {
      if (!ALLOWED_COLS.has(o.col)) throw new Error(`disallowed column: ${o.col}`);
      return `"${o.col}" = ${bind(params, o.val)}`;
    }
    case 'ilike': {
      if (!ALLOWED_COLS.has(o.col)) throw new Error(`disallowed column: ${o.col}`);
      return `"${o.col}" ILIKE ${bind(params, o.val.replace(/\*/g, '%'))}`;
    }
    default:
      throw new Error(`unsupported set-aside op: ${o.op}`);
  }
}

function setAsideOps(ops: Op[]): Op[] {
  return ops.filter((o) => (o.op === 'or' ? /set_aside/.test(o.expr) : /set_aside/.test(o.col)));
}

function openMapFilterSql(mapSetAside: string | undefined, params: string[]): string | null {
  if (!mapSetAside) return null;
  const tokens = mapSetAside.split(',').map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return null;
  const codes = [...new Set(tokens.flatMap((k) => setAsideFilterCodes(k) ?? [k]))];
  if (!codes.length) return null;
  return `"set_aside_code" IN (${codes.map((c) => bind(params, c)).join(', ')})`;
}

async function createFixtureDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec('CREATE TABLE notices (id text primary key, set_aside_code text, set_aside_description text)');
  for (const r of NOTICES) await db.query('INSERT INTO notices VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE recompetes (id text primary key, set_aside_type text, set_aside_enriched text)');
  for (const r of RECOMPETES) await db.query('INSERT INTO recompetes VALUES ($1, $2, $3)', r);
  await db.exec('CREATE TABLE forecasts (id text primary key, set_aside_type text)');
  for (const r of FORECASTS) await db.query('INSERT INTO forecasts VALUES ($1, $2)', r);
  return db;
}

async function queryAdmitted(
  db: PGlite,
  table: HorizonTable,
  ops: Op[],
  mapSetAside?: string,
): Promise<string[]> {
  const params: string[] = [];
  const clauses: string[] = [];
  for (const o of setAsideOps(ops)) clauses.push(opToSql(o, params));
  if (table === 'notices') {
    const mf = openMapFilterSql(mapSetAside, params);
    if (mf) clauses.push(mf);
  }
  const where = clauses.length ? clauses.join(' AND ') : 'TRUE';
  const res = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE ${where} ORDER BY id`, params);
  return res.rows.map((r) => r.id);
}

function checkExpectation(
  label: string,
  horizon: HorizonTable,
  admitted: string[],
  exp: HorizonExpectation,
): MatrixFailure[] {
  const out: MatrixFailure[] = [];
  const got = new Set(admitted);
  const missed = exp.mustAdmit.filter((id) => !got.has(id));
  const leaked = exp.mustReject.filter((id) => got.has(id));
  if (missed.length) out.push({ label, horizon, reason: `missed required rows [${missed.join(', ')}] (admitted: [${admitted.join(', ')}])` });
  if (leaked.length) out.push({ label, horizon, reason: `leaked excluded rows [${leaked.join(', ')}] (admitted: [${admitted.join(', ')}])` });
  return out;
}

export type PlanFn = (input: DiscoveryInput) => SetAsidePlanView;

/** The live planner: what the check guards. Used by the CLI check only, never by the self-test. */
export const livePlan: PlanFn = (input) => buildDiscoveryPlan(input, MCP_POLICY, FIXED_CTX);

const BROKEN_FILE = join(ROOT, 'scripts/set-aside-horizon-parity/broken-plans-d898364.json');
type SavedPlan = { setAsides: string[]; open: { mapSetAside: string | null; ops: Op[] }; recompete: { ops: Op[] }; forecast: { ops: Op[] } };

/** The SAVED broken planner (PR #3653 at d898364). Frozen: it cannot change when the product code does. */
export const brokenSavedPlan: PlanFn = (input) => {
  const saved = (JSON.parse(readFileSync(BROKEN_FILE, 'utf8')) as { plans: Record<string, SavedPlan> }).plans;
  const p = saved[JSON.stringify([input.query, input.setAside])];
  if (!p) throw new Error(`no saved broken plan for ${JSON.stringify([input.query, input.setAside])}`);
  return {
    setAsides: p.setAsides,
    horizons: {
      open: { ops: p.open.ops, mapFilters: p.open.mapSetAside ? { setAside: p.open.mapSetAside } : {} },
      recompete: { ops: p.recompete.ops },
      forecast: { ops: p.forecast.ops },
    },
  };
};

export async function evaluateSetAsideMatrix(planFn: PlanFn = livePlan): Promise<MatrixFailure[]> {
  const db = await createFixtureDb();
  const failures: MatrixFailure[] = [];
  try {
    for (const c of SET_ASIDE_MATRIX) {
      const plan = planFn(c.input);
      const openIds = await queryAdmitted(db, 'notices', plan.horizons.open.ops, plan.horizons.open.mapFilters.setAside);
      const recIds = await queryAdmitted(db, 'recompetes', plan.horizons.recompete.ops);
      const fcIds = await queryAdmitted(db, 'forecasts', plan.horizons.forecast.ops);
      failures.push(...checkExpectation(c.label, 'notices', openIds, c.open));
      failures.push(...checkExpectation(c.label, 'recompetes', recIds, c.recompete));
      failures.push(...checkExpectation(c.label, 'forecasts', fcIds, c.forecast));
    }
    for (const phrase of NON_RESERVED_PHRASES) {
      const plan = planFn({ query: 'IT services', setAside: phrase });
      if (plan.setAsides.length > 0) {
        failures.push({
          label: `non-reserved "${phrase}"`,
          horizon: 'plan',
          reason: `must not resolve to setAsides [${plan.setAsides.join(', ')}]`,
        });
      }
    }
  } finally {
    await db.close();
  }
  return failures;
}

/** True when a unified diff modifies set-aside logic inside discovery/search/opportunities/recompete. */
export function diffTouchesSetAside(unifiedDiff: string): boolean {
  let file = '';
  for (const line of unifiedDiff.split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6).trim(); continue; }
    if (!SET_ASIDE_PATHS.test(file) || TEST_OR_FIXTURE.test(file)) continue;
    if ((line.startsWith('+') && !line.startsWith('+++')) || (line.startsWith('-') && !line.startsWith('---'))) {
      if (SET_ASIDE_TOKEN_RE.test(line)) return true;
    }
  }
  return false;
}

function readDiff(baseRef: string): string {
  const base = execFileSync('git', ['merge-base', baseRef, 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  return execFileSync('git', ['diff', '-U0', base, 'HEAD'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
}

export async function runSelfTest(): Promise<number> {
  const clean = await evaluateSetAsideMatrix(compliantReferencePlan);
  if (clean.length) {
    console.error('✗ set-aside-horizon-parity self-test: compliant planner failed:', clean);
    return 1;
  }
  const broken = await evaluateSetAsideMatrix(brokenSavedPlan);
  const hasForecastLeak = broken.some((f) => f.label === 'setAside=Small Business' && f.horizon === 'forecasts');
  const hasRecompeteMiss = broken.some((f) => f.label === 'setAside=SDVOSB' && f.horizon === 'recompetes');
  const hasCombinedDrop = broken.some((f) => f.label === 'query="8a IT" + setAside=SB');
  const triggerYes = diffTouchesSetAside('+++ b/src/lib/discovery/plan.ts\n+const mapKeys = input.setAside ? [] : [];');
  const triggerNo = diffTouchesSetAside('+++ b/src/lib/discovery/buyer.ts\n+const buyers = [];');
  if (!hasForecastLeak || !hasRecompeteMiss || !hasCombinedDrop || !triggerYes || triggerNo) {
    console.error('✗ set-aside-horizon-parity self-test: detector missed a known failure', {
      brokenCount: broken.length, hasForecastLeak, hasRecompeteMiss, hasCombinedDrop, triggerYes, triggerNo,
    });
    return 1;
  }
  console.log(`✓ set-aside-horizon-parity self-test (reference=0 failures, saved broken d898364=${broken.length} failures caught)`);
  return 0;
}

export type PlannerName = 'live' | 'reference' | 'broken';

export function parseFlags(argv: string[]): { selfTest: boolean; all: boolean; baseRef: string; planner: PlannerName } {
  let baseRef = 'origin/main';
  let planner: PlannerName = 'live';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base' && argv[i + 1]) { baseRef = argv[i + 1]; i++; }
    else if (argv[i].startsWith('--base=')) baseRef = argv[i].slice('--base='.length);
    else if (argv[i].startsWith('--planner=')) {
      const v = argv[i].slice('--planner='.length);
      if (v !== 'live' && v !== 'reference' && v !== 'broken') throw new Error(`unknown --planner ${v}`);
      planner = v;
    }
  }
  return { selfTest: argv.includes('--self-test'), all: argv.includes('--all'), baseRef, planner };
}

const PLANNERS: Record<PlannerName, PlanFn> = { live: livePlan, reference: compliantReferencePlan, broken: brokenSavedPlan };

async function main(argv: string[]): Promise<number> {
  const flags = parseFlags(argv);
  if (flags.selfTest) return runSelfTest();
  if (!flags.all) {
    let diff: string;
    try { diff = readDiff(flags.baseRef); } catch (err) {
      console.error(`✗ set-aside-horizon-parity: cannot diff against ${flags.baseRef} (fail closed):`, err instanceof Error ? err.message : err);
      return 1;
    }
    if (!diffTouchesSetAside(diff)) {
      console.log(`✓ set-aside-horizon-parity: no set-aside discovery diff against ${flags.baseRef}`);
      return 0;
    }
  }
  const failures = await evaluateSetAsideMatrix(PLANNERS[flags.planner]);
  if (flags.planner !== 'live') console.log(`(planner: ${flags.planner})`);
  if (failures.length) {
    console.error(`✗ set-aside-horizon-parity: ${failures.length} failure(s) across Open / Coming back / Coming soon:`);
    for (const f of failures) console.error(`  - [${f.horizon}] ${f.label}: ${f.reason}`);
    return 1;
  }
  console.log(`✓ set-aside-horizon-parity: all ${SET_ASIDE_MATRIX.length} matrix cases + ${NON_RESERVED_PHRASES.length} non-reserved phrases passed on PGlite`);
  return 0;
}

function isEntry(): boolean {
  const self = fileURLToPath(import.meta.url);
  if (!process.argv[1]) return false;
  try { return realpathSync(self) === realpathSync(process.argv[1]); } catch { return self === process.argv[1]; }
}
if (isEntry()) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
