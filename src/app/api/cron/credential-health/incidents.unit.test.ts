/** credential-health on the ops alert policy: one incident per failing credential, one page, one recovery. */
import { describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { OpsIncidentRow } from '@/lib/ops/alert-incidents';

const h = vi.hoisted(() => ({
  results: [] as Array<{ credential: string; status: string; http_status: number | null; reason: string }>,
  posts: [] as Array<{ subject: string; incidentKey: string }>,
  reports: [] as unknown[][],
  plain: [] as unknown[],
  rows: new Map<string, unknown>(),
  insertBroken: false,
}));

vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true, via: 'cron_secret' }) }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async (...a: unknown[]) => { h.reports.push(a); } }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: async (a: unknown) => { h.plain.push(a); return { ok: true }; } }));
vi.mock('@/lib/ops/credential-health', async (orig) => ({
  ...(await orig<typeof import('@/lib/ops/credential-health')>()),
  runCredentialHealth: async () => h.results,
}));
vi.mock('@/lib/ops/alert-incidents-live', () => ({
  liveOpsDeps: () => ({
    now: new Date(),
    send: async (m: { subject: string; incidentKey: string }) => { h.posts.push(m); return { ok: true }; },
    store: {
      async list(source: string) { return [...h.rows.values()].filter((r) => (r as OpsIncidentRow).source === source).map((r) => ({ ...(r as object) })); },
      async insertIfAbsent(row: OpsIncidentRow) { if (h.insertBroken || h.rows.has(row.incident_key)) return false; h.rows.set(row.incident_key, { ...row }); return true; },
      async compareAndSet(key: string, v: number, patch: object) {
        const cur = h.rows.get(key) as OpsIncidentRow | undefined;
        if (!cur || cur.version !== v) return false;
        h.rows.set(key, { ...cur, ...patch });
        return true;
      },
    },
  }),
}));

const { GET } = await import('./route');
const run = () => GET(new NextRequest('http://localhost/api/cron/credential-health'));

describe('credential-health incidents', () => {
  it('fail → one page; same failure next day → silent; pass → one recovered message; watchdog marker on the note', async () => {
    h.results = [{ credential: 'sam', status: 'fail', http_status: 401, reason: 'rejected' }, { credential: 'anthropic', status: 'pass', http_status: 200, reason: 'ok' }];
    expect((await run()).status).toBe(503);
    expect(h.posts.map((p) => p.subject)).toEqual(['New: sam credential failing (401: rejected)']);
    expect(String(h.reports[0][2])).toMatch(/^\[ops-incident\] failing: sam\(401:rejected\)/);

    await run();
    expect(h.posts).toHaveLength(1);

    h.results = [{ credential: 'sam', status: 'unknown', http_status: null, reason: 'timeout' }];
    await run();
    expect(h.posts).toHaveLength(1); // unknown does not close it

    h.results = [{ credential: 'sam', status: 'pass', http_status: 200, reason: 'ok' }];
    expect((await run()).status).toBe(200);
    expect(h.posts.map((p) => p.subject)).toEqual(['New: sam credential failing (401: rejected)', 'Recovered: sam credential failing (401: rejected)']);
    expect(h.plain).toHaveLength(0); // never the old per-run alert
  });
});

describe('credential-health when the incident store rejects writes (e.g. before the lifecycle migration)', () => {
  it('sends the PLAIN alert for the unrecorded credential and writes NO watchdog marker', async () => {
    h.rows.clear(); h.posts.length = 0; h.plain.length = 0; h.reports.length = 0;
    h.insertBroken = true;
    h.results = [{ credential: 'resend', status: 'fail', http_status: 401, reason: 'rejected' }];
    expect((await run()).status).toBe(503);
    expect(h.posts).toHaveLength(0);
    expect(h.plain).toEqual([expect.objectContaining({ subject: 'Mindy credential check: 1 failing (resend)' })]);
    expect(String(h.reports[0][2])).toMatch(/^failing: resend\(401:rejected\)/);
    h.insertBroken = false;
  });
});
