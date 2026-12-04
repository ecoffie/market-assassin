/**
 * enrich-opportunity-seo is fire-and-forgotten by the dispatcher (`dispatched`, http null at ~12s), so it must
 * report its own terminal outcome. Drives the real route with auth / Supabase / the batch / the reporter mocked.
 * HTTP responses are asserted unchanged: the report is observability only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  result: { processed: 0, written: 0, remaining: 0 } as { processed: number; written: number; remaining: number },
  throwMsg: null as null | string,
  reports: [] as Array<{ job: string; outcome: string; msg?: string }>,
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/cron-self-report', () => ({
  reportCronOutcome: vi.fn(async (job: string, outcome: string, msg?: string) => { h.reports.push({ job, outcome, msg }); }),
}));
vi.mock('@/lib/seo/enrich', () => ({
  enrichOppBatch: vi.fn(async () => {
    if (h.throwMsg) throw new Error(h.throwMsg);
    return h.result;
  }),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));

const run = async () => {
  const { GET } = await import('./route');
  return GET(new NextRequest('http://localhost/api/cron/enrich-opportunity-seo?limit=25'));
};

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://sb.test';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  h.result = { processed: 0, written: 0, remaining: 0 };
  h.throwMsg = null;
  h.reports = [];
});

describe('enrich-opportunity-seo reports its own outcome under its cron_jobs name', () => {
  it('rows enriched → success, response still 200', async () => {
    h.result = { processed: 5, written: 5, remaining: 2 };
    const res = await run();
    expect(res.status).toBe(200);
    expect(h.reports).toEqual([{ job: 'enrich-opportunity-seo', outcome: 'success', msg: undefined }]);
  });

  it('empty queue → success (nothing to advance)', async () => {
    await run();
    expect(h.reports.map((r) => r.outcome)).toEqual(['success']);
  });

  it('rows claimed but zero summaries written → partial, never success; response still 200', async () => {
    h.result = { processed: 4, written: 0, remaining: 10 };
    const res = await run();
    expect(res.status).toBe(200);
    expect(h.reports).toEqual([{ job: 'enrich-opportunity-seo', outcome: 'partial', msg: '0 summaries written from 4 claimed rows' }]);
  });

  it('batch throws → error with the message, response still 500', async () => {
    h.throwMsg = 'provider down';
    const res = await run();
    expect(res.status).toBe(500);
    expect(h.reports).toEqual([{ job: 'enrich-opportunity-seo', outcome: 'error', msg: 'provider down' }]);
  });
});
