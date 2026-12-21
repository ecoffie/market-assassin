/**
 * A searched agency is an INFERRED preference. It may be appended to a profile's agency
 * list only while that list is not customer-confirmed: a confirmed list is the hard
 * agency filter (#3506), and a search must not widen it. For a confirmed list the search
 * is still kept as signal in aggregated_profile.agencies (which the confirmed boundary
 * excludes). The guard is enforced in the write itself, so a list confirmed between
 * the read and the write is not touched (#3588 review).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { NOT_CONFIRMED_FILTER } from './workspace-member-seed';

const TABLE = 'user_notification_settings';

export type SearchedAgencyOutcome =
  | 'appended'
  | 'signal_only_confirmed'
  | 'already_present'
  | 'no_settings_row'
  | 'profile_read_failed'
  | 'profile_update_failed';

const missingProvenanceColumn = (e: { message?: string } | null | undefined) =>
  !!e && /agencies_source/.test(e.message || '');

function asList(v: unknown): string[] {
  return Array.isArray(v) ? v.map((x) => String(x)) : [];
}

export async function captureSearchedAgency(
  sb: SupabaseClient,
  email: string,
  value: string,
  now: string = new Date().toISOString(),
): Promise<SearchedAgencyOutcome> {
  let { data, error } = await sb
    .from(TABLE)
    .select('agencies, agencies_source, aggregated_profile')
    .eq('user_email', email)
    .maybeSingle();
  if (missingProvenanceColumn(error)) {
    const retry = await sb.from(TABLE).select('agencies, aggregated_profile').eq('user_email', email).maybeSingle();
    data = retry.data ? { ...retry.data, agencies_source: null } : null;
    error = retry.error;
  }
  if (error) {
    console.error('[search-capture] profile read error:', error.message);
    return 'profile_read_failed';
  }
  if (!data) return 'no_settings_row';

  const row = data as { agencies?: unknown; agencies_source?: string | null; aggregated_profile?: unknown };
  const aggregated = row.aggregated_profile && typeof row.aggregated_profile === 'object'
    ? row.aggregated_profile as Record<string, unknown>
    : {};

  if (row.agencies_source === 'user_confirmed') {
    const signal = asList(aggregated.agencies);
    if (signal.includes(value)) return 'already_present';
    const { error: sigErr } = await sb
      .from(TABLE)
      .update({ aggregated_profile: { ...aggregated, agencies: [...signal, value] }, updated_at: now })
      .eq('user_email', email);
    if (sigErr) {
      console.error('[search-capture] profile update error:', sigErr.message);
      return 'profile_update_failed';
    }
    return 'signal_only_confirmed';
  }

  const current = asList(row.agencies);
  if (current.includes(value)) return 'already_present';
  const next = [...current, value];
  const payload = { agencies: next, aggregated_profile: { ...aggregated, agencies: next }, updated_at: now };
  let { error: upErr } = await sb.from(TABLE).update(payload).eq('user_email', email).or(NOT_CONFIRMED_FILTER);
  if (missingProvenanceColumn(upErr)) {
    // Before the migration no list can be confirmed, so the unfiltered write is safe.
    ({ error: upErr } = await sb.from(TABLE).update(payload).eq('user_email', email));
  }
  if (upErr) {
    console.error('[search-capture] profile update error:', upErr.message);
    return 'profile_update_failed';
  }
  return 'appended';
}
