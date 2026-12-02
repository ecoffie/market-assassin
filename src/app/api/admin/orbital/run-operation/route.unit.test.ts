/**
 * The run-operation route uses the same owner session as approve.
 * The admin password and the writer token never reach the hook.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const runApprovedOperation = vi.fn();
const postOperationEvidence = vi.fn();

vi.mock('@/lib/api-auth', () => ({ verifyUserSession: (...a: unknown[]) => verifyUserSession(...a) }));
vi.mock('@/lib/orbital/approved-operation', () => ({
  SYNC_GOV_BUYER_ENTITIES_ID: 'sync-gov-buyer-entities',
  runApprovedOperation: (...a: unknown[]) => runApprovedOperation(...a),
  postOperationEvidence: (...a: unknown[]) => postOperationEvidence(...a),
}));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 9, limit: 10, resetAt: 0 })),
  getClientIP: () => '1.2.3.4',
  rateLimitResponse: vi.fn(),
}));

const verifyUserSession = vi.fn();

const token = (aal: string, sub = 'user-123') => {
  const payload = Buffer.from(JSON.stringify({ aal, sub, email: 'eric@govcongiants.com' })).toString('base64url');
  return `e30.${payload}.sig`;
};

function post(headers: Record<string, string>, body: unknown) {
  return new NextRequest(new URL('https://getmindy.ai/api/admin/orbital/run-operation'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const BODY = { operationId: 'sync-gov-buyer-entities' };

beforeEach(() => {
  runApprovedOperation.mockReset();
  postOperationEvidence.mockReset();
  verifyUserSession.mockReset();
  process.env.ORBITAL_OWNER_EMAILS = 'eric@govcongiants.com';
  verifyUserSession.mockResolvedValue({ authenticated: true, email: 'eric@govcongiants.com', method: 'session', aal: null });
  runApprovedOperation.mockResolvedValue({
    ok: true,
    evidence: { operation_id: 'sync-gov-buyer-entities', approver: 'user-123', outcome: 'ok', http_status: 200, result: 'ok', params: { pull: 'entities' } },
  });
  postOperationEvidence.mockResolvedValue({ posted: false });
});

describe('POST /api/admin/orbital/run-operation', () => {
  it('rejects the admin password and the writer token before the hook', async () => {
    const { POST } = await import('./route');
    const password = await POST(post({ 'x-admin-password': 'right', authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(password.status).toBe(401);
    const writer = await POST(post({ 'x-orbital-token': 't'.repeat(40), authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(writer.status).toBe(401);
    expect(runApprovedOperation).not.toHaveBeenCalled();
  });

  it('rejects a non-owner and an aal1 session', async () => {
    const { POST } = await import('./route');
    verifyUserSession.mockResolvedValueOnce({ authenticated: true, email: 'other@example.com', aal: 'aal2' });
    expect((await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY))).status).toBe(403);
    expect((await POST(post({ authorization: `Bearer ${token('aal1')}` }, BODY))).status).toBe(403);
    expect(runApprovedOperation).not.toHaveBeenCalled();
  });

  it('rejects a client URL and calls the hook once on the happy path', async () => {
    const { POST, maxDuration } = await import('./route');
    expect(maxDuration).toBe(300);
    const extra = await POST(post({ authorization: `Bearer ${token('aal2')}` }, { operationId: 'sync-gov-buyer-entities', url: 'https://evil.example' }));
    expect(extra.status).toBe(400);
    expect(runApprovedOperation).not.toHaveBeenCalled();
    const ok = await POST(post({ authorization: `Bearer ${token('aal2')}` }, BODY));
    expect(ok.status).toBe(200);
    expect(runApprovedOperation).toHaveBeenCalledTimes(1);
    expect(runApprovedOperation.mock.calls[0]?.[0]).toBe('sync-gov-buyer-entities');
    expect(runApprovedOperation.mock.calls[0]?.[1]).toMatchObject({ email: 'eric@govcongiants.com', aal: 'aal2', id: 'user-123' });
    expect(runApprovedOperation.mock.calls[0]?.[2]).toEqual({ operationId: 'sync-gov-buyer-entities' });
    const json = await ok.json();
    expect(json.data.approver).toBe('user-123');
    expect(JSON.stringify(json)).not.toContain('eric@');
    expect(readFileSync(join(process.cwd(), 'src/app/api/admin/orbital/approve/route.ts'), 'utf8')).not.toContain('runApprovedOperation');
  });
});
