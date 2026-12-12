import { describe, it, expect } from 'vitest';
import { aggregate, runSuite, summarize, toBaseline, compareToBaseline, compareExitCode, compareConfigs, spendTracker } from './harness';
import type { CaseOutcome, EvalCase, Suite, SuiteContext } from './types';

const ctx = (over: Partial<SuiteContext> = {}): SuiteContext => {
  let spent = 0;
  return { config: null, outDir: '/tmp', args: {}, spentUsd: () => spent, addSpend: (u) => { spent += u ?? 0; }, overBudget: () => false, ...over };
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
    const c = ctx({ spentUsd: () => spent, addSpend: (u) => { spent += u ?? 0; }, overBudget: () => spent >= 0.05 });
    const run = await runSuite(suiteOf([{ id: 'a' }, { id: 'b' }], (x) => { c.addSpend(0.03); return { id: x.id, pass: true, failures: [] }; }, 'model'), c, { runs: 3 });
    expect(run.stopped).toMatch(/budget reached .* before a run 3/);
    expect(run.results).toHaveLength(1);
    expect(run.results[0].pass).toBeNull(); // 2 of 3 planned runs: not a pass
  });
  it('#3034 (1): a budget-stopped run gets a partial fingerprint (graded cases + runs), never the full run\'s id', async () => {
    const { buildRunFingerprint } = await import('./fingerprint');
    const fp = buildRunFingerprint({ git: { sha: 'abc', dirty: false }, suite: 't', config: null, staging: null, models: null, prompts: {}, tools: null, cases: ['a', 'b'] });
    const full = await runSuite(suiteOf([{ id: 'a' }, { id: 'b' }], (x) => ({ id: x.id, pass: true, failures: [] }), 'model'), ctx(), { runs: 3, fingerprint: fp });
    expect(full.fingerprint).toEqual(fp); // a complete run keeps the fingerprint it started with
    const stopAt = (limit: number) => {
      let spent = 0;
      const c = ctx({ spentUsd: () => spent, addSpend: (u) => { spent += u ?? 0; }, overBudget: () => spent >= limit });
      return runSuite(suiteOf([{ id: 'a' }, { id: 'b' }], (x) => { c.addSpend(0.03); return { id: x.id, pass: true, failures: [] }; }, 'model'), c, { runs: 3, fingerprint: fp });
    };
    const early = await stopAt(0.05); // a: 2 runs
    const later = await stopAt(0.11); // a: 3 runs, b: 1 run
    expect(early.fingerprint?.partial).toEqual({ graded: ['a:2'] });
    expect(later.fingerprint?.partial).toEqual({ graded: ['a:3', 'b:1'] });
    expect(new Set([fp.id, early.fingerprint?.id, later.fingerprint?.id]).size).toBe(3);
    // Same stop point, same inputs: same partial id (a stopped run is still reproducible).
    expect((await stopAt(0.05)).fingerprint?.id).toBe(early.fingerprint?.id);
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

describe('spendTracker', () => {
  it('stops a model suite at the budget, and at once when a call is unmeasured', () => {
    const t = spendTracker('model', 0.05);
    t.addSpend(0.03);
    expect([t.overBudget(), t.budgetStopReason?.()]).toEqual([false, null]);
    t.addSpend(0.03);
    expect(t.overBudget()).toBe(true);
    expect(t.budgetStopReason?.()).toBe('budget reached ($0.0600 of $0.05)');
    const u = spendTracker('model', 10);
    u.addSpend(null);
    expect(u.overBudget()).toBe(true);
    expect(u.budgetStopReason?.()).toBe('cost unmeasured on 1 call(s): budget cannot be enforced ($0.0000 measured)');
  });
  it('non-model suites never stop on spend', () => {
    const t = spendTracker('db', 0);
    t.addSpend(null);
    expect([t.overBudget(), t.budgetStopReason?.()]).toEqual([false, null]);
  });
});

describe('compareConfigs', () => {
  const runOf = async (config: string, outs: Record<string, Partial<CaseOutcome>>, stop = false) => {
    const c = ctx({ config, overBudget: () => stop });
    const run = await runSuite(suiteOf([{ id: 'a', blocker: true }, { id: 'b' }], (x) => ({ id: x.id, pass: true, failures: [], ttft_ms: 1000, ...outs[x.id] }), 'model'), c, { runs: 1 });
    return stop ? { ...run, stopped: 'budget reached' } : run;
  };
  it('all later configs pass → exit 0', async () => {
    const r = compareConfigs([await runOf('current', {}), await runOf('luna-low', { a: { ttft_ms: 2400 } })]);
    expect(r.exit).toBe(0);
    expect(r.verdicts[0]).toMatchObject({ config: 'luna-low', pass: true, ttftOver: false });
  });
  it('any regression, even a non-blocker → exit 1', async () => {
    const r = compareConfigs([await runOf('current', {}), await runOf('luna-low', { b: { pass: false, failures: ['x'] } })]);
    expect(r.exit).toBe(1);
    expect(r.verdicts[0]).toMatchObject({ pass: false, regressions: 1 });
  });
  it('median TTFT over budget or unknown → exit 1', async () => {
    const over = compareConfigs([await runOf('current', {}), await runOf('slow', { a: { ttft_ms: 3000 }, b: { ttft_ms: 3000 } })]);
    expect(over).toMatchObject({ exit: 1, verdicts: [{ ttftOver: true, regressions: 0 }] });
    const unknown = compareConfigs([await runOf('current', {}), await runOf('untimed', { a: { ttft_ms: null }, b: { ttft_ms: null } })]);
    expect(unknown).toMatchObject({ exit: 1, verdicts: [{ ttftOver: true }] });
  });
  it('a stopped candidate → exit 1; a single config → exit 0', async () => {
    expect(compareConfigs([await runOf('current', {}), await runOf('x', {}, true)]).exit).toBe(1);
    expect(compareConfigs([await runOf('current', {})])).toEqual({ verdicts: [], exit: 0 });
  });
});
