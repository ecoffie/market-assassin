/**
 * End-to-end server-to-guard regression for PR #2921 (Reviewer B WAKE #8):
 * Starts at a real server-side trial/entitlement source read failure in GET /api/app/me,
 * feeds the actual HTTP response into confirmSessionPlan() -> decideRepeatTrialClick(),
 * and asserts that a signed-in trialist NEVER reaches repeat checkout during a DB/KV outage.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const state = vi.hoisted(() => ({
  kvVal: null as string | null,
  kvThrow: false,
  profileRes: { data: null, error: null } as { data: Record<string, unknown> | null; error: { message: string } | null },
  notifRes: { data: null, error: null } as { data: Record<string, unknown> | null; error: { message: string } | null },
  payerKind: 'personal' as 'personal' | 'pool' | 'unavailable' | 'throw',
}));

vi.mock('@vercel/kv', () => ({
  kv: {
    get: vi.fn(async () => {
      if (state.kvThrow) throw new Error('kv connection refused');
      return state.kvVal;
    }),
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: [] }, error: null }),
      },
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'user_profiles') return state.profileRes;
            if (table === 'user_notification_settings') return state.notifRes;
            return { data: null, error: null };
          },
        }),
      }),
    }),
  }),
}));

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: () => ({ ok: true, session: { email: 'trialist@example.com' } }),
}));

vi.mock('@/lib/api-auth', () => ({
  verifyUserSession: async () => ({ authenticated: false }),
  verifyMIAccess: async () => ({ tier: 'none', email: 'trialist@example.com' }),
  getStaffRole: () => 'none',
}));

vi.mock('@/lib/access/current-plan', () => ({
  // Simulate resolvePlan degrading to 'free' during a trial-source outage (its existing contract)
  resolvePlan: async () => 'free',
  readCreditBalance: async () => 0,
}));

vi.mock('@/lib/access/require-pro', () => ({
  // Simulate isProEmail degrading to false during a trial-source outage (its existing contract)
  isProEmail: async () => false,
}));

vi.mock('@/lib/mcp/payer', () => ({
  resolvePayer: async () => {
    if (state.payerKind === 'throw') throw new Error('payer read timeout');
    return { kind: state.payerKind };
  },
}));

import { GET as getMe } from '@/app/api/app/me/route';
import { confirmSessionPlan, decideRepeatTrialClick } from './trial-repeat-guard';

function meFetch(): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const req = new NextRequest('https://getmindy.ai/api/app/me', {
      headers: init?.headers as HeadersInit,
    });
    const res = await getMe(req);
    const body = await res.json();
    return { ok: res.ok, status: res.status, json: async () => body };
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2025-01-15T12:00:00Z'));
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://example.supabase.co');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-role-test-key');
  vi.stubEnv('MINDY_TRIAL_OPEN', 'true');
  state.kvVal = null;
  state.kvThrow = false;
  state.profileRes = { data: null, error: null };
  state.notifRes = { data: null, error: null };
  state.payerKind = 'personal';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('repeat-trial guard end-to-end with /api/app/me server trial-source failures', () => {
  it('blocks checkout (fails closed to "again") when user_notification_settings trial read fails even though plan="free" & proFeatures=false', async () => {
    state.notifRes = { data: null, error: { message: 'connection timeout' } };

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBeNull();
    expect(decideRepeatTrialClick(confirmed)).toBe('again');
  });

  it('blocks checkout (fails closed to "again") when user_profiles read fails', async () => {
    state.profileRes = { data: null, error: { message: 'db unavailable' } };

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBeNull();
    expect(decideRepeatTrialClick(confirmed)).toBe('again');
  });

  it('blocks checkout (fails closed to "again") when KV briefings read throws', async () => {
    state.kvThrow = true;

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBeNull();
    expect(decideRepeatTrialClick(confirmed)).toBe('again');
  });

  it('blocks checkout (fails closed to "again") when pooled-team payer check returns unavailable or throws', async () => {
    state.payerKind = 'unavailable';
    const c1 = await confirmSessionPlan('valid-token', meFetch());
    expect(c1).toBeNull();
    expect(decideRepeatTrialClick(c1)).toBe('again');

    state.payerKind = 'throw';
    const c2 = await confirmSessionPlan('valid-token', meFetch());
    expect(c2).toBeNull();
    expect(decideRepeatTrialClick(c2)).toBe('again');
  });

  it('routes to Billing (never checkout) when an expired user_profiles.trial_ends_at coexists with a live user_notification_settings.trial_ends_at', async () => {
    state.profileRes = { data: { trial_ends_at: '2025-01-01T12:00:00Z' }, error: null };
    state.notifRes = { data: { trial_ends_at: '2025-01-25T12:00:00Z' }, error: null };

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBe('pro');
    expect(decideRepeatTrialClick(confirmed)).toBe('billing');
  });

  it('routes to Billing when user_profiles carries a paid legacy product flag even if resolvePlan degraded', async () => {
    state.profileRes = { data: { access_assassin_standard: true }, error: null };

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBe('pro');
    expect(decideRepeatTrialClick(confirmed)).toBe('billing');
  });

  it('routes to Billing (never checkout) when an active trial is found on user_notification_settings even if user_profiles errored', async () => {
    state.profileRes = { data: null, error: { message: 'profile read error' } };
    state.notifRes = { data: { trial_ends_at: '2025-01-25T12:00:00Z' }, error: null };

    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBe('pro');
    expect(decideRepeatTrialClick(confirmed)).toBe('billing');
  });

  it('allows checkout ONLY when every entitlement and trial source succeeds cleanly and confirms Free', async () => {
    const confirmed = await confirmSessionPlan('valid-token', meFetch());
    expect(confirmed).toBe('free');
    expect(decideRepeatTrialClick(confirmed)).toBe('checkout');
  });
});
