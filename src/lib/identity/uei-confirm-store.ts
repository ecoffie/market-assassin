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
  uei: string;
  rejected: string[];
  signals: { legal_name: string | null; dba: string | null; website: string | null; hq_state: string | null };
  /** False until the 20261130_uei_confirmation migration is applied (uei_rejected missing). */
  confirmColumns: boolean;
}

const MISSING_COLUMN = /column .* does not exist|42703/i;

export async function readOwnerIdentity(sb: Pick<SupabaseClient, 'from'>, owner: string): Promise<{ ok: true; value: OwnerIdentity } | { ok: false; error: string }> {
  const base = 'uei, legal_name, dba, website, hq_state';
  let confirmColumns = true;
  let res = await sb.from('user_identity_profile').select(`${base}, uei_rejected`).eq('user_email', owner).maybeSingle();
  if (res.error && MISSING_COLUMN.test(`${res.error.code ?? ''} ${res.error.message}`)) {
    confirmColumns = false;
    res = await sb.from('user_identity_profile').select(base).eq('user_email', owner).maybeSingle();
  }
  if (res.error) return { ok: false, error: res.error.message };
  const row = (res.data ?? null) as Record<string, unknown> | null;
  return {
    ok: true,
    value: {
      exists: !!row,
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
 * Record the owner's answer. The UEI must be one they were actually shown (recomputed here, never trusted from the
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
    return error ? { ok: false, status: 503, error: error.message } : { ok: true, status: action === 'yes' ? 'confirmed' : 'rejected' };
  }
  let q = sb.from('user_identity_profile').update(patch, { count: 'exact' }).eq('user_email', owner);
  // "Yes" only lands on a row that still has no UEI (a concurrent save wins; we never overwrite).
  if (action === 'yes') q = q.or('uei.is.null,uei.eq.');
  const { count, error } = await q;
  if (error) return { ok: false, status: 503, error: error.message };
  if (!count) return action === 'yes' ? { ok: false, status: 409, error: 'uei_already_set' } : { ok: false, status: 503, error: 'not_saved' };
  return { ok: true, status: action === 'yes' ? 'confirmed' : 'rejected' };
}
