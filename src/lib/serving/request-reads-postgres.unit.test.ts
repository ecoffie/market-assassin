/**
 * A request reads Postgres only. SAM.gov and USAspending are called by scheduled loaders, which fill tables; they are not
 * called while someone waits. One account could otherwise spend the shared SAM quota, and every award open would depend
 * on USAspending being up.
 *
 * This walks the value imports from every request entry point (pages, layouts, API routes, the MCP server) and fails if
 * any module it reaches imports the live SAM entity client or the checked USAspending single-award fetch. Cron and admin
 * routes are the loaders and operator tools, so they are not request code. A type-only import is erased and is allowed.
 *
 * Fix a failure by reading the row: src/lib/sam/entity-local-fallback.ts (a company) or src/lib/awards/award-row.ts (an
 * award). Do not add a flag that turns the live call back on, and do not add to STILL_LIVE.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

/** Live modules → the exports that make no network call. Anything else imported from them is a live call. */
const PURE_EXPORTS: Record<string, Set<string>> = {
  'src/lib/sam/entity-api.ts': new Set(['transformEntity', 'isTransientSamError', 'SAM_TRANSIENT_RETRY_DELAY_MS']),
  'src/lib/usaspending/award-detail.ts': new Set([
    'resolveAwardCeiling', 'reportedAmount', 'parentPiidFromGeneratedId', 'agencyInitials', 'agencyAcronyms',
    'agencyMatches', 'usableNarrowing', 'matchesNarrowing', 'PIID_SEARCH_PAGE_SIZE', 'PIID_SEARCH_MAX_PAGES',
    'USASPENDING_CALL_TIMEOUT_MS', 'PIID_SEARCH_BUDGET_MS', 'AWARD_DETAIL_TIMEOUT_MS',
  ]),
};

/**
 * Request code still on the live single-award fetch through its unchecked wrapper. NOT approved exceptions: each must
 * move to the stored row. This list only shrinks; an entry that no longer applies fails the test below.
 */
const STILL_LIVE: Record<string, string[]> = {
  'src/lib/recompete/vehicle-rollup.ts': ['fetchAwardDetail'],
  'src/lib/usaspending/solicitation-incumbent.ts': ['fetchAwardDetail'],
};

type Edge = { to: string; names: string[] };
/** Value imports of one file as [specifier, imported names]; `*` = the whole module (namespace, dynamic, side effect). */
export function valueImports(file: string, source: string): Array<[string, string[]]> {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Array<[string, string[]]> = [];
  const named = (els: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) =>
    els.filter((e) => !e.isTypeOnly).map((e) => (e.propertyName ?? e.name).text);
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && !n.importClause?.isTypeOnly) {
      const spec = (n.moduleSpecifier as ts.StringLiteral).text;
      const b = n.importClause?.namedBindings;
      const names = !n.importClause || (b && ts.isNamespaceImport(b)) ? ['*'] : b && ts.isNamedImports(b) ? named(b.elements) : [];
      if (n.importClause?.name) names.push('default');
      if (names.length) out.push([spec, names]);
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && !n.isTypeOnly) {
      const names = n.exportClause && ts.isNamedExports(n.exportClause) ? named(n.exportClause.elements) : ['*'];
      if (names.length) out.push([(n.moduleSpecifier as ts.StringLiteral).text, names]);
    } else if (ts.isCallExpression(n) && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])
      && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      out.push([(n.arguments[0] as ts.StringLiteralLike).text, ['*']]);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const isRequestEntry = (f: string) =>
  f === 'src/mcp/server.ts' || f === 'src/middleware.ts'
  || (/^src\/app\/(.*\/)?(route|page|layout)\.tsx?$/.test(f) && !/^src\/app\/api\/(cron|admin)\//.test(f));

const graph = new Map<string, Edge[]>();
/** importing file → { live names, a request entry that reaches it }. */
const found = new Map<string, { names: string[]; entry: string }>();

beforeAll(() => {
  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'src'], { encoding: 'utf8', maxBuffer: 1e8 })
    .trim().split('\n').filter((f) => /\.tsx?$/.test(f) && !/\.test\.|__fixtures__|\.d\.ts$/.test(f));
  const known = new Set(files);
  const resolve = (from: string, spec: string): string | null => {
    const base = spec.startsWith('@/') ? `src/${spec.slice(2)}` : spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec) : null;
    if (!base) return null;
    const stem = base.replace(/\.js$/, '');
    return [base, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}/index.tsx`].find((c) => known.has(c)) ?? null;
  };
  for (const f of files) {
    let src: string;
    try { src = readFileSync(f, 'utf8'); } catch { continue; } // deleted in the working tree
    graph.set(f, valueImports(f, src).flatMap(([s, names]) => { const to = resolve(f, s); return to ? [{ to, names }] : []; }));
  }
  const entryOf = new Map<string, string>();
  const queue = files.filter(isRequestEntry);
  queue.forEach((f) => entryOf.set(f, f));
  for (let i = 0; i < queue.length; i++) {
    for (const { to } of graph.get(queue[i]) ?? []) {
      if (!entryOf.has(to)) { entryOf.set(to, entryOf.get(queue[i])!); queue.push(to); }
    }
  }
  for (const [f, entry] of entryOf) {
    const names = (graph.get(f) ?? []).flatMap(({ to, names: n }) => (PURE_EXPORTS[to] ? n.filter((x) => !PURE_EXPORTS[to].has(x)) : []));
    if (names.length) found.set(f, { names: [...new Set(names)].sort(), entry });
  }
}, 120_000);

describe('a request reads Postgres only', () => {
  it('the walk is real: it covers the app and both live modules exist', () => {
    expect([...graph.keys()].filter(isRequestEntry).length).toBeGreaterThan(300);
    for (const m of Object.keys(PURE_EXPORTS)) expect(graph.has(m), m).toBe(true);
    // The loaders still call live SAM, so an empty result below is not a broken resolver.
    expect([...graph.values()].flat().some((e) => e.to === 'src/lib/sam/entity-api.ts' && e.names.includes('getEntityByUEI'))).toBe(true);
  });

  it('no request code imports the live SAM client or fetchAwardDetailChecked', () => {
    const bad = [...found].filter(([f, v]) => v.names.some((n) => !(STILL_LIVE[f] ?? []).includes(n)))
      .map(([f, v]) => `${f} imports ${v.names.join(', ')} (reached from ${v.entry})`).sort();
    expect(bad).toEqual([]);
  });

  it('STILL_LIVE only shrinks: every entry still applies', () => {
    for (const [f, names] of Object.entries(STILL_LIVE)) expect(found.get(f)?.names, f).toEqual([...names].sort());
  });

  it('sees every way to reach a live function, and ignores types', () => {
    const at = (s: string) => valueImports('a.ts', s);
    expect(at(`import { getEntityByUEI as g } from 'x'`)).toEqual([['x', ['getEntityByUEI']]]);
    expect(at(`import * as api from 'x'`)).toEqual([['x', ['*']]]);
    expect(at(`export { searchEntities } from 'x'`)).toEqual([['x', ['searchEntities']]]);
    expect(at(`export * from 'x'`)).toEqual([['x', ['*']]]);
    expect(at(`const m = await import('x')`)).toEqual([['x', ['*']]]);
    expect(at(`import type { SAMEntity } from 'x'; import { type B } from 'x'; export type { C } from 'x'`)).toEqual([]);
  });
});
