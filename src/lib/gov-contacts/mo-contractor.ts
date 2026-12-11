/**
 * Classification for DOE / NNSA management-and-operating (M&O) and government-owned,
 * contractor-operated (GOCO) national laboratory procurement contacts.
 *
 * Buyers at M&O-operated facilities (@ornl.gov, @lbl.gov, @lanl.gov, etc.) work for
 * the prime contractor operating the facility, NOT as federal contracting officers. Genuine
 * federal DOE offices (e.g. netl.doe.gov — the lone GOGO lab — wapa.gov, sepa.doe.gov,
 * hq.doe.gov, nnsa.doe.gov) remain federal government buyers.
 *
 * Shared DOE site domains (@srs.gov, @hanford.gov) serve BOTH federal DOE field offices
 * (Savannah River Operations Office, Richland Operations Office, Office of River Protection)
 * AND site M&O contractors (SRNS, SRMC, HMIS, CPCCo, WRPS). Per docs/agents/data-integrity.md,
 * those shared domains require corroborating metadata (office / sub_tier / title / solicitation
 * prefix) before claiming either federal or M&O contractor affiliation; inconclusive rows are
 * marked buyer_type="unknown" with a plain-words verification note.
 *
 * Shared by the MCP tool (src/lib/gov-contacts/contact-roster.ts) and the app route
 * (src/app/api/app/federal-contacts/route.ts) for cross-surface parity (CLAUDE.md rule 9).
 */

export const MO_CONTRACTOR_ROLE_LABEL = 'M&O contractor procurement' as const;

export type DoeBuyerType = 'federal_government' | 'mo_contractor' | 'unknown';

export interface MoContractorMatch {
  label: typeof MO_CONTRACTOR_ROLE_LABEL;
  facility: string;
  domain: string;
}

export interface BuyerAffiliationContext {
  contact_title?: string | null;
  office?: string | null;
  sub_tier?: string | null;
  solicitation_number?: string | null;
}

export interface BuyerAffiliationResult {
  buyerType: DoeBuyerType;
  label?: typeof MO_CONTRACTOR_ROLE_LABEL;
  facility?: string;
  domain?: string;
  note?: string;
}

/** Authoritative domain map for unambiguously contractor-operated DOE / NNSA GOCO labs and M&O facilities. */
const MO_FACILITY_BY_DOMAIN: Readonly<Record<string, string>> = {
  'ornl.gov': 'Oak Ridge National Laboratory',
  'srnl.doe.gov': 'Savannah River National Laboratory',
  'lbl.gov': 'Lawrence Berkeley National Laboratory',
  'y12nsc.doe.gov': 'Y-12 National Security Complex',
  'pxy12.doe.gov': 'Pantex / Y-12 National Security Complex',
  'cns.doe.gov': 'Consolidated Nuclear Security (Pantex / Y-12)',
  'fnal.gov': 'Fermi National Accelerator Laboratory',
  'rl.gov': 'Hanford Site (Richland)',
  'slac.stanford.edu': 'SLAC National Accelerator Laboratory',
  'inl.gov': 'Idaho National Laboratory',
  'lanl.gov': 'Los Alamos National Laboratory',
  'bnl.gov': 'Brookhaven National Laboratory',
  'nlr.gov': 'National Laboratory of the Rockies (NREL)',
  'nrel.gov': 'National Renewable Energy Laboratory',
  'anl.gov': 'Argonne National Laboratory',
  'llnl.gov': 'Lawrence Livermore National Laboratory',
  'sandia.gov': 'Sandia National Laboratories',
  'pnnl.gov': 'Pacific Northwest National Laboratory',
  'jlab.org': 'Thomas Jefferson National Accelerator Facility',
  // Jefferson Lab's legacy domain (CEBAF), still on directory rows (#3182 probe 2026-12-11).
  'cebaf.gov': 'Thomas Jefferson National Accelerator Facility',
  // Naval Nuclear Laboratory (KAPL / Bettis), operated by Fluor Marine Propulsion (#3182).
  'unnpp.gov': 'Naval Nuclear Laboratory',
  'pppl.gov': 'Princeton Plasma Physics Laboratory',
  'ameslab.gov': 'Ames National Laboratory',
  'kcnsc.doe.gov': 'Kansas City National Security Campus',
  'nnss.gov': 'Nevada National Security Site',
};

/**
 * DOE site domains shared by BOTH federal DOE oversight offices and site M&O contractors
 * (e.g. Savannah River Operations Office + SRNS/SRMC on @srs.gov; Richland Operations Office +
 * site contractors on @hanford.gov). Never blindly classified as M&O contractor without context.
 */
const SHARED_SITE_FACILITY_BY_DOMAIN: Readonly<Record<string, string>> = {
  'srs.gov': 'Savannah River Site',
  'hanford.gov': 'Hanford Site',
  // Pantex Plant: operated by CNS, while the federal NNSA Production Office uses npo.doe.gov (#3182).
  'pantex.doe.gov': 'Pantex Plant',
  // Strategic Petroleum Reserve: DOE's project office and Fluor Federal Petroleum Operations share the domain (#3182).
  'spr.doe.gov': 'Strategic Petroleum Reserve',
};

/**
 * Free-mail providers: an address there cannot establish federal (or contractor) affiliation, so it is `unknown`
 * (#3182: a yahoo.com row was labelled federal_government). Classified per row with the shared site domains (SQL
 * Partition 2), never in the confirmed-federal Partition 1.
 */
const FREE_MAIL_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com',
  'aol.com', 'icloud.com', 'me.com', 'mac.com', 'comcast.net', 'verizon.net', 'att.net', 'sbcglobal.net',
  'protonmail.com', 'proton.me',
];

const MO_DOMAIN_ENTRIES = Object.entries(MO_FACILITY_BY_DOMAIN).sort((a, b) => b[0].length - a[0].length);
const SHARED_DOMAIN_ENTRIES = Object.entries(SHARED_SITE_FACILITY_BY_DOMAIN).sort((a, b) => b[0].length - a[0].length);

/** Unambiguous DOE / NNSA M&O contractor lab domains (disjoint SQL Partition 3). */
export const UNAMBIGUOUS_MO_DOMAINS: readonly string[] = Object.keys(MO_FACILITY_BY_DOMAIN);

/** Shared DOE site domains served by both federal field offices and site M&O contractors (disjoint SQL Partition 2). */
export const SHARED_SITE_DOMAINS: readonly string[] = Object.keys(SHARED_SITE_FACILITY_BY_DOMAIN);

/** Domains classified row by row (SQL Partition 2): shared DOE site domains plus free-mail providers. */
const PER_ROW_DOMAINS: readonly string[] = [...SHARED_SITE_DOMAINS, ...FREE_MAIL_DOMAINS];

/** All M&O + per-row (shared site, free-mail) domains (excluded from SQL Partition 1). */
export const MO_AND_SHARED_DOMAINS: readonly string[] = [
  ...UNAMBIGUOUS_MO_DOMAINS,
  ...PER_ROW_DOMAINS,
];

const DOE_AGENCY_RE = /\b(?:doe|energy|nnsa|nuclear security|ferc)\b/i;
const DOE_SEARCH_RE =
  /\b(?:doe|energy|nnsa|ornl|oak ridge|savannah river|hanford|los alamos|lanl|sandia|argonne|fermilab|fnal|brookhaven|bnl|livermore|llnl|berkeley lab|lbl|idaho national|inl|pnnl|slac|nrel|nlr|y-?12)\b/i;

/** True when a directory query targets DOE / NNSA or its national labs and should partition federal staff ahead of M&O lab buyers. */
export function isDoeContactQuery(agency?: string | null, search?: string | null): boolean {
  return DOE_AGENCY_RE.test(agency || '') || DOE_SEARCH_RE.test(search || '');
}

/** PostgREST `.or()` predicate matching ONLY unambiguous M&O contractor lab email domains (Partition 3). */
export function unambiguousMoDomainOrExpr(): string {
  return UNAMBIGUOUS_MO_DOMAINS
    .flatMap((d) => [`contact_email.ilike.%@${d}`, `contact_email.ilike.%.${d}`])
    .join(',');
}

/** PostgREST `.or()` predicate matching ONLY shared DOE site domains (@srs.gov, @hanford.gov) (Partition 2). */
export function sharedSiteDomainOrExpr(): string {
  return PER_ROW_DOMAINS
    .flatMap((d) => [`contact_email.ilike.%@${d}`, `contact_email.ilike.%.${d}`])
    .join(',');
}

/**
 * PostgREST `.or()` predicate matching null emails + all domains outside MO_AND_SHARED_DOMAINS (Partition 1:
 * confirmed non-M&O / non-shared federal staff, exact disjoint complement of Partition 2 + Partition 3).
 */
export function nonMoAndSharedDomainOrExpr(): string {
  const notAll = MO_AND_SHARED_DOMAINS
    .flatMap((d) => [`contact_email.not.ilike.%@${d}`, `contact_email.not.ilike.%.${d}`])
    .join(',');
  return `contact_email.is.null,and(${notAll})`;
}

/**
 * PostgREST `.or()` predicate matching null emails + all domains outside UNAMBIGUOUS_MO_DOMAINS
 * (used by MCP supplemental federal fetch so null-email officers and confirmed federal shared-site
 * officers on @srs.gov / @hanford.gov are both preserved and then ranked by classifyDoeBuyerAffiliation).
 */
export function nonUnambiguousMoDomainOrExpr(): string {
  const notAll = UNAMBIGUOUS_MO_DOMAINS
    .flatMap((d) => [`contact_email.not.ilike.%@${d}`, `contact_email.not.ilike.%.${d}`])
    .join(',');
  return `contact_email.is.null,and(${notAll})`;
}

/** Explicit M&O contractor operator cues for shared site domains (employer-specific, not generic job titles). */
const SHARED_DOMAIN_MO_RE =
  /\b(?:savannah river nuclear solutions|srns|savannah river mission completion|srmc|savannah river national lab(?:oratory)?|srnl|battelle|hanford mission integration|hmis|central plateau cleanup|cpcco|washington river protection|wrps|bechtel|m&o|management\s+and\s+operating|consolidated nuclear security|cns|fluor federal petroleum operations|ffpo)\b/i;

/** Explicit federal DOE field-office employer cues for shared site domains (employer-specific, not generic titles like "Contract Specialist"). */
const SHARED_DOMAIN_FEDERAL_RE =
  /\b(?:savannah river operations office|richland operations office|office of river protection|office of environmental management|doe-sr|doe-rl|osdbu|osbp|office of small and disadvantaged business|nnsa production office|npo|spr project management office|strategic petroleum reserve project management office|sprpmo)\b/i;

export function extractEmailDomain(email: string | null | undefined): string | null {
  const s = String(email ?? '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 0 || at === s.length - 1) return null;
  const domain = s.slice(at + 1).replace(/[>\s,;]+$/g, '');
  return domain || null;
}

export function moContractorNote(match: Pick<MoContractorMatch, 'facility'>): string {
  return `Contractor-operated facility (${match.facility}): M&O prime contractor purchasing office, not a federal contracting officer.`;
}

export function sharedSiteNote(facility: string): string {
  return `Shared DOE site domain (${facility}) used by both federal DOE field offices and site M&O contractors — verify affiliation before treating as a federal contracting officer.`;
}

/**
 * Classify a contact's DOE buyer affiliation:
 * - Unambiguous M&O / GOCO lab domains → 'mo_contractor'
 * - Shared DOE site domains (@srs.gov, @hanford.gov):
 *   - Explicit M&O contractor cue → 'mo_contractor'
 *   - Explicit federal DOE field-office / federal CO / DOE PIID cue → 'federal_government'
 *   - Otherwise (inconclusive metadata) → 'unknown' (honest, never guessed either way)
 * - All other domains (including federal DOE: netl.doe.gov, wapa.gov, sepa.doe.gov, hq.doe.gov) → 'federal_government'
 */
export function classifyDoeBuyerAffiliation(
  email: string | null | undefined,
  ctx?: BuyerAffiliationContext,
): BuyerAffiliationResult {
  const host = extractEmailDomain(email);
  if (!host) return { buyerType: 'federal_government' };

  // A free-mail address says nothing about who employs the person (#3182).
  if (FREE_MAIL_DOMAINS.includes(host)) {
    return { buyerType: 'unknown', domain: host, note: 'Personal free-mail address: it cannot establish federal or contractor affiliation.' };
  }

  for (const [domain, facility] of MO_DOMAIN_ENTRIES) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return {
        buyerType: 'mo_contractor',
        label: MO_CONTRACTOR_ROLE_LABEL,
        facility,
        domain,
        note: moContractorNote({ facility }),
      };
    }
  }

  for (const [domain, facility] of SHARED_DOMAIN_ENTRIES) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      const hay = [ctx?.office, ctx?.sub_tier, ctx?.contact_title].filter(Boolean).join(' ');
      const hasMoCue = SHARED_DOMAIN_MO_RE.test(hay);
      const hasFedCue = SHARED_DOMAIN_FEDERAL_RE.test(hay);
      if (hasMoCue && !hasFedCue) {
        return {
          buyerType: 'mo_contractor',
          label: MO_CONTRACTOR_ROLE_LABEL,
          facility,
          domain,
          note: moContractorNote({ facility }),
        };
      }
      if (hasFedCue && !hasMoCue) {
        return { buyerType: 'federal_government', facility, domain };
      }
      return {
        buyerType: 'unknown',
        facility,
        domain,
        note: sharedSiteNote(facility),
      };
    }
  }

  return { buyerType: 'federal_government' };
}

/**
 * Convenience helper returning a MoContractorMatch only when the contact is established
 * as an M&O / GOCO contractor purchasing office.
 */
export function classifyMoContractorContact(
  email: string | null | undefined,
  ctx?: BuyerAffiliationContext,
): MoContractorMatch | null {
  const res = classifyDoeBuyerAffiliation(email, ctx);
  if (res.buyerType !== 'mo_contractor' || !res.facility || !res.domain) return null;
  return { label: MO_CONTRACTOR_ROLE_LABEL, facility: res.facility, domain: res.domain };
}

/** Sort key for federal-first ordering: confirmed federal staff -> unverified shared site -> M&O contractor. */
export function buyerTypePriority(buyerType: DoeBuyerType | undefined): number {
  if (buyerType === 'mo_contractor') return 2;
  if (buyerType === 'unknown') return 1;
  return 0;
}

/**
 * Append a null-safe PostgREST `.or()` predicate excluding only unambiguous M&O lab domains,
 * keeping null-email federal officers and confirmed shared-site federal officers recoverable.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyExcludeMoDomains<T extends { or: (expr: string) => any }>(query: T): T {
  return query.or(nonUnambiguousMoDomainOrExpr()) as T;
}
