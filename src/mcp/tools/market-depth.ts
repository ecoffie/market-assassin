/**
 * MCP tool: assess_market_depth — the Rule-of-Two determination for a NAICS (+
 * optional set-aside / state): how many CAPABLE small businesses exist, so a CO can
 * decide whether a requirement can be set aside. Returns market depth, whether the
 * Rule of Two is met (≥2 capable), a scored/tiered vendor list, and memo-ready caveats.
 *
 * This is the clean, decision-grade core of a "market scan" — the who-can-do-this
 * question. (Complementary catalog tools answer who's buying: get_agency_intel;
 * what's available: search_sam_opportunities; who holds it now: search_contractors.)
 *
 * Wraps src/lib/gov-buyer/market-research.ts (Supabase sam_entities + BQ recipients
 * activity enrichment, metered). credits: 10. `_meta` always ships; `_ai_hint` OFF by
 * default.
 */
import { measuredCapableDepth } from '@/lib/gov-buyer/capable-depth';
import { DEFAULT_EVALUATION_LIMIT } from '@/lib/gov-buyer/evaluation-bound';
import { runMarketResearch, type ScoredEntity } from '@/lib/gov-buyer/market-research';
import { mcpFlags } from '@/lib/mcp/flags';

export interface MarketDepthToolInput {
  naics: string;
  state?: string;
  /** Normalized label: '8(a)','HUBZone','SDVOSB','WOSB','EDWOSB','Small Business'. */
  set_aside?: string;
  include_emerging?: boolean;
  limit?: number;
}

export interface MarketDepthToolResult {
  queried: { naics: string; state?: string; set_aside?: string };
  market_depth: number;
  /** active_performer + capable ONLY — the honest Rule-of-Two basis (FM-03). Emerging registrants
   *  (registered but unproven) do NOT count here, so "Rule of Two met" can never sit on 0 performers. */
  capable_depth: number | null;
  /** DEFECT-9A: exhaustive count of eligible firms (SQL, never sampled). */
  /** null = the count did not run. NEVER substitute the pool size. */
  eligible_population: number | null;
  /**
   * Eligible known performers for this NAICS / set-aside.
   * Distinct from eligible_population and from businesses.length (the evaluated sample).
   * null = the matching census did not run. NEVER coerce to 0.
   */
  matching_uei_count: number | null;
  sample_size: number;
  /** 0..1. Below 1 means metrics below are a SAMPLE, not a market measurement. */
  /** null = unknown coverage (population count failed). */
  sample_coverage: number | null;
  capable_in_sample: number;
  /** Scored firms that are matching contract holders (seeded first). */
  contract_holders_in_sample: number | null;
  /** Contract holders among the capable/active scored firms. */
  capable_contract_holders_in_sample: number | null;
  market_depth_in_sample: number;
  /**
   * met = >=2 found (conclusive at any coverage) · not_met = <2 AND exhaustive ·
   * undetermined = <2 and coverage<1, OR the award-history lookup degraded (#1289).
   * Two independent routes to "we do not know", deliberately collapsed into ONE
   * non-committal value so no caller can read either as a negative finding.
   */
  rule_of_two_determination: 'met' | 'not_met' | 'undetermined';
  rule_of_two_conclusive: boolean;
  /** DEFECT-10: (Y+N)/total. Below 1 = some firms' size status is undetermined. */
  size_status_coverage: number | null;
  small_status_y: number;
  small_status_n: number;
  small_status_exception: number;
  small_status_unknown: number;
  /**
   * Capable-tier firms NOT counted in capable_depth, by reason: not_small_for_naics (SAM says other-than-small for this
   * NAICS), size_not_stated / size_exception (UNKNOWN — they also block "not_met"), certification_not_current (the
   * set-aside's certification is expired). Each business carries countsTowardRuleOfTwo + ruleOfTwoExclusion.
   */
  rule_of_two_exclusions: Record<string, number> | null;
  /** DEPRECATED. null = could not assess (#1289). false is AMBIGUOUS (DEFECT-9A). */
  rule_of_two_met: boolean | null;
  counts: Record<string, number>;
  registered_only_count: number;
  businesses: ScoredEntity[];
  data_as_of: string;
  caveats: string[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    market_depth: number;
    capable_depth: number | null;
    rule_of_two_met: boolean | null;
    businesses_returned: number;
    businesses_available: number;
  };
}

/** MCP list cap — census counts stay full; a 50-firm scored list blew past 100KB. */
const MCP_BUSINESS_LIST_CAP = 15;

export async function assessMarketDepth(input: MarketDepthToolInput): Promise<MarketDepthToolResult> {
  const naics = (input.naics || '').trim();
  let res;
  let degraded = false;
  try {
    res = naics
      ? await runMarketResearch({
          naics,
          state: input.state,
          setAside: input.set_aside,
          includeEmerging: input.include_emerging,
          // Decouple evaluation sample from display `limit` (#3181): a small display limit
          // (e.g. limit=5) must only cap the returned `businesses` list, never shrink the
          // evaluated pool that computes sample_size, coverage, and Rule of Two.
          limit: DEFAULT_EVALUATION_LIMIT,
        })
      : null;
  } catch (err) {
    console.error('[mcp:market-depth] failed:', err);
    degraded = true;
  }

  // A THROW is not the only degradation. runMarketResearch also degrades SILENTLY when its
  // BigQuery award-history lookup fails and no stale cache covers it — it returns real-looking
  // counts with every firm scored registered_only. That path never throws, so `degraded`
  // stayed false and the agent was told "capable: 0" as a finding.
  if (res?.dataDegraded) degraded = true;

  const grounded = !!res && res.marketDepth > 0;
  const queried: MarketDepthToolResult['queried'] = { naics };
  if (input.state) queried.state = input.state;
  if (input.set_aside) queried.set_aside = input.set_aside;

  const capableDepth = measuredCapableDepth(res);
  const emergingCount = (res?.counts?.emerging ?? 0);
  const allBusinesses = res?.businesses ?? [];
  const requestedLimit = typeof input.limit === 'number' && Number.isFinite(input.limit)
    ? Math.floor(input.limit)
    : MCP_BUSINESS_LIST_CAP;
  const listCap = Math.min(Math.max(1, requestedLimit), MCP_BUSINESS_LIST_CAP);
  const businesses = allBusinesses.slice(0, listCap);
  const result: MarketDepthToolResult = {
    queried,
    market_depth: res?.marketDepth ?? 0,
    capable_depth: capableDepth,
    // DEPRECATED. null = could not assess (#1289 — BQ degraded); NEVER coerce to false,
    // an agent reads false as a finding and repeats it as fact. And `false` itself is
    // AMBIGUOUS (DEFECT-9A): it means "<2 found", not "fewer than 2 exist".
    // Read rule_of_two_determination instead.
    rule_of_two_met: res?.ruleOfTwoMet ?? null,
    // ── DEFECT-9A: measurement vs sample, made impossible to miss ──
    // null, not 0: a failed count is unknown, and 0 would read as "no eligible firms".
    eligible_population: res?.eligiblePopulation ?? null,
    matching_uei_count: res?.matchingUeiCount ?? null,
    sample_size: res?.sampleSize ?? 0,
    sample_coverage: res?.sampleCoverage ?? null,
    capable_in_sample: res?.capableInSample ?? 0,
    contract_holders_in_sample: res?.contractHoldersInSample ?? null,
    capable_contract_holders_in_sample: res?.capableContractHoldersInSample ?? null,
    market_depth_in_sample: res?.marketDepthInSample ?? 0,
    // A degraded lookup is ALSO 'undetermined' — same principle, different cause.
    rule_of_two_determination: res?.ruleOfTwoDetermination ?? 'undetermined',
    rule_of_two_conclusive: res?.ruleOfTwoConclusive ?? false,
    // DEFECT-10: classification completeness, independent of sampling completeness.
    size_status_coverage: res?.sizeStatusCoverage ?? null,
    small_status_y: res?.smallStatusY ?? 0,
    small_status_n: res?.smallStatusN ?? 0,
    small_status_exception: res?.smallStatusException ?? 0,
    small_status_unknown: res?.smallStatusUnknown ?? 0,
    // null when the engine did not run, never zeros (rule 5).
    rule_of_two_exclusions: res?.ruleOfTwoExclusions ?? null,
    counts: res?.counts ?? {},
    registered_only_count: res?.registeredOnlyCount ?? 0,
    businesses,
    data_as_of: res?.dataAsOf ?? '',
    caveats: res?.caveats ?? [],
    _meta: {
      grounded,
      degraded,
      market_depth: res?.marketDepth ?? 0,
      capable_depth: capableDepth,
      // null = could not assess (BQ degraded). NEVER coerce to false: an agent reads
    // false as a finding and repeats it as fact.
    rule_of_two_met: res?.ruleOfTwoMet ?? null,
      businesses_returned: businesses.length,
      businesses_available: allBusinesses.length,
    },
  };

  if (mcpFlags.aiHint) {
    result._ai_hint = {
      summary: capableDepth === null
        ? 'Market-depth lookup errored — retry; do not state a determination.'
        : grounded
        // Headline is CAPABLE depth, not raw market_depth (FM-03) — so a "wide but shallow" market
        // (many emerging, 0 capable) reads honestly as NOT met, with the emerging count as context.
        ? `${capableDepth} CAPABLE small business(es) for NAICS ${naics}${input.set_aside ? ` (${input.set_aside})` : ''}${input.state ? ` in ${input.state}` : ''} → Rule of Two ${res!.ruleOfTwoMet === null ? 'COULD NOT BE ASSESSED (award-history lookup unavailable — do NOT report this as "not met")' : res!.ruleOfTwoMet ? 'MET (set-aside supportable)' : 'NOT met'}.${emergingCount ? ` ${emergingCount} emerging (registered, unproven) — the field is ${capableDepth < 2 && emergingCount >= 2 ? 'WIDE but SHALLOW' : 'developing'}.` : ''}`
        : `No capable small businesses found for NAICS ${naics}${input.set_aside ? ` (${input.set_aside})` : ''}. Rule of Two not met on this data.`,
      how_to_use: grounded
        ? 'Rule of Two = ≥2 CAPABLE small businesses (active_performer + capable) at a fair price → the requirement SHOULD be set aside. It is gated on capable_depth, NOT market_depth — EMERGING firms (registered but no proven performance) never satisfy the Rule of Two, though they show the field is developing. registered_only_count is shown separately and never counts. Use the tiered businesses list (active_performer > capable > emerging) for the memo.'
        : 'Without grounded depth, report the Rule of Two as undetermined.',
      key_caveats: [
        'A determination is only as current as data_as_of (latest SAM entities sync); verify active registration before relying on it.',
        'Set-aside eligibility uses SAM certifications. 8(a)/HUBZone can be confirmed from SBA\'s dated record; WOSB/EDWOSB/SDVOSB/VOSB are only listed in SAM here (SBA may certify them, but this data cannot confirm it). Each business carries certificationStatus (current / expired / unknown / not_confirmed) with a note: quote the note. An expired certification is in certificationsExpired, is NOT held, and is not in certifications[]. Never say "self-certified", and never "SBA-certified" without a current record.',
      ],
    };
  }
  return result;
}
