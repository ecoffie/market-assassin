/**
 * Replays the 2026-11-27 Friday watchdog run through the real GET handler (Supabase stubbed, no network).
 *
 * send-weekly-fast writes weekly briefing_log / briefing_dead_letter rows under the week's MONDAY (2026-11-30), not the
 * Friday it runs. The watchdog read the Friday, so weekly sent/failed/no-template were all 0 and it alerted
 * "weekly BRIEFING sent 0 of 301" while the sends had actually gone out. This test seeds rows ONLY at the Monday key
 * and fails when the route reads any other date.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SENT = 7;
const FAILED = 2;
const NO_TEMPLATE = 1;
const MONDAY = '2026-11-30';
const FRIDAY = '2026-11-27';

type Op = { op: string; args: unknown[] };
const reads: Array<{ table: string; ops: Op[] }> = [];

function resolve(table: string, ops: Op[]) {
  const eq = (c: string) => ops.find((o) => o.op === 'eq' && o.args[0] === c)?.args[1];
  const head = ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head);
  if (table === 'briefing_log' && !head) {
    // Rows exist ONLY under the Monday key, created on the Friday (after the run-date lower bound too).
    if (eq('briefing_date') !== MONDAY || eq('briefing_type') !== 'weekly') return { data: [], error: null, count: null };
    const since = ops.find((o) => o.op === 'gte' && o.args[0] === 'created_at')?.args[1] as string | undefined;
    const created = `${FRIDAY}T12:00:00Z`;
    if (since && created < since) return { data: [], error: null, count: null };
    const rows = [
      ...Array.from({ length: SENT }, (_, i) => ({ delivery_status: 'sent', user_email: `s${i}@example.test` })),
      ...Array.from({ length: FAILED }, (_, i) => ({ delivery_status: 'failed', user_email: `f${i}@example.test` })),
    ];
    return { data: rows, error: null, count: null };
  }
  if (table === 'briefing_dead_letter' && head) {
    return { data: null, error: null, count: eq('briefing_date') === MONDAY && eq('briefing_type') === 'weekly' ? NO_TEMPLATE : 0 };
  }
  if (table === 'briefing_templates') return { data: null, error: null, count: 3 };
  if (table === 'user_notification_settings' && head) return { data: null, error: null, count: 10 };
  if (table === 'user_notification_settings') return { data: [{ naics_profile_hash: 'a' }, { naics_profile_hash: 'b' }, { naics_profile_hash: 'c' }], error: null, count: null };
  return { data: [], error: null, count: head ? 0 : null };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    // The retry-queue and exhausted-retry reads may go through an RPC: nothing queued, nothing exhausted.
    rpc: async () => ({ data: [], error: null }),
    from: (table: string) => {
      const ops: Op[] = [];
      const proxy: unknown = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (ok: (v: unknown) => void) => { reads.push({ table, ops }); ok(resolve(table, ops)); };
          }
          return (...args: unknown[]) => { ops.push({ op: prop, args }); return proxy; };
        },
      });
      return proxy;
    },
  }),
}));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => ({ ok: true })) }));

const SECRET = 'test-cron-secret-value-0123456789';
const real = process.env.CRON_SECRET;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${FRIDAY}T14:00:00Z`)); // a Friday, after the weekly send window
  process.env.CRON_SECRET = SECRET;
  reads.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
  if (real === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = real;
});

describe('briefing-watchdog weekly delivery rows (2026-11-27 replay)', () => {
  it('counts the Monday-keyed rows a Friday run used to miss: sent 7, failed 2, no-template 1 (not 0 of 0)', async () => {
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('https://getmindy.ai/api/cron/briefing-watchdog', { headers: { authorization: `Bearer ${SECRET}` } }));
    const body = await res.json();
    const weekly = body.healthChecks.find((h: { briefingType: string }) => h.briefingType === 'weekly');
    expect(weekly).toMatchObject({ usersSent: SENT, usersFailed: FAILED, usersNoTemplate: NO_TEMPLATE });
  });

  it('reads briefing_log and briefing_dead_letter at the Monday for weekly, and the run date for daily', async () => {
    const { GET } = await import('./route');
    await GET(new NextRequest('https://getmindy.ai/api/cron/briefing-watchdog', { headers: { authorization: `Bearer ${SECRET}` } }));
    const dateOf = (table: string, type: string) => reads
      .filter((r) => r.table === table && r.ops.some((o) => o.op === 'eq' && o.args[0] === 'briefing_type' && o.args[1] === type))
      .map((r) => r.ops.find((o) => o.op === 'eq' && o.args[0] === 'briefing_date')?.args[1])
      .filter(Boolean);
    expect(dateOf('briefing_log', 'weekly')).toContain(MONDAY);
    expect(dateOf('briefing_dead_letter', 'weekly')).toContain(MONDAY);
    expect(dateOf('briefing_log', 'daily')).toContain(FRIDAY);
    expect(dateOf('briefing_log', 'weekly')).not.toContain(FRIDAY);
  });
});
