import { describe, it, expect } from 'vitest';
import { aggregate, runSuite, summarize, toBaseline, compareToBaseline, compareExitCode } from './harness';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from './types';

const ctx = (over: Partial<SuiteContext> = {}): SuiteContext => {
  let spent = 0;
  return { config: null, outDir: '/tmp', args: {}, spentUsd: () => spent, addSpend: (u) => { spent += u; }, overBudget: () => false, ...over };
};

const suiteOf = (cases: EvalCase[], run: (c: EvalCase, i: number) => CaseOutcome | Promise<CaseOutcome>, kind: Suite['kind'] = 'deterministic'): Suite => {
  const n = new Map<string, number>();
  return { name: 't', kind, description: 't', cases: () => cases, runCase: async (c) => { const i = n.get(c.id) ?? 0; n.set(c.id, i + 1); return run(c, i); } };
};

describe('k-of-n aggregation (k = n)', () => {
  it('passes only when every run passes', () => {
    expect(aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [] }, { id: 'a', pass: true, failures: [] }, { id: 'a', pass: true, failures: [] }], 3).pass).toBe(true);
    expect(aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [] }, { id: 'a', pass: false, failures: ['x'] }, { id: 'a', pass: true, failures: [] }], 3)).toMatchObject({ pass: false, passes: 2, failures: ['x'] });
  });
  it('an ungraded or missing run is never a pass (unknown is not a pass)', () => {
    expect(aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [] }, { id: 'a', pass: null, failures: [], error: 'HTTP 500' }], 2)).toMatchObject({ pass: null, error: 'HTTP 500' });
    expect(aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [] }], 3).pass).toBeNull();
  });
  it('keeps the worst score and averages measured cost; unmeasured cost stays null', () => {
    const r = aggregate({ id: 'a' }, [{ id: 'a', pass: true, score: 2, max: 2, failures: [], cost_usd: 0.01 }, { id: 'a', pass: false, score: 1, max: 2, failures: [], cost_usd: 0.03 }], 2);
    expect(r).toMatchObject({ score: 1, max: 2, cost_usd: 0.02 });
    expect(aggregate({ id: 'b' }, [{ id: 'b', pass: true, failures: [] }], 1).cost_usd).toBeNull();
  });
});

describe('runSuite', () => {
  it('model suites default to 3 runs per case; retired cases are kept but not run', async () => {
    const run = await runSuite(suiteOf([{ id: 'a' }, { id: 'b', retired: 'superseded by c' }], (c) => ({ id: c.id, pass: true, failures: [] }), 'model'), ctx());
    expect(run.runs_per_case).toBe(3);
    expect(run.results.map((r) => [r.id, r.runs])).toEqual([['a', 3]]);
  });
  it('a thrown case is recorded as ungraded with its error, not as a crash', async () => {
    const run = await runSuite(suiteOf([{ id: 'a' }], () => { throw new Error('boom'); }), ctx());
    expect(run.results[0]).toMatchObject({ pass: null, error: 'boom' });
  });
  it('stops before the next run once the budget is reached', async () => {
    let spent = 0;
    const c = ctx({ spentUsd: () => spent, addSpend: (u) => { spent += u; }, overBudget: () => spent >= 0.05 });
    const run = await runSuite(suiteOf([{ id: 'a' }, { id: 'b' }], (x) => { c.addSpend(0.03); return { id: x.id, pass: true, failures: [] }; }, 'model'), c, { runs: 3 });
    expect(run.stopped).toMatch(/budget reached .* before a run 3/);
    expect(run.results).toHaveLength(1);
    expect(run.results[0].pass).toBeNull(); // 2 of 3 planned runs: not a pass
  });
  it('--only limits the cases run', async () => {
    const run = await runSuite(suiteOf([{ id: 'a' }, { id: 'b' }], (x) => ({ id: x.id, pass: true, failures: [] })), ctx(), { only: new Set(['b']) });
    expect(run.results.map((r) => r.id)).toEqual(['b']);
  });
});

describe('baseline compare', () => {
  const mk = async (outs: Record<string, Partial<CaseOutcome>>, cases: EvalCase[]) =>
    runSuite(suiteOf(cases, (c) => ({ id: c.id, pass: true, failures: [], ...outs[c.id] })), ctx(), { sha: 'abc' });
  const cases: EvalCase[] = [{ id: 'blk', blocker: true }, { id: 'soft' }, { id: 'was-failing' }, { id: 'graded' }];

  it('a blocker pass → fail exits 1; a non-blocker regression exits 0 unless strict', async () => {
    const base = toBaseline(await mk({ 'was-failing': { pass: false } }, cases));
    const blockerBroke = compareToBaseline(base, await mk({ blk: { pass: false }, 'was-failing': { pass: false } }, cases));
    expect(blockerBroke.blockerRegressions).toBe(1);
    expect(compareExitCode(blockerBroke, false)).toBe(1);
    const softBroke = compareToBaseline(base, await mk({ soft: { pass: null, error: 'timeout' }, 'was-failing': { pass: false } }, cases));
    expect(softBroke.regressions).toEqual([{ id: 'soft', blocker: false, before: 'pass', after: 'ungraded' }]);
    expect(compareExitCode(softBroke, false)).toBe(0);
    expect(compareExitCode(softBroke, true)).toBe(1);
  });
  it('a missing case is a regression; a new case is reported as added; fail → pass is an improvement', async () => {
    const base = toBaseline(await mk({ 'was-failing': { pass: false } }, cases));
    const c = compareToBaseline(base, await mk({}, [...cases.filter((x) => x.id !== 'soft'), { id: 'new-case' }]));
    expect(c.regressions.map((r) => [r.id, r.after])).toEqual([['soft', 'missing']]);
    expect(c.added).toEqual(['new-case']);
    expect(c.improvements).toEqual(['was-failing']);
  });
  it('a lower graded score is a regression even when both runs fail', async () => {
    const base = toBaseline(await mk({ graded: { pass: false, score: 1, max: 2 } }, cases));
    const c = compareToBaseline(base, await mk({ graded: { pass: false, score: 0, max: 2 } }, cases));
    expect(c.regressions.map((r) => r.id)).toEqual(['graded']);
  });
  it('a partial run compares only the cases it ran', async () => {
    const base = toBaseline(await mk({}, cases));
    const c = compareToBaseline(base, await runSuite(suiteOf(cases, (x) => ({ id: x.id, pass: true, failures: [] })), ctx(), { only: new Set(['blk']) }), { only: new Set(['blk']) });
    expect(c.regressions).toEqual([]);
  });
});

describe('summary', () => {
  it('reports pass rate, blockers, held-out, axes and per-case cost', async () => {
    const run = await runSuite(suiteOf([{ id: 'a', blocker: true }, { id: 'b', held_out: true }], (c) => ({ id: c.id, pass: c.id === 'a', failures: [], axes: { intent: c.id === 'a' }, cost_usd: 0.01 })), ctx());
    const s = summarize(run);
    expect(s).toMatchObject({ cases: 2, passed: 1, pass_rate: 50, blockers: { cases: 1, passed: 1 }, held_out: { cases: 1, passed: 0 }, axes: { intent: { passed: 1, total: 2 } } });
    expect(s.cost.per_case_usd).toBe(0.01);
  });
});
