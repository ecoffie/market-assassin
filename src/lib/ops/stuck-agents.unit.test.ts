import { describe, expect, it } from 'vitest';
import { auditReport, classifyPr, newestVerifyRun, type OpenPr } from './stuck-agents';

const NOW = Date.parse('2026-11-29T12:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
const pr = (over: Partial<OpenPr>): OpenPr => ({ number: 1, title: 't', draft: true, headSha: 'a'.repeat(40), headPushedAt: ago(1), mergeable: true, verify: 'success', verifyAt: ago(0.5), labels: [], ...over });

describe('classifyPr (side effects, not status text)', () => {
  it('stuck: red untouched > 2 h, pending > 90 min, conflict > 6 h, idle > 24 h and not green', () => {
    expect(classifyPr(pr({ verify: 'failure', verifyAt: ago(3), headPushedAt: ago(3.2) }), NOW)).toMatchObject({ state: 'stuck', why: expect.stringMatching(/verify red/) });
    expect(classifyPr(pr({ verify: 'pending', verifyAt: ago(2) }), NOW).why).toMatch(/pending for 120 min/);
    expect(classifyPr(pr({ mergeable: false, headPushedAt: ago(7) }), NOW).why).toMatch(/merge conflict/);
    expect(classifyPr(pr({ verify: 'missing', verifyAt: null, headPushedAt: ago(30) }), NOW).why).toMatch(/no push for 30 h/);
  });

  it('waiting (green and quiet) is not stuck; fresh red is active; > 14 days is parked', () => {
    expect(classifyPr(pr({ headPushedAt: ago(40) }), NOW).state).toBe('waiting');
    expect(classifyPr(pr({ verify: 'failure', verifyAt: ago(1) }), NOW).state).toBe('active');
    expect(classifyPr(pr({ headPushedAt: ago(24 * 20) }), NOW).state).toBe('parked');
  });

  it('the report lists stuck and waiting PRs and counts the rest', () => {
    const rows = [classifyPr(pr({ number: 7, verify: 'failure', verifyAt: ago(5), headPushedAt: ago(5) }), NOW), classifyPr(pr({ number: 8 }), NOW)];
    const out = auditReport(rows);
    expect(out).toMatch(/1 stuck · 1 waiting · 0 active · 0 parked \(report only\)/);
    expect(out).toMatch(/✗ #7/);
  });
});

describe('newestVerifyRun', () => {
  it('the newest non-skipped run decides', () => {
    const r = (id: number, at: string, status: string, conclusion: string | null) => ({ id, status, conclusion, started_at: at });
    expect(newestVerifyRun([r(1, '2026-11-29T10:00:00Z', 'completed', 'success'), r(2, '2026-11-29T11:00:00Z', 'completed', 'failure')])!.id).toBe(2);
    expect(newestVerifyRun([r(1, '2026-11-29T10:00:00Z', 'completed', 'success'), r(2, '2026-11-29T11:00:00Z', 'completed', 'skipped')])!.id).toBe(1);
    expect(newestVerifyRun([])).toBeNull();
  });
});
