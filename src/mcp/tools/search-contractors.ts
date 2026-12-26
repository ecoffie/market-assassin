/**
 * MCP tool: search_contractors — the competitive landscape for a market.
 *
 * "Who else plays here, and how big are they?" Given a keyword, NAICS, and/or
 * state, return the top federal contractors ranked by total obligated dollars,
 * with award count and how many distinct agencies each sells to (a capture
 * signal: broad seller vs. single-buyer dependent). This is the BD "size up the
 * competition / find teaming partners" lookup.
 *
 * Reuses src/lib/bigquery/recipients.ts:searchRecipients — the SAME query the
 * in-app Contractors panel uses. MUST pass liveBq:true, else queryCached defaults
 * to cacheOnly and returns [] on a cold cache (the documented 317K-rows-but-0-
 * results bug). Public USASpending-derived data (commodity, metered). credits: 10
 * (a live BigQuery scan). `_meta` always ships; `_ai_hint` OFF by default.
 */
import { searchRecipients, totalObligatedBasis, type RecipientSearchRow } from '@/lib/bigquery/recipients';
import { splitMaskedRecipients, type MaskedRecipients } from '@/lib/usaspending/masked-recipients';
import { mcpFlags } from '@/lib/mcp/flags';
import type { PlayersStatus, PlayersCoverage } from '@/lib/players/truth';

export interface SearchContractorsInput {
  /** Free-text company-name match, e.g. "Booz" or "cyber". */
  keyword?: string;
  /** NAICS code(s), comma/space separated; 2-6 digit prefixes allowed, e.g. "541512" or "236,237". */
  naics?: string;
  /** Optional 2-letter state filter, e.g. "VA". */
  state?: string;
  /** Ranking: total_obligated (default), award_count, or recipient_name. */
  sort_by?: 'total_obligated' | 'award_count' | 'recipient_name';
  /** Max rows (default 15, max 100). */
  limit?: number;
}

export interface SearchContractorsResult {
  queried: { keyword?: string; naics?: string; state?: string; sort_by: string };
  /** Each row carries total_obligated_basis: what its total_obligated covers (window and scope). */
  contractors: Array<RecipientSearchRow & { total_obligated_basis?: string }>;
  /** USAspending placeholders ("DOMESTIC AWARDEES (UNDISCLOSED)", …) removed from contractors: not companies (#3518).
   *  Disclosed with their dollars, never dropped. Null when there were none. */
  masked_recipients: MaskedRecipients | null;
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    count: number;
    /** success_nonzero | success_zero | unavailable | coverage_incomplete — only success_zero is a real zero. */
    status: PlayersStatus;
    /** Matching firms in the queried population (null = unknown). A FLOOR when status is coverage_incomplete. */
    total: number | null;
    coverage: PlayersCoverage;
    /** What total_obligated covers on every row (window + scope). Quote it with any dollar figure. */
    total_obligated_basis: string;
  };
}

/** Extra rows fetched so removing USAspending placeholders never shrinks the requested window. */
const MASKED_HEADROOM = 10;

export async function searchContractors(input: SearchContractorsInput): Promise<SearchContractorsResult> {
  const keyword = String(input.keyword ?? '').trim();
  const naics = String(input.naics ?? '').trim();
  const state = String(input.state ?? '').trim().toUpperCase();
  const sortBy = input.sort_by ?? 'total_obligated';
  // Reads the cached BigQuery recipients index (the same query the public site
  // uses), so a larger set has no per-call cost. Default matches the lib's own
  // default (50) rather than an arbitrarily low 15.
  const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 100);

  let contractors: Array<RecipientSearchRow & { total_obligated_basis?: string }> = [];
  let degraded = false;
  let status: PlayersStatus = 'unavailable';
  let total: number | null = null;
  let coverage: PlayersCoverage = { source: naics ? 'top50_rollup' : 'recipients' };

  try {
    const res = await searchRecipients({
      search: keyword || undefined,
      naics: naics || undefined,
      state: state || undefined,
      sortBy,
      // Headroom: a masked placeholder inside the window is removed below, so fetch a few extra rows and trim back to
      // `limit` after the split. Otherwise a placeholder ranked first could empty a small window (Codex P2 on #3520).
      limit: Math.min(limit + MASKED_HEADROOM, 500),
      // Authenticated + credit-metered call — go straight to live BigQuery.
      // Without this the cache-only default returns 0 on a cold cache.
      liveBq: true,
    });
    contractors = res.rows || [];
    status = res.status;
    total = res.status === 'unavailable' ? null : res.total;
    coverage = res.coverage;
    // A swallowed BigQuery failure (quota/cold cache) returns [] WITHOUT throwing — the status is
    // the only thing that tells it apart from a real empty market.
    degraded = res.status === 'unavailable';
  } catch (err) {
    degraded = true;
    console.error('[mcp:search_contractors] search failed:', err);
  }

  // A masked recipient is a reporting placeholder, not a contractor (#3518): split out and disclosed, never ranked.
  const split = splitMaskedRecipients(contractors);
  contractors = split.contractors.slice(0, limit);
  const maskedRecipients = split.masked;
  const grounded = contractors.length > 0;
  const basis = totalObligatedBasis(coverage, { naics: naics || null, state: state || null });
  contractors = contractors.map((c) => ({ ...c, total_obligated_basis: basis }));
  const result: SearchContractorsResult = {
    queried: {
      ...(keyword ? { keyword } : {}),
      ...(naics ? { naics } : {}),
      ...(state ? { state } : {}),
      sort_by: sortBy,
    },
    contractors,
    masked_recipients: maskedRecipients,
    _meta: { grounded, degraded, count: contractors.length, status, total, coverage, total_obligated_basis: basis },
  };

  if (mcpFlags.aiHint) {
    const top = contractors[0];
    result._ai_hint = {
      summary: degraded
        ? 'Contractor search backend (BigQuery) errored — retry; do NOT state the market is empty.'
        : status === 'coverage_incomplete'
        ? `PARTIAL population: ${coverage.incompleteReason || 'the source is incomplete'} ${contractors.length} shown; this is NOT the full count of firms${contractors.length === 0 ? ' and NOT evidence that none exist' : ''}.`
        : grounded
        ? `${contractors.length} contractor${contractors.length === 1 ? '' : 's'} match. Top by ${sortBy}: ${top.recipient_name} ($${Math.round(top.total_obligated).toLocaleString()} obligated, ${top.award_count} awards, ${top.distinct_agency_count} agencies).`
        : `No rows returned for ${keyword || naics || state || 'that query'}. This can mean a genuinely thin market OR a temporary data-source limit — try a broader NAICS prefix / drop the state, and if it stays empty, retry later. Do NOT assert "no such contractors exist."`,
      how_to_use: grounded
        ? 'Quote total_obligated with total_obligated_basis (its window and scope) — it is usually ALL fiscal years, and on the no-NAICS path COMPANY-WIDE, so it will exceed a USAspending page filtered to recent years. Use total_obligated to size competitors, distinct_agency_count to spot broad sellers vs. single-buyer firms (teaming targets), and award_count for cadence. These are historical federal totals, not a bid list.'
        : 'No grounded rows; say the search returned nothing (possibly a data-source limit) rather than naming any contractor or claiming the market is empty.',
      key_caveats: [
        'Dollars are cumulative historical obligations from USASpending, not current-year or a guarantee of future work.',
        'NAICS shorter than 6 digits is treated as a prefix (e.g. "236" matches all 236xxx).',
        'An empty result does not necessarily mean an empty market — the BigQuery source can rate/quota-limit and returns empty rather than an error.',
        ...(maskedRecipients ? [`masked_recipients lists USAspending placeholders (${maskedRecipients.names.join(', ')}) removed from contractors: they are not companies, never name them as competitors. _meta.total is the source's count and may include them.`] : []),
      ],
    };
  }

  return result;
}
