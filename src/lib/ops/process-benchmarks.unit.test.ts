import { describe, expect, it } from 'vitest';
import { fixForwards, isRevert, isStrictRevert, leadTime, quantile, weekly, windowStats, type FirstParentCommit } from './process-benchmarks';

const NOW = Date.parse('2026-11-29T12:00:00Z'); // a Sunday
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const merge = (n: number, h: number, title = `Feature ${n}`, branch = `feat/${n}`): FirstParentCommit => ({ sha: `s${n}`, date: ago(h), subject: `Merge pull request #${n} from ecoffie/${branch}`, body: `${title}\n` });

describe('reverts', () => {
  it('strict = subject starts Revert; broad adds revert branches and Revert PR titles', () => {
    const direct: FirstParentCommit = { sha: 'r', date: ago(1), subject: 'Revert "x"', body: '' };
    expect([isStrictRevert(direct), isRevert(direct)]).toEqual([true, true]);
    expect(isRevert(merge(1, 1, 'Revert "Feature"', 'revert-5-feat'))).toBe(true);
    expect(isRevert(merge(2, 1, 'Revert #9 (release train failure)', 'revert/pr-9-abc'))).toBe(true);
    expect(isStrictRevert(merge(2, 1, 'Revert #9', 'revert/pr-9-abc'))).toBe(false);
    expect(isRevert(merge(3, 1, 'Show reverted state', 'feat/reverted-ui'))).toBe(false);
  });
});

describe('squash merges', () => {
  it('a squash commit ending (#N) is a PR landing; a squash revert counts as a strict revert', () => {
    const sq = (subject: string, h: number): FirstParentCommit => ({ sha: subject, date: ago(h), subject, body: '' });
    const cs = [sq('fix(seo): give pages titles (#2601)', 2), sq('Revert "fix(seo): give pages titles (#2601)" (#2610)', 1), sq('local commit without a PR', 1)];
    expect(windowStats(cs, NOW, 7)).toMatchObject({ merged_prs: 2, reverts_strict: 1, reverts: 1 });
  });
});

describe('windowStats and weekly', () => {
  it('counts PR merges and reverts inside the window only', () => {
    const cs = [merge(1, 2), merge(2, 30), merge(3, 24 * 8), merge(4, 5, 'Revert "x"', 'revert-1-x')];
    expect(windowStats(cs, NOW, 7)).toMatchObject({ merged_prs: 3, reverts: 1, reverts_strict: 0, per_day: 0.4 });
    expect(windowStats([], NOW, 7).revert_rate).toBeNull();
  });
  it('groups by Monday-start UTC weeks, newest first', () => {
    const w = weekly([merge(1, 2), merge(2, 24 * 7)], NOW, 2);
    expect(w).toEqual([{ week_of: '2026-11-23', merged_prs: 1, reverts: 0 }, { week_of: '2026-11-16', merged_prs: 1, reverts: 0 }]);
  });
});

describe('fixForwards (heuristic)', () => {
  it('a fix that names a PR merged in the previous 7 days counts; older, unnamed, or non-fix titles do not', () => {
    const cs = [merge(100, 50), merge(101, 10, 'Fix map pins after #100'), merge(200, 24 * 10), merge(201, 5, 'Fix #200 edge case'), merge(300, 20), merge(301, 4, 'Add tooltip (#300)')];
    expect(fixForwards(cs, NOW, 7)).toEqual([{ fix_pr: 101, fixes_pr: 100, hours_after: 40 }]);
  });
});

describe('leadTime', () => {
  it('median and p90 of open→merged hours for PRs merged in the window', () => {
    const prs = [1, 2, 3, 4, 10].map((h, i) => ({ number: i, created_at: ago(h + 1), merged_at: ago(1) }));
    expect(leadTime(prs, NOW, 7)).toEqual({ n: 5, median_h: 3, p90_h: 10 });
    expect(quantile([], 0.5)).toBeNull();
  });
});
