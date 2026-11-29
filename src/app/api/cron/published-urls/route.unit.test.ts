/** /api/cron/published-urls: auth first, 503 + one Slack ops alert on a broken URL, unknown never alerts. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const h = vi.hoisted(() => ({ authOk: true, check: vi.fn(), send: vi.fn(), report: vi.fn() }));

vi.mock('@/lib/cron/cron-request-auth', () => ({
  authorizeCronRequest: async () => (h.authOk ? { ok: true, via: 'cron_secret' } : { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }),
}));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: (...a: unknown[]) => h.report(...a) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: (...a: unknown[]) => h.send(...a) }));
vi.mock('@/lib/ops/published-urls', async (orig) => ({
  ...(await orig<typeof import('@/lib/ops/published-urls')>()),
  checkPublishedUrls: (...a: unknown[]) => h.check(...a),
}));

const req = (q = '') => new NextRequest(`http://localhost/api/cron/published-urls${q}`);
const r = (url: string, status: 'pass' | 'fail' | 'unknown', reason: string | null = null) => ({ url, expect: 200, status, final_status: status === 'pass' ? 200 : 404, chain: [], reason });

describe('GET /api/cron/published-urls', () => {
  beforeEach(() => { h.authOk = true; h.check.mockReset(); h.send.mockReset(); h.report.mockReset(); h.send.mockResolvedValue({ ok: true }); });

  it('rejects without the cron secret before any request', async () => {
    h.authOk = false;
    const { GET } = await import('./route');
    expect((await GET(req())).status).toBe(401);
    expect(h.check).not.toHaveBeenCalled();
  });

  it('reads the committed list and passes every URL to the checker', async () => {
    h.check.mockImplementation(async (items: Array<{ url: string }>) => items.map((i) => r(i.url, 'pass')));
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.checked).toBeGreaterThan(10);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('a broken URL → 503, one ops alert naming it, and a self-reported error', async () => {
    h.check.mockResolvedValue([r('https://getmindy.ai/trust', 'fail', 'got 404, expected 200'), r('https://getmindy.ai/', 'pass')]);
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]![0].subject).toContain('https://getmindy.ai/trust');
    expect(h.report).toHaveBeenCalledWith('published-urls', 'error', expect.stringContaining('got 404'));
  });

  it('unknown only (firewall/network) → 200, no alert', async () => {
    h.check.mockResolvedValue([r('https://getmindy.ai/blog', 'unknown', 'Vercel firewall (challenge)')]);
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).unknown).toBe(1);
    expect(h.send).not.toHaveBeenCalled();
  });

  it('test mode never alerts', async () => {
    h.check.mockResolvedValue([r('https://getmindy.ai/trust', 'fail', 'got 404, expected 200')]);
    const { GET } = await import('./route');
    const res = await GET(req('?test=true'));
    expect(res.status).toBe(503);
    expect((await res.json()).alerted).toBe('skipped_test');
    expect(h.send).not.toHaveBeenCalled();
  });
});
