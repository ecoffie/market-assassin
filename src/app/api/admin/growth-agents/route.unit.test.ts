/**
 * Reviewer B round 2, P1-c: an approval sends a customer email, so the agent bearer must never be able to make one.
 * `approve` needs a signed-in admin's own session (verifyAdminAuth: Supabase session or 2FA), not the shared password.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({ decide: vi.fn(), adminAuth: vi.fn() }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({}) }));
vi.mock('@/lib/stripe', () => ({ hasStripe: () => true, getStripe: () => ({}) }));
vi.mock('@/lib/growth-agents/ops', () => ({ decide: h.decide, sendReady: vi.fn(), sweep: vi.fn() }));
vi.mock('@/lib/growth-agents/metrics', () => ({ collectScorecard: vi.fn() }));
vi.mock('@/lib/admin-identity', () => ({ verifyAdminAuth: h.adminAuth }));

import { POST } from './route';

const SECRET = 'agent-secret-0123456789-abcdef';
const post = (body: unknown, auth = `Bearer ${SECRET}`) =>
  POST(new NextRequest('https://getmindy.ai/api/admin/growth-agents', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify(body),
  }));

beforeEach(() => {
  vi.stubEnv('GROWTH_AGENT_OPS_SECRET', SECRET);
  h.decide.mockReset().mockResolvedValue({ ok: true, message: 'done' });
  h.adminAuth.mockReset().mockResolvedValue({ ok: false, actorEmail: '', method: 'none' });
});
afterEach(() => vi.unstubAllEnvs());

describe('growth-agents approve is human-only', () => {
  it('the agent bearer alone cannot approve', async () => {
    const res = await post({ action: 'approve', id: 7 });
    expect(res.status).toBe(403);
    expect(h.decide).not.toHaveBeenCalled();
  });

  it('the shared admin password cannot approve either (no named person)', async () => {
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'admin', method: 'password' });
    const res = await post({ action: 'approve', id: 7 });
    expect(res.status).toBe(403);
    expect(h.decide).not.toHaveBeenCalled();
  });

  it('a signed-in admin session approves, and is recorded as the approver', async () => {
    h.adminAuth.mockResolvedValue({ ok: true, actorEmail: 'boss@example.com', method: 'session' });
    const res = await post({ action: 'approve', id: 7 }, 'Bearer user-session-jwt');
    expect(res.status).toBe(200);
    expect(h.decide).toHaveBeenCalledWith(expect.anything(), expect.anything(), 7, true, '', undefined, 'boss@example.com');
  });

  it('the agent bearer can still reject (it never sends)', async () => {
    const res = await post({ action: 'reject', id: 7, reason: 'tone' });
    expect(res.status).toBe(200);
    expect(h.decide).toHaveBeenCalledWith(expect.anything(), expect.anything(), 7, false, 'tone', undefined, undefined);
  });

  it('other actions still need the agent bearer', async () => {
    const res = await post({ action: 'reject', id: 7 }, 'Bearer wrong');
    expect(res.status).toBe(401);
  });
});
