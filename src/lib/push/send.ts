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
  const ios = apnsConfigured() ? devices.filter((d) => d.platform === 'ios').map((d) => d.token) : [];
  const android = fcmConfigured() ? devices.filter((d) => d.platform === 'android').map((d) => d.token) : [];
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
  const [a, f] = await Promise.all([sendApns(ios, msg, stillActive), sendFcm(android, msg, stillActive)]);
  const results = [...a, ...f];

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
    devices: results.length,
    sent: results.filter((r) => r.ok).length,
    failed: failedResults.length,
    disabled,
    errors: failedResults.filter((r) => r.error).map((r) => r.error as string).slice(0, 5),
    uncertain: failedResults.some((r) => isUncertainPushError(r.error)),
  };
}
