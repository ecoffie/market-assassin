/**
 * A searched agency is an INFERRED preference. It may be appended to a profile's agency
 * list only while that list is not customer-confirmed: a confirmed list is the hard
 * agency filter (#3506), and a search must not widen it. For a confirmed list the search
 * is still kept as signal in aggregated_profile.agencies; every reader resolves the
 * profile's agencies through profileTargetAgencies(), which ignores that signal for a
 * confirmed list. The guard is enforced in the write itself, so a list confirmed between
 * the read and the write is not touched (#3588 review).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isMissingAgenciesSourceColumn,
  writeAutomaticAgencies,
  type ProvenanceColumn,
} from './agencies-write-guard';

const TABLE = 'user_notification_settings';

export type SearchedAgencyOutcome =
  | 'appended'
  | 'signal_only_confirmed' // confirmed list: only aggregated_profile.agencies changed
  | 'confirmed_during_write' // confirmed between our read and write: signal only, list untouched
  | 'already_present'
  | 'no_settings_row'
  | 'profile_read_failed'
  | 'profile_update_failed';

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
  let column: ProvenanceColumn = 'present';
  if (isMissingAgenciesSourceColumn(error)) {
    column = 'missing';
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

  // A confirmed list is never widened: the search is kept only as signal.
  const writeSignalOnly = async (): Promise<boolean> => {
    const signal = asList(aggregated.agencies);
    if (signal.includes(value)) return true;
    const { error: sigErr } = await sb
      .from(TABLE)
      .update({ aggregated_profile: { ...aggregated, agencies: [...signal, value] }, updated_at: now })
      .eq('user_email', email);
    if (sigErr) console.error('[search-capture] profile update error:', sigErr.message);
    return !sigErr;
  };

  if (row.agencies_source === 'user_confirmed') {
    if (asList(aggregated.agencies).includes(value)) return 'already_present';
    return (await writeSignalOnly()) ? 'signal_only_confirmed' : 'profile_update_failed';
  }

  const current = asList(row.agencies);
  if (current.includes(value)) return 'already_present';
  const next = [...current, value];
  // Keep any signal that lives only in aggregated_profile.agencies.
  const signal = asList(aggregated.agencies);
  const nextSignal = [...signal, ...next.filter((a) => !signal.includes(a))];
  // agencies_source is left as it was (NULL or auto_seeded): a search is never a confirmation.
  const outcome = await writeAutomaticAgencies(
    sb,
    email,
    {
      agencies: next,
      aggregated_profile: { ...aggregated, agencies: nextSignal },
      updated_at: now,
    },
    column,
  );
  if (outcome === 'failed') return 'profile_update_failed';
  if (outcome === 'no_row') return 'no_settings_row';
  if (outcome === 'kept_confirmed') {
    // Confirmed between our read and our write: keep the search as signal only.
    return (await writeSignalOnly()) ? 'confirmed_during_write' : 'profile_update_failed';
  }
  return 'appended';
}
