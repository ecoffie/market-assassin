/**
 * Resolve a paying customer's UEI from what we already hold: company name, email domain, website, state
 * (Release Bay task from Eric, 2026-11-30). Only 24 of ~130 paying customers have a UEI on file, which blocks the
 * outcome loop's "you won" (#2682). Eric: "we can find their UEI by searching their company names in Mindy."
 *
 * A MATCH IS A CLAIM (docs/agents/search-and-matching.md). A name-only hit is never accepted as fact:
 *   EXACT        one ACTIVE registration whose normalized legal or DBA name equals a name the customer gave us, and
 *                that registration is corroborated (domain, or state for a Vault-entered name), and the lookup was
 *                complete (not truncated). This is the ONLY class a later write may use.
 *   LIKELY       one strong candidate that falls short of EXACT (no corroboration, not active, or found only by
 *                website). Goes to a one-tap "Is this your company?" confirm, never to a silent write.
 *   AMBIGUOUS    more than one candidate. Goes to the confirm prompt with the choices.
 *   NONE         nothing usable (no name on file, no candidate, or only a weak partial-name hit).
 *   UNAVAILABLE  a lookup failed. Unknown is never NONE: the customer is retried, not written off.
 *
 * Pure. The mirror reads (cache-first, never a live SAM call) are injected, so this is unit-tested on synthetic data.
 */
import { legalNameSearchStem } from '@/lib/contractor/legal-name-stem';
import { isRegistrationActive } from '@/lib/sam/registration-status';

export type UeiMatchClass = 'EXACT' | 'LIKELY' | 'AMBIGUOUS' | 'NONE' | 'UNAVAILABLE';

/**
 * Where a customer-side name came from. `user_typed` = the user named their own company in the app (a profile field,
 * an own-company search, "we are X" in chat). A Stripe customer name is often a PERSON, so it is weaker evidence.
 */
export type NameSource = 'vault_legal_name' | 'vault_dba' | 'user_typed' | 'stripe_customer_name';

export interface CompanyIdentityInput {
  names: Array<{ value: string; source: NameSource }>;
  /** Business email domains (personal-mail providers already removed by businessDomain()). */
  domains: string[];
  /** Two-letter state from the Vault, if any. */
  state: string | null;
}

/** The subset of a mirror registration the resolver needs (from lookupLocalEntitiesByName / ByWebsite). */
export interface MirrorEntity {
  uei: string;
  legalBusinessName: string;
  dbaName?: string;
  city?: string;
  state?: string;
  registrationStatus: string | null;
  registrationExpiry: string | null;
  entityUrl?: string;
  pocEmails: string[];
  asOf: string | null;
}

export type MirrorLookup =
  | { status: 'found'; hits: MirrorEntity[]; truncated: boolean }
  | { status: 'absent' }
  | { status: 'unavailable'; detail: string };

export interface MirrorReader {
  byName(name: string): Promise<MirrorLookup>;
  byWebsite(domain: string): Promise<MirrorLookup>;
}

export interface CandidateEvidence {
  uei: string;
  legal_name: string;
  dba_name: string | null;
  city: string | null;
  state: string | null;
  /** Which customer name matched it exactly, and on which field; null when found only by website or partial name. */
  exact_name: { source: NameSource; field: 'legal' | 'dba'; normalized: string } | null;
  found_by: Array<'name' | 'website'>;
  corroboration: Array<'domain_website' | 'domain_poc_email' | 'state'>;
  registration_active: boolean;
  registration_status: string | null;
  mirror_as_of: string | null;
}

export interface UeiResolution {
  class: UeiMatchClass;
  /** Set for EXACT and LIKELY only. */
  uei: string | null;
  reason: string;
  candidates: CandidateEvidence[];
  lookups: { name_queries: number; website_queries: number; truncated: boolean };
}

/** Providers whose domain says nothing about the company. */
const PERSONAL_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'rocketmail.com', 'outlook.com', 'hotmail.com', 'live.com',
  'msn.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'protonmail.com', 'proton.me', 'pm.me', 'gmx.com', 'gmx.us',
  'mail.com', 'comcast.net', 'att.net', 'sbcglobal.net', 'verizon.net', 'cox.net', 'charter.net', 'earthlink.net',
  'bellsouth.net', 'yandex.com', 'zoho.com', 'hey.com', 'fastmail.com', 'duck.com',
]);

/** Bare host of a URL or domain ("https://www.Acme.com/about" → "acme.com"); '' if none. */
export function hostOf(raw: string | null | undefined): string {
  let s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '');
  s = s.split(/[/?#:]/)[0] ?? '';
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(s) ? s : '';
}

/** The business domain of an email address, or null for a personal-mail provider / malformed address. */
export function businessDomain(email: string | null | undefined): string | null {
  const at = String(email ?? '').trim().toLowerCase().split('@');
  if (at.length !== 2) return null;
  const host = hostOf(at[1]);
  if (!host || PERSONAL_MAIL.has(host) || host.endsWith('.gov') || host.endsWith('.mil')) return null;
  return host;
}

/** Comparison form of a company name: legal suffix and punctuation removed, "&" read as "and", leading "the" dropped. */
export function normalizeCompanyName(name: string | null | undefined): string {
  const s = legalNameSearchStem(String(name ?? '').replace(/&/g, ' and ')).toLowerCase();
  return s.replace(/^the\s+/, '').trim();
}

const sameDomain = (a: string, b: string) => !!a && !!b && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/** A Stripe name is often a person: it may only make EXACT with DOMAIN corroboration, never state alone. */
function corroboratedFor(source: NameSource, corr: CandidateEvidence['corroboration']): boolean {
  const domain = corr.includes('domain_website') || corr.includes('domain_poc_email');
  return source === 'stripe_customer_name' ? domain : domain || corr.includes('state');
}

export async function resolveUei(input: CompanyIdentityInput, mirror: MirrorReader): Promise<UeiResolution> {
  const names = dedupeNames(input.names);
  const domains = [...new Set(input.domains.map(hostOf).filter(Boolean))];
  const state = /^[A-Za-z]{2}$/.test(String(input.state ?? '').trim()) ? String(input.state).trim().toUpperCase() : null;
  const lookups = { name_queries: 0, website_queries: 0, truncated: false };
  if (!names.length && !domains.length) return { class: 'NONE', uei: null, reason: 'no_name_or_domain_on_file', candidates: [], lookups };

  const byUei = new Map<string, { e: MirrorEntity; foundBy: Set<'name' | 'website'> }>();
  const add = (e: MirrorEntity, how: 'name' | 'website') => {
    const k = e.uei.toUpperCase();
    const cur = byUei.get(k) ?? { e, foundBy: new Set() };
    cur.foundBy.add(how);
    byUei.set(k, cur);
  };
  for (const n of names) {
    for (const q of nameQueryVariants(n.value)) {
      lookups.name_queries++;
      const r = await mirror.byName(q);
      if (r.status === 'unavailable') return { class: 'UNAVAILABLE', uei: null, reason: `name_lookup_failed: ${r.detail}`, candidates: [], lookups };
      if (r.status === 'found') { if (r.truncated) lookups.truncated = true; r.hits.forEach((h) => add(h, 'name')); }
    }
  }
  for (const d of domains) {
    lookups.website_queries++;
    const r = await mirror.byWebsite(d);
    if (r.status === 'unavailable') return { class: 'UNAVAILABLE', uei: null, reason: `website_lookup_failed: ${r.detail}`, candidates: [], lookups };
    // The website ILIKE is a prefilter: keep only registrations whose entityURL host is really this domain.
    if (r.status === 'found') { if (r.truncated) lookups.truncated = true; r.hits.filter((h) => sameDomain(hostOf(h.entityUrl), d)).forEach((h) => add(h, 'website')); }
  }

  const candidates: CandidateEvidence[] = [...byUei.values()].map(({ e, foundBy }) => {
    const legalN = normalizeCompanyName(e.legalBusinessName);
    const dbaN = normalizeCompanyName(e.dbaName);
    // Strongest customer name first, so a Vault name wins over a Stripe name on the same registration.
    const hit = names.find((n) => n.norm && (n.norm === legalN || (dbaN && n.norm === dbaN)));
    const corroboration: CandidateEvidence['corroboration'] = [];
    const site = hostOf(e.entityUrl);
    if (site && domains.some((d) => sameDomain(site, d))) corroboration.push('domain_website');
    if (e.pocEmails.some((m) => { const h = hostOf(m.split('@')[1]); return !!h && domains.some((d) => sameDomain(h, d)); })) corroboration.push('domain_poc_email');
    if (state && String(e.state ?? '').toUpperCase() === state) corroboration.push('state');
    return {
      uei: e.uei.toUpperCase(),
      legal_name: e.legalBusinessName,
      dba_name: e.dbaName ?? null,
      city: e.city ?? null,
      state: e.state ? String(e.state).toUpperCase() : null,
      exact_name: hit ? { source: hit.source, field: (hit.norm === legalN ? 'legal' : 'dba') as 'legal' | 'dba', normalized: hit.norm } : null,
      found_by: [...foundBy].sort(),
      corroboration,
      registration_active: isRegistrationActive(e.registrationStatus, e.registrationExpiry),
      registration_status: e.registrationStatus,
      mirror_as_of: e.asOf,
    };
  }).sort((a, b) => a.uei.localeCompare(b.uei));

  const out = (cls: UeiMatchClass, uei: string | null, reason: string): UeiResolution => ({ class: cls, uei, reason, candidates, lookups });
  if (!candidates.length) return out('NONE', null, 'no_candidate_in_mirror');

  const exact = candidates.filter((c) => c.exact_name);
  if (exact.length > 1) return out('AMBIGUOUS', null, 'several_exact_name_registrations');
  if (exact.length === 1) {
    const c = exact[0];
    const blockers: string[] = [];
    if (!c.registration_active) blockers.push('registration_not_active');
    if (!corroboratedFor(c.exact_name!.source, c.corroboration)) blockers.push(c.exact_name!.source === 'stripe_customer_name' ? 'stripe_name_needs_domain' : 'no_corroboration');
    // A truncated lookup may have hidden a second registration with the same name: uniqueness is not proven.
    if (lookups.truncated) blockers.push('lookup_truncated');
    // A different registration on the customer's own domain contradicts the name match.
    if (candidates.some((o) => o.uei !== c.uei && o.found_by.includes('website'))) blockers.push('domain_points_elsewhere');
    if (!blockers.length) return out('EXACT', c.uei, 'exact_name_active_corroborated');
    return out('LIKELY', c.uei, blockers.join('+'));
  }

  // No exact name. A registration whose website IS the customer's domain is one strong candidate.
  const bySite = candidates.filter((c) => c.found_by.includes('website'));
  if (bySite.length === 1) return out('LIKELY', bySite[0].uei, 'website_domain_match_without_exact_name');
  if (bySite.length > 1) return out('AMBIGUOUS', null, 'several_registrations_on_domain');
  // Only partial-name hits. Several is ambiguous; one uncorroborated partial is too weak to put in front of the customer.
  if (candidates.length > 1) return out('AMBIGUOUS', null, 'several_partial_name_candidates');
  const only = candidates[0];
  if (only.corroboration.length) return out('LIKELY', only.uei, 'single_partial_name_corroborated');
  return out('NONE', null, 'single_partial_name_uncorroborated');
}

/**
 * The mirror's whole-word filter keeps tokens in order, so "Smith & Jones" never finds "SMITH AND JONES" and the reverse.
 * Query both spellings; the exact comparison (normalizeCompanyName) already treats them as equal.
 */
export function nameQueryVariants(value: string): string[] {
  const v = value.trim();
  const out = new Set([v]);
  if (v.includes('&')) out.add(v.replace(/\s*&\s*/g, ' and '));
  if (/\band\b/i.test(v)) out.add(v.replace(/\s+and\s+/gi, ' & '));
  return [...out];
}

const SOURCE_RANK: Record<NameSource, number> = { vault_legal_name: 0, vault_dba: 1, user_typed: 2, stripe_customer_name: 3 };

function dedupeNames(names: CompanyIdentityInput['names']): Array<{ value: string; source: NameSource; norm: string }> {
  const seen = new Map<string, { value: string; source: NameSource; norm: string }>();
  for (const n of [...names].sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source])) {
    const norm = normalizeCompanyName(n.value);
    // A stem of 2 characters or fewer ("AB", "J") matches far too much to be evidence.
    if (norm.replace(/\s/g, '').length < 3 || seen.has(norm)) continue;
    seen.set(norm, { value: n.value.trim(), source: n.source, norm });
  }
  return [...seen.values()];
}

export interface WritePlanRow {
  user_email: string;
  uei: string;
  uei_source: 'inferred_name_match';
  evidence: CandidateEvidence;
}

/**
 * The later write: EXACT rows only, never a customer that already has a UEI. Sorted, so the plan hash is stable for the
 * same inputs. LIKELY and AMBIGUOUS are deliberately absent (they go to the customer's confirm prompt).
 */
export function buildWritePlan(rows: Array<{ user_email: string; existing_uei: string | null; resolution: UeiResolution }>): WritePlanRow[] {
  return rows
    .filter((r) => !String(r.existing_uei ?? '').trim() && r.resolution.class === 'EXACT' && r.resolution.uei)
    .map((r) => ({
      user_email: r.user_email.toLowerCase().trim(),
      uei: r.resolution.uei!,
      uei_source: 'inferred_name_match' as const,
      evidence: r.resolution.candidates.find((c) => c.uei === r.resolution.uei)!,
    }))
    .sort((a, b) => a.user_email.localeCompare(b.user_email));
}

/** Canonical JSON (sorted keys) so the hash does not depend on property order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}
