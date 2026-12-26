/**
 * Replays a watchdog run that has a dead-lettered daily send AND a template shortfall, through the real GET handler
 * (Supabase and fetch stubbed, no network). Since the 2026-11-02 cron-auth change every cron route needs the
 * CRON_SECRET bearer; the watchdog's retry call and precompute self-heal sent NO Authorization header, got 401, and
 * the 7 weekly dead letters for week 2026-11-30 ended "exhausted / Unauthorized". This asserts both outbound calls now
 * carry the same headers /api/cron/dispatch sends.
 */
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const TODAY = '2026-12-04'; // a Friday: the daily and weekly checks both run
const SECRET = 'test-cron-secret-value-0123456789';

let dailyLog: Array<{ delivery_status: string; user_email: string }> = [];
type Op = { op: string; args: unknown[] };
const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];

function resolve(table: string, ops: Op[]) {
  const head = ops.some((o) => o.op === 'select' && (o.args[1] as { head?: boolean } | undefined)?.head);
  if (table === 'briefing_log' && !head) {
    const type = ops.find((o) => o.op === 'eq' && o.args[0] === 'briefing_type')?.args[1];
    return { data: type === 'daily' ? dailyLog : [], error: null, count: null };
  }
  if (table === 'briefing_templates') return { data: null, error: null, count: 0 }; // shortfall → self-heal
  if (table === 'user_notification_settings' && head) return { data: null, error: null, count: 10 };
  if (table === 'user_notification_settings') return { data: [{ naics_profile_hash: 'a' }, { naics_profile_hash: 'b' }, { naics_profile_hash: 'c' }], error: null, count: null };
  return { data: head ? null : [], error: null, count: head ? 0 : null };
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === 'get_briefing_retries') {
        return { data: [{ id: 'dl-1', user_email: 'retry@example.test', briefing_type: 'daily', briefing_date: TODAY, naics_codes: [], retry_count: 0 }], error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      const ops: Op[] = [];
      const proxy: unknown = new Proxy({}, {
        get(_t, prop: string) {
          if (prop === 'then') return (ok: (v: unknown) => void) => ok(resolve(table, ops));
          return (...args: unknown[]) => { ops.push({ op: prop, args }); return proxy; };
        },
      });
      return proxy;
    },
  }),
}));
const alerts = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async (m: { subject: string }) => { alerts.push(m.subject); return { ok: true }; }) }));

const fetchCalls: Array<{ url: string; init: RequestInit | undefined }> = [];
const realFetch = globalThis.fetch;
const real = process.env.CRON_SECRET;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${TODAY}T14:00:00Z`));
  process.env.CRON_SECRET = SECRET;
  rpcCalls.length = 0;
  fetchCalls.length = 0;
  alerts.length = 0;
  dailyLog = [];
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init });
    // Mirrors production's cron auth (src/lib/cron/cron-request-auth.ts): no valid bearer → 401 {error:'Unauthorized'}.
    const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
    if (auth !== `Bearer ${SECRET}`) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ success: true, briefingsSent: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.fetch = realFetch;
  if (real === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = real;
});

const run = async () => {
  const { GET } = await import('./route');
  return (await GET(new NextRequest('https://getmindy.ai/api/cron/briefing-watchdog', { headers: { authorization: `Bearer ${SECRET}` } }))).json();
};

describe('briefing-watchdog → cron routes (retry + precompute self-heal)', () => {
  it('both outbound cron calls carry the CRON_SECRET bearer and x-cron-dispatch', async () => {
    await run();
    const retry = fetchCalls.find((c) => c.url.includes('/api/cron/send-briefings-fast'));
    const heal = fetchCalls.find((c) => c.url.includes('/api/cron/precompute-weekly-briefings'));
    expect(retry, 'the dead-lettered send was retried').toBeTruthy();
    expect(heal, 'the template shortfall triggered a precompute self-heal').toBeTruthy();
    for (const c of [retry!, heal!]) {
      expect(c.init?.headers).toEqual({ authorization: `Bearer ${SECRET}`, 'x-cron-dispatch': '1' });
    }
  });

  it('daily has no templates: no shortfall warning and no call to the retired precompute, even with none stored', async () => {
    const body = await run();
    expect(fetchCalls.some((c) => c.url.includes('/api/cron/precompute-briefings'))).toBe(false);
    const daily = body.healthChecks.find((h: { briefingType: string }) => h.briefingType === 'daily');
    expect(daily).toMatchObject({ templatesExpected: 0, alertLevel: null });
    expect(alerts.some((a) => a.includes('daily'))).toBe(false);
    // Weekly still depends on templates, so its empty cache still warns.
    expect(alerts.some((a) => a.includes('weekly'))).toBe(true);
  });

  it('daily delivery failures still raise a critical alert', async () => {
    dailyLog = [...Array.from({ length: 6 }, (_, i) => ({ delivery_status: 'sent', user_email: `s${i}@example.test` })), ...Array.from({ length: 4 }, (_, i) => ({ delivery_status: 'failed', user_email: `f${i}@example.test` }))];
    await run();
    expect(alerts.some((a) => a.includes('CRITICAL') && a.includes('daily'))).toBe(true);
  });

  it('the retry that now authenticates is recorded as a success (it ended "exhausted / Unauthorized" before)', async () => {
    const body = await run();
    expect(body.retriesSucceeded).toBe(1);
    expect(rpcCalls.find((c) => c.fn === 'complete_briefing_retry')?.args).toMatchObject({ p_id: 'dl-1', p_success: true });
  });

  it('every fetch to a cron route in the watchdog source passes the headers (balanced-parenthesis check, any formatting)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('src/app/api/cron/briefing-watchdog/route.ts', 'utf8');
    const calls: string[] = [];
    for (let i = src.indexOf('fetch('); i >= 0; i = src.indexOf('fetch(', i + 1)) {
      let depth = 0, j = i + 'fetch'.length;
      for (; j < src.length; j++) { if (src[j] === '(') depth++; else if (src[j] === ')' && --depth === 0) break; }
      calls.push(src.slice(i, j + 1)); // the WHOLE call, however it is wrapped
    }
    const cron = calls.filter((c) => c.includes('/api/cron/'));
    expect(cron.length).toBeGreaterThanOrEqual(2);
    for (const c of cron) expect(c).toContain('headers: watchdogCronHeaders()');
  });
});
