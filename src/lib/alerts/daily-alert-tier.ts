/**
 * Daily-alert tier lookup (used only when DAILY_ALERT_BETA=off; see src/app/api/cron/daily-alerts/route.ts).
 *
 * Unknown is never free (2026-11-30): a lookup ERROR used to return 'free', so a database hiccup would silently move
 * paying users to the weekly fallback the day the paid-only gate is switched on. An error is now 'unknown': the
 * caller counts it and skips the user for this run without recording a send, so the next run retries.
 * A profile row that does not exist is a genuine 'free'.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type DailyAlertTier = 'free' | 'paid' | 'unknown';

/** Products that grant the paid (daily) tier. */
export const PAID_TIER_ACCESS_FLAGS = [
  'access_hunter_pro', // Alert Pro subscription
  'access_assassin_standard',
  'access_assassin_premium',
  'access_recompete',
  'access_contractor_db',
  'access_content_standard',
  'access_content_full_fix',
  'access_briefings',
] as const;

export async function getDailyAlertTier(sb: Pick<SupabaseClient, 'from'>, email: string): Promise<DailyAlertTier> {
  try {
    const { data, error } = await sb
      .from('user_profiles')
      .select(PAID_TIER_ACCESS_FLAGS.join(', '))
      .eq('email', email.toLowerCase().trim())
      .maybeSingle();
    if (error) {
      console.error('[Daily Alerts] tier lookup failed (tier unknown, user retried next run):', error.message);
      return 'unknown';
    }
    if (!data) return 'free';
    const row = data as unknown as Record<string, unknown>;
    return PAID_TIER_ACCESS_FLAGS.some((f) => row[f] === true) ? 'paid' : 'free';
  } catch (e) {
    console.error('[Daily Alerts] tier lookup threw (tier unknown, user retried next run):', e instanceof Error ? e.message : String(e));
    return 'unknown';
  }
}
