import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { watchdogCronHeaders } from './watchdog-cron-fetch';

describe('briefing watchdog → cron route calls carry the CRON_SECRET bearer', () => {
  it('builds the same headers /api/cron/dispatch sends, and the cron auth accepts them', () => {
    const prev = process.env.CRON_SECRET;
    process.env.CRON_SECRET = 's3cret';
    try {
      const h = watchdogCronHeaders();
      expect(h).toEqual({ authorization: 'Bearer s3cret', 'x-cron-dispatch': '1' });
      expect(hasValidCronSecret({ headers: new Headers(h) } as never)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = prev;
    }
  });

  it('refuses to build an unauthenticatable header when CRON_SECRET is missing', () => {
    expect(() => watchdogCronHeaders({})).toThrow(/CRON_SECRET/);
  });

  it('every fetch the watchdog makes to a cron route sends those headers (retry + precompute self-heal)', () => {
    // The 2026-11-30 weekly dead letters ended "exhausted / Unauthorized" because these calls sent no header.
    const src = readFileSync(join(process.cwd(), 'src/app/api/cron/briefing-watchdog/route.ts'), 'utf8');
    const calls = src.split('await fetch(').slice(1).map((c) => c.slice(0, 400));
    const cronCalls = calls.filter((c) => c.includes('/api/cron/'));
    expect(cronCalls.length).toBeGreaterThanOrEqual(2);
    for (const c of cronCalls) expect(c).toContain('headers: watchdogCronHeaders()');
  });
});
