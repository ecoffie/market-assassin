/**
 * Classification for DOE / NNSA management-and-operating (M&O) and government-owned,
 * contractor-operated (GOCO) national laboratory procurement contacts.
 *
 * Buyers at M&O-operated facilities (@ornl.gov, @srs.gov, @lbl.gov, @lanl.gov, etc.) work for
 * the prime contractor operating the facility, NOT as federal contracting officers. Genuine
 * federal DOE offices (e.g. netl.doe.gov — the lone GOGO lab — wapa.gov, sepa.doe.gov,
 * hq.doe.gov, nnsa.doe.gov) are NOT matched here and remain federal government buyers.
 *
 * Shared by the MCP tool (src/lib/gov-contacts/contact-roster.ts) and the app route
 * (src/app/api/app/federal-contacts/route.ts) for cross-surface parity (CLAUDE.md rule 9).
 */

export const MO_CONTRACTOR_ROLE_LABEL = 'M&O contractor procurement' as const;

export interface MoContractorMatch {
  label: typeof MO_CONTRACTOR_ROLE_LABEL;
  facility: string;
  domain: string;
}

/** Authoritative domain map for DOE / NNSA GOCO national laboratories and M&O sites. */
const MO_FACILITY_BY_DOMAIN: Readonly<Record<string, string>> = {
  'ornl.gov': 'Oak Ridge National Laboratory',
  'srs.gov': 'Savannah River Site',
  'srnl.doe.gov': 'Savannah River National Laboratory',
  'lbl.gov': 'Lawrence Berkeley National Laboratory',
  'y12nsc.doe.gov': 'Y-12 National Security Complex',
  'pxy12.doe.gov': 'Pantex / Y-12 National Security Complex',
  'cns.doe.gov': 'Consolidated Nuclear Security (Pantex / Y-12)',
  'fnal.gov': 'Fermi National Accelerator Laboratory',
  'rl.gov': 'Hanford Site (Richland)',
  'hanford.gov': 'Hanford Site',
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
  'pppl.gov': 'Princeton Plasma Physics Laboratory',
  'ameslab.gov': 'Ames National Laboratory',
  'kcnsc.doe.gov': 'Kansas City National Security Campus',
  'nnss.gov': 'Nevada National Security Site',
};

const MO_DOMAIN_ENTRIES = Object.entries(MO_FACILITY_BY_DOMAIN).sort((a, b) => b[0].length - a[0].length);

export function extractEmailDomain(email: string | null | undefined): string | null {
  const s = String(email ?? '').trim().toLowerCase();
  const at = s.lastIndexOf('@');
  if (at < 0 || at === s.length - 1) return null;
  const domain = s.slice(at + 1).replace(/[>\s,;]+$/g, '');
  return domain || null;
}

/**
 * Identify whether an email belongs to an M&O / GOCO contractor purchasing office.
 * Matches exact domain or subdomain (e.g. mail.ornl.gov -> ornl.gov).
 * Federal DOE domains (netl.doe.gov, wapa.gov, sepa.doe.gov, hq.doe.gov, etc.) return null.
 */
export function classifyMoContractorContact(email: string | null | undefined): MoContractorMatch | null {
  const host = extractEmailDomain(email);
  if (!host) return null;
  for (const [domain, facility] of MO_DOMAIN_ENTRIES) {
    if (host === domain || host.endsWith(`.${domain}`)) {
      return { label: MO_CONTRACTOR_ROLE_LABEL, facility, domain };
    }
  }
  return null;
}

export function moContractorNote(match: MoContractorMatch): string {
  return `Contractor-operated facility (${match.facility}): M&O prime contractor purchasing office, not a federal contracting officer.`;
}
