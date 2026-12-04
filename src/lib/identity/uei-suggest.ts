/**
 * "Is this your company?" (Eric's UEI-for-everyone task, 2026-11-30). Pure rules shared by the suggest/confirm routes
 * and the prompt, so they agree and are unit-tested.
 *
 * Signals come only from what the owner already gave us: the Vault legal name / DBA / website / state, and a business
 * email domain (personal mail and .gov/.mil are ignored by businessDomain()). The match itself is Agent 3's shared
 * resolver (resolveCompanyUei, cache-only against the SAM mirror); this module never builds a second matcher.
 *
 * NEVER silent: a suggestion is only ever SHOWN; nothing is saved until the owner taps "Yes, that's us". "Not us" is
 * remembered (uei_rejected) and that UEI is never offered again. UNAVAILABLE (a read failed) is unknown: no prompt,
 * never "we couldn't find you".
 */
import {
  businessDomain, hostOf, type CandidateEvidence, type CompanyIdentityInput, type UeiResolution,
} from '@/lib/identity/uei-name-resolve';

export interface IdentitySignals {
  legal_name?: string | null;
  dba?: string | null;
  website?: string | null;
  hq_state?: string | null;
}

/** Longest company name accepted from a typed statement (chat "we are X"). */
export const MAX_TYPED_NAME = 120;

/** A first-person company name the owner typed (e.g. "we are Acme" in chat), trimmed; '' when absent or unusable. */
export function cleanTypedName(raw: unknown): string {
  const v = String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return v.length >= 3 && v.length <= MAX_TYPED_NAME ? v : '';
}

/**
 * Resolver input from the owner's own profile and email, plus an optional name THEY typed about their own company
 * (source user_typed; the caller decides it was a first-person statement). null when there is nothing to match on.
 */
export function signalsToInput(profile: IdentitySignals | null, email: string, typedName?: string): CompanyIdentityInput | null {
  const names: CompanyIdentityInput['names'] = [];
  const typed = cleanTypedName(typedName);
  if (typed) names.push({ value: typed, source: 'user_typed' });
  if (profile?.legal_name?.trim()) names.push({ value: profile.legal_name.trim(), source: 'vault_legal_name' });
  if (profile?.dba?.trim()) names.push({ value: profile.dba.trim(), source: 'vault_dba' });
  const domains = [...new Set([hostOf(profile?.website), businessDomain(email)].filter((d): d is string => !!d))];
  const state = /^[A-Za-z]{2}$/.test(String(profile?.hq_state ?? '').trim()) ? String(profile?.hq_state).trim().toUpperCase() : null;
  if (!names.length && !domains.length) return null;
  return { names, domains, state };
}

/** What the card shows for a candidate (no POC emails, no other person's data). */
export interface SuggestedCompany {
  uei: string;
  legal_name: string;
  dba_name: string | null;
  city: string | null;
  state: string | null;
  registration_active: boolean;
}

export type Suggestion =
  | { kind: 'suggest'; company: SuggestedCompany }
  | { kind: 'choose'; companies: SuggestedCompany[] }
  | { kind: 'none' }
  | { kind: 'unknown'; reason: string };

/** At most this many companies in a "Pick another" list. */
export const MAX_CHOICES = 5;

const toCard = (c: CandidateEvidence): SuggestedCompany => ({
  uei: c.uei, legal_name: c.legal_name, dba_name: c.dba_name, city: c.city, state: c.state, registration_active: c.registration_active,
});

/**
 * EXACT / LIKELY with a UEI the owner has not rejected → one suggestion. AMBIGUOUS, or a rejected top match with other
 * candidates → a short "is it one of these?" list (active registrations first). NONE → nothing. UNAVAILABLE → unknown.
 */
export function suggestionFrom(resolution: UeiResolution, rejected: readonly string[]): Suggestion {
  if (resolution.class === 'UNAVAILABLE') return { kind: 'unknown', reason: resolution.reason };
  const no = new Set(rejected.map((u) => u.toUpperCase()));
  const open = resolution.candidates.filter((c) => !no.has(c.uei.toUpperCase()));
  if ((resolution.class === 'EXACT' || resolution.class === 'LIKELY') && resolution.uei && !no.has(resolution.uei.toUpperCase())) {
    const top = open.find((c) => c.uei.toUpperCase() === resolution.uei!.toUpperCase());
    if (top) return { kind: 'suggest', company: toCard(top) };
  }
  if (resolution.class === 'NONE' || !open.length) return { kind: 'none' };
  const ranked = [...open].sort((a, b) => Number(b.registration_active) - Number(a.registration_active) || a.uei.localeCompare(b.uei));
  return { kind: 'choose', companies: ranked.slice(0, MAX_CHOICES).map(toCard) };
}

/** The UEIs a confirm request may claim: only ones this owner was actually shown. */
export function offeredUeis(s: Suggestion): Set<string> {
  if (s.kind === 'suggest') return new Set([s.company.uei.toUpperCase()]);
  if (s.kind === 'choose') return new Set(s.companies.map((c) => c.uei.toUpperCase()));
  return new Set();
}

export function addRejected(existing: readonly string[] | null | undefined, uei: string): string[] {
  const u = uei.toUpperCase();
  const list = (existing ?? []).map((x) => x.toUpperCase());
  return list.includes(u) ? list : [...list, u];
}
