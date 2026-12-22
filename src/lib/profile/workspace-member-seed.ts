/**
 * Seed a workspace member's targeting (user_notification_settings) from the workspace
 * owner's defaults.
 *
 * The owner's default agencies are not the member's choice, so they are written as
 * 'auto_seeded' (soft ranking boost, never the hard agency filter). A list the member
 * confirmed is never overwritten — and that guard is enforced IN THE WRITE (a filter on
 * agencies_source), not only on the earlier read, so a member who confirms between our
 * read and our write keeps their list (#3588 review).
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { agenciesForDefaultsSeed } from './agencies-provenance';
import {
  isMissingAgenciesSourceColumn,
  writeAutomaticAgencies,
  type ProvenanceColumn,
} from './agencies-write-guard';

export { NOT_CONFIRMED_FILTER } from './agencies-write-guard';

const TABLE = 'user_notification_settings';

export type MemberSeedOutcome =
  | 'skipped_has_own_naics'
  | 'inserted'
  | 'updated' // settings written; agencies written or deliberately left alone
  | 'read_failed'
  | 'write_failed';

export async function seedMemberWorkspaceDefaults(
  sb: SupabaseClient,
  memberEmail: string,
  defaults: { naics_codes: string[]; target_agencies: string[] },
  now: string = new Date().toISOString(),
): Promise<MemberSeedOutcome> {
  let { data: cur, error: curErr } = await sb
    .from(TABLE)
    .select('user_email, naics_codes, agencies, agencies_source')
    .eq('user_email', memberEmail)
    .maybeSingle();
  let column: ProvenanceColumn = 'present';
  // Pre-migration column guard: without agencies_source no list can be confirmed yet.
  if (isMissingAgenciesSourceColumn(curErr)) {
    column = 'missing';
    const retry = await sb.from(TABLE).select('user_email, naics_codes, agencies').eq('user_email', memberEmail).maybeSingle();
    cur = retry.data ? { ...retry.data, agencies_source: null } : null;
    curErr = retry.error;
  }
  // A failed read is unknown, not "no row": never insert or overwrite against it.
  if (curErr) {
    console.error('[workspace] member settings query error:', curErr.message);
    return 'read_failed';
  }
  const hasOwn = Array.isArray(cur?.naics_codes) && cur!.naics_codes.length > 0;
  if (hasOwn) return 'skipped_has_own_naics'; // never clobber a tuned profile

  const settings: Record<string, unknown> = {
    naics_codes: defaults.naics_codes,
    alerts_enabled: true,
    updated_at: now,
    // briefings_enabled deliberately omitted (SEC-5b): workspace membership never grants
    // access_briefings.
  };
  const agencySeed = agenciesForDefaultsSeed(defaults.target_agencies, cur);

  if (!cur) {
    // A new row cannot be confirmed. Without the column (proved by the read) the
    // provenance is simply not recorded.
    const seed = column === 'missing' ? { agencies: agencySeed.agencies } : agencySeed;
    const { error } = await sb.from(TABLE).insert({ user_email: memberEmail, ...settings, ...(seed.agencies ? seed : {}) });
    if (error) {
      console.error('[workspace] member seed insert error:', error.message);
      return 'write_failed';
    }
    return 'inserted';
  }

  const { error: settingsErr } = await sb.from(TABLE).update(settings).eq('user_email', memberEmail);
  if (settingsErr) {
    console.error('[workspace] member seed update error:', settingsErr.message);
    return 'write_failed';
  }

  if (agencySeed.agencies) {
    // The confirmed-list guard, enforced at write time (agencies-write-guard.ts).
    const outcome = await writeAutomaticAgencies(
      sb,
      memberEmail,
      { agencies: agencySeed.agencies, agencies_source: 'auto_seeded' },
      column,
    );
    if (outcome === 'failed') return 'write_failed';
  }
  return 'updated';
}
