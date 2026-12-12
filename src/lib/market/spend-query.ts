/**
 * THE canonical federal-spend query — one source of truth for "what does this market
 * look like", shared by every surface that answers it.
 *
 * Why this exists: the filter + fetch used to live INSIDE the route handlers, so each
 * surface re-derived "what is this market" on its own. That is exactly how TMR and the
 * FPDS leaderboards drifted apart until their agency totals couldn't be reconciled and
 * the Spending-by-Agency chart had to be deleted (PR #245, "the numbers don't match").
 * A one-shot market report computing its OWN answer would have re-created that split —
 * this time between two Mindy surfaces, which is far harder to defend to a customer
 * than a delta against a competitor.
 *
 * Anything that ranks/aggregates a market MUST resolve its scope here.
 *
 * The canonical filter (per CLAUDE.md, so dollars reconcile across surfaces):
 *   - contracts only          → award_type_codes A/B/C/D
 *   - the fixed 3-FY window   → MARKET_SPEND_WINDOW
 *   - a 6-digit NAICS is EXACT → expandNAICSCodes(codes, false) (never sweep the
 *     3-digit subsector — that inflated "Relevant spending" 7×)
 */
import { expandNAICSCodes } from '@/lib/utils/naics-expansion';
import {
  buildMarketFilter,
  keywordCoverage,
  marketFilterToUsaspending,
  marketKeywords,
  type KeywordCoverage,
  type MarketFilter,
} from '@/lib/market/keyword-coverage';
import { MARKET_SPEND_WINDOW } from '@/lib/utils/usaspending-helpers';
import { usaSpendingAwardingAgencyFilter } from '@/lib/usaspending/awarding-agency-filter';

export const USASPENDING_CATEGORY_URL = 'https://api.usaspending.gov/api/v2/search/spending_by_category';

/** Contracts only — NOT grants/loans/IDVs. The canonical award scope. */
export const CONTRACT_AWARD_TYPE_CODES = ['A', 'B', 'C', 'D'];

export type SpendCategory = 'awarding_agency' | 'awarding_subagency' | 'recipient' | 'funding_agency';

export interface SpendRow {
  name: string;
  amount: number;
  count: number;
  rank: number;
  /**
   * The recipient's UEI, when the category carries one (recipient category only).
   * Two registrations can share a legal NAME ("NORTHROP GRUMMAN SYSTEMS CORPORATION"
   * appears twice in the drones market under two UEIs) — the UEI is what tells a
   * reader they are two entities, not one row printed twice.
   */
  uei?: string | null;
}

interface CategoryResult {
  results?: Array<{ name?: string; code?: string | null; uei?: string | null; amount?: number | null }>;
  category?: string;
  messages?: string[];
}

/**
 * How a market's scope was decided — carried onto every surface so a report/panel can
 * SAY what it measured. An unlabelled number always loses the "your data is wrong"
 * argument, even when it's the more accurate one.
 */
export type MarketBasis = 'keyword' | 'keyword_psc' | 'keyword_naics' | 'psc' | 'naics';

export interface MarketScope {
  basis: MarketBasis;
  /** Set for keyword/PSC ranking. Null only for explicit NAICS / honest miss. */
  marketFilter: MarketFilter | null;
  /** Set for explicit NAICS ranking. Never filled from coverage leadCodePct. */
  naicsCodes: string[];
  /** Present for keyword scopes — measured distribution, not market identity. */
  coverage: KeywordCoverage | null;
  /**
   * Always false for keyword coverage. Lead NAICS % is a measured share, not
   * identity. Kept on the type so reports can still say they did not collapse.
   */
  rankedByDominantNaics: boolean;
  /** Human-readable, for the UI/report ("keyword \"drones\""). */
  label: string;
}

/**
 * Resolve WHAT market we're measuring — the single decision every surface must share.
 *
 * keyword → keyword ranking (curated term-of-art PSC pins still apply). Coverage
 * NAICS/PSC percentages are measured distribution, not identity: HVAC at 52%
 * 236220 and drones at 64% 336411 stay keyword-ranked. Explicit `naics` /
 * `naicsCodes` still rank by code because the caller named the code.
 *
 * fpds-top-n used to 404 `No federal market found` when buildMarketFilter returned
 * null. A keyword with coverage always keeps a keyword filter now.
 */
export async function resolveMarketScope(opts: {
  keyword?: string;
  naics?: string;
  /**
   * The FULL set of 6-digit NAICS to measure as ONE market — for a saved-search report
   * that must honor every code the user chose (541511,541512,541513,541519), not pick one.
   * When present, the scope ranks by the UNION of these codes. Additive: existing callers
   * that pass a single `naics` string are unchanged.
   */
  naicsCodes?: string[];
  pscCode?: string;
  /** Inject an already-computed coverage to avoid a second keywordCoverage() call. */
  coverage?: KeywordCoverage | null;
}): Promise<MarketScope | null> {
  const keyword = (opts.keyword || '').trim();
  const naics = (opts.naics || '').trim();
  const pscCode = (opts.pscCode || '').trim().toUpperCase();
  // A caller-supplied set of exact 6-digit codes (the saved-search case). Keep only real
  // 6-digit codes; measure their union. Takes precedence over a single `naics`.
  const naicsList = (opts.naicsCodes || [])
    .map((c) => (c || '').trim())
    .filter((c) => /^[0-9]{6}$/.test(c));
  if (naicsList.length && !keyword && !pscCode) {
    const codes = expandNAICSCodes(naicsList, false); // exact 6-digit, no subsector sweep
    return {
      basis: 'naics',
      marketFilter: null,
      naicsCodes: codes,
      coverage: null,
      rankedByDominantNaics: false,
      label: codes.length === 1 ? `NAICS ${codes[0]}` : `${codes.length} NAICS codes`,
    };
  }

  if (keyword) {
    const coverage = opts.coverage ?? (await keywordCoverage(keyword));
    if (!coverage) return null;

    const marketFilter = buildMarketFilter({ coverage, keyword, pscCode: pscCode || undefined })
      ?? {
        keywords: marketKeywords(keyword),
        mode: 'keyword' as const,
        rankingLabel: `keyword "${keyword}"`,
      };
    const basis: MarketBasis = marketFilter.mode === 'keyword_psc' ? 'keyword_psc' : 'keyword';
    return {
      basis,
      marketFilter,
      naicsCodes: [],
      coverage,
      rankedByDominantNaics: false,
      label: marketFilter.rankingLabel || `keyword "${keyword}"`,
    };
  }

  if (pscCode) {
    const marketFilter = buildMarketFilter({ pscCode });
    if (!marketFilter) return null;
    return { basis: 'psc', marketFilter, naicsCodes: [], coverage: null, rankedByDominantNaics: false, label: `PSC ${pscCode}` };
  }

  if (naics) {
    return {
      basis: 'naics',
      marketFilter: null,
      naicsCodes: expandNAICSCodes([naics], false),
      coverage: null,
      rankedByDominantNaics: false,
      label: `NAICS ${naics}`,
    };
  }

  return null;
}

/**
 * Build the USASpending filter for a resolved scope. Keyword/PSC ranks by what was
 * BOUGHT; NAICS ranks by the seller's code.
 */
export function buildSpendingFilters(opts: {
  naicsCodes?: string[];
  marketFilter?: MarketFilter | null;
  state?: string;
  /** Scope to a buying department (USASpending toptier awarding agency). */
  agency?: string;
  /** USASpending set_aside_type_codes (e.g. ['8A','8AN'] for 8(a)). */
  setAsideCodes?: string[];
}): Record<string, unknown> {
  // The SAME canonical 3-FY window as the rest of Market Research (find-agencies, TMR)
  // so the leaderboard totals reconcile with the headline "Relevant spending". This was
  // once a single fiscal year — why "Tracked total $1.5B" looked tiny next to "$97.2B".
  let filters: Record<string, unknown> = {
    award_type_codes: CONTRACT_AWARD_TYPE_CODES,
    time_period: [{ start_date: MARKET_SPEND_WINDOW.start_date, end_date: MARKET_SPEND_WINDOW.end_date }],
  };

  if (opts.marketFilter) {
    // marketFilterToUsaspending RETURNS a merged object; it does NOT mutate in place.
    // Ignoring the return value silently dropped the keyword/PSC constraint → every
    // keyword search queried ALL federal spend (drones once showed $2.1T).
    filters = marketFilterToUsaspending(opts.marketFilter, filters);
  } else if (opts.naicsCodes?.length) {
    filters.naics_codes = opts.naicsCodes;
  }

  if (opts.state) {
    filters.place_of_performance_locations = [{ country: 'USA', state: opts.state }];
  }

  // Buying department or military subtier (matches annual-obligations / awards-search).
  // USASpending treats Army / Navy / Air Force / Space Force as tier:'subtier' under DoD;
  // sending them as tier:'toptier' returned empty arrays for every category (#3179).
  if (opts.agency) {
    filters.agencies = [usaSpendingAwardingAgencyFilter(opts.agency)];
  }
  // Set-aside eligibility (mirrors agency-spending-detail's set_aside buckets).
  if (opts.setAsideCodes?.length) {
    filters.set_aside_type_codes = opts.setAsideCodes;
  }

  return filters;
}

/**
 * Filters for a resolved scope — the common case. `extra` threads a saved search's
 * agency + set-aside scoping onto the scope's NAICS/keyword market (additive; callers
 * that pass no extra behave exactly as before).
 */
export function filtersForScope(
  scope: MarketScope,
  state?: string,
  extra?: { agency?: string; setAsideCodes?: string[] },
): Record<string, unknown> {
  return buildSpendingFilters({
    naicsCodes: scope.naicsCodes.length ? scope.naicsCodes : undefined,
    marketFilter: scope.marketFilter,
    state,
    agency: extra?.agency,
    setAsideCodes: extra?.setAsideCodes,
  });
}

/**
 * One spending_by_category aggregation. Degrades to [] on any upstream failure — a
 * dead category must never take down the surface that asked for it (callers surface
 * the emptiness honestly rather than inventing rows).
 *
 * USAspending is rate-limited ~1 req/sec; 4 in parallel is empirically fine (the limit
 * appears to be per-IP per-minute, not strict per-second).
 */
export async function fetchSpendingCategory(
  category: SpendCategory,
  filters: Record<string, unknown>,
  limit: number,
  tag = 'spend-query',
  /**
   * strict: a failed request THROWS instead of returning []. The default ([] on
   * failure) is kept for the panels that already depend on it, but a caller that
   * reports an explicit empty-vs-failed status (generate_market_report) must be
   * able to tell "USAspending returned no rows" from "USAspending did not answer".
   */
  opts: { strict?: boolean } = {},
): Promise<SpendRow[]> {
  const fail = (msg: string): SpendRow[] => {
    if (opts.strict) throw new Error(`[${tag}] ${category} ${msg}`);
    return [];
  };
  let response: Response;
  try {
    response = await fetch(USASPENDING_CATEGORY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, filters, limit, page: 1, subawards: false }),
      // USAspending occasionally hangs on very-broad queries; 25s matches Vercel's
      // default function-timeout buffer.
      signal: AbortSignal.timeout(25_000),
    });
  } catch (err) {
    console.warn(`[${tag}] ${category} fetch failed:`, err);
    if (opts.strict) throw err;
    return [];
  }

  if (!response.ok) {
    console.warn(`[${tag}] ${category} HTTP ${response.status}`);
    return fail(`HTTP ${response.status}`);
  }

  const payload = (await response.json().catch(() => null)) as CategoryResult | null;
  if (!Array.isArray(payload?.results)) return fail('returned no results array');

  const rows: SpendRow[] = [];
  const slice = payload.results.slice(0, limit);
  for (let idx = 0; idx < slice.length; idx++) {
    const row = slice[idx] as unknown;
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      return fail('returned unusable row');
    }
    const rec = row as { name?: unknown; code?: unknown; amount?: unknown; uei?: unknown };
    const rawName = typeof rec.name === 'string' && rec.name.trim()
      ? rec.name
      : (typeof rec.code === 'string' && rec.code.trim() ? rec.code : '');
    if (!rawName || typeof rec.amount !== 'number' || !Number.isFinite(rec.amount)) {
      return fail('returned unusable row');
    }
    rows.push({
      name: rawName,
      amount: rec.amount,
      // USAspending category results don't always include a count — 0 means "unknown",
      // and the UI shows "—" rather than claiming zero awards.
      count: 0,
      rank: idx + 1,
      uei: typeof rec.uei === 'string' ? rec.uei : null,
    });
  }
  return rows;
}
