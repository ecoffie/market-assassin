/**
 * W4-1: every /api/admin/ask-mindy-review route accepts only a named admin's own session (Supabase or 2FA).
 * The shared ADMIN_PASSWORD names no person, so a label could not be attributed: it gets 403, and nothing is read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ adminAuth: vi.fn(), db: vi.fn(), rate: vi.fn() }));
vi.mock('@/lib/admin-identity', () => ({ verifyAdminAuth: h.adminAuth }));
vi.mock('@/lib/chat/eval/review-db', () => ({ supabaseReviewDb: h.db }));
vi.mock('@/lib/rate-limit', async (orig) => ({ ...(await orig<typeof import('@/lib/rate-limit')>()), checkRateLimit: h.rate }));

import { GET as queue } from './queue/route';
import { POST as labels } from './labels/route';
import { GET as exportLabels } from './export/route';

const BASE = 'https://getmindy.ai/api/admin/ask-mindy-review';
const emptyDb = () => {
  const ok = () => Promise.resolve({ data: [], error: null });
  return { evidenceAnswers: ok, answersByIds: ok, sessions: ok, questions: ok, sampleResults: ok, labels: ok, insertLabel: vi.fn(), supersede: vi.fn() };
};

const ALLOWED = { allowed: true, remaining: 5, limit: 10, resetAt: 0 };
beforeEach(() => {
  h.adminAuth.mockReset();
  h.rate.mockReset().mockResolvedValue(ALLOWED);
  h.db.mockReset().mockImplementation(emptyDb);
});

const REAL_PASSWORD = 'the-real-admin-password';
const post = (url: string, headers: Record<string, string> = {}) => new NextRequest(url, {
  method: 'POST', body: JSON.stringify({ message_id: '00000000-0000-4000-8000-000000000001', verdict: 'pass' }), headers: { 'content-type': 'application/json', ...headers },
});
/** Every route, with the password carried in the URL or in the header. */
const withPassword = (value: string) => [
  ['queue?password', () => queue(new NextRequest(`${BASE}/queue?password=${encodeURIComponent(value)}`))],
  ['labels?password', () => labels(post(`${BASE}/labels?password=${encodeURIComponent(value)}`))],
  ['export?password', () => exportLabels(new NextRequest(`${BASE}/export?password=${encodeURIComponent(value)}`))],
  ['queue header', () => queue(new NextRequest(`${BASE}/queue`, { headers: { 'x-admin-password': value } }))],
  ['labels header', () => labels(post(`${BASE}/labels`, { 'x-admin-password': value }))],
  ['export header', () => exportLabels(new NextRequest(`${BASE}/export`, { headers: { 'x-admin-password': value } }))],
] as const;

describe('ask-mindy-review routes: a password is never accepted and never compared', () => {
  it('a wrong password and the real ADMIN_PASSWORD get the byte-identical 403 on every route, in the URL and in the header', async () => {
    // verifyAdminAuth is what would tell a right password from a wrong one: it must not be reached.
    h.adminAuth.mockImplementation(async (_req, pw) => (pw === REAL_PASSWORD ? { ok: true, actorEmail: 'admin', method: 'password' } : { ok: false, actorEmail: 'admin', method: 'none' }));
    for (let i = 0; i < withPassword('x').length; i++) {
      const seen = [];
      for (const value of ['wrong-guess', REAL_PASSWORD, '', 'a'.repeat(300)]) {
        const res = await withPassword(value)[i][1]();
        seen.push({ status: res.status, body: await res.text(), cache: res.headers.get('cache-control') });
      }
      expect(seen[0].status).toBe(403);
      for (const r of seen) expect(r).toEqual(seen[0]);
    }
    expect(h.adminAuth).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
  });

  it('a password is refused even alongside a valid admin session', async () => {
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method: 'session' });
    for (const [, call] of withPassword(REAL_PASSWORD)) expect((await call()).status).toBe(403);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('without a password, verifyAdminAuth is called with no password and no 2FA override', async () => {
    h.adminAuth.mockResolvedValue({ ok: false, actorEmail: 'admin', method: 'none' });
    await queue(new NextRequest(`${BASE}/queue`, { headers: { authorization: 'Bearer jwt' } }));
    expect(h.adminAuth).toHaveBeenCalledWith(expect.anything(), null, null);
  });

  it('a result that is ok through the password path is still refused (only session / 2FA reviews)', async () => {
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'admin', method: 'password' });
    expect((await queue(new NextRequest(`${BASE}/queue`))).status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('no auth gets 401 on every route', async () => {
    h.adminAuth.mockResolvedValue({ ok: false, actorEmail: 'admin', method: 'none' });
    const res = await Promise.all([
      queue(new NextRequest(`${BASE}/queue`)), labels(post(`${BASE}/labels`)), exportLabels(new NextRequest(`${BASE}/export`)),
    ]);
    for (const r of res) expect(r.status).toBe(401);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('a signed-in admin session (or 2FA) reaches the queue and the export', async () => {
    for (const method of ['session', '2fa'] as const) {
      h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method });
      const q = await queue(new NextRequest(`${BASE}/queue`, { headers: { authorization: 'Bearer jwt' } }));
      expect(q.status).toBe(200);
      expect(await q.json()).toMatchObject({ success: true, data: { items: [] } });
      const ex = await exportLabels(new NextRequest(`${BASE}/export`, { headers: { authorization: 'Bearer jwt' } }));
      expect(ex.status).toBe(200);
      expect(await ex.json()).toEqual([]);
    }
  });
});

describe('ask-mindy-review routes: per-IP rate limit on all three', () => {
  it('429 before any auth or data read once the limit is exhausted, keyed by route and client IP', async () => {
    h.rate.mockResolvedValue({ allowed: false, remaining: 0, limit: 10, resetAt: Math.floor(Date.now() / 1000) + 30 });
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method: 'session' });
    const ip = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
    const res = await Promise.all([
      queue(new NextRequest(`${BASE}/queue`, { headers: ip })),
      labels(post(`${BASE}/labels`, ip)),
      exportLabels(new NextRequest(`${BASE}/export`, { headers: ip })),
      queue(new NextRequest(`${BASE}/queue?password=guess`, { headers: ip })),
    ]);
    for (const r of res) expect(r.status).toBe(429);
    expect(h.adminAuth).not.toHaveBeenCalled();
    expect(h.db).not.toHaveBeenCalled();
    const keys = h.rate.mock.calls.map((c) => c[0]);
    expect(keys).toEqual(expect.arrayContaining(['ask-mindy-review:queue:203.0.113.7', 'ask-mindy-review:labels:203.0.113.7', 'ask-mindy-review:export:203.0.113.7']));
    for (const c of h.rate.mock.calls) { expect(c[1]).toBeGreaterThan(0); expect(c[2]).toBe(60); }
  });

  it('a request under the limit is let through to auth', async () => {
    h.adminAuth.mockResolvedValue({ ok: false, actorEmail: 'admin', method: 'none' });
    expect((await queue(new NextRequest(`${BASE}/queue`))).status).toBe(401);
    expect(h.rate).toHaveBeenCalledTimes(1);
  });
});
