/**
 * Stored facts for the contractor pages Google is offered (src/lib/seo/index-list.ts).
 *
 * One committed file per listed contractor, src/data/contractor-facts/<slug>.json, built by
 * scripts/build-contractor-facts.ts from public USAspending and SAM.gov records. A listed page reads its
 * BigQuery-derived sections from here, so it needs no warm cache and no visitor or crawler can start a
 * BigQuery job. Every section carries the date its data runs to. A missing value is stored as null and
 * shown as "Not stated", never as zero.
 */
import type { RecentAwardRow, RollupProfile, TopAgencyRow } from '@/lib/bigquery/recipients';
import { LISTED_CONTRACTORS } from './index-list';
import type { RecompeteLink } from './recompetes';
import type { UpcomingWork } from './contractor-upcoming';

export interface PeriodTotal { start: string; end: string; obligated: number; contracts: number }

export interface AgencyNaicsRank {
  agency: string;
  naics: string;
  naicsDescription: string | null;
  obligated: number;
  rank: number;
  /** Contractors with positive net obligations in the pair, same period. */
  of: number;
}

export interface SizeFact {
  uei: string;
  legalName: string;
  /** SAM extract date. */
  asOf: string;
  primaryNaics: string | null;
  /** SAM's small-business answer for the primary NAICS. null = it depends on a special size standard, or is absent. */
  primarySmall: boolean | null;
  smallCount: number;
  notSmallCount: number;
  listedCount: number;
}

export interface CertificationFact { uei: string; checkedAt: string; held: string[] }

export interface ContractorFacts {
  recipient: RollupProfile;
  /** Newest award action in the USAspending copy these facts were built from. */
  awardsThrough: string;
  yearly: Array<{ fiscal_year: number; total_obligated: number; award_count: number }>;
  yearlyByAgency: Array<{ fiscal_year: number; awarding_agency: string; total_amount: number; award_count: number }>;
  topAgencies: TopAgencyRow[];
  topNaics: Array<{ naics_code: string; naics_description: string; total_amount: number }>;
  recentAwards: RecentAwardRow[];
  latest12: PeriodTotal;
  prior12: PeriodTotal;
  largestCustomer: { agency: string; obligated: number } | null;
  ranks: AgencyNaicsRank[];
  size: SizeFact | null;
  certifications: CertificationFact | null;
  /** The Supabase sections as they were at build time: used only when the live read fails. */
  builtOn: string;
  expiring: RecompeteLink[];
  upcoming: UpcomingWork;
}

export const RECOMPETE_MONTHS = 18;
export const MIN_SECTIONS = 5;

export type SectionName = 'last12Months' | 'sizeAndCertifications' | 'contractNumbers' | 'endingContracts' | 'ranks' | 'upcomingWork';

/** Which of the six sections hold real data. A contractor is listed only with MIN_SECTIONS or more. */
export function completeSections(f: ContractorFacts): SectionName[] {
  const has: Record<SectionName, boolean> = {
    last12Months: f.latest12.obligated > 0 && f.latest12.contracts > 0 && f.largestCustomer !== null,
    sizeAndCertifications: f.size !== null || f.certifications !== null,
    contractNumbers: f.recentAwards.length > 0 && f.recentAwards.every((a) => !!a.piid),
    endingContracts: f.expiring.length > 0,
    ranks: f.ranks.length > 0,
    upcomingWork: f.upcoming.forecasts.length + f.upcoming.notices.length > 0,
  };
  return (Object.keys(has) as SectionName[]).filter((k) => has[k]);
}

/** Percent change on the prior 12 months, or null when there is no positive base to compare with. */
export function changePct(f: Pick<ContractorFacts, 'latest12' | 'prior12'>): number | null {
  if (!(f.prior12.obligated > 0)) return null;
  return ((f.latest12.obligated - f.prior12.obligated) / f.prior12.obligated) * 100;
}

/** `iso` plus `months` calendar months, as YYYY-MM-DD. */
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** Contracts that end from today through the next RECOMPETE_MONTHS months. */
export function endingSoon(rows: readonly RecompeteLink[], today: string): RecompeteLink[] {
  const horizon = addMonths(today, RECOMPETE_MONTHS);
  return rows.filter((r) => !!r.end && r.end.slice(0, 10) >= today && r.end.slice(0, 10) <= horizon);
}

const LISTED = new Set(LISTED_CONTRACTORS.map((c) => c.slug));

/** The stored facts of a listed contractor; null for any other slug. A listed slug without a file throws. */
export async function loadContractorFacts(slug: string): Promise<ContractorFacts | null> {
  if (!LISTED.has(slug)) return null;
  const mod = (await import(`@/data/contractor-facts/${slug}.json`)) as { default: unknown };
  return mod.default as ContractorFacts;
}
