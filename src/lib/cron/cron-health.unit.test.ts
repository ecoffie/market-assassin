import { describe, expect, it } from 'vitest';
import { evaluateCronHealth, expectedRuns, describeCronBreach, type CronRunRow, type ResumableRunRow } from './cron-health';

// Fixed historical window (no wall clock involved).
const from = new Date('2015-06-08T00:00:00Z');
const to = new Date('2015-06-09T00:00:00Z');
const run = (job: string, hhmm: string, status = 'success', http: number | null = 200): CronRunRow => ({
  job_name: job, started_at: `2015-06-08T${hhmm}:00Z`, finished_at: status === 'running' ? null : `2015-06-08T${hhmm}:30Z`, status, http_status: http,
});
const hours = (n: number, job: string, status = 'success', http: number | null = 200) =>
  Array.from({ length: n }, (_, i) => run(job, `${String(i).padStart(2, '0')}:05`, status, http));
const health = (cron_expr: string, runs: CronRunRow[], resumableRuns?: Record<string, ResumableRunRow[] | { error: string }>, job = 'j') =>
  evaluateCronHealth({ jobs: [{ job_name: job, cron_expr, enabled: true }], runs, from, to, resumableRuns })[0];

describe('expectedRuns', () => {
  it.each([
    ['0 * * * *', 24], ['*/15 * * * *', 96], ['0 */2 * * *', 12], ['30 6 * * *', 1],
    ['0 9 * * 1', 1], // 2015-06-08 was a Monday
    ['0 9 * * 2', 0],
  ])('%s → %i in one day', (expr, n) => expect(expectedRuns(expr, from, to)).toBe(n));
  it('a malformed expression is null (unknown), not 0', () => expect(expectedRuns('every hour', from, to)).toBeNull());
});

describe('evaluateCronHealth', () => {
  it('a healthy hourly job raises nothing', () => {
    expect(health('5 * * * *', hours(24, 'j')).breaches).toEqual([]);
  });
  it('over-firing: more than 2x scheduled + 1', () => {
    const runs = [...hours(24, 'j'), ...hours(24, 'j'), ...hours(2, 'j')];
    expect(health('5 * * * *', runs).breaches.map((b) => b.kind)).toEqual(['over_firing']);
  });
  it('under-firing: fewer than half the scheduled runs', () => {
    expect(health('5 * * * *', hours(10, 'j')).breaches.map((b) => b.kind)).toEqual(['under_firing']);
  });
  it('null http_status on a finished non-timeout run', () => {
    const runs = [...hours(23, 'j'), run('j', '23:05', 'success', null), run('j', '23:10', 'timeout', null)];
    expect(health('5 * * * *', runs).breaches).toEqual([{ kind: 'null_http_status', job: 'j', runs: 1 }]);
  });
  it('error rate above 50% with at least 3 finished runs', () => {
    expect(health('5 * * * *', hours(24, 'j', 'error', 500)).breaches.map((b) => b.kind)).toEqual(['error_rate']);
    expect(health('0 6 * * *', [run('j', '06:00', 'error', 500)]).breaches).toEqual([]); // 1 run: not a rate
  });
  it('a malformed cron_expr is reported unknown, never ok', () => {
    const h = health('nonsense', []);
    expect(h.expected).toBeNull();
    expect(h.unknown[0]).toMatch(/does not parse/);
  });
  it('disabled jobs are skipped', () => {
    expect(evaluateCronHealth({ jobs: [{ job_name: 'j', cron_expr: '* * * * *', enabled: false }], runs: [], from, to })).toEqual([]);
  });

  describe('restart_not_resume (ask-mindy-regression)', () => {
    const J = 'ask-mindy-regression';
    const rr = (id: string, hhmm: string, status: string): ResumableRunRow => ({
      run_id: id, started_at: `2015-06-08T${hhmm}:00Z`, status, finished_at: status === 'running' ? null : `2015-06-08T${hhmm}:20Z`,
    });
    it('one run resumed across fires is healthy', () => {
      const h = health('*/20 * * * *', hours(24, J).concat(hours(24, J), hours(24, J)), { [J]: [rr('a', '00:00', 'running')] }, J);
      expect(h.resumable).toEqual({ started: 1, completed: 0, open: 1, abandoned: 0 });
      expect(h.breaches.filter((b) => b.kind === 'restart_not_resume')).toEqual([]);
    });
    it('every fire starting a fresh run (abandoning the last) is a breach', () => {
      const storm = ['00:00', '00:20', '00:40', '01:00', '01:20'].map((t, i, a) => rr(`r${i}`, t, i === a.length - 1 ? 'running' : 'failed'));
      const h = health('*/20 * * * *', [], { [J]: storm }, J);
      expect(h.breaches.find((b) => b.kind === 'restart_not_resume')).toEqual({ kind: 'restart_not_resume', job: J, started: 5, completed: 0, abandoned: 4 });
    });
    it('overlapping open runs count as abandoned beyond the one in progress', () => {
      const h = health('*/20 * * * *', [], { [J]: [rr('a', '00:00', 'running'), rr('b', '00:20', 'running'), rr('c', '00:40', 'running')] }, J);
      expect(h.resumable?.abandoned).toBe(2);
    });
    it('an unread run table is unknown, never healthy', () => {
      expect(health('*/20 * * * *', [], undefined, J).unknown[0]).toMatch(/was not read/);
      expect(health('*/20 * * * *', [], { [J]: { error: 'boom' } }, J).unknown[0]).toMatch(/boom/);
    });
  });

  it('describes each breach with both sides', () => {
    expect(describeCronBreach({ kind: 'over_firing', job: 'j', expected: 24, actual: 72 })).toBe('j: 72 runs vs 24 scheduled (over-firing)');
  });
});
