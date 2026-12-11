/**
 * /api/app/me exposes the per-user trial end (resolveAccessTriState source 'trial') for the account
 * menu's plan line, and null for every other source — never a guessed date. Display only.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';

const tri = vi.hoisted(() => ({ value: { level: 'free', source: 'free', trialEndsAt: null } as Record<string, unknown> }));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => null }));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => 'pro', readCreditBalance: async () => null }));
vi.mock('@/lib/access/require-pro', () => ({ isProEmail: async () => true }));
vi.mock('@/lib/mcp/payer', () => ({ resolvePayer: async () => ({ kind: 'personal' }) }));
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
});
