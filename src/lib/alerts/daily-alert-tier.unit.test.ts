import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDailyAlertTier } from './daily-alert-tier';

const sb = (result: { data?: unknown; error?: { message: string } | null } | 'throw') => ({
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => { if (result === 'throw') throw new Error('network'); return { data: result.data ?? null, error: result.error ?? null }; } }) }) }),
}) as never;

describe('getDailyAlertTier: unknown is never free', () => {
  it('a lookup error or a throw is unknown (it used to be free)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await getDailyAlertTier(sb({ error: { message: 'timeout' } }), 'p@x.com')).toBe('unknown');
    expect(await getDailyAlertTier(sb('throw'), 'p@x.com')).toBe('unknown');
    err.mockRestore();
  });
  it('no profile row is a genuine free; any paid flag is paid', async () => {
    expect(await getDailyAlertTier(sb({ data: null }), 'p@x.com')).toBe('free');
    expect(await getDailyAlertTier(sb({ data: { access_briefings: false } }), 'p@x.com')).toBe('free');
    expect(await getDailyAlertTier(sb({ data: { access_recompete: true } }), 'p@x.com')).toBe('paid');
  });
});

describe('daily-alerts route', () => {
  const route = readFileSync(join(process.cwd(), 'src/app/api/cron/daily-alerts/route.ts'), 'utf8');
  it('skips (and counts) an unknown tier without treating it as free, only inside the DAILY_ALERT_BETA=off gate', () => {
    const gate = route.slice(route.indexOf('if (!isBetaPeriod) {'), route.indexOf('// During beta:'));
    expect(gate).toContain("tier === 'unknown'");
    expect(gate).toContain('results.tierUnknownSkipped++');
    expect(gate.indexOf("tier === 'unknown'")).toBeLessThan(gate.indexOf("tier === 'free'"));
  });
  it('no longer claims PAID TIER ONLY', () => {
    expect(route).not.toMatch(/PAID TIER ONLY/);
    expect(route).not.toMatch(/'Paid tier users only/);
  });
});
