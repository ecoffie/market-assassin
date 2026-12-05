import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const calls = vi.hoisted(() => ({ db: 0, sends: 0, sendOk: true, gate: true }));
// A chainable fake: every query resolves to the rows registered for its table.
const tables = vi.hoisted(() => ({ rows: {} as Record<string, unknown[]> }));
vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: vi.fn(() => {
    calls.db++;
    return {
      from: (t: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'gte', 'lt', 'order', 'eq']) q[m] = () => q;
        q.range = async () => ({ data: tables.rows[t] ?? [], error: null });
        return q;
      },
    };
  }),
}));
vi.mock('@/lib/ops-alert-dedup', () => ({
  fingerprint: (p: unknown[]) => p.join('|'),
  shouldSendAlert: vi.fn(async () => ({ send: calls.gate, reason: calls.gate ? 'new' : 'suppressed' })),
}));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async () => { calls.sends++; return calls.sendOk ? { ok: true } : { ok: false, error: 'slack down' }; }) }));

import { GET } from './route';

const req = (q = '', auth = true) => new NextRequest(`https://x.test/api/cron/spend-cron-watch${q}`, {
  headers: auth ? { authorization: 'Bearer s3cret' } : {},
});

// A fixed day: a resumable job restarting every fire (the 12-05 pattern) guarantees a breach.
const DAY = '2015-06-08';
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${DAY}T14:00:00Z`));
  process.env.CRON_SECRET = 's3cret';
  Object.assign(calls, { db: 0, sends: 0, sendOk: true, gate: true });
  tables.rows = {
    llm_usage_log: [],
    cron_jobs: [{ job_name: 'ask-mindy-regression', cron_expr: '*/20 * * * *', enabled: true }],
    cron_job_runs: [],
    ask_mindy_regression_runs: ['01', '02', '03', '04'].map((h, i) => ({
      run_id: `r${i}`, started_at: `${DAY}T${h}:00:00Z`, finished_at: `${DAY}T${h}:10:00Z`, status: 'failed',
    })),
  };
});
afterEach(() => { vi.useRealTimers(); delete process.env.CRON_SECRET; });

describe('/api/cron/spend-cron-watch', () => {
  it('refuses without the cron bearer, before any client is built', async () => {
    const r = await GET(req('', false));
    expect(r.status).toBe(401);
    expect(calls.db).toBe(0);
  });

  it('dry run reports the breach and posts nothing', async () => {
    const r = await GET(req('?dry_run=true'));
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(j.alerts.some((a: string) => /restarting instead of resuming/.test(a))).toBe(true);
    expect(calls.sends).toBe(0);
  });

  it('posts the breach and the daily digest', async () => {
    const r = await GET(req());
    const j = await r.json();
    expect(r.status).toBe(200);
    expect(calls.sends).toBe(2);
    expect(j.sent).toEqual({ breach: 'new', digest: 'new' });
  });

  it('a failed delivery is a 502, not a silent ok', async () => {
    calls.sendOk = false;
    const r = await GET(req());
    expect(r.status).toBe(502);
    expect((await r.json()).ok).toBe(false);
  });

  it('a suppressed gate posts nothing', async () => {
    calls.gate = false;
    await GET(req());
    expect(calls.sends).toBe(0);
  });
});
