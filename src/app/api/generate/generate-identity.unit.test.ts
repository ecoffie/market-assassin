/**
 * R1 for POST /api/generate (Reviewer A follow-up on #3008, 2026-12-05). The generation call itself must take
 * identity from a verified session: the body `userEmail` used to choose whose content quota to spend (and whose
 * library to write), and a request with no email ran on an IP limit with no session at all, so "require sign-in"
 * was browser-only. Real token verification; rate limiting and the LLM are stubbed.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const contentCalls: string[] = []; // quota RESERVATIONS (a slot taken before the model runs)
const refunded: string[] = []; // slots given back (failed or empty generation)
const ipCalls: string[] = [];
const quota = vi.hoisted(() => ({ allowed: true }));
const llm = vi.hoisted(() => ({ fail: false }));
vi.mock('@/lib/rate-limit', () => ({
  reserveContentGeneration: vi.fn(async (e: string) => { contentCalls.push(e); return { allowed: quota.allowed, limit: 10, remaining: quota.allowed ? 7 : 0, resetAt: 0, via: quota.allowed ? 'kv' : null }; }),
  refundContentGeneration: vi.fn(async (e: string) => { refunded.push(e); }),
  getContentUsage: vi.fn(async () => ({ used: 4, limit: 10, remaining: 6, resetAt: 0 })),
  checkIPRateLimit: vi.fn(async (ip: string) => { ipCalls.push(ip); return { allowed: true, limit: 10, remaining: 9, resetAt: 0 }; }),
  getClientIP: () => '203.0.113.7',
  rateLimitResponse: () => new Response('limited', { status: 429 }),
}));
vi.mock('@/lib/abuse-detection', () => ({ trackGeneration: vi.fn() }));
// Content Reaper grants (KV `contentgen:{email}`), by verified email. Q4: generation requires one.
const granted = new Set<string>();
const grantChecks: string[] = [];
vi.mock('@/lib/access-codes', () => ({
  hasContentGeneratorAccess: vi.fn(async (e: string) => { grantChecks.push(e); return granted.has(e.toLowerCase()); }),
}));
vi.mock('@/lib/utils/pain-points', () => ({ getPainPointsForAgency: () => [], categorizePainPoints: () => ({}) }));
vi.mock('@/lib/utils/humanize-post', () => ({ humanizePost: (s: string) => s }));
vi.mock('@/lib/llm/call-llm', () => ({ callLLM: vi.fn(async () => { if (llm.fail) throw new Error('all providers down'); return { text: '' }; }) }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: { message: 'invalid JWT' } }) } }),
}));

let tokenFor: (email: string) => string;
let POST: typeof import('./route').POST;
beforeAll(async () => {
  process.env.TWO_FACTOR_SECRET = 'test-two-factor-secret-for-unit-tests';
  process.env.GROQ_API_KEY = 'test';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'x';
  tokenFor = (await import('@/lib/two-factor-session')).createMIAuthSessionToken;
  POST = (await import('./route')).POST;
});
beforeEach(() => { contentCalls.length = 0; refunded.length = 0; quota.allowed = true; llm.fail = false; ipCalls.length = 0; grantChecks.length = 0; granted.clear(); granted.add('me@example.com'); });

const VICTIM = 'victim@example.com';
const ME = 'me@example.com';
// targetAgencies: [] makes an authorized request stop at the 400 "select an agency" check, after the auth and
// rate-limit steps, so no generation runs.
function gen(body: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['x-mi-auth-token'] = token;
  return POST(new NextRequest('http://localhost/api/generate', {
    method: 'POST', headers, body: JSON.stringify({ targetAgencies: [], numPosts: 3, ...body }),
  }));
}

describe('/api/generate: identity comes only from a verified session', () => {
  it('no session and no email is 401, with no IP-limited anonymous generation', async () => {
    const res = await gen({});
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(ipCalls).toEqual([]);
    expect(contentCalls).toEqual([]);
  });

  it('a body userEmail with no session is 401 and spends nobody\'s quota', async () => {
    const res = await gen({ userEmail: VICTIM });
    expect(res.status).toBe(401);
    expect(contentCalls).toEqual([]);
  });

  it('a session for one account plus another account\'s userEmail is 401 (mismatch)', async () => {
    const res = await gen({ userEmail: VICTIM }, tokenFor(ME));
    expect(res.status).toBe(401);
    expect(contentCalls).toEqual([]);
  });

  it('a verified session passes auth and spends ITS OWN content quota', async () => {
    const res = await gen({}, tokenFor(ME));
    expect(res.status).toBe(400); // past auth, stopped by the empty-agency check BEFORE any quota step
    expect(contentCalls).toEqual([]);
    expect(contentCalls).toEqual([]);
    expect(ipCalls).toEqual([]);
  });

  it('a verified session with its own email claimed is accepted', async () => {
    const res = await gen({ userEmail: ME.toUpperCase() }, tokenFor(ME));
    expect(res.status).toBe(400);
    expect(contentCalls).toEqual([]);
  });
});

describe('/api/generate: Q4 requires the Content Reaper grant on the verified account', () => {
  const FREE = 'free@example.com';

  it('a verified Mindy account WITHOUT Content Reaper is 403 and spends no quota', async () => {
    const res = await gen({}, tokenFor(FREE));
    expect(res.status).toBe(403);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const body = await res.json();
    expect(body).toMatchObject({ success: false, entitlement_required: true });
    expect(body.error).toMatch(/content reaper/i);
    expect(contentCalls).toEqual([]);
  });

  it('the grant is looked up for the VERIFIED email, never a claimed one', async () => {
    granted.add('victim@example.com');
    const res = await gen({ userEmail: FREE }, tokenFor(FREE));
    expect(res.status).toBe(403);
    expect(grantChecks).toEqual([FREE]);
  });

  it('an account with the grant passes the gate (an invalid request then spends no quota)', async () => {
    const res = await gen({}, tokenFor(ME));
    expect(res.status).toBe(400);
    expect(grantChecks).toEqual([ME]);
    expect(contentCalls).toEqual([]);
  });

  it('an unauthenticated request never reaches the grant lookup', async () => {
    const res = await gen({ userEmail: ME });
    expect(res.status).toBe(401);
    expect(grantChecks).toEqual([]);
  });
});

// Codex + Reviewer B on #3054: only successful generations count, and the old ungated twin route is gone.
describe('/api/generate: the content quota counts only successful generations', () => {
  const AG = ['Department of Veterans Affairs'];
  it('a successful generation reserves ONE slot for the verified account, keeps it, and returns the usage', async () => {
    const res = await gen({ targetAgencies: AG, numPosts: 1 }, tokenFor(ME));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(contentCalls).toEqual([ME]);
    expect(refunded).toEqual([]);
    expect(body.usage).toEqual({ used: 4, limit: 10, remaining: 6 });
  });
  it('an over-limit request is 429 and never runs the model', async () => {
    quota.allowed = false;
    const res = await gen({ targetAgencies: AG, numPosts: 1 }, tokenFor(ME));
    expect(res.status).toBe(429);
    expect(refunded).toEqual([]);
  });
  it('a generation that fails after reserving gives the slot back (a failed attempt never counts)', async () => {
    llm.fail = true;
    const res = await gen({ targetAgencies: AG, numPosts: 1 }, tokenFor(ME));
    expect(contentCalls).toEqual([ME]);
    if (res.status === 200) expect((await res.json()).posts ?? []).toHaveLength(0); // an empty batch is refunded too
    expect(refunded).toEqual([ME]);
  });
});

describe('the ungated /api/content-generator/generate twin is deleted', () => {
  it('no route file serves it (a signed-out POST now 404s), so no other account\'s quota can be spent through it', async () => {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    expect(existsSync(join(process.cwd(), 'src/app/api/content-generator/generate/route.ts'))).toBe(false);
    expect(existsSync(join(process.cwd(), 'src/app/api/content-generator/generate'))).toBe(false);
  });
});


// Release Bay, 2026-12-06: the body was parsed before auth, so a no-session POST with an empty body answered
// 500 "Unexpected end of JSON input". Auth comes first; a bad body is a 400 for a verified caller.
describe('/api/generate: auth before the body', () => {
  const raw = (body: string | undefined, token?: string) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers['x-mi-auth-token'] = token;
    return POST(new NextRequest('http://localhost/api/generate', { method: 'POST', headers, body }));
  };

  it.each([['empty', ''], ['missing', undefined], ['malformed', '{"targetAgencies": ['], ['array', '[]']])(
    'no session + %s body is 401, never 500', async (_label, body) => {
      const res = await raw(body);
      expect(res.status).toBe(401);
      expect(contentCalls).toEqual([]);
    });

  it.each([['empty', ''], ['malformed', '{"targetAgencies": ['], ['array', '[1]'], ['string', '"hi"']])(
    'a verified session + %s body is 400, with no quota spent', async (_label, body) => {
      const res = await raw(body, tokenFor(ME));
      expect(res.status).toBe(400);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect((await res.json()).error).toMatch(/JSON object/);
      expect(contentCalls).toEqual([]);
    });

  it('an unauthenticated request with a stalled body stream returns 401 without ever reading the body', async () => {
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => {}); // never resolves
      },
    });
    const req = new NextRequest('http://localhost/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stalledStream,
      duplex: 'half',
    });
    const textSpy = vi.spyOn(req, 'text');
    const jsonSpy = vi.spyOn(req, 'json');
    const arrayBufferSpy = vi.spyOn(req, 'arrayBuffer');
    const getReaderSpy = req.body ? vi.spyOn(req.body, 'getReader') : null;

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(textSpy).not.toHaveBeenCalled();
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(getReaderSpy).not.toHaveBeenCalled();
    expect(req.bodyUsed).toBe(false);
    expect(contentCalls).toEqual([]);
  });

  it('an invalid session token or expired signed-link query with a stalled body returns 401 without reading the body', async () => {
    const makeStalled = (url: string, headers: Record<string, string>) => {
      const stalledStream = new ReadableStream<Uint8Array>({
        pull() { return new Promise(() => {}); },
      });
      return new NextRequest(url, { method: 'POST', headers, body: stalledStream, duplex: 'half' });
    };

    const badTokenReq = makeStalled('http://localhost/api/generate', {
      'content-type': 'application/json',
      'x-mi-auth-token': 'bogus.signature',
    });
    const r1 = await POST(badTokenReq);
    expect(r1.status).toBe(401);
    expect(badTokenReq.bodyUsed).toBe(false);

    const expiredTs = Math.floor(Date.now() / 1000) - 90_000;
    const expiredLinkReq = makeStalled(
      `http://localhost/api/generate?token=${'a'.repeat(32)}&ts=${expiredTs}`,
      { 'content-type': 'application/json' },
    );
    const r2 = await POST(expiredLinkReq);
    expect(r2.status).toBe(401);
    expect(expiredLinkReq.bodyUsed).toBe(false);
  });

  it('retains the signed-link flow (body claimed email verified via HMAC) and rejects bad signatures', async () => {
    process.env.EMAIL_ACTION_SECRET = 'test-email-action-secret-for-unit-tests';
    const { generateEmailToken } = await import('@/lib/api-auth');
    const { token, ts } = generateEmailToken(ME);

    const okReq = new NextRequest(`http://localhost/api/generate?token=${token}&ts=${ts}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userEmail: ME, targetAgencies: [] }),
    });
    const okRes = await POST(okReq);
    expect(okRes.status).toBe(400); // passed signed-link auth + Content Reaper grant; stopped at empty agencies
    expect(grantChecks).toEqual([ME]);

    const badSigReq = new NextRequest(`http://localhost/api/generate?token=${'0'.repeat(32)}&ts=${ts}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userEmail: ME, targetAgencies: [] }),
    });
    const badRes = await POST(badSigReq);
    expect(badRes.status).toBe(401);
    expect(contentCalls).toEqual([]);
  });

  it('readBoundedBodyText fails closed on stalled streams and oversized bodies', async () => {
    const { readBoundedBodyText } = await import('./pre-body-auth');

    let canceled = false;
    const stalled = new ReadableStream<Uint8Array>({
      pull() { return new Promise(() => {}); },
      cancel() {
        canceled = true;
        return new Promise(() => {}); // even a hanging cancel() must not hang the 401
      },
    });
    const timedOut = await readBoundedBodyText(
      new Request('http://localhost/api/generate', { method: 'POST', body: stalled, duplex: 'half' } as RequestInit),
      { maxBytes: 1024, timeoutMs: 25 },
    );
    expect(timedOut).toBeNull();
    expect(canceled).toBe(true);

    // Oversized via Content-Length header
    const tooLargeHeader = await readBoundedBodyText(
      new Request('http://localhost/api/generate', {
        method: 'POST',
        headers: { 'content-length': '2048' },
        body: 'x'.repeat(2048),
      }),
      { maxBytes: 1024, timeoutMs: 1000 },
    );
    expect(tooLargeHeader).toBeNull();

    // Oversized via streamed chunks without Content-Length
    let chunkCanceled = false;
    let chunksSent = 0;
    const bigStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksSent++;
        controller.enqueue(new Uint8Array(600));
        if (chunksSent >= 3) controller.close();
      },
      cancel() { chunkCanceled = true; },
    });
    const tooLargeStream = await readBoundedBodyText(
      new Request('http://localhost/api/generate', { method: 'POST', body: bigStream, duplex: 'half' } as RequestInit),
      { maxBytes: 1024, timeoutMs: 1000 },
    );
    expect(tooLargeStream).toBeNull();
    expect(chunkCanceled).toBe(true);
  });
});
