/** /api/cron/credential-health: auth first, 503 + one Slack ops alert on fail, no alert on unknown or in test mode. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest, NextResponse } from 'next/server';

const h = vi.hoisted(() => ({
  authOk: true,
  results: [] as Array<{ credential: string; status: string; http_status: number | null; reason: string }>,
  run: vi.fn(),
  send: vi.fn(),
  report: vi.fn(),
  expiry: [] as Array<{ credential: string; env: string[]; last_rotated: string | null; expires_on: string | null; policy: string }>,
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({
  authorizeCronRequest: async () => (h.authOk ? { ok: true, via: 'cron_secret' } : { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }),
}));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: (...a: unknown[]) => h.report(...a) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: (...a: unknown[]) => h.send(...a) }));
vi.mock('@/lib/ops/credential-expiry', async (orig) => ({
  ...(await orig<typeof import('@/lib/ops/credential-expiry')>()),
  expiryEntries: () => h.expiry,
}));
vi.mock('@/lib/ops/credential-health', async (orig) => ({
  ...(await orig<typeof import('@/lib/ops/credential-health')>()),
  runCredentialHealth: (...a: unknown[]) => h.run(...a),
}));

const req = (q = '') => new NextRequest(`http://localhost/api/cron/credential-health${q}`);

describe('GET /api/cron/credential-health', () => {
  beforeEach(() => {
    h.authOk = true;
    h.run.mockReset(); h.send.mockReset(); h.report.mockReset();
    h.send.mockResolvedValue({ ok: true });
    h.expiry = [];
  });

  it('rejects without the cron secret before any provider call', async () => {
    h.authOk = false;
    const { GET } = await import('./route');
    expect((await GET(req())).status).toBe(401);
    expect(h.run).not.toHaveBeenCalled();
  });

  it('all pass → 200, no alert', async () => {
    h.run.mockResolvedValue([{ credential: 'anthropic', status: 'pass', http_status: 200, reason: 'ok' }]);
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).outcome).toBe('pass');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('unknown only → 200 outcome unknown, no alert', async () => {
    h.run.mockResolvedValue([{ credential: 'anthropic', status: 'unknown', http_status: null, reason: 'network_error' }]);
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect((await res.json()).outcome).toBe('unknown');
    expect(h.send).not.toHaveBeenCalled();
    expect(h.report).not.toHaveBeenCalled();
  });

  it('a failure → 503, one ops alert (Slack), and a self-reported error', async () => {
    h.run.mockResolvedValue([
      { credential: 'anthropic', status: 'pass', http_status: 200, reason: 'ok' },
      { credential: 'oauth:google', status: 'fail', http_status: 401, reason: 'invalid_client' },
    ]);
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]![0]).toMatchObject({ emailType: 'credential_health_alert' });
    expect((await res.clone().json()).alerted).toBe(true);
    expect(h.send.mock.calls[0]![0].subject).toContain('oauth:google');
    expect(h.report).toHaveBeenCalledWith('credential-health', 'error', expect.stringContaining('oauth:google(401:invalid_client)'));
  });

  it('test mode reports but never emails', async () => {
    h.run.mockResolvedValue([{ credential: 'resend', status: 'fail', http_status: 401, reason: 'rejected' }]);
    const { GET } = await import('./route');
    const res = await GET(req('?test=true'));
    expect(res.status).toBe(503);
    expect((await res.json()).alerted).toBe('skipped_test');
    expect(h.send).not.toHaveBeenCalled();
  });

  it('a failed ops alert still returns 503 (cron_job_runs is the backstop)', async () => {
    h.run.mockResolvedValue([{ credential: 'resend', status: 'fail', http_status: 401, reason: 'rejected' }]);
    h.send.mockResolvedValue({ ok: false, error: 'slack down' });
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(503);
    expect((await res.json()).alerted).toBe(false);
  });

  it('an expiry 3 days out sends one expiry reminder even when every key passes (still 200)', async () => {
    h.run.mockResolvedValue([{ credential: 'resend', status: 'pass', http_status: 200, reason: 'ok' }]);
    const in3 = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    h.expiry = [{ credential: 'resend', env: ['RESEND_API_KEY'], last_rotated: null, expires_on: in3, policy: 'x' }];
    const { GET } = await import('./route');
    const res = await GET(req());
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.expiry).toEqual([expect.objectContaining({ credential: 'resend', days_left: 3, level: 'warn' })]);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.send.mock.calls[0]![0]).toMatchObject({ emailType: 'credential_expiry_alert' });
  });
});
