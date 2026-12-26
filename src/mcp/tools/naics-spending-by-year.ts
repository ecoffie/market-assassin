/**
 * MCP tool: get_naics_spending_by_year — an industry's (NAICS) federal contract spending
 * PER FISCAL YEAR, with the dollars and % SMALL BUSINESSES won and the dollars and % that
 * went through small-business SET-ASIDES.
 *
 * Fills the gap hosts kept hitting: "rank these industries by spending and small-business
 * wins, by year." Agency-level SB share and company-level annual obligations already
 * existed; industry-by-year did not, so answers were stitched together and labelled
 * "directional". See src/lib/usaspending/naics-spending-by-year.ts for the data rules.
 *
 * credits: 5 (three live USASpending calls, cached 12h). `_meta` always ships;
 * `_ai_hint` OFF by default.
 */
import { getNaicsSpendingByYear, normalizeNaicsList, type NaicsFiscalYearRow } from '@/lib/usaspending/naics-spending-by-year';
import type { IgnoredArg } from '@/lib/mcp/result-contract';
import { normalizeStateCode } from '@/lib/utils/us-states';
import { withCache } from '@/lib/mcp/external-cache';
import { mcpFlags } from '@/lib/mcp/flags';

export interface NaicsSpendingToolInput {
  naics: string | string[];
  from_fy?: number;
  to_fy?: number;
  state?: string;
}

export interface NaicsSpendingToolResult {
  naics: string[];
  invalid_naics: string[];
  state: string | null;
  from_fy: number;
  to_fy: number;
  years: NaicsFiscalYearRow[];
  totals: {
    total_obligated: number | null;
    small_business_won: number | null;
    small_business_won_pct: number | null;
    sb_set_aside_obligated: number | null;
    sb_set_aside_pct: number | null;
    includes_partial_year: boolean;
    /** Set when the range includes a fiscal year still in progress. */
    note: string | null;
  };
  latest_complete_fy: number;
  basis: {
    measure: string;
    small_business_won: string;
    sb_set_aside: string;
    naics_match: string;
    location: string;
    source: string;
  };
  validation_error?: string;
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    /** Invalid input: read by classifyBillingOutcome, so it is never charged (Agent 4, #2398). */
    validation_error?: string;
    /** Set when ANY series failed: a partial answer (a null column) is not billed (Reviewer A, #2398). */
    billing_outcome?: 'nonbillable_system_failure';
    from_cache: boolean;
    fiscal_years: number;
    failed_series: string[];
    ignored_args?: IgnoredArg[];
    unresolved_naics?: string[];
    result_state?: 'partial' | 'filter_not_applied';
    incomplete_reason?: string;
  };
}

/** null = unknown (the source did not answer), never $0 / 0%. */
function usdOrUnknown(n: number | null | undefined): string {
  return typeof n === 'number' ? usd(n) : 'an unknown amount';
}
function pctOrUnknown(n: number | null | undefined): string {
  return typeof n === 'number' ? `${n}%` : 'an unknown share';
}

function usd(n: number): string {
  return n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n).toLocaleString()}`;
}

/**
 * Cache key: the same question gets the same key (Reviewer A, #2398). "541511, 541330", "541330,541511" and
 * ['541330', '541511'] are one query, and so are "Florida" and "FL". Invalid tokens stay in the key so a bad
 * input never shares an entry with a good one (and invalid answers are never cached anyway).
 */
export function naicsSpendingCacheKey(input: NaicsSpendingToolInput) {
  const { valid, invalid } = normalizeNaicsList(input.naics);
  const state = input.state ? normalizeStateCode(input.state) ?? `?${String(input.state).trim().toLowerCase()}` : null;
  return {
    naics: [...valid].sort().join(','),
    invalid: [...invalid].sort().join(','),
    from_fy: input.from_fy ?? null,
    to_fy: input.to_fy ?? null,
    state,
    v: 2,
  };
}

export async function naicsSpendingByYear(input: NaicsSpendingToolInput): Promise<NaicsSpendingToolResult> {
  const params = naicsSpendingCacheKey(input);
  let fromCache = false;
  let r;
  try {
    const cached = await withCache('usaspending_naics_fy', params, 12 * 3600, async () => {
      const fresh = await getNaicsSpendingByYear(input);
      // Never cache a degraded/invalid answer — return it, but let the next call retry.
      if (fresh.validation_error || fresh.failed.length) throw Object.assign(new Error('nocache'), { fresh });
      return fresh;
    });
    r = cached.value;
    fromCache = cached.fromCache;
  } catch (e) {
    const fresh = (e as { fresh?: Awaited<ReturnType<typeof getNaicsSpendingByYear>> }).fresh;
    r = fresh ?? (await getNaicsSpendingByYear(input));
  }

  if (r.trace.length) console.error('[naics-spending-by-year]', r.trace.join(' | '));

  const grounded = !r.validation_error && r.years.some((y) => typeof y.total_obligated === 'number' && y.total_obligated > 0);
  const degraded = r.failed.length > 0;

  const result: NaicsSpendingToolResult = {
    naics: r.naics,
    invalid_naics: r.invalid_naics,
    state: r.state,
    from_fy: r.from_fy,
    to_fy: r.to_fy,
    years: r.years,
    totals: {
      ...r.totals,
      note: r.totals.includes_partial_year
        ? `Includes FY${r.latest_complete_fy + 1}, which is still in progress (year-to-date), so these totals mix full and partial years.`
        : null,
    },
    latest_complete_fy: r.latest_complete_fy,
    basis: {
      measure:
        'Federal prime-contract obligations (award types A/B/C/D) per fiscal year (Oct 1 – Sep 30). Obligations in that year, not lifetime award values.' +
        (r.totals.includes_partial_year
          ? ` FY${r.latest_complete_fy + 1} is still in progress: its row (partial_year: true) is year-to-date, not a full year, so do not read it as a decline.`
          : ''),
      small_business_won: 'Dollars obligated to recipients USASpending classifies as small business at award time — includes small firms winning full-and-open work. Closest public proxy to SBA goaling achievement; NOT the official SBA Scorecard figure.',
      sb_set_aside: 'Dollars awarded through a small-business set-aside code (SB, 8(a), SDVOSB, WOSB/EDWOSB, HUBZone). A floor: some set-aside codes (for example WOSBSS, EDWOSBSS, RSB) are not counted.',
      naics_match: r.naics.some((c) => c.length < 6)
        ? 'Codes shorter than 6 digits include every NAICS beneath them; 6-digit codes are exact.'
        : '6-digit NAICS matched exactly (no subsector sweep).',
      location: r.state ? `Place of performance in ${r.state}.` : 'Nationwide.',
      source: 'USASpending.gov spending_over_time (live).',
    },
    _meta: {
      grounded,
      degraded,
      from_cache: fromCache,
      fiscal_years: r.years.length,
      failed_series: r.failed,
    },
  };
  if (r.validation_error) {
    result.validation_error = r.validation_error;
    // classifyBillingOutcome reads _meta.validation_error: without it, a bad NAICS / state / FY range was charged.
    result._meta.validation_error = r.validation_error;
    if (!degraded) result._meta.result_state = 'filter_not_applied';
  }
  const rawNaicsStr = Array.isArray(input.naics) ? input.naics.join(', ').trim() : String(input.naics ?? '').trim();
  const unrecognizedNaics = r.unrecognized_naics ?? [];
  const droppedNaics = r.invalid_naics.length > 0
    ? r.invalid_naics
    : (r.validation_error && r.naics.length === 0 && rawNaicsStr ? [rawNaicsStr] : []);
  const allUnresolvedNaics = [...new Set([...droppedNaics, ...unrecognizedNaics])];
  if (allUnresolvedNaics.length > 0) {
    const ranClean = r.naics.length > 0 && !r.validation_error && !degraded;
    const ignoredArgs: IgnoredArg[] = [];
    if (droppedNaics.length > 0) {
      ignoredArgs.push({
        arg: 'naics',
        value: droppedNaics.join(', '),
        reason: 'invalid_value',
        detail: degraded
          ? `unrecognized NAICS (${droppedNaics.join(', ')}) was not searched; USASpending query failed for the remaining code(s)`
          : ranClean
            ? `unrecognized NAICS (${droppedNaics.join(', ')}) was not searched; results cover ${r.naics.join(', ')} only`
            : `unrecognized or unresolvable NAICS (${droppedNaics.join(', ')}) — search was not run`,
      });
    }
    if (unrecognizedNaics.length > 0) {
      ignoredArgs.push({
        arg: 'naics',
        value: unrecognizedNaics.join(', '),
        reason: 'invalid_value',
        detail: `NAICS code ${unrecognizedNaics.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not conclude no spending exists`,
      });
    }
    result._meta.unresolved_naics = allUnresolvedNaics;
    result._meta.ignored_args = ignoredArgs;
    if (!degraded) {
      result._meta.incomplete_reason = unrecognizedNaics.length > 0
        ? `NAICS code ${unrecognizedNaics.join(', ')} is not recognized in the NAICS catalog and returned no obligations — do not conclude no spending exists.${droppedNaics.length > 0 ? ` NAICS ${droppedNaics.join(', ')} was also not searched.` : ''}`
        : ranClean
          ? `NAICS ${droppedNaics.join(', ')} could not be resolved and was not searched; results cover ${r.naics.join(', ')} only.`
          : `Search was not run: NAICS ${droppedNaics.join(', ')} could not be resolved to valid USASpending codes.`;
      result._meta.result_state = ranClean && grounded ? 'partial' : 'filter_not_applied';
    }
  }
  // Any series failed: the answer has a null column, so a partial answer is not billed (Reviewer A, #2398).
  if (r.failed.length > 0) result._meta.billing_outcome = 'nonbillable_system_failure';

  if (mcpFlags.aiHint) {
    const t = r.totals;
    result._ai_hint = degraded
      ? {
          summary: `USASpending did not answer for: ${r.failed.join(', ')}. Those columns are null (unknown), not $0.`,
          how_to_use: 'Retry shortly. Do not report missing columns as zero.',
          key_caveats: ['Null means the source failed, not that nothing was spent.'],
        }
      : grounded
        ? {
            summary: `NAICS ${r.naics.join(', ')}${r.state ? ` in ${r.state}` : ''}, FY${r.from_fy}–FY${r.to_fy}: ${usdOrUnknown(t.total_obligated)} obligated; small businesses won ${pctOrUnknown(t.small_business_won_pct)} (${usdOrUnknown(t.small_business_won)}); ${pctOrUnknown(t.sb_set_aside_pct)} via set-asides.`,
            how_to_use: 'Compare industries with one call per NAICS (or pass several codes to combine them). Use years[] for the trend.',
            key_caveats: [
              'Small-business share is not the official SBA Scorecard number.',
              ...(t.includes_partial_year ? [`FY${r.latest_complete_fy + 1} is year-to-date (partial_year), not a full year.`] : []),
            ],
          }
        : {
            summary: r.validation_error ?? 'No contract obligations found for this NAICS and range.',
            how_to_use: 'Check the NAICS code. Do NOT invent figures.',
            key_caveats: ['An empty result is not proof the market does not exist — the code may be wrong.'],
          };
  }
  return result;
}
