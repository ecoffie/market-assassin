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

type Row = { event_type: string; status?: string | null; error_type?: string | null; step?: string | null; created_at: string; user_email?: string | null };
let readResult: { data: Row[] | null; error: { message: string } | null } = { data: [], error: null };
let funnelResult: { data: Row[] | null; error: { message: string } | null } = { data: [], error: null };
const orderCalls: Record<string, string[]> = {};

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      let cols = '';
      const q: Record<string, unknown> = {};
      q.select = (c: string) => { cols = c; orderCalls[cols] = []; return q; };
      q.gte = () => q;
      q.order = (col: string) => { orderCalls[cols].push(col); return q; };
      q.range = async (from: number) => {
        if (from !== 0) return { data: [], error: null };
        return cols.includes('step') ? funnelResult : readResult;
      };
      return q;
    },
  }),
}));

const PW = 'test-admin-password-value';
const real = process.env.ADMIN_PASSWORD;
beforeEach(() => { process.env.ADMIN_PASSWORD = PW; vi.resetModules(); funnelResult = { data: [], error: null }; });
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

  it('synthetic health-check signups (reserved test domain) never dilute the real rate', async () => {
    const { syntheticHealthCheckEmail } = await import('@/lib/email/reserved-domains');
    const bot = syntheticHealthCheckEmail('signup', Date.parse(at), 0.5);
    readResult = {
      data: [
        ...Array.from({ length: 4 }, () => ev('signup_started', { user_email: 'owner@acme-federal.co' })),
        ...Array.from({ length: 4 }, () => ev('signup_completed', { user_email: 'owner@acme-federal.co' })),
        // the health check's own synthetic run, written after its cleanup (async event write)
        ...Array.from({ length: 6 }, () => ev('signup_started', { user_email: bot })),
        ...Array.from({ length: 6 }, () => ev('signup_failed', { status: 'failed', error_type: 'synthetic', user_email: bot })),
      ],
      error: null,
    };
    const body = await (await call()).json();
    expect(body.signupsAttempted).toBe(4);
    expect(body.signupsFailed).toBe(0);
    expect(body.successRate).toBe(100);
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

describe('signup-health funnel: unknown is never zero', () => {
  it('a failed funnel read is unavailable (null + funnelStatus error), not an empty table', async () => {
    readResult = { data: [ev('signup_started'), ev('signup_completed')], error: null };
    funnelResult = { data: null, error: { message: 'column "step" does not exist' } };
    const body = await (await call()).json();
    expect(body.funnelDropoffs).toBeNull();
    expect(body.funnelStatus).toBe('error');
    expect(body.alerts.join(' ')).toMatch(/funnel.*unavailable/i);
  });

  it('a step nobody started has dropoffRate null, not 0', async () => {
    readResult = { data: [ev('signup_started'), ev('signup_completed')], error: null };
    funnelResult = {
      data: [
        ev('step_started', { step: 'email' }), ev('step_started', { step: 'email' }),
        ev('step_completed', { step: 'email' }),
      ],
      error: null,
    };
    const body = await (await call()).json();
    expect(body.funnelStatus).toBe('ok');
    const byStep = Object.fromEntries(body.funnelDropoffs.map((f: { step: string }) => [f.step, f]));
    expect(byStep.email).toEqual({ step: 'email', started: 2, completed: 1, dropoffRate: 50 });
    expect(byStep.delivery).toEqual({ step: 'delivery', started: 0, completed: 0, dropoffRate: null });
  });

  it('both paged reads order by created_at with an id tie-break (stable pages)', async () => {
    readResult = { data: [], error: null };
    await call();
    for (const cols of Object.keys(orderCalls)) {
      expect(orderCalls[cols], cols).toEqual(['created_at', 'id']);
    }
    expect(Object.keys(orderCalls).length).toBe(2);
  });
});
