/**
 * find_opportunities: every Coming back row carries the compact follow_on_timing (no repeated copy per row), and the
 * host rules state the band notes and the sample once (rule 9: same window as get_expiring_contracts and the Map).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFindPresentation } from './find-opportunities';
import { FOLLOW_ON_TIMING_FIND_RULE, FOLLOW_ON_TIMING_NOTES, compactRecompeteTiming, recompeteTiming } from '@/lib/recompete/recompete-timing';

// Date frozen; the window test also injects the same fixed now (scripts/audit-test-clock.mjs).
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-11T12:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('find_opportunities Coming back follow-on timing', () => {
  it('host rules carry the follow-on rule with every band note and the sample, once', () => {
    const rules = buildFindPresentation().host_rules;
    expect(rules.filter((r) => r === FOLLOW_ON_TIMING_FIND_RULE)).toHaveLength(1);
    for (const n of Object.values(FOLLOW_ON_TIMING_NOTES)) expect(FOLLOW_ON_TIMING_FIND_RULE).toContain(n);
    expect(FOLLOW_ON_TIMING_FIND_RULE).toMatch(/never a single date/);
    expect(FOLLOW_ON_TIMING_FIND_RULE).toMatch(/Never present it as the solicitation or re-bid date/);
    expect(buildFindPresentation(true).host_rules).toContain(FOLLOW_ON_TIMING_FIND_RULE);
  });

  it('the Coming back row builds follow_on_timing from current_end and today', () => {
    const src = readFileSync(join(__dirname, 'find-opportunities.ts'), 'utf8');
    expect(src).toContain('follow_on_timing: compactRecompeteTiming(recompeteTiming((r.period_of_performance_current_end as string) || null, Date.now())),');
  });

  it('the compact shape has the window but no per-row copy', () => {
    const now = Date.parse('2026-12-11T12:00:00Z');
    expect(compactRecompeteTiming(recompeteTiming('2027-06-01', now))).toEqual({
      band: 'window', window_start: '2027-03-03', window_end: '2027-08-30', short: 'Mar 2027 – Aug 2027', likely_extended: false,
    });
    expect(compactRecompeteTiming(recompeteTiming(null, now))).toBeNull();
  });
});
