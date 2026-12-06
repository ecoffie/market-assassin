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

  // The source-level check (formatting-proof) and the end-to-end replay live in
  // src/app/api/cron/briefing-watchdog/route.retry-auth.unit.test.ts.
});
