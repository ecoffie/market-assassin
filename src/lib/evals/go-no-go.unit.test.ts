import { describe, expect, it } from 'vitest';
import { gateVerdict, goNoGo, unequalAnswers, type MarksVerdict } from './go-no-go';
import type { CaseResult, SuiteRun } from './types';

const res = (id: string, pass: boolean | null, blocker = true): CaseResult =>
  ({ id, pass, blocker, held_out: false, runs: 3, passes: pass ? 3 : 0, failures: pass === false ? ['x'] : [] }) as CaseResult;
const run = (config: string, results: CaseResult[], stopped?: string): SuiteRun =>
  ({ suite: 'ask-mindy', config, runs_per_case: 3, results, ...(stopped ? { stopped } : {}) }) as unknown as SuiteRun;
const marks = (pass: boolean, errored = false): MarksVerdict => ({
  all_pass: pass && !errored,
  marks: { 'cost <= 1/4 of baseline': { pass, detail: '$0.01 vs $0.46' } },
});

describe('gateVerdict', () => {
  it('is clean when the candidate passes every blocker the baseline passes', () => {
    const g = gateVerdict(run('opus', [res('r10:R1', true), res('fail:F1', false)]), run('harness', [res('r10:R1', true), res('fail:F1', true)]));
    expect(g.ok).toBe(true);
    expect(g.blockers).toEqual({ baseline: '1/2', candidate: '2/2' });
  });
  it('fails on a blocker regression and names the case', () => {
    const g = gateVerdict(run('opus', [res('r10:R1', true)]), run('harness', [res('r10:R1', false)]));
    expect(g.ok).toBe(false);
    expect(g.lines.join(' ')).toContain('r10:R1');
  });
  it('reports a non-blocker regression without failing', () => {
    const g = gateVerdict(run('opus', [res('r10:R1', true), res('bench:B1', true, false)]), run('harness', [res('r10:R1', true), res('bench:B1', false, false)]));
    expect(g.ok).toBe(true);
    expect(g.lines.join(' ')).toContain('non-blocker regressions');
  });
  it('treats an ungraded candidate blocker as not passed (unknown is never a pass)', () => {
    const g = gateVerdict(run('opus', [res('r10:R1', false)]), run('harness', [res('r10:R1', null)]));
    expect(g.ok).toBe(false);
  });
  it('fails a stopped run or a missing arm', () => {
    expect(gateVerdict(run('opus', [res('a', true)]), run('harness', [res('a', true)], 'budget reached')).ok).toBe(false);
    expect(gateVerdict(null, run('harness', [res('a', true)])).ok).toBe(false);
  });
});

describe('goNoGo', () => {
  const clean = gateVerdict(run('opus', [res('a', true)]), run('harness', [res('a', true)]));
  it('is GO only with a clean gate and all five marks passed', () => {
    expect(goNoGo(clean, marks(true)).go).toBe(true);
  });
  it('is NO-GO when marks are missing, failed or errored', () => {
    expect(goNoGo(clean, null).go).toBe(false);
    expect(goNoGo(clean, marks(false)).reasons[0]).toContain('cost');
    expect(goNoGo(clean, marks(true, true)).reasons[0]).toContain('errored');
  });
  it('is NO-GO on a dirty gate even when marks pass', () => {
    const dirty = gateVerdict(run('opus', [res('a', true)]), run('harness', [res('a', false)]));
    expect(goNoGo(dirty, marks(true)).go).toBe(false);
  });
  it('is NO-GO when the arms have different answer counts', () => {
    expect(goNoGo(clean, marks(true), unequalAnswers(15, 45)).go).toBe(false);
    expect(unequalAnswers(45, 45)).toEqual([]);
  });
});
