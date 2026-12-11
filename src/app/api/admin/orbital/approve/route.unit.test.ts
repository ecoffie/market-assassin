/**
 * Owner approval rejects the shared password and the writer token. A Supabase session is required,
 * the email must be on ORBITAL_OWNER_EMAILS, and the access token must be aal2.
 */
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aalFromAccessToken, ownerMfaOk } from '@/lib/orbital/owner-auth';
import { githubAppJwt } from '@/lib/orbital/github-app';

const verifyUserSession = vi.fn();
const loadPullForApproval = vi.fn();
const recordOwnerDecision = vi.fn();

vi.mock('@/lib/api-auth', () => ({ verifyUserSession: (...a: unknown[]) => verifyUserSession(...a) }));
vi.mock('@/lib/orbital/github-app', async () => {
  const actual = await vi.importActual<typeof import('@/lib/orbital/github-app')>('@/lib/orbital/github-app');
  return { ...actual, loadPullForApproval: (...a: unknown[]) => loadPullForApproval(...a), recordOwnerDecision: (...a: unknown[]) => recordOwnerDecision(...a) };
});
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 9, limit: 10, resetAt: 0 })),
  getClientIP: () => '1.2.3.4',
  rateLimitResponse: vi.fn(),
}));

const HEAD = 'a'.repeat(40);
const token = (aal: string) => {
  const payload = Buffer.from(JSON.stringify({ aal, email: 'eric@govcongiants.com' })).toString('base64url');
  return `e30.${payload}.sig`;
};

function post(headers: Record<string, string>, body: unknown) {
  return new NextRequest(new URL('https://getmindy.ai/api/admin/orbital/approve'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const BODY = { pr: 42, head_sha: HEAD, decision: 'approve' };

beforeEach(() => {
  verifyUserSession.mockReset();
  loadPullForApproval.mockReset();
  recordOwnerDecision.mockReset();
  process.env.ORBITAL_OWNER_EMAILS = 'eric@govcongiants.com';
  verifyUserSession.mockResolvedValue({ authenticated: true, email: 'eric@govcongiants.com', method: 'session', aal: null });
  loadPullForApproval.mockResolvedValue({ headSha: HEAD, verify: 'success' });
  recordOwnerDecision.mockResolvedValue({ ok: true, checkId: 7 });
});

describe('POST /api/admin/orbital/approve rejects the password and the writer token', () => {
  it('x-admin-password is 401 and does not read the PR or create a check', async () => {
    const { POST } = await import('./route');
    const r = await POST(post({ 'x-admin-password': 'right', authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(r.status).toBe(401);
    expect((await r.json()).message).toMatch(/admin password/);
    expect(loadPullForApproval).not.toHaveBeenCalled();
    expect(recordOwnerDecision).not.toHaveBeenCalled();
  });

  it('x-orbital-token is 401 even with an owner session', async () => {
    const { POST } = await import('./route');
    const r = await POST(post({ 'x-orbital-token': 't'.repeat(40), authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(r.status).toBe(401);
    expect((await r.json()).message).toMatch(/x-orbital-token/);
    expect(recordOwnerDecision).not.toHaveBeenCalled();
  });

  it('no session is 401; an email outside the allowlist is 403; aal1 is 403', async () => {
    const { POST } = await import('./route');
    verifyUserSession.mockResolvedValueOnce({ authenticated: false, email: null });
    expect((await POST(post({}, BODY))).status).toBe(401);
    verifyUserSession.mockResolvedValueOnce({ authenticated: true, email: 'other@example.com', aal: 'aal2' });
    expect((await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY))).status).toBe(403);
    expect((await POST(post({ authorization: `Bearer ${token('aal1')}` }, BODY))).status).toBe(403);
    expect(recordOwnerDecision).not.toHaveBeenCalled();
  });

  it('aal2 on the allowlist records the check only when the head matches and verify is green', async () => {
    const { POST } = await import('./route');
    const ok = await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(ok.status).toBe(200);
    expect((await ok.json()).message).toBe(`Owner approval by Eric via Orbital for ${HEAD}`);
    expect(recordOwnerDecision).toHaveBeenCalledWith({ pr: 42, headSha: HEAD, decision: 'approve', note: null });
    recordOwnerDecision.mockClear();
    loadPullForApproval.mockResolvedValueOnce({ headSha: 'b'.repeat(40), verify: 'success' });
    expect((await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY))).status).toBe(409);
    loadPullForApproval.mockResolvedValueOnce({ headSha: HEAD, verify: 'failure' });
    expect((await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY))).status).toBe(409);
    expect(recordOwnerDecision).not.toHaveBeenCalled();
  });

  it('a null or array JSON body is 400 and does not read the PR or create a check', async () => {
    const { POST } = await import('./route');
    for (const body of [null, [], [BODY]]) {
      const r = await POST(post({ authorization: `Bearer ${token('aal2')}` }, body));
      expect(r.status).toBe(400);
      expect((await r.json()).message).toMatch(/JSON object/);
    }
    expect(loadPullForApproval).not.toHaveBeenCalled();
    expect(recordOwnerDecision).not.toHaveBeenCalled();
  });
});

describe('MFA claim and the app JWT', () => {
  it('reads aal from the token payload and refuses anything but aal2', () => {
    expect(aalFromAccessToken(token('aal2'))).toBe('aal2');
    expect(ownerMfaOk('aal2').ok).toBe(true);
    expect(ownerMfaOk('aal1').ok).toBe(false);
    expect(ownerMfaOk(null).ok).toBe(false);
  });

  it('the app JWT is RS256 and names the app id, and does not echo the private key', () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const jwt = githubAppJwt('12345', pem, 1_700_000_000);
    expect(jwt.split('.')).toHaveLength(3);
    expect(jwt).not.toContain(pem.slice(30, 60));
    const [h, p, s] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString())).toMatchObject({ alg: 'RS256' });
    expect(JSON.parse(Buffer.from(p!, 'base64url').toString())).toMatchObject({ iss: '12345' });
    const v = createVerify('RSA-SHA256');
    v.update(`${h}.${p}`);
    expect(v.verify(publicKey, s!, 'base64url')).toBe(true);
  });
});
