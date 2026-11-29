import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ rows: [] as unknown[], fires: [] as unknown[], firesErr: null as null | { message: string }, sent: [] as Array<{ subject: string; alertKey?: string }>, filter: '' }));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true, via: 'cron_secret' }) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: async (a: { subject: string; alertKey?: string }) => { h.sent.push(a); return { ok: true }; } }));
vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => ({
    from: (t: string) => ({
      select: () => (t === 'ops_incidents'
        ? { or: (f: string) => { h.filter = f; return { order: () => ({ range: (a: number) => Promise.resolve({ data: a === 0 ? h.rows : [], error: null }) }) }; } }
        : { gte: () => ({ order: () => ({ range: (a: number) => Promise.resolve({ data: h.firesErr ? null : (a === 0 ? h.fires : []), error: h.firesErr }) }) }) }),
    }),
  }),
}));

const { GET } = await import('./route');
const call = (q = '') => GET(new NextRequest(`http://localhost/api/cron/ops-alert-digest${q}`));
const OPEN = { incident_key: 'ops:a', source: 'ops-alert', status: 'open', last_detail: 'A broken', owner_workstream: 'data-core', severity: 'page', todo: 'run X', opened_at: '2026-11-29T00:00:00Z', observations: 2, fired_at: [] };

beforeEach(() => { h.rows = []; h.fires = []; h.firesErr = null; h.sent.length = 0; vi.useFakeTimers({ toFake: ['Date'] }); });

describe('ops-alert-digest', () => {
  it('a quiet weekday posts nothing', async () => {
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z')); // Tuesday
    const body = await (await call()).json();
    expect(body.posted).toBe('quiet');
    expect(h.sent).toHaveLength(0);
  });
  it('posts one digest when an incident is open', async () => {
    vi.setSystemTime(new Date('2026-12-01T13:00:00Z'));
    h.rows = [OPEN];
    const body = await (await call()).json();
    expect(body.posted).toBe(true);
    expect(h.sent).toEqual([expect.objectContaining({ subject: 'Ops digest: 1 open incident(s)', alertKey: 'ops-digest' })]);
    expect(h.filter).toBe('status.neq.resolved,resolved_at.gte.2026-11-24T13:00:00.000Z'); // open + last 7 days only
  });
  it('Monday adds the weekly summary; an unreadable fires log says counts are UNKNOWN, never 0', async () => {
    vi.setSystemTime(new Date('2026-11-30T13:00:00Z')); // Monday
    h.firesErr = { message: 'relation "ops_alert_fires" does not exist' };
    const body = await (await call('?dry=1')).json();
    expect(body.weekly).toBe(true);
    expect(body.posted).toBe('dry');
    expect(body.html).toContain('Alerts-sent counts are UNKNOWN');
    expect(h.sent).toHaveLength(0);
  });
});
