/**
 * Send one push to every active device a user has registered (mobile_push_tokens).
 * Dead tokens (uninstalled app, revoked permission) are disabled so we stop retrying them.
 *
 * Returns counts, never throws for a delivery failure — the caller decides what a 0 means.
 * A DB read error DOES throw: "couldn't read tokens" is not "user has no devices".
 */
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sendApns, apnsConfigured } from './apns';
import { sendFcm, fcmConfigured } from './fcm';
import type { PushMessage } from './types';
import { acquirePushTokenLease } from './token-lease';

interface DeviceRow { token: string; platform: 'ios' | 'android'; last_seen_at: string }

export interface UserPushOutcome {
  devices: number;
  sent: number;
  failed: number;
  disabled: number;
  errors: string[];
  /** True when at least one failed device had an uncertain transport/timeout error (provider may have accepted). */
  uncertain?: boolean;
}

const UNCERTAIN_PUSH_ERROR_RE = /timeout|timed out|abort|reset|socket|network|fetch failed|epipe|goaway/i;
export function isUncertainPushError(error: string | null | undefined): boolean {
  if (!error) return true;
  return UNCERTAIN_PUSH_ERROR_RE.test(error);
}

export function pushProvidersConfigured() {
  return { ios: apnsConfigured(), android: fcmConfigured() };
}

export async function sendPushToDevices(
  db: SupabaseClient,
  ownerEmail: string,
  devices: DeviceRow[],
  msg: PushMessage,
): Promise<UserPushOutcome> {
  const ios = apnsConfigured() ? devices.filter((device) => device.platform === 'ios').map((device) => device.token) : [];
  const android = fcmConfigured() ? devices.filter((device) => device.platform === 'android').map((device) => device.token) : [];
  const leases = new Map<string, () => Promise<void>>();
  const tokens = [...new Set([...ios, ...android])];
  await Promise.all(tokens.map(async (token) => {
    const release = await acquirePushTokenLease(token);
    if (release) leases.set(token, release);
  }));
  const unavailable = tokens.length - leases.size;
  try {
    const expected = new Map(devices.map((device) => [device.token, device]));
    const stillActive = async (tokens: string[]): Promise<string[]> => {
      const active = await fetchAllPaged<DeviceRow>(() =>
        db.from('mobile_push_tokens').select('token, platform, last_seen_at')
          .eq('user_email', ownerEmail).is('disabled_at', null).order('id'));
      const current = new Map(active.map((device) => [device.token, device]));
      return tokens.filter((token) => {
        const before = expected.get(token);
        const now = current.get(token);
        return !!now && before?.last_seen_at === now.last_seen_at && before?.platform === now.platform;
      });
    };
    // Keep every token lease until both provider calls have stopped, even if one rejects.
    const outcomes = await Promise.allSettled([
      sendApns(ios.filter((token) => leases.has(token)), msg, stillActive),
      sendFcm(android.filter((token) => leases.has(token)), msg, stillActive),
    ]);
    const results = outcomes.flatMap((outcome) => {
      if (outcome.status === 'rejected') throw outcome.reason;
      return outcome.value;
    });

    let disabled = 0;
    for (const { token, dead } of results) {
      const device = expected.get(token);
      if (!dead || !device) continue;
      const { error, count } = await db
        .from('mobile_push_tokens')
        .update({ disabled_at: new Date().toISOString(), disabled_reason: 'provider_rejected' }, { count: 'exact' })
        .eq('token', token).eq('user_email', ownerEmail).eq('last_seen_at', device.last_seen_at)
        .is('disabled_at', null);
      if (error) console.error('[push] could not disable dead token', error.message);
      else if (count === 1) disabled++;
    }

    const failedResults = results.filter((r) => !r.ok);
    return {
      devices: results.length + unavailable,
      sent: results.filter((r) => r.ok).length,
      failed: failedResults.length + unavailable,
      disabled,
      errors: [
        ...(unavailable ? ['A device registration operation is in progress or temporarily unavailable'] : []),
        ...failedResults.flatMap((result) => result.error ? [result.error] : []),
      ].slice(0, 5),
      uncertain: failedResults.some((r) => isUncertainPushError(r.error)),
    };
  } finally {
    await Promise.all([...leases.values()].map((release) => release()));
  }
}
