// USASpending API Fetcher
// Fetches contract patterns, agency spending, and procurement trends
// API: https://api.usaspending.gov/api/v2

import { AgencyIntelligence, FetcherOptions } from '../types';
import { currentFederalFiscalYear, lastCompleteFederalFiscalYear } from '@/lib/contractor/award-history-shape';

const USASPENDING_API = 'https://api.usaspending.gov/api/v2';

/**
 * Describe ONE agency's spending from the toptier_agencies payload.
 *
 * ⚠️ `current_total_budget_authority_amount` is a GOVERNMENT-WIDE CONSTANT — the
 * denominator behind `percentage_of_total_budget_authority`. Measured live
 * 2026-09-20: exactly ONE distinct value across all 111 agencies
 * ($15,495,311,418,794.12). It is not agency-specific and it is not an outlay.
 *
 * It was previously emitted per agency as "Congressional justification outlay",
 * which stamped the same multi-trillion-dollar figure onto every agency and
 * reached 549 customer-visible opportunities (NASA shown as a $13,541.1B
 * "Congressional justification outlay" against a real ~$20.6B obligated).
 * It is NEVER emitted again. There is no agency-specific source for that claim,
 * so the correct replacement is NO CLAIM — not a better-looking number.
 *
 * `budget_authority_amount` is ALSO not obligations; it was mislabeled "Total
 * obligated" while the real `obligated_amount` sat unused in the same payload.
 * Each figure is now emitted under its own name, and a figure the payload does
 * not carry is OMITTED rather than defaulted to zero (Bug Prevention Rule #11).
 */
export function describeAgencySpending(agency: {
  obligated_amount?: number | null;
  outlay_amount?: number | null;
  budget_authority_amount?: number | null;
}): string | undefined {
  const b = (v: number | null | undefined): string | null =>
    typeof v === 'number' && Number.isFinite(v)
      ? `$${(v / 1_000_000_000).toFixed(1)}B`
      : null;

  const parts: string[] = [];
  const obligated = b(agency.obligated_amount);
  const outlay = b(agency.outlay_amount);
  const authority = b(agency.budget_authority_amount);
  if (obligated) parts.push(`Obligated: ${obligated}`);
  if (outlay) parts.push(`Outlayed: ${outlay}`);
  if (authority) parts.push(`Budget authority: ${authority}`);

  // No establishable figure → no sentence. Never a fabricated or zero-filled claim.
  return parts.length > 0 ? parts.join('. ') : undefined;
}

/**
 * Fetch agency spending patterns from USASpending
 */
export async function fetchAgencySpendingPatterns(
  options: FetcherOptions = {}
): Promise<AgencyIntelligence[]> {
  // LABEL only: toptier_agencies reports USAspending's CURRENT federal FY, so the row is named for it.
  const { fiscalYear = currentFederalFiscalYear(), limit = 200, dryRun = false } = options;

  const results: AgencyIntelligence[] = [];

  console.log(`[USASpending] Fetching agency spending patterns for FY${fiscalYear}...`);

  if (dryRun) {
    console.log('[USASpending] Dry run - would fetch spending data');
    return [];
  }

  try {
    // Fetch toptier agencies with spending data
    const response = await fetch(`${USASPENDING_API}/references/toptier_agencies/`);

    if (!response.ok) {
      throw new Error(`USASpending API error: ${response.status}`);
    }

    const data = await response.json();
    const agencies = data.results || [];

    console.log(`[USASpending] Found ${agencies.length} toptier agencies`);

    for (const agency of agencies.slice(0, limit)) {
      // Create contract pattern intelligence
      results.push({
        agency_name: agency.agency_name,
        agency_code: agency.toptier_code,
        intelligence_type: 'contract_pattern',
        title: `FY${fiscalYear} Contract Spending: ${agency.agency_name}`,
        description: describeAgencySpending(agency),
        keywords: ['spending', 'contracts', 'procurement', 'budget'],
        fiscal_year: fiscalYear,
        source_name: 'USASpending API',
        source_url: `https://www.usaspending.gov/agency/${agency.agency_slug}`,
      });
    }
  } catch (error) {
    console.error('[USASpending] Error fetching agency spending:', error);
  }

  return results;
}

/**
 * Fetch NAICS spending by agency for a specific NAICS code
 */
export async function fetchNAICSSpending(
  naicsCode: string,
  options: FetcherOptions = {}
): Promise<AgencyIntelligence[]> {
  // QUERY WINDOW (Oct 1 FY-1 .. Sep 30 FY): a spending PATTERN uses the latest COMPLETE federal FY, never the current
  // partial one (in November the current FY holds ~2 months of data and would be stored as a full year).
  const { fiscalYear = lastCompleteFederalFiscalYear(), limit = 20, dryRun = false } = options;

  const results: AgencyIntelligence[] = [];

  console.log(`[USASpending] Fetching NAICS ${naicsCode} spending for FY${fiscalYear}...`);

  if (dryRun) {
    console.log('[USASpending] Dry run - would fetch NAICS spending');
    return [];
  }

  try {
    // Use spending by award endpoint filtered by NAICS
    const response = await fetch(`${USASPENDING_API}/search/spending_by_award/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filters: {
          time_period: [
            {
              start_date: `${fiscalYear - 1}-10-01`,
              end_date: `${fiscalYear}-09-30`,
            },
          ],
          naics_codes: [naicsCode],
          award_type_codes: ['A', 'B', 'C', 'D'], // Contracts only
        },
        fields: [
          'Award ID',
          'Recipient Name',
          'Award Amount',
          'Awarding Agency',
          'Awarding Sub Agency',
          'Description',
        ],
        page: 1,
        limit: limit,
        sort: 'Award Amount',
        order: 'desc',
      }),
    });

    if (!response.ok) {
      throw new Error(`USASpending API error: ${response.status}`);
    }

    const data = await response.json();
    const awards = data.results || [];

    console.log(`[USASpending] Found ${awards.length} awards for NAICS ${naicsCode}`);

    // Group by agency
    const agencyAwards: Record<string, typeof awards> = {};
    for (const award of awards) {
      const agencyName = award['Awarding Agency'] || 'Unknown';
      if (!agencyAwards[agencyName]) {
        agencyAwards[agencyName] = [];
      }
      agencyAwards[agencyName].push(award);
    }

    // Create contract pattern for each agency
    for (const [agencyName, agencyData] of Object.entries(agencyAwards)) {
      const totalValue = agencyData.reduce((sum: number, a: Record<string, unknown>) => sum + (Number(a['Award Amount']) || 0), 0);
      const contractors = [...new Set(agencyData.map((a: Record<string, unknown>) => String(a['Recipient Name'])))];

      results.push({
        agency_name: agencyName,
        intelligence_type: 'contract_pattern',
        title: `NAICS ${naicsCode} Procurement Pattern`,
        description: `${agencyData.length} contracts totaling $${(totalValue / 1_000_000).toFixed(1)}M. Top contractors: ${contractors.slice(0, 3).join(', ')}`,
        keywords: [naicsCode, 'procurement', 'contract pattern', 'spending'],
        fiscal_year: fiscalYear,
        source_name: 'USASpending API',
        source_url: `https://www.usaspending.gov/search?naics=${naicsCode}`,
      });
    }
  } catch (error) {
    console.error('[USASpending] Error fetching NAICS spending:', error);
  }

  return results;
}

/**
 * Fetch subtier agencies for a toptier agency
 */
export async function fetchSubtierAgencies(
  toptierCode: string,
  options: FetcherOptions = {}
): Promise<AgencyIntelligence[]> {
  const { dryRun = false } = options;

  const results: AgencyIntelligence[] = [];

  console.log(`[USASpending] Fetching subtier agencies for ${toptierCode}...`);

  if (dryRun) {
    return [];
  }

  try {
    const response = await fetch(
      `${USASPENDING_API}/references/subtier_agencies/?toptier_agency=${toptierCode}`
    );

    if (!response.ok) {
      throw new Error(`USASpending API error: ${response.status}`);
    }

    const data = await response.json();
    const subtiers = data.results || [];

    console.log(`[USASpending] Found ${subtiers.length} subtier agencies`);

    for (const sub of subtiers) {
      results.push({
        agency_name: sub.subtier_agency_name,
        agency_code: sub.subtier_code,
        parent_agency: sub.toptier_agency_name,
        intelligence_type: 'contract_pattern',
        title: `${sub.subtier_agency_name} Organization`,
        description: `Subtier agency under ${sub.toptier_agency_name}`,
        source_name: 'USASpending API',
        source_url: `https://www.usaspending.gov/agency/${sub.toptier_agency_name}`,
      });
    }
  } catch (error) {
    console.error('[USASpending] Error fetching subtier agencies:', error);
  }

  return results;
}

export default {
  fetchAgencySpendingPatterns,
  fetchNAICSSpending,
  fetchSubtierAgencies,
};
