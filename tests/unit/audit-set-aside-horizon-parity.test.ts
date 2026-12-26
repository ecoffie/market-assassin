import { describe, it, expect } from 'vitest';
import {
  brokenSavedPlan,
  compliantReferencePlan,
  diffTouchesSetAside,
  evaluateSetAsideMatrix,
  opToSql,
  parseFlags,
  runSelfTest,
} from '../../scripts/audit-set-aside-horizon-parity';

describe('audit-set-aside-horizon-parity', () => {
  it('passes on a compliant three-horizon planner with zero false positives', async () => {
    expect(await evaluateSetAsideMatrix(compliantReferencePlan)).toEqual([]);
  });

  it('catches the d898364 failure classes on Postgres (PGlite), from the SAVED broken planner', async () => {
    const failures = await evaluateSetAsideMatrix(brokenSavedPlan);
    expect(failures.some((f) => f.label === 'setAside=Small Business' && f.horizon === 'forecasts')).toBe(true);
    expect(failures.some((f) => f.label === 'setAside=SDVOSB' && f.horizon === 'recompetes')).toBe(true);
    expect(failures.some((f) => f.label === 'setAside=8(A)' && f.horizon === 'recompetes')).toBe(true);
    expect(failures.some((f) => f.label === 'query="8a IT" + setAside=SB' && f.horizon === 'recompetes')).toBe(true);
    expect(failures.some((f) => f.label === 'query="8a IT" + setAside=SB' && f.horizon === 'forecasts')).toBe(true);
  });

  it('self-test exits 0', async () => {
    expect(await runSelfTest()).toBe(0);
  });

  it('triggers only when a diff touches set-aside logic in discovery/search/opportunities/recompete', () => {
    expect(diffTouchesSetAside('+++ b/src/lib/discovery/plan.ts\n+const mapKeys = input.setAside ? [] : [];')).toBe(true);
    expect(diffTouchesSetAside('+++ b/src/lib/search/query-intent.ts\n-export const SET_ASIDE_CODES = {};')).toBe(true);
    expect(diffTouchesSetAside('+++ b/src/lib/discovery/buyer.ts\n+const buyers = [];')).toBe(false);
    expect(diffTouchesSetAside('+++ b/src/lib/discovery/explicit-set-aside.pglite.unit.test.ts\n+const setAside = "SB";')).toBe(false);
    expect(diffTouchesSetAside('+++ b/scripts/audit-set-aside-horizon-parity.ts\n+const setAside = "SB";')).toBe(false);
  });

  it('parses CLI flags and translates not.or / not.and / in.(...) predicates to parameterized SQL', () => {
    expect(parseFlags(['--self-test'])).toEqual({ selfTest: true, all: false, baseRef: 'origin/main', planner: 'live' });
    expect(parseFlags(['--base', 'HEAD^1', '--all'])).toEqual({ selfTest: false, all: true, baseRef: 'HEAD^1', planner: 'live' });
    expect(parseFlags(['--base=origin/main'])).toEqual({ selfTest: false, all: false, baseRef: 'origin/main', planner: 'live' });
    expect(parseFlags(['--all', '--planner=broken']).planner).toBe('broken');
    expect(() => parseFlags(['--planner=other'])).toThrow(/unknown --planner/);

    const params: string[] = [];
    const sql = opToSql(
      { op: 'or', expr: 'and(set_aside_type.in.("SB-Total","SB-Partial"),not.or(set_aside_type.ilike.%sdvosb%,set_aside_type.is.null))' },
      params,
    );
    expect(sql).toBe('(("set_aside_type" IN ($1::text, $2::text) AND NOT ("set_aside_type" ILIKE $3::text OR "set_aside_type" IS NULL)))');
    expect(params).toEqual(['SB-Total', 'SB-Partial', '%sdvosb%']);

    const eqParams: string[] = [];
    expect(opToSql({ op: 'eq', col: 'set_aside_type', val: 'SB' }, eqParams)).toBe('"set_aside_type" = $1::text');
    expect(opToSql({ op: 'is', col: 'set_aside_enriched', val: null }, eqParams)).toBe('"set_aside_enriched" IS NULL');
    expect(opToSql({ op: 'ilike', col: 'set_aside_type', val: '*SB*' }, eqParams)).toBe('"set_aside_type" ILIKE $2::text');
    expect(eqParams).toEqual(['SB', '%SB%']);
    expect(() => opToSql({ op: 'eq', col: 'evil_col', val: 'x' }, [])).toThrow(/disallowed column/);
  });
});
