import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const getMemberStatus = vi.fn(async (email: string) => ({
  email,
  found: true,
  accessBriefings: true,
  accessTeam: false,
  tier: 'pro' as const,
}));
const getStripeVerification = vi.fn(async () => ({ found: false }));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: vi.fn(() => ({ ok: false })),
}));
vi.mock('@/lib/api-auth', () => ({
  getStaffRole: vi.fn(() => 'none'),
}));
vi.mock('@/lib/admin-auth', () => ({
  verifyAdminPassword: vi.fn((pw: string) => pw === 'test-admin-pw'),
}));
vi.mock('@/lib/admin/member-grants', async () => {
  const real = await vi.importActual<typeof import('@/lib/admin/member-grants')>('@/lib/admin/member-grants');
  return {
    ...real,
    getMemberStatus,
    getStripeVerification,
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/admin/members — private registry outage', () => {
  it('returns special.kind=unknown and a registry-unavailable verdict instead of the ordinary no-Stripe-payment verdict', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('MINDY_PRIVATE_ACCOUNT_REGISTRIES', '');

    const { GET } = await import('./route');
    const res = await GET(
      new NextRequest('https://getmindy.ai/api/admin/members?email=someone@example.org', {
        headers: { 'x-admin-password': 'test-admin-pw' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.special).toMatchObject({
      isSpecial: false,
      kind: 'unknown',
      label: expect.stringMatching(/registry unavailable/i),
    });
    expect(body.verdict).toMatchObject({
      level: 'warn',
      requiresReason: true,
      headline: expect.stringMatching(/registry unavailable/i),
      detail: expect.stringMatching(/cannot tell whether this is a complimentary account/i),
    });
  });

  it('returns the normal no-Stripe-payment verdict when the registry is healthy and the user is not special', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv(
      'MINDY_PRIVATE_ACCOUNT_REGISTRIES',
      JSON.stringify({
        advocates: [{ email: 'advocate@example.org', name: 'Pat' }],
        compTestimonial: ['comp@example.org'],
        internalCanaries: ['canary@example.org'],
      }),
    );

    const { GET } = await import('./route');
    const res = await GET(
      new NextRequest('https://getmindy.ai/api/admin/members?email=someone@example.org', {
        headers: { 'x-admin-password': 'test-admin-pw' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.special).toMatchObject({ isSpecial: false, kind: null });
    expect(body.verdict).toMatchObject({
      level: 'warn',
      headline: 'No Stripe payment on file',
      requiresReason: true,
    });
  });
});
