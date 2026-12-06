/**
 * MCP tool: search_grants — federal grant opportunities from Grants.gov.
 *
 * Broadens "what can I win" beyond contracts into $700B+ of federal grant
 * funding. Wraps src/lib/grants/search.ts (public Grants.gov API, commodity,
 * metered). credits: 5. `_meta` always ships; `_ai_hint` OFF by default.
 */
import { rankGrantsByRelevance, searchGrants, type GrantResult, type GrantSearchResult } from '@/lib/grants/search';
import { mcpFlags } from '@/lib/mcp/flags';

export type GrantStatus = 'posted' | 'forecasted' | 'closed' | 'archived';

export interface GrantsToolInput {
  keyword?: string;
  agency?: string;
  category?: string;
  status?: GrantStatus;
  limit?: number;
}

export interface GrantsToolResult {
  queried: { keyword?: string; agency?: string; status: string };
  grants: GrantResult[];
  _ai_hint?: { summary: string; how_to_use: string; key_caveats: string[] };
  _meta: {
    grounded: boolean;
    degraded: boolean;
    count: number;
    /** Total matching grants across searched statuses, or null when unknown (failed/truncated/omitted). */
    total: number | null;
    /** Grants.gov statuses this call searched. No status asked → posted AND forecasted (spec: include forecasted programs). */
    statuses_searched: GrantStatus[];
    /** Per-status upstream totals (null when a status call failed or its total is unknown). */
    status_totals?: Partial<Record<GrantStatus, number | null>>;
    /** Forecasted rows returned (plans, not open opportunities), or null when forecasted was not searched or failed. */
    forecasted_count: number | null;
    /** Statuses whose Grants.gov call failed; present only when degraded. */
    failed_statuses?: GrantStatus[];
    incomplete_reason?: string;
  };
}

function parseGrantDateMs(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (mdy) {
    const ms = Date.UTC(Number(mdy[3]), Number(mdy[1]) - 1, Number(mdy[2]));
    return Number.isFinite(ms) ? ms : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function dedupeGrants(grants: GrantResult[]): GrantResult[] {
  const seen = new Set<string>();
  const items: GrantResult[] = [];
  for (const g of grants) {
    const key = g.oppNumber || g.url;
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    items.push(g);
  }
  return items;
}

export async function grantsSearch(input: GrantsToolInput): Promise<GrantsToolResult> {
  const statuses: GrantStatus[] = input.status ? [input.status] : ['posted', 'forecasted'];
  const status = statuses.join('+');
  const limit = Math.min(Math.max(Number(input.limit) || 25, 1), 100);
  const keyword = (input.keyword || '').trim();
  // Two calls with values Grants.gov is known to accept, merged here: an unsupported filter value on
  // this endpoint returns a SILENT empty (see search.ts), so a combined status filter is not guessed.
  const runs: GrantSearchResult[] = await Promise.all(statuses.map((s) => searchGrants({
    keyword: input.keyword, agency: input.agency, category: input.category, status: s, limit,
  })));
  const deduped = statuses.length > 1
    ? dedupeGrants(runs.flatMap((r) => r.grants))
    : runs[0].grants;
  const dateOrdered = statuses.length > 1
    ? deduped
      .map((g, i) => ({ g, i, ms: parseGrantDateMs(g.postedDate) }))
      .sort((a, b) => {
        if (a.ms !== null && b.ms !== null && a.ms !== b.ms) return b.ms - a.ms;
        if (a.ms !== null && b.ms === null) return -1;
        if (a.ms === null && b.ms !== null) return 1;
        return a.i - b.i;
      })
      .map(({ g }) => g)
    : deduped;
  const merged = statuses.length > 1
    ? (keyword ? rankGrantsByRelevance(dateOrdered, keyword) : dateOrdered).slice(0, limit)
    : dateOrdered;

  const failedStatuses = statuses.filter((_, i) => runs[i].degraded);
  const degraded = failedStatuses.length > 0;
  const anyUnknownTotal = runs.some((r) => r.degraded || r.total === null);
  const allRunsFullyCovered = !anyUnknownTotal && runs.every((r) => r.grants.length >= (r.total as number));
  // Single status: upstream total (or null if unknown).
  // Multi-status: only report a unique merged total when every status returned its full set so
  // deduplication inspected all rows; otherwise report null and expose honest per-status totals.
  const total = anyUnknownTotal
    ? null
    : statuses.length === 1
      ? runs[0].total
      : allRunsFullyCovered
        ? deduped.length
        : null;
  const statusTotals: Partial<Record<GrantStatus, number | null>> | undefined = statuses.length > 1
    ? Object.fromEntries(statuses.map((s, i) => [s, runs[i].degraded ? null : runs[i].total]))
    : undefined;
  const forecastedIdx = statuses.indexOf('forecasted');
  const forecastedCount = forecastedIdx === -1 || runs[forecastedIdx].degraded
    ? null
    : merged.filter((g) => (g.status || '').toLowerCase() === 'forecasted').length;

  const res = {
    grants: merged,
    degraded,
    total,
    agencyFiltered: runs.some((r) => r.agencyFiltered),
  };
  const grounded = res.grants.length > 0;
  const result: GrantsToolResult = {
    queried: {
      ...(input.keyword ? { keyword: input.keyword } : {}),
      ...(input.agency ? { agency: input.agency } : {}),
      status,
    },
    grants: res.grants,
    _meta: {
      grounded,
      degraded: res.degraded,
      count: res.grants.length,
      total: res.total,
      statuses_searched: statuses,
      ...(statusTotals ? { status_totals: statusTotals } : {}),
      forecasted_count: forecastedCount,
      ...(failedStatuses.length > 0
        ? {
            failed_statuses: failedStatuses,
            incomplete_reason: `Grants.gov query failed for: ${failedStatuses.join(', ')}`,
          }
        : {}),
    },
  };
  if (mcpFlags.aiHint) {
    const incompleteEmpty = !grounded && (res.degraded || res.total === null);
    result._ai_hint = {
      summary: res.degraded
        ? (grounded
          ? `Returned ${res.grants.length} grant(s), but Grants.gov failed for ${failedStatuses.join(', ')} — totals are unknown; do not treat missing statuses as zero.`
          : 'Grants.gov could not be reached — retry; do not state there are no grants.')
        : grounded
        ? `${res.grants.length} ${status} grant(s)${res.agencyFiltered ? ' (agency-filtered)' : res.total !== null ? ` of ~${res.total} matching` : ''}. Top: ${res.grants[0].title} (${res.grants[0].agency}).`
        : incompleteEmpty
        ? `No ${status} grants were returned in the fetched window, and full coverage is incomplete (total unknown) — do not state no grants exist.`
        : `No ${status} grants matched. Broaden the keyword or drop the agency/category.`,
      how_to_use: grounded
        ? 'Grants are ranked by what the keyword names (match: title first, then assistance listing, then synopsis only). A grant with status forecasted is a PLAN, not an open opportunity: say so. Cite closeDate for the deadline and awardCeiling for size. These are grants (assistance), not contracts — different application path than SAM.gov.'
        : incompleteEmpty
        ? 'No grants were returned and coverage is incomplete (upstream failure or truncated agency window); say the result is incomplete rather than stating none exist.'
        : 'No grounded grants; say none matched rather than inventing one.',
      key_caveats: [
        'Agency is a client-side prefix filter (a hit\'s agencyCode is like "DOD-AMRAA").',
        'awardCeiling can be null when Grants.gov omits it.',
      ],
    };
  }
  return result;
}
