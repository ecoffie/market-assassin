/**
 * Weekly-alert run outcomes: a handoff is `continuing` (non-error), a stall or an unfinished final window is
 * still a failure, and the cycle verdict is judged on the cycle. Fixture = the 2026-11-29 cycle that sent fully
 * (1,447 sent) while its windows reported partial/503 and error/500 and check-weekly-cycle printed FAIL.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { weeklyRunOutcome, weeklyRunMessage, WEEKLY_FINAL_WINDOW_MINUTE_UTC } from './weekly-run-outcome';
import { cronOutcomeHttpStatus } from '@/lib/cron-self-report';
// @ts-expect-error — plain .mjs script helper (no types), shared with scripts/check-weekly-cycle.mjs
import { judgeWeeklyCycle } from '../../../scripts/lib/weekly-cycle-judge.mjs';

const at = (iso: string) => new Date(iso);

describe('weeklyRunOutcome', () => {
  it('a Sunday window that sent users and left the rest is a handoff, not a failure', () => {
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts', remaining: 900, attempted: 300, now: at('2026-11-29T23:10:00Z') })).toBe('continuing');
  });
  it('an early Monday window that made progress is a handoff too', () => {
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts-mon', remaining: 200, attempted: 250, now: at('2026-11-30T00:10:00Z') })).toBe('continuing');
  });
  it('drained is success, on any window', () => {
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts-mon', remaining: 0, attempted: 120, now: at('2026-11-30T00:30:00Z') })).toBe('success');
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts', remaining: 0, attempted: 0 })).toBe('success');
  });
  it('still pending in the Monday final window is an error (the cycle ends with users unevaluated)', () => {
    expect(WEEKLY_FINAL_WINDOW_MINUTE_UTC).toBe(30);
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts-mon', remaining: 5, attempted: 100, now: at('2026-11-30T00:30:00Z') })).toBe('error');
  });
  it('NO progress while work remains is a stall, never a handoff (partial Sunday, error Monday)', () => {
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts', remaining: 900, attempted: 0, now: at('2026-11-29T23:10:00Z') })).toBe('partial');
    expect(weeklyRunOutcome({ jobName: 'weekly-alerts-mon', remaining: 900, attempted: 0, now: at('2026-11-30T00:00:00Z') })).toBe('error');
  });
  it('messages: a handoff says so; a failure keeps the "still pending" wording; success has none', () => {
    expect(weeklyRunMessage('continuing', '2026-11-29', 900, 1936)).toContain('handoff, 900 of 1936 eligible pending');
    expect(weeklyRunMessage('error', '2026-11-29', 5, 1936)).toContain('5 of 1936 eligible still pending');
    expect(weeklyRunMessage('success', '2026-11-29', 0, 1936)).toBeUndefined();
  });
  it('continuing maps to HTTP 202: never a failure status, never "done"', () => {
    expect(cronOutcomeHttpStatus('continuing')).toBe(202);
  });
});

const run = (job_name: string, started_at: string, status: string, error: string | null = null) => ({ job_name, started_at, status, error });
const TONIGHT = [
  run('weekly-alerts', '2026-11-29T23:00:00Z', 'continuing', 'weekly cycle 2026-11-29: handoff, 1600 of 1936 eligible pending; the next window continues'),
  run('weekly-alerts', '2026-11-29T23:50:00Z', 'continuing', 'weekly cycle 2026-11-29: handoff, 700 of 1936 eligible pending; the next window continues'),
  run('weekly-alerts-mon', '2026-11-30T00:20:00Z', 'continuing', 'weekly cycle 2026-11-29: handoff, 90 of 1936 eligible pending; the next window continues'),
  run('weekly-alerts-mon', '2026-11-30T00:30:00Z', 'success'),
];

describe('judgeWeeklyCycle (check-weekly-cycle verdict)', () => {
  it('a fully drained cycle PASSES even though earlier windows handed off', () => {
    const v = judgeWeeklyCycle({ runs: TONIGHT, weeklyMissing: 0, rowsCount: 1936 });
    expect(v.verdict).toBe('PASS');
    expect(v.handoffs).toBe(3);
  });
  it('legacy partial/error handoffs before a final success also PASS (the 2026-11-29 shape)', () => {
    const legacy = [
      run('weekly-alerts', '2026-11-29T23:00:00Z', 'partial', 'weekly cycle 2026-11-29: 1600 of 1936 eligible still pending after this run'),
      run('weekly-alerts-mon', '2026-11-30T00:00:00Z', 'error', 'weekly cycle 2026-11-29: 500 of 1936 eligible still pending after this run'),
      run('weekly-alerts-mon', '2026-11-30T00:30:00Z', 'success'),
    ];
    expect(judgeWeeklyCycle({ runs: legacy, weeklyMissing: 0, rowsCount: 1936 }).verdict).toBe('PASS');
  });
  it('the last run still handing off is IN_PROGRESS, never a pass', () => {
    const v = judgeWeeklyCycle({ runs: TONIGHT.slice(0, 3), weeklyMissing: 0, rowsCount: 1846 });
    expect(v.verdict).toBe('IN_PROGRESS');
    expect(v.pending).toBe(90);
  });
  it('a cycle whose last run ended in error with users pending FAILS', () => {
    const v = judgeWeeklyCycle({ runs: [...TONIGHT.slice(0, 3), run('weekly-alerts-mon', '2026-11-30T00:30:00Z', 'error', 'weekly cycle 2026-11-29: 5 of 1936 eligible still pending after this run')], weeklyMissing: 0, rowsCount: 1931 });
    expect(v.verdict).toBe('FAIL');
    expect(v.failures[0]).toContain('5 of 1936 pending');
  });
  it('an explicit-weekly user without a row FAILS even if the last run succeeded', () => {
    expect(judgeWeeklyCycle({ runs: TONIGHT, weeklyMissing: 3, rowsCount: 1933 }).verdict).toBe('FAIL');
  });
  it('no run recorded is UNMEASURED, never a pass', () => {
    expect(judgeWeeklyCycle({ runs: [], weeklyMissing: 0, rowsCount: 0 }).verdict).toBe('UNMEASURED');
  });
});

describe('weekly-alerts route uses the classifier for both outcome reports', () => {
  it('no hard-coded partial/error for a pending cycle remains', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/cron/weekly-alerts/route.ts'), 'utf8');
    expect(src).not.toContain("jobName === 'weekly-alerts-mon' ? 'error' : 'partial'");
    expect(src.match(/weeklyRunOutcome\(/g)?.length).toBe(2);
    expect(src).toContain('attempted: drain.attempted');
  });
});
