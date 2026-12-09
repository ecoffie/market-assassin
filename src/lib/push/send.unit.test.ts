import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { sendPushToDevices } from './send';

const { providerDispatch, refreshProviderAuth } = vi.hoisted(() => ({
  providerDispatch: vi.fn(),
  refreshProviderAuth: vi.fn(),
}));

vi.mock('./token-lease', () => ({ acquirePushTokenLease: async () => async () => {} }));
vi.mock('./apns', () => ({ apnsConfigured: () => false, sendApns: async () => [] }));
vi.mock('./fcm', () => ({
  fcmConfigured: () => true,
  sendFcm: async (tokens: string[], _message: unknown, activeTokens: (tokens: string[]) => Promise<string[]>) => {
    refreshProviderAuth();
    return (await activeTokens(tokens)).map((token) => {
      providerDispatch(token);
      return { token, ok: true, dead: false };
    });
  },
}));

describe('mobile push dispatch authorization', () => {
  it.each(['sign-out', 'reassignment', 're-registration'])(
    'does not submit the prior registration when %s occurs during provider auth',
    async (change) => {
      providerDispatch.mockClear();
      const email = 'owner@example.com';
      const device = { token: 'fixture-token', platform: 'android' as const, last_seen_at: '2029-01-01T10:00:00Z' };
      let row = { ...device, user_email: email, disabled_at: null as string | null };
      refreshProviderAuth.mockImplementationOnce(() => {
        if (change === 'sign-out') row.disabled_at = '2029-01-01T10:01:00Z';
        else if (change === 'reassignment') row.user_email = 'new-owner@example.com';
        else row = { ...row, last_seen_at: '2029-01-01T10:01:00Z' };
      });
      const fieldFilters: Record<string, unknown> = {};
      const query = {
        select: () => query,
        eq: (name: string, value: unknown) => { fieldFilters[name] = value; return query; },
        is: (name: string, value: unknown) => { fieldFilters[name] = value; return query; },
        order: () => query,
        range: async () => ({
          data: Object.entries(fieldFilters).every(([name, value]) => row[name as keyof typeof row] === value) ? [row] : [],
          error: null,
        }),
      };
      const db = { from: () => query } as unknown as SupabaseClient;
      const outcome = await sendPushToDevices(db, email, [device], { title: 'Daily alert', body: 'Fixture', url: '/app' });
      expect(providerDispatch).not.toHaveBeenCalled();
      expect(outcome).toMatchObject({ devices: 0, sent: 0 });
    },
  );
});
