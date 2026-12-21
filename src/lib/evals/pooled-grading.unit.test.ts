import { describe, it, expect } from 'vitest';
import { alreadySpent, answerVerdict, carryAttempts, cellsToGrade, headToHead, needsMerge, summarizeArms, weightedForArm, type CellResult } from './pooled-grading';

const ok = { ungrounded: [], invented: [], pool: null, covered: null };

describe('cellsToGrade', () => {
  const prompts = [{ id: 'A' }, { id: 'B', grader: 'rubric' }, { id: 'C' }];
  it('grades only answered cells and lists answered rubric cells as unscored', () => {
    const answered = (id: string, r: string) => (id === 'A' && r !== '3') || (id === 'B' && r === '1');
    const { grade, unscored } = cellsToGrade(prompts, ['1', '2', '3'], answered);
    expect(grade.map(([p, r]) => `${p.id} r${r}`)).toEqual(['A r1', 'A r2']);
    expect(unscored).toEqual(['B r1']);
  });
  it('lists nothing when nothing ran', () => {
    expect(cellsToGrade(prompts, ['1'], () => false)).toEqual({ grade: [], unscored: [] });
  });
});

describe('needsMerge', () => {
  it('needs two arms with facts', () => {
    expect(needsMerge({ a: 3 })).toBe(false);
    expect(needsMerge({ a: 3, b: 0 })).toBe(false);
    expect(needsMerge({ a: 3, b: 1 })).toBe(true);
  });
});

describe('answerVerdict', () => {
  it('unknown is ungraded, never pass or fail', () => {
    expect(answerVerdict({ failed: 'timeout' })).toBe('ungraded');
    expect(answerVerdict({ judge_error: 'x', ungrounded: [] })).toBe('ungraded');
    expect(answerVerdict({ ungrounded: [] })).toBe('ungraded'); // invented check missing
  });
  it('fails on ungrounded figures or invented entities, not on claimed_unsupported alone', () => {
    expect(answerVerdict({ ungrounded: ['$5M'], invented: [] })).toBe('fail');
    expect(answerVerdict({ ungrounded: [], invented: ['Fort X'] })).toBe('fail');
    expect(answerVerdict({ ungrounded: [], invented: [], claimed_unsupported: 4 })).toBe('pass');
  });
});

describe('summarizeArms', () => {
  const results: CellResult[] = [
    { prompt: 'A', run: '1', systems: { h: ok, f: ok } },
    { prompt: 'A', run: '2', systems: { h: ok } },
    { prompt: 'B', run: '1', systems: { h: ok } },
    { prompt: 'B', run: '2', systems: { h: { ...ok, invented: ['X'] } } },
    { prompt: 'C', run: '1', systems: { h: ok } },
    { prompt: 'C', run: '2', systems: { h: { failed: 'err' } } },
  ];
  const jobOf = { A: 'j1', B: 'j1', C: 'j2' };
  it('counts pass^k only over cases with every run graded', () => {
    const s = summarizeArms(results, jobOf, ['1', '2']);
    expect(s.h).toMatchObject({ pass: 4, fail: 1, ungraded: 1 });
    expect(s.h.jobs.j1).toEqual({ cases: 2, passAll: 1, answers: 4, passes: 3, ungraded: 0 });
    expect(s.h.jobs.j2).toEqual({ cases: 0, passAll: 0, answers: 1, passes: 1, ungraded: 1 });
    expect(s.f.jobs.j1).toMatchObject({ cases: 0, answers: 1, passes: 1 }); // one run only: no pass^2 claim
  });
  it('weights per-answer rates by demand and lists unmeasured jobs', () => {
    const s = summarizeArms(results, jobOf, ['1', '2']);
    const w = weightedForArm(s.h, { j1: 0.5, j2: 0.25, j3: 0.25 });
    expect(w.rate).toBeCloseTo((0.5 * 0.75 + 0.25 * 1) / 0.75);
    expect(w.unmeasured).toEqual(['j3']);
  });
});

describe('headToHead', () => {
  it('compares only cells where every arm answered and the pool was built', () => {
    const results: CellResult[] = [
      { prompt: 'A', run: '1', systems: { h: { ungrounded: [], invented: [], pool: 4, covered: 2, pool_critical: 2, covered_critical: 1 }, f: { ungrounded: [], invented: ['Y'], pool: 4, covered: 3, pool_critical: 2, covered_critical: 2 } } },
      { prompt: 'A', run: '2', systems: { h: ok } },
      { prompt: 'B', run: '1', systems: { h: { ungrounded: [], invented: [], pool: 2, covered: 2, pool_critical: 0, covered_critical: 0 } } },
    ];
    const h = headToHead(results, ['h', 'f']);
    expect(h.cells).toBe(1);
    expect(h.byArm.h).toMatchObject({ pass: 1, covered: 2, pool: 4, covered_critical: 1, pool_critical: 2 });
    expect(h.byArm.f).toMatchObject({ fail: 1, covered: 3 });
  });
  it('leaves out a cell where one arm is ungraded instead of reading its coverage as 0%', () => {
    const graded = { ungrounded: [], invented: [], pool: 3, covered: 3, pool_critical: 1, covered_critical: 1 };
    const h = headToHead([{ prompt: 'A', run: '1', systems: { h: graded, f: { judge_error: 'timeout', pool: 3, covered: 0 } } }], ['h', 'f']);
    expect(h).toMatchObject({ cells: 0, skipped_ungraded: 1 });
    expect(h.byArm.h.pool).toBe(0);
  });
});

describe('alreadySpent', () => {
  it('sums priced transcripts and counts unpriced ones apart', () => {
    expect(alreadySpent([{ cost_usd: 1.5 }, { cost_usd: null }, {}, { cost_usd: 0.25 }, { cost_usd: Number.NaN }])).toEqual({ usd: 1.75, unpriced: 3 });
  });
  it('keeps what earlier attempts cost when an error is asked again', () => {
    const first = { cost_usd: 8, error: 'stopped' };
    const second = { cost_usd: 3, ...carryAttempts(first) };
    expect(alreadySpent([second])).toEqual({ usd: 11, unpriced: 0 });
    const third = { cost_usd: 1, ...carryAttempts(second) };
    expect(alreadySpent([third])).toEqual({ usd: 12, unpriced: 0 });
    expect(alreadySpent([{ cost_usd: 2, ...carryAttempts(null) }])).toEqual({ usd: 2, unpriced: 1 });
  });
});
