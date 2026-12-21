/**
 * W4-1: every /api/admin/ask-mindy-review route accepts only a named admin's own session (Supabase or 2FA).
 * The shared ADMIN_PASSWORD names no person, so a label could not be attributed: it gets 403, and nothing is read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
    for (const r of res) {
      expect(r.status).toBe(429);
      expect(r.headers.get('cache-control')).toBe('private, no-store');
      expect(r.headers.get('x-ratelimit-limit')).toBe('10');
      expect(r.headers.get('retry-after')).toBeTruthy();
      // the page reads `message`: it must be readable, and `error` stays consistent with it
      expect(await r.json()).toEqual({ success: false, message: 'Too many requests, try again shortly.', error: 'Too many requests, try again shortly.' });
    }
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

describe('ask-mindy-review routes: failure paths report the real reason (500) and never fake success', () => {
  const NOW = new Date('2031-03-15T12:00:00Z');
  const MID = '00000000-0000-4000-8000-000000000001';
  const MISSING = { message: "Could not find the table 'public.ask_mindy_answer_labels' in the schema cache" };
  const ok = <T,>(data: T[]) => () => Promise.resolve({ data, error: null });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.stubEnv('QUALITY_SAMPLE_TEST_ACCOUNTS', 'support-test@getmindy.invalid');
    vi.stubEnv('ASK_MINDY_REVIEWER_SALT', 'test-salt-0123456789abcdef');
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method: 'session' });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  /** One eligible answer (listed test account) and a db whose pieces can be overridden. */
  const dbWith = (over: Record<string, unknown> = {}) => () => ({
    evidenceAnswers: ok([{ id: MID, session_id: 's1', role: 'assistant', content: 'a', created_at: new Date(NOW.getTime() - 3_600_000).toISOString(), trace: { evidence: ['t: r'], tool_executions: [{ tool: 't' }], notices: [] } }]),
    answersByIds: ok([{ id: MID, session_id: 's1', role: 'assistant', content: 'a', created_at: new Date(NOW.getTime() - 3_600_000).toISOString(), trace: { evidence: ['t: r'], tool_executions: [{ tool: 't' }], notices: [] } }]),
    sessions: ok([{ id: 's1', user_email: 'support-test@getmindy.invalid' }]),
    questions: ok([]), sampleResults: ok([]), labels: ok([]),
    insertLabel: () => Promise.resolve({ data: { id: 5 }, error: null }),
    supersede: () => Promise.resolve({ error: null }),
    ...over,
  });
  const body = { message_id: MID, verdict: 'pass' };
  const label = () => labels(new NextRequest(`${BASE}/labels`, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

  it('missing table: queue, export and labels each return 500 with the reason', async () => {
    const missing = () => Promise.resolve({ data: null, error: MISSING });
    h.db.mockImplementation(dbWith({ labels: missing, sampleResults: missing, insertLabel: missing }));
    const q = await queue(new NextRequest(`${BASE}/queue`));
    expect(q.status).toBe(500);
    expect((await q.json()).message).toContain('Could not find the table');
    const ex = await exportLabels(new NextRequest(`${BASE}/export`));
    expect(ex.status).toBe(500);
    expect((await ex.json()).message).toMatch(/^Export unavailable: labels: Could not find the table/);
    const l = await label();
    expect(l.status).toBe(500);
    expect((await l.json()).message).toMatch(/^label not stored: Could not find the table/);
  });

  it('a db that throws (fetch failed) is a 500 with its message on all three routes', async () => {
    h.db.mockImplementation(() => { throw new Error('fetch failed'); });
    for (const res of [await queue(new NextRequest(`${BASE}/queue`)), await label(), await exportLabels(new NextRequest(`${BASE}/export`))]) {
      expect(res.status).toBe(500);
      expect((await res.json()).message).toContain('fetch failed');
    }
  });

  it('insert error: 500 "label not stored", supersede never runs', async () => {
    const supersede = vi.fn();
    h.db.mockImplementation(dbWith({ insertLabel: () => Promise.resolve({ data: null, error: { message: 'duplicate key value' } }), supersede }));
    const res = await label();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, message: 'label not stored: duplicate key value' });
    expect(supersede).not.toHaveBeenCalled();
  });

  it('supersede failure: 500 that says the label WAS stored but earlier ones were NOT superseded', async () => {
    h.db.mockImplementation(dbWith({ supersede: () => Promise.resolve({ error: { message: 'connection reset' } }) }));
    const res = await label();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ success: false, message: 'label 5 stored, but earlier labels were NOT marked superseded: connection reset' });
  });

  it('happy path 200 returns the new id; invalid JSON is 400; a missing reviewer key is 503 with nothing stored', async () => {
    const insertLabel = vi.fn(() => Promise.resolve({ data: { id: 5 }, error: null }));
    h.db.mockImplementation(dbWith({ insertLabel }));
    const okRes = await label();
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ success: true, data: { id: 5 } });
    expect((await labels(new NextRequest(`${BASE}/labels`, { method: 'POST', body: '{nope', headers: { 'content-type': 'application/json' } }))).status).toBe(400);
    insertLabel.mockClear();
    vi.stubEnv('ASK_MINDY_REVIEWER_SALT', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    expect((await label()).status).toBe(503);
    expect(insertLabel).not.toHaveBeenCalled();
  });
});

describe('ask-mindy-review routes: no-store on every response and a string verdict', () => {
  const NOW = new Date('2031-03-15T12:00:00Z');
  const MID = '00000000-0000-4000-8000-000000000001';
  const ok = <T,>(data: T[]) => () => Promise.resolve({ data, error: null });
  const msg = { id: MID, session_id: 's1', role: 'assistant', content: 'a', created_at: new Date(NOW.getTime() - 3_600_000).toISOString(), trace: { evidence: ['t: r'], tool_executions: [{ tool: 't' }], notices: [] } };
  const mk = (over: Record<string, unknown> = {}) => () => ({
    evidenceAnswers: ok([msg]), answersByIds: ok([msg]), sessions: ok([{ id: 's1', user_email: 'support-test@getmindy.invalid' }]),
    questions: ok([]), sampleResults: ok([]), labels: ok([]),
    insertLabel: () => Promise.resolve({ data: { id: 5 }, error: null }), supersede: () => Promise.resolve({ error: null }), ...over,
  });
  const label = (body: unknown, raw = false) => labels(new NextRequest(`${BASE}/labels`, { method: 'POST', body: raw ? String(body) : JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    vi.stubEnv('QUALITY_SAMPLE_TEST_ACCOUNTS', 'support-test@getmindy.invalid');
    vi.stubEnv('ASK_MINDY_REVIEWER_SALT', 'test-salt-0123456789abcdef');
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'reviewer@govcongiants.com', method: 'session' });
    h.db.mockImplementation(mk());
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

  it('every labels response carries cache-control: private, no-store (200, 400, 401, 403, 404, 422, 500)', async () => {
    const seen: number[] = [];
    const check = (r: Response) => { seen.push(r.status); expect(r.headers.get('cache-control')).toBe('private, no-store'); };
    check(await label({ message_id: MID, verdict: 'pass' }));
    check(await label('{nope', true));
    check(await label({ message_id: 'not-a-uuid', verdict: 'pass' }));
    check(await label({ message_id: '00000000-0000-4000-8000-000000000009', verdict: 'pass' })); // not in the eligible set -> 404
    check(await label({ message_id: MID, verdict: 'bogus' }));
    h.db.mockImplementation(mk({ insertLabel: () => Promise.resolve({ data: null, error: { message: 'x' } }) }));
    check(await label({ message_id: MID, verdict: 'pass' }));
    h.adminAuth.mockResolvedValue({ ok: false, actorEmail: 'admin', method: 'none' });
    check(await label({ message_id: MID, verdict: 'pass' }));
    check(await labels(new NextRequest(`${BASE}/labels?password=x`, { method: 'POST', body: '{}' })));
    expect(seen).toEqual([200, 400, 400, 404, 422, 500, 401, 403]);
  });

  it('queue and export responses (success and error) are no-store too', async () => {
    for (const res of [await queue(new NextRequest(`${BASE}/queue`)), await exportLabels(new NextRequest(`${BASE}/export`))]) {
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
    h.db.mockImplementation(mk({ labels: () => Promise.resolve({ data: null, error: { message: 'down' } }) }));
    for (const res of [await queue(new NextRequest(`${BASE}/queue`)), await exportLabels(new NextRequest(`${BASE}/export`))]) {
      expect(res.status).toBe(500);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
  });

  it('a verdict that is not a string is rejected, never coerced (["pass"] is not "pass")', async () => {
    const insertLabel = vi.fn(() => Promise.resolve({ data: { id: 5 }, error: null }));
    h.db.mockImplementation(mk({ insertLabel }));
    for (const verdict of [['pass'], { toString: 'pass' }, 1, true, null]) {
      const res = await label({ message_id: MID, verdict });
      expect(res.status).toBe(422);
    }
    expect((await (await label({ message_id: MID, verdict: ['pass'] })).json()).message).toBe('verdict must be a string');
    expect(insertLabel).not.toHaveBeenCalled();
    expect((await label({ message_id: MID, verdict: 'pass' })).status).toBe(200);
  });
});
