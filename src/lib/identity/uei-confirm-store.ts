/**
 * Server side of "Is this your company?": read the owner's signals + memory, compute the suggestion with the shared
 * resolver, and record "Yes" / "Not us". Used only by /api/app/uei-suggest and /api/app/uei-confirm.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { UeiResolution, CompanyIdentityInput } from '@/lib/identity/uei-name-resolve';
import { addRejected, offeredUeis, signalsToInput, suggestionFrom, type Suggestion } from '@/lib/identity/uei-suggest';
import { normalizeUei } from '@/lib/identity/uei-prompt';

export interface OwnerIdentity {
  exists: boolean;
  /** The user_email key exactly as stored on the existing row (may differ in case from the session email). */
  rowKey: string | null;
  uei: string;
  rejected: string[];
  signals: { legal_name: string | null; dba: string | null; website: string | null; hq_state: string | null };
  /** False until the 20261130_uei_confirmation migration is applied (uei_rejected missing). */
  confirmColumns: boolean;
}

const MISSING_COLUMN = /column .* does not exist|42703/i;

/**
 * Case-insensitive EXACT match on user_email (Reviewer B on #2849): a Vault row saved with a mixed-case email must be
 * found, or "Not us" would INSERT a duplicate identity row. LIKE wildcards are escaped and rows are post-filtered to the
 * exact address; PostgREST's `*` wildcard cannot be escaped, so such an address falls back to an exact `.eq`.
 */
function ciPattern(email: string): string | null {
  return email.includes('*') ? null : email.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function readOwnerIdentity(sb: Pick<SupabaseClient, 'from'>, owner: string): Promise<{ ok: true; value: OwnerIdentity } | { ok: false; error: string }> {
  const base = 'user_email, uei, legal_name, dba, website, hq_state';
  const pat = ciPattern(owner);
  const read = (cols: string) => {
    const q = sb.from('user_identity_profile').select(cols);
    return (pat === null ? q.eq('user_email', owner) : q.ilike('user_email', pat)).limit(5);
  };
  let confirmColumns = true;
  let res = await read(`${base}, uei_rejected`);
  if (res.error && MISSING_COLUMN.test(`${res.error.code ?? ''} ${res.error.message}`)) {
    confirmColumns = false;
    res = await read(base);
  }
  if (res.error) return { ok: false, error: res.error.message };
  const rows = ((res.data ?? []) as unknown as Array<Record<string, unknown>>)
    .filter((r) => String(r.user_email ?? '').toLowerCase().trim() === owner.toLowerCase().trim());
  // Several case-variant rows for one person: ambiguous, so unknown (never pick one, never add another).
  if (rows.length > 1) return { ok: false, error: 'multiple identity rows for this email' };
  const row = rows[0] ?? null;
  return {
    ok: true,
    value: {
      exists: !!row,
      rowKey: row ? String(row.user_email) : null,
      uei: normalizeUei(row?.uei),
      rejected: Array.isArray(row?.uei_rejected) ? (row!.uei_rejected as string[]) : [],
      signals: {
        legal_name: (row?.legal_name as string | null) ?? null,
        dba: (row?.dba as string | null) ?? null,
        website: (row?.website as string | null) ?? null,
        hq_state: (row?.hq_state as string | null) ?? null,
      },
      confirmColumns,
    },
  };
}

export type SuggestResult = (
  | { kind: 'has_uei' }
  | { kind: 'no_signals' }
  | Suggestion
) & { resolution?: UeiResolution };

export async function computeSuggestion(
  identity: OwnerIdentity,
  email: string,
  resolve: (input: CompanyIdentityInput) => Promise<UeiResolution>,
  typedName?: string,
): Promise<SuggestResult> {
  if (identity.uei) return { kind: 'has_uei' };
  const input = signalsToInput(identity.signals, email, typedName);
  if (!input) return { kind: 'no_signals' };
  const resolution = await resolve(input);
  return { ...suggestionFrom(resolution, identity.rejected), resolution };
}

export type ConfirmOutcome =
  | { ok: true; status: 'confirmed' | 'rejected' }
  | { ok: false; status: number; error: string };

/**
 * Record the owner's answer. A confirmation means "the owner says this is them" (uei_source user_entered), the same
 * trust as typing a UEI; nothing downstream may treat it as verified ownership (Reviewer B on #2849). "Not us" is a
 * read-modify-write of uei_rejected, so two simultaneous rejects can lose one (that UEI may be offered once more).
 *
 * The UEI must be one they were actually shown (recomputed here, never trusted from the
 * client). "Yes" never overwrites an existing UEI; "Not us" is remembered. Requires the confirmation columns.
 */
export async function recordAnswer(
  sb: Pick<SupabaseClient, 'from'>,
  args: { owner: string; email: string; action: 'yes' | 'not_us'; uei: string; identity: OwnerIdentity; suggestion: SuggestResult; nowIso: string },
): Promise<ConfirmOutcome> {
  const { owner, action, identity, suggestion, nowIso } = args;
  const uei = normalizeUei(args.uei);
  if (!identity.confirmColumns) return { ok: false, status: 503, error: 'migration_pending' };
  if (identity.uei && action === 'yes') return { ok: false, status: 409, error: 'uei_already_set' };
  if (suggestion.kind === 'has_uei' || suggestion.kind === 'no_signals' || !offeredUeis(suggestion).has(uei)) {
    return { ok: false, status: 400, error: 'not_offered' };
  }
  const card = suggestion.kind === 'suggest' ? suggestion.company : suggestion.kind === 'choose' ? suggestion.companies.find((c) => c.uei.toUpperCase() === uei) : null;
  const evidence = suggestion.resolution?.candidates.find((c: { uei: string }) => c.uei.toUpperCase() === uei) ?? null;

  const patch = action === 'yes'
    ? {
        uei,
        uei_source: 'user_entered',
        uei_confirmed_at: nowIso,
        uei_evidence: { confirmed_card: card, resolver_class: suggestion.resolution?.class ?? null, resolver_reason: suggestion.resolution?.reason ?? null, candidate: evidence },
      }
    : { uei_rejected: addRejected(identity.rejected, uei) };

  if (!identity.exists) {
    const { error } = await sb.from('user_identity_profile').insert({ user_email: owner, ...patch });
    if (error) { console.error('[uei-confirm] insert failed:', error.message); return { ok: false, status: 503, error: 'not_saved' }; }
    return { ok: true, status: action === 'yes' ? 'confirmed' : 'rejected' };
  }
  // Update the row as it is actually keyed (it may differ in case from the session email).
  let q = sb.from('user_identity_profile').update(patch, { count: 'exact' }).eq('user_email', identity.rowKey ?? owner);
  // "Yes" only lands on a row that still has no UEI (a concurrent save wins; we never overwrite).
  if (action === 'yes') q = q.or('uei.is.null,uei.eq.');
  const { count, error } = await q;
  // Fixed codes to the client; the database detail is logged server-side only (Reviewer A on #2849).
  if (error) { console.error('[uei-confirm] update failed:', error.message); return { ok: false, status: 503, error: 'not_saved' }; }
  if (!count) return action === 'yes' ? { ok: false, status: 409, error: 'uei_already_set' } : { ok: false, status: 503, error: 'not_saved' };
  return { ok: true, status: action === 'yes' ? 'confirmed' : 'rejected' };
}
