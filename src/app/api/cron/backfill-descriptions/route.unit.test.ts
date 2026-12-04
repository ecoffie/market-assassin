/** backfill-descriptions: a transient fetch failure is retried (never stamped empty); a failed count is unknown; runs self-report. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { classifyDescriptionFailure } from '@/lib/sam/notice-description';

const h = vi.hoisted(() => ({
  updates: [] as Array<Record<string, unknown>>,
  reports: [] as unknown[][],
  fetchError: null as string | null,
  countError: null as { message: string } | null,
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true, via: 'cron_secret' }) }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async (...a: unknown[]) => { h.reports.push(a); } }));
vi.mock('@/lib/sam/utils', () => ({ getAllDistinctSAMKeys: () => ['k1'] }));
vi.mock('@/lib/sam/key-health', async (orig) => ({ ...(await orig<typeof import('@/lib/sam/key-health')>()), markSamKeyRejected: () => {} }));
vi.mock('@/lib/sam/notice-description', async (orig) => ({
  ...(await orig<typeof import('@/lib/sam/notice-description')>()),
  fetchNoticeDescription: async () => { if (h.fetchError) throw new Error(h.fetchError); return 'body text'; },
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      let head = false;
      const b: Record<string, unknown> = {
        select: (_c: string, o?: { head?: boolean }) => { head = !!o?.head; return b; },
        eq: () => b, or: () => b, is: () => b,
        limit: async () => ({ data: [{ id: 1, notice_id: 'N1', raw_data: { description: 'https://api.sam.gov/x' } }], error: null }),
        update: (v: Record<string, unknown>) => { h.updates.push(v); return { eq: async () => ({ error: null }) }; },
        then: (res: (v: unknown) => unknown) => Promise.resolve(head ? { count: h.countError ? null : 7, error: h.countError } : { data: [], error: null }).then(res),
      };
      return b;
    },
  }),
}));

const { GET } = await import('./route');
const run = (qs: string) => GET(new NextRequest(`http://localhost/api/cron/backfill-descriptions?${qs}`));

beforeEach(() => { h.updates.length = 0; h.reports.length = 0; h.fetchError = null; h.countError = null; });

describe('classifyDescriptionFailure', () => {
  it('only a not-found proves there is no description', () => {
    expect(classifyDescriptionFailure('noticedesc 404')).toBe('not_found');
    expect(classifyDescriptionFailure('noticedesc 410')).toBe('not_found');
    // Permanent client errors are not retried forever (they would burn SAM quota every run).
    expect(classifyDescriptionFailure('noticedesc 400')).toBe('not_found');
    expect(classifyDescriptionFailure('noticedesc 422')).toBe('not_found');
    expect(classifyDescriptionFailure('noticedesc 408')).toBe('transient');
    expect(classifyDescriptionFailure('noticedesc 429')).toBe('transient');
    expect(classifyDescriptionFailure('timeout')).toBe('transient');
    expect(classifyDescriptionFailure('noticedesc 503')).toBe('transient');
    expect(classifyDescriptionFailure('fetch failed')).toBe('transient');
  });
});

describe('backfill-descriptions route', () => {
  it('a TRANSIENT failure leaves the row untouched for a retry (was: stamped "checked, empty" forever)', async () => {
    h.fetchError = 'timeout';
    const body = await (await run('mode=execute')).json();
    expect(body).toMatchObject({ deferred: 1, failed: 0, withText: 0 });
    expect(h.updates).toHaveLength(0);
    expect(h.reports).toEqual([['backfill-descriptions', 'success']]);
  });
  it('a NOT-FOUND is stamped empty', async () => {
    h.fetchError = 'noticedesc 404';
    const body = await (await run('mode=execute')).json();
    expect(body).toMatchObject({ failed: 1, deferred: 0 });
    expect(h.updates[0]).toMatchObject({ description: '' });
  });
  it('a failed backlog count is unknown (null), never 0', async () => {
    h.countError = { message: 'canceling statement due to statement timeout' };
    const body = await (await run('mode=preview')).json();
    expect(body.remaining).toBeNull();
    expect(body.remainingError).toMatch(/statement timeout/);
  });
  it('the inactive job self-reports under its own name', async () => {
    await run('mode=execute&inactive=1');
    expect(h.reports[0][0]).toBe('backfill-descriptions-inactive');
  });
});
