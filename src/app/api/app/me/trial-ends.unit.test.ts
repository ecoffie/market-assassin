/**
 * /api/app/me exposes the per-user trial end (resolveAccessTriState source 'trial') for the account
 * menu's plan line, and null for every other source — never a guessed date. Display only.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';

const tri = vi.hoisted(() => ({ value: { level: 'free', source: 'free', trialEndsAt: null } as Record<string, unknown> }));
const ctx = vi.hoisted(() => ({ plan: 'pro' as string, payer: { kind: 'personal' } as { kind: string } }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => null }));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => ctx.plan, readCreditBalance: async () => null }));
vi.mock('@/lib/access/require-pro', () => ({ isProEmail: async () => true }));
vi.mock('@/lib/mcp/payer', () => ({ resolvePayer: async () => ctx.payer }));
vi.mock('@/lib/access/resolve-access', () => ({ resolveAccessTriState: async () => tri.value }));

beforeAll(() => {
  process.env.TWO_FACTOR_SECRET = 'me-trial-ends-unit-test-secret';
});

async function me() {
  const { GET } = await import('./route');
  const req = new NextRequest('https://getmindy.ai/api/app/me', {
    headers: { 'x-mi-auth-token': createMIAuthSessionToken('trial@example.com') },
  });
  const res = await GET(req);
  expect(res.status).toBe(200);
  return res.json();
}

describe('GET /api/app/me trialEndsAt', () => {
  beforeEach(() => {
    ctx.plan = 'pro';
    ctx.payer = { kind: 'personal' };
  });
  it('returns the per-user trial end when access comes from a trial', async () => {
    tri.value = { level: 'pro', source: 'trial', trialEndsAt: '2031-12-20T15:00:00.000Z' };
    expect((await me()).trialEndsAt).toBe('2031-12-20T15:00:00.000Z');
  });
  it('is null for paid (stripe) access and for unknown', async () => {
    tri.value = { level: 'pro', source: 'stripe', trialEndsAt: null };
    expect((await me()).trialEndsAt).toBeNull();
    tri.value = { level: 'unknown', source: 'unknown', trialEndsAt: null };
    expect((await me()).trialEndsAt).toBeNull();
  });
  const TRIAL = { level: 'pro', source: 'trial', trialEndsAt: '2031-12-20T15:00:00.000Z' };
  it('is null for an invited pooled Team member who still has an unexpired Pro trial', async () => {
    tri.value = TRIAL;
    ctx.plan = 'team';
    ctx.payer = { kind: 'pool' };
    const body = await me();
    expect(body.plan).toBe('team');
    expect(body.trialEndsAt).toBeNull();
  });
  it('is null for a pooled seat even when the plan did not resolve to team', async () => {
    tri.value = TRIAL;
    ctx.payer = { kind: 'pool' };
    expect((await me()).trialEndsAt).toBeNull();
  });
  it('is null for an Enterprise member who still has an unexpired Pro trial', async () => {
    tri.value = TRIAL;
    ctx.plan = 'enterprise';
    const body = await me();
    expect(body.plan).toBe('enterprise');
    expect(body.trialEndsAt).toBeNull();
  });
});
