import { describe, it, expect } from 'vitest';
import { gradeSearchPlan, searchPlanSuite, type SearchPlanCase } from './search-plan';

const mk = (input: SearchPlanCase['input'], e: SearchPlanCase['expect']): SearchPlanCase => ({ id: 't', input, expect: e });
const failedAxes = (o: ReturnType<typeof gradeSearchPlan>) => Object.entries(o.axes ?? {}).filter(([, ok]) => !ok).map(([a]) => a);

describe('gradeSearchPlan', () => {
  it('passes when buyer, region and the capability concept are understood', () => {
    const o = gradeSearchPlan(mk({ query: 'janitorial services', agency: 'VA' }, { status: 'ok', buyers: ['va'], required: ['janitorial'], not_required: ['services'] }));
    expect(o.failures).toEqual([]);
    expect(o.axes).toEqual({ status: true, buyers: true, required: true, filler: true });
  });
  it('fails each axis independently with a reason', () => {
    const o = gradeSearchPlan(mk({ query: 'snow removal in Alaska' }, { status: 'needs_refinement', states: ['TX'], buyers: ['NAVY'], required: ['plowing'], not_required: ['snow'], alternatives: 2 }));
    expect(failedAxes(o)).toEqual(['status', 'buyers', 'states', 'required', 'filler', 'alternatives']);
    expect(o.failures).toContain('states: expected [TX], got [AK]');
  });
  it('a filler word that the planner makes REQUIRED is a failure (it would drop every record without that word)', () => {
    const o = gradeSearchPlan(mk({ query: 'Where is the money for HVAC' }, { not_required: ['money'] }));
    if (o.pass === false) expect(o.failures[0]).toMatch(/^filler: filler is a required concept: \[money\]/);
    else expect(o.axes?.filler).toBe(true); // once the planner strips it, the same case passes
  });
  it('rank-only words are not required concepts', () => {
    // "who buys … federal government": the generic words rank but do not admit a record.
    const o = gradeSearchPlan(mk({ query: 'Who buys commercial roofing in the federal government?' }, { required: ['roofing'], not_required: ['federal', 'government'] }));
    expect(o.pass).toBe(true);
  });
  it('exclusions and set-asides compare as exact sets', () => {
    expect(gradeSearchPlan(mk({ query: 'grounds maintenance -mowing' }, { exclusions: ['mowing'] })).pass).toBe(true);
    expect(gradeSearchPlan(mk({ query: 'grounds maintenance -mowing' }, { exclusions: [] })).failures).toEqual(['exclusions: expected [], got [mowing]']);
  });
});

describe('search-plan gold cases', () => {
  const suite = searchPlanSuite();
  const cases = suite.cases();
  const KEYS = new Set(['status', 'buyers', 'states', 'set_asides', 'horizon_hint', 'exclusions', 'required', 'not_required', 'alternatives']);
  it('ids are unique, every case asserts something and only known keys', () => {
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    for (const c of cases) {
      expect(Object.keys(c.expect).length, c.id).toBeGreaterThan(0);
      expect(Object.keys(c.expect).filter((k) => !KEYS.has(k)), c.id).toEqual([]);
      expect(typeof c.input.query, c.id).toBe('string');
    }
  });
  it('a known-gap case is the only kind allowed to fail today (anything else failing is a regression in the planner)', async () => {
    for (const c of cases) {
      const o = await suite.runCase(c, {} as never);
      if (!o.pass) expect(c.tags ?? [], `${c.id}: ${o.failures.join('; ')}`).toContain('known-gap');
    }
  });
  it('is deterministic and free', async () => {
    const c = cases[0];
    const a = await suite.runCase(c, {} as never), b = await suite.runCase(c, {} as never);
    expect(a).toEqual(b);
    expect(a.cost_usd).toBe(0);
  });
});
