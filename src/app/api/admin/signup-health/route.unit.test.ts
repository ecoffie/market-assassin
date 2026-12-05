/**
 * Signup health: unknown is never zero, and no data is never "healthy".
 *
 * Before this test, a failed signup_events read (or a missing table) returned
 * attempted/completed/failed = 0, and attempted === 0 then became a 100% success
 * rate and a "healthy" badge. The monitor reported HEALTHY exactly when it could
 * not see anything.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { event_type: string; status?: string | null; error_type?: string | null; step?: string | null; created_at: string };
let readResult: { data: Row[] | null; error: { message: string } | null } = { data: [], error: null };

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => {
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.gte = () => q;
    q.order = () => q;
    q.range = async (from: number) => (from === 0 ? readResult : { data: [], error: null });
    return { from: () => q };
  },
}));

const PW = 'test-admin-password-value';
const real = process.env.ADMIN_PASSWORD;
beforeEach(() => { process.env.ADMIN_PASSWORD = PW; vi.resetModules(); });
afterEach(() => { if (real === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = real; });

const call = async (extra = '') => {
  const { GET } = await import('./route');
  return GET(new NextRequest(`https://getmindy.ai/api/admin/signup-health?password=${PW}&synthetic=false${extra}`));
};
const at = '2015-06-01T12:00:00.000Z';
const ev = (event_type: string, more: Partial<Row> = {}): Row => ({ event_type, status: null, error_type: null, step: null, created_at: at, ...more });

describe('signup-health: unknown is never zero', () => {
  it('a failed signup_events read is UNKNOWN: no zero counts, no 100% rate, not healthy', async () => {
    readResult = { data: null, error: { message: 'relation "signup_events" does not exist' } };
    const body = await (await call()).json();
    expect(body.signupsAttempted).toBeNull();
    expect(body.signupsCompleted).toBeNull();
    expect(body.signupsFailed).toBeNull();
    expect(body.successRate).toBeNull();
    expect(body.healthScore).toBeNull();
    expect(body.healthStatus).toBe('unknown');
    expect(body.dataStatus).toBe('error');
    expect(body.errorsByType).toBeNull();
    expect(body.alerts.join(' ')).toMatch(/signup_events.*(unavailable|failed)/i);
  });

  it('a successful read with no signups is a known 0 attempted, but the rate is unknown and the status is not healthy', async () => {
    readResult = { data: [], error: null };
    const body = await (await call()).json();
    expect(body.signupsAttempted).toBe(0);
    expect(body.successRate).toBeNull();
    expect(body.healthScore).toBeNull();
    expect(body.healthStatus).toBe('unknown');
    expect(body.dataStatus).toBe('no_data');
  });

  it('real events still produce a real rate and status', async () => {
    readResult = {
      data: [
        ...Array.from({ length: 10 }, () => ev('signup_started')),
        ...Array.from({ length: 9 }, () => ev('signup_completed')),
        ev('signup_failed', { status: 'failed', error_type: 'auth_failed' }),
      ],
      error: null,
    };
    const body = await (await call()).json();
    expect(body.signupsAttempted).toBe(10);
    expect(body.signupsCompleted).toBe(9);
    expect(body.signupsFailed).toBe(1);
    expect(body.successRate).toBe(90);
    expect(body.healthScore).toBe(90);
    expect(body.healthStatus).toBe('healthy');
    expect(body.dataStatus).toBe('ok');
    expect(body.errorsByType).toEqual({ auth_failed: 1 });
  });

  it('the HTML view says unavailable instead of printing 0 and 100%', async () => {
    readResult = { data: null, error: { message: 'boom' } };
    const html = await (await call('&format=html')).text();
    expect(html).toContain('UNKNOWN');
    expect(html).not.toContain('>100%<');
    expect(html).not.toMatch(/<div class="stat-value">0<\/div>/);
    expect(html).toMatch(/unavailable/i);
  });
});
