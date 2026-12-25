/**
 * IDV Contract Search Module
 * GovCon Giants - USASpending.gov API Integration
 */

import { CONTRACT_CODES, IDV_CODES } from '@/lib/usaspending/award-type-codes';
import { usaSpendingAwardingAgencyFilter } from '@/lib/usaspending/awarding-agency-filter';
import { expandUsaSpendingNaics, unrecognizedCatalogNaics } from '@/lib/usaspending/naics-filter';

const API_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';

// Award type codes: shared canonical lists (IDV vs task-order / definitive).
const TASK_ORDER_CODES = CONTRACT_CODES;

// Types
export interface IDVSearchOptions {
  naicsCode?: string;
  pscCode?: string;
  agency?: string;
  minValue?: number;
  dateFrom?: string;
  dateTo?: string;
  state?: string;
  stateFilterType?: 'recipient' | 'pop' | 'both';
  limit?: number;
  page?: number;
  /** Explicit award-type slice (Eric: drive the toggle, not the state hack). */
  searchType?: 'idv' | 'task';
}

export interface IDVContract {
  awardId: string;
  recipientName: string;
  recipientUei: string;
  awardAmount: number;
  description: string;
  startDate: string;
  endDate: string;
  /**
   * Last date to order on a base IDV ("Last Date to Order" in USASpending). spending_by_award reports End Date as
   * null for IDVs, so this is the only ordering-end date it gives for a vehicle. '' = not reported.
   */
  lastDateToOrder?: string;
  agency: string;
  subAgency: string;
  naicsCode: string;
  naicsDescription: string;
  pscCode: string;
  pscDescription: string;
  recipientState: string;
  popState: string;
  generatedId: string;
  usaSpendingUrl: string;
}

export interface IDVSearchResult {
  contracts: IDVContract[];
  totalCount: number;
  page: number;
  hasNextPage: boolean | null;
  searchType: 'idv_contracts' | 'task_orders';
  /** Present when `naicsCode` was provided: which codes ran vs which could not be resolved. */
  naicsFilter?: {
    requested: string;
    applied: string[];
    unresolved: string[];
    expandedFrom?: Array<{ requested: string; expandedTo: string[] }>;
    notQueried?: boolean;
    /** Present when USASpending returned 0 contracts and applied code(s) are not in the NAICS catalog. */
    unrecognizedCatalog?: string[];
  };
}

/**
 * Search for IDV contracts or task orders
 */
export async function searchIDVContracts(options: IDVSearchOptions = {}): Promise<IDVSearchResult> {
  const {
    naicsCode,
    pscCode,
    agency,
    minValue = 0,
    dateFrom,
    dateTo,
    state,
    stateFilterType = 'recipient',
    limit = 50,
    page = 1,
    searchType
  } = options;

  // stateFilterType 'both' = union of recipient-HQ and place-of-performance.
  // USASpending ANDs its filters, so run each side as its own request and merge
  // + dedupe by awardId (same parallel-request pattern as SAM.gov NAICS).
  if (state && stateFilterType === 'both') {
    const [recip, pop] = await Promise.all([
      searchIDVContracts({ ...options, stateFilterType: 'recipient' }),
      searchIDVContracts({ ...options, stateFilterType: 'pop' }),
    ]);
    const byId = new Map<string, IDVContract>();
    for (const c of [...recip.contracts, ...pop.contracts]) {
      const key = c.generatedId || c.awardId || `${c.recipientUei}:${c.awardAmount}`;
      const prev = byId.get(key);
      if (!prev || c.awardAmount > prev.awardAmount) byId.set(key, c);
    }
    const merged = [...byId.values()].sort((a, b) => b.awardAmount - a.awardAmount).slice(0, limit);
    const mergedNaicsFilter = recip.naicsFilter
      ? merged.length > 0
        ? {
            requested: recip.naicsFilter.requested,
            applied: recip.naicsFilter.applied,
            unresolved: recip.naicsFilter.unresolved,
            ...(recip.naicsFilter.expandedFrom ? { expandedFrom: recip.naicsFilter.expandedFrom } : {}),
            ...(recip.naicsFilter.notQueried ? { notQueried: recip.naicsFilter.notQueried } : {}),
          }
        : recip.naicsFilter
      : undefined;
    return {
      contracts: merged,
      totalCount: merged.length,
      page,
      // true only if either side said another page exists. An omitted flag stays unknown, not false.
      hasNextPage: recip.hasNextPage === true || pop.hasNextPage === true
        ? true
        : recip.hasNextPage === false && pop.hasNextPage === false
          ? false
          : null,
      searchType: recip.searchType,
      ...(mergedNaicsFilter ? { naicsFilter: mergedNaicsFilter } : {}),
    };
  }

  // Explicit searchType wins; legacy fallback = the old state+pop heuristic.
  const isTaskOrderSearch = searchType === 'task' || (!searchType && state && stateFilterType === 'pop');

  const requestBody: Record<string, unknown> = {
    filters: {
      award_type_codes: isTaskOrderSearch ? TASK_ORDER_CODES : IDV_CODES,
      award_amounts: [{ lower_bound: minValue }]
    },
    fields: [
      "Award ID",
      "Recipient Name",
      "Recipient UEI",
      "Award Amount",
      "Total Outlays",
      "Description",
      "Start Date",
      "End Date",
      "Last Date to Order",
      "Awarding Agency",
      "Awarding Sub Agency",
      "NAICS Code",
      "NAICS Description",
      "Product or Service Code",
      "Product or Service Code Description",
      "Contract Award Type",
      "Recipient State Code",
      "Place of Performance State Code",
      // generated_internal_id is the id the award API + /award/ deep link need
      // (generated_unique_award_id is null for contracts/IDVs). Request BOTH so
      // the field we read (generatedId) is the field we ask for — not silently
      // dependent on USASpending auto-including it.
      "generated_internal_id",
      "generated_unique_award_id"
    ],
    page,
    limit,
    sort: "Award Amount",
    order: "desc",
    subawards: false
  };

  const filters = requestBody.filters as Record<string, unknown>;

  // Add time period filter
  if (dateFrom || dateTo) {
    const effectiveStartDate = dateFrom || '2000-01-01';
    const effectiveEndDate = dateTo || new Date().toISOString().split('T')[0];
    filters.time_period = [{
      start_date: effectiveStartDate,
      end_date: effectiveEndDate
    }];
  }

  // Add NAICS filter - handle comma-separated codes.
  // Keep 6-digit codes exact (never collapse to 2-digit). Expand 3- and 5-digit prefixes to
  // official 4-/6-digit children: USASpending rejects lengths 3 and 5 with HTTP 400.
  const rawNaics = naicsCode?.trim() || '';
  const naicsExp = rawNaics ? expandUsaSpendingNaics(rawNaics) : null;
  if (naicsExp) {
    if (naicsExp.codes.length === 0) {
      const unresolved = naicsExp.unresolved.length > 0 ? naicsExp.unresolved : [rawNaics];
      return {
        contracts: [],
        totalCount: 0,
        page,
        hasNextPage: null,
        searchType: isTaskOrderSearch ? 'task_orders' : 'idv_contracts',
        naicsFilter: {
          requested: rawNaics,
          applied: [],
          unresolved,
          notQueried: true,
        },
      };
    }
    filters.naics_codes = { require: naicsExp.codes };
  }

  // Add PSC code filter
  if (pscCode) {
    // PSC codes are typically 4 characters (e.g., "R425", "J045", "Z2JZ")
    // The API accepts the full code or prefix for broader matching
    const cleanPsc = pscCode.trim().toUpperCase();
    // FLAT array — NOT { require: [...] }, which 422s on spending_by_award ("'R425' is not a valid
    // type (array)"; that tiered form wants an array-of-arrays). Same FM-05 bug as awards-search.ts:
    // every PSC-filtered IDV search was silently 422ing → degraded/empty. (2026-07-28.)
    filters.psc_codes = [cleanPsc];
  }

  // Add agency filter
  if (agency) {
    // Military departments (Navy/Army/Air Force) are SUB-tier agencies in USASpending; sending
    // "Department of the Navy" as toptier returns empty. Shared helper maps them to subtier.
    filters.agencies = [usaSpendingAwardingAgencyFilter(agency)];
  }

  // Add state filter
  if (state) {
    if (stateFilterType === 'pop') {
      filters.place_of_performance_locations = [{
        country: "USA",
        state: state
      }];
    } else {
      filters.recipient_locations = [{
        country: "USA",
        state: state
      }];
    }
  }

  // Make API request
  const response = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(requestBody)
  });

  if (!response.ok) {
    throw new Error(`USASpending API error: ${response.status}`);
  }

  const data = await response.json();

  // Process results
  const contracts: IDVContract[] = (data.results || []).map((c: Record<string, unknown>) => ({
    awardId: c['Award ID'] as string || '',
    recipientName: c['Recipient Name'] as string || '',
    recipientUei: c['Recipient UEI'] as string || '',
    awardAmount: parseFloat(c['Award Amount'] as string) || 0,
    description: c['Description'] as string || '',
    startDate: c['Start Date'] as string || '',
    endDate: c['End Date'] as string || '',
    lastDateToOrder: c['Last Date to Order'] as string || '',
    agency: c['Awarding Agency'] as string || '',
    subAgency: c['Awarding Sub Agency'] as string || '',
    naicsCode: c['NAICS Code'] as string || '',
    naicsDescription: c['NAICS Description'] as string || '',
    pscCode: c['Product or Service Code'] as string || '',
    pscDescription: c['Product or Service Code Description'] as string || '',
    recipientState: c['Recipient State Code'] as string || '',
    popState: c['Place of Performance State Code'] as string || '',
    // USASpending's spending_by_award returns the id as `generated_internal_id`
    // (NOT generated_unique_award_id, which is null — Eric QA: drill-down + the
    // /award/ deep link were empty). This id powers the award-detail drill-down.
    generatedId: (c['generated_internal_id'] || c['generated_unique_award_id'] || '') as string,
    usaSpendingUrl: (c['generated_internal_id'] || c['generated_unique_award_id'])
      ? `https://www.usaspending.gov/award/${c['generated_internal_id'] || c['generated_unique_award_id']}`
      : `https://www.usaspending.gov/keyword_search/${encodeURIComponent(c['Award ID'] as string || '')}`
  }));

  const unrecognizedCatalog = contracts.length === 0 && naicsExp && naicsExp.codes.length > 0
    ? unrecognizedCatalogNaics(naicsExp.codes)
    : [];

  return {
    contracts,
    // Page length only. spending_by_award has no total; callers must use hasNextPage, not this number.
    totalCount: contracts.length,
    page,
    // Missing page_metadata.hasNext is unknown. false is only the API's own false.
    hasNextPage: typeof data.page_metadata?.hasNext === 'boolean' ? data.page_metadata.hasNext : null,
    searchType: isTaskOrderSearch ? 'task_orders' : 'idv_contracts',
    ...(naicsExp
      ? {
          naicsFilter: {
            requested: rawNaics,
            applied: naicsExp.codes,
            unresolved: naicsExp.unresolved,
            ...(naicsExp.expandedFrom.length ? { expandedFrom: naicsExp.expandedFrom } : {}),
            ...(unrecognizedCatalog.length ? { unrecognizedCatalog } : {}),
          },
        }
      : {}),
  };
}

/**
 * Search by contractor headquarters state
 */
export async function searchByContractorState(state: string, options: Omit<IDVSearchOptions, 'state' | 'stateFilterType'> = {}) {
  return searchIDVContracts({ ...options, state, stateFilterType: 'recipient' });
}

/**
 * Search by work location (place of performance)
 */
export async function searchByWorkLocation(state: string, options: Omit<IDVSearchOptions, 'state' | 'stateFilterType'> = {}) {
  return searchIDVContracts({ ...options, state, stateFilterType: 'pop' });
}

/**
 * List of federal agencies
 */
export const AGENCIES = [
  "Department of Defense",
  "Department of Health and Human Services",
  "Department of Homeland Security",
  "Department of Veterans Affairs",
  "General Services Administration",
  "National Aeronautics and Space Administration",
  "Department of the Interior",
  "Department of Transportation",
  "Department of Energy",
  "Department of Justice",
  "Department of the Treasury",
  "Department of State"
] as const;

/**
 * List of US state codes
 */
export const STATE_CODES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL",
  "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME",
  "MD", "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH",
  "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI",
  "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY"
] as const;
