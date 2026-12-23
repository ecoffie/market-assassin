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
 * fails closed. `--self-test` verifies the evaluator passes a compliant plan and fails on main's
 * unfixed plan plus the d898364 failure shapes.
 *
 * Run:  npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --self-test
 *       npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --base HEAD^1
 *       npx tsx --tsconfig tsconfig.json scripts/audit-set-aside-horizon-parity.ts --all
 */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { buildDiscoveryPlan, contextFor, type DiscoveryInput, type DiscoveryPlan, type Op } from '@/lib/discovery/plan';
import { MCP_POLICY } from '@/lib/discovery/policy';
import { setAsideFilterCodes } from '@/lib/opportunities/map-data';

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
  // VOSB (never admits SDVOSB)
  ...(['Veteran Owned', 'VOSB', 'VSA'] as const).map((setAside) => ({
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
  // Women Owned (plain English excludes EDWOSB on Open & Coming back; Forecast WOSB group covers WOSB)
  {
    label: 'setAside=Women Owned',
    input: { query: 'IT services', setAside: 'Women Owned' },
    open: { mustAdmit: ['wosb'], mustReject: except(ALL_NOTICE_IDS, ['wosb']) },
    recompete: { mustAdmit: ['wosb', 'raw-wosb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['wosb', 'raw-wosb-only']) },
    forecast: { mustAdmit: ['fc-wosb', 'fc-wosb-long'], mustReject: except(ALL_FORECAST_IDS, ['fc-wosb', 'fc-wosb-long', 'fc-edwosb']) },
  },
  // Map group WOSB (WOSB / EDWOSB)
  {
    label: 'setAside=WOSB',
    input: { query: 'IT services', setAside: 'WOSB' },
    open: { mustAdmit: ['wosb', 'edwosb'], mustReject: except(ALL_NOTICE_IDS, ['wosb', 'edwosb']) },
    recompete: { mustAdmit: ['wosb', 'raw-wosb-only', 'edwosb', 'raw-edwosb-only'], mustReject: except(ALL_RECOMPETE_IDS, ['wosb', 'raw-wosb-only', 'edwosb', 'raw-edwosb-only']) },
    forecast: { mustAdmit: ['fc-wosb', 'fc-wosb-long', 'fc-edwosb'], mustReject: except(ALL_FORECAST_IDS, ['fc-wosb', 'fc-wosb-long', 'fc-edwosb']) },
  },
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

export type PlanFn = (input: DiscoveryInput) => DiscoveryPlan;

export async function evaluateSetAsideMatrix(
  planFn: PlanFn = (input) => buildDiscoveryPlan(input, MCP_POLICY, FIXED_CTX),
): Promise<MatrixFailure[]> {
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

/** Minimal compliant reference planner used only by `--self-test` to prove zero false positives. */
export function compliantReferencePlan(input: DiscoveryInput): DiscoveryPlan {
  const base = buildDiscoveryPlan({ query: input.query }, MCP_POLICY, FIXED_CTX);
  const raw = String(input.setAside || '').trim();
  const oOps: Op[] = [];
  const rOps: Op[] = [];
  const fOps: Op[] = [];
  const openByCat: Record<string, string> = {
    sb: 'set_aside_code.in.("SBA","SBP")',
    sdvosb: 'set_aside_code.in.("SDVOSBC","SDVOSBS")',
    vosb: 'set_aside_code.in.("VSA","VSS")',
    '8a': 'set_aside_code.in.("8A","8AN")',
    hubzone: 'set_aside_code.in.("HZC","HZS")',
    wosb: 'set_aside_code.in.("WOSB","WOSBSS")',
    edwosb: 'set_aside_code.in.("EDWOSB","EDWOSBSS")',
    wosb_group: 'set_aside_code.in.("WOSB","WOSBSS","EDWOSB","EDWOSBSS")',
  };
  const recByCat: Record<string, string> = {
    sb: 'set_aside_enriched.in.("SB-Total","SB-Partial"),and(set_aside_enriched.is.null,set_aside_type.in.("SB-Total","SB-Partial"))',
    sdvosb: 'set_aside_enriched.in.("SDVOSB"),and(set_aside_enriched.is.null,set_aside_type.in.("SDVOSB"))',
    vosb: 'set_aside_enriched.in.("VOSB"),and(set_aside_enriched.is.null,set_aside_type.in.("VOSB"))',
    '8a': 'set_aside_enriched.in.("8(a)"),and(set_aside_enriched.is.null,set_aside_type.in.("8(a)"))',
    hubzone: 'set_aside_enriched.in.("HUBZone"),and(set_aside_enriched.is.null,set_aside_type.in.("HUBZone"))',
    wosb: 'set_aside_enriched.in.("WOSB"),and(set_aside_enriched.is.null,set_aside_type.in.("WOSB"))',
    edwosb: 'set_aside_enriched.in.("EDWOSB"),and(set_aside_enriched.is.null,set_aside_type.in.("EDWOSB"))',
    wosb_group: 'set_aside_enriched.in.("WOSB","EDWOSB"),and(set_aside_enriched.is.null,set_aside_type.in.("WOSB","EDWOSB"))',
  };
  const fcByCat: Record<string, string> = {
    sb: 'and(or(set_aside_type.ilike.sb,set_aside_type.ilike.%small business%),not.or(set_aside_type.ilike.%other than small%,set_aside_type.ilike.%veteran%,set_aside_type.ilike.%women%,set_aside_type.ilike.%sdvosb%,set_aside_type.ilike.%wosb%))',
    sdvosb: 'set_aside_type.ilike.%sdvosb%,set_aside_type.ilike.%service disabled%',
    vosb: 'and(set_aside_type.ilike.%veteran%,not.or(set_aside_type.ilike.%service disabled%,set_aside_type.ilike.%sdvosb%))',
    '8a': 'set_aside_type.ilike.%8_a_%',
    hubzone: 'set_aside_type.ilike.%hubzone%',
    wosb: 'and(or(set_aside_type.ilike.%wosb%,set_aside_type.ilike.%women%owned%),not.or(set_aside_type.ilike.%economically disadvantaged%,set_aside_type.ilike.%edwosb%))',
    edwosb: 'set_aside_type.ilike.%edwosb%,set_aside_type.ilike.%economically disadvantaged%',
    wosb_group: 'set_aside_type.ilike.%wosb%,set_aside_type.ilike.%women%owned%',
  };
  const cats: string[] = [...base.setAsides];
  const mapTokenToCat: Record<string, string> = {
    'Small Business': 'sb', SB: 'sb', SBA: 'sb',
    'Service-Disabled Veteran-Owned': 'sdvosb', SDVOSB_ONLY: 'sdvosb', SDVOSBC: 'sdvosb', SDVOSB: 'sdvosb',
    'Veteran Owned': 'vosb', VOSB: 'vosb', VSA: 'vosb',
    '8(a)': '8a', '8A': '8a', '8(A)': '8a',
    HUBZone: 'hubzone', HZ: 'hubzone', HZC: 'hubzone',
    'Women Owned': 'wosb', WOSB: 'wosb_group', EDWOSB: 'edwosb',
  };
  if (raw && mapTokenToCat[raw]) cats.push(mapTokenToCat[raw]);
  for (const cat of cats) {
    oOps.push({ op: 'or', expr: openByCat[cat] });
    rOps.push({ op: 'or', expr: recByCat[cat] });
    fOps.push({ op: 'or', expr: fcByCat[cat] });
  }
  return {
    ...base,
    setAsides: [],
    horizons: {
      open: { ...base.horizons.open, mapFilters: { status: 'active' }, ops: oOps },
      recompete: { ...base.horizons.recompete, ops: rOps },
      forecast: { ...base.horizons.forecast, ops: fOps },
    },
  };
}

export async function runSelfTest(): Promise<number> {
  const clean = await evaluateSetAsideMatrix(compliantReferencePlan);
  if (clean.length) {
    console.error('✗ set-aside-horizon-parity self-test: compliant planner failed:', clean);
    return 1;
  }
  const broken = await evaluateSetAsideMatrix();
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
  console.log(`✓ set-aside-horizon-parity self-test (compliant=0 failures, unfixed=${broken.length} failures caught)`);
  return 0;
}

export function parseFlags(argv: string[]): { selfTest: boolean; all: boolean; baseRef: string } {
  let baseRef = 'origin/main';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base' && argv[i + 1]) { baseRef = argv[i + 1]; i++; }
    else if (argv[i].startsWith('--base=')) baseRef = argv[i].slice('--base='.length);
  }
  return { selfTest: argv.includes('--self-test'), all: argv.includes('--all'), baseRef };
}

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
  const failures = await evaluateSetAsideMatrix();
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
