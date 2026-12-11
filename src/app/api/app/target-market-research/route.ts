/**
 * /api/app/target-market-research
 *
 * POST endpoint that returns the merged Target Market Research data
 * set for the Mindy research workspace. Replaces the 3-card "Start
 * Here" black box with a full agency table the user can sort, filter,
 * and use to plan their BD outreach.
 *
 * Naming note: the original draft of this route used "target-accounts"
 * but that's enterprise SaaS sales jargon. Mindy uses plain federal-BD
 * language per the project vocabulary rule — "Target Market Research"
 * is what BD people actually call it. See
 * `tasks/target-market-research-roadmap.md` for the broader vision.
 *
 * Per the roadmap, this endpoint joins FOUR data sources per office
 * row:
 *
 *   1. USASpending — via existing /api/usaspending/find-agencies
 *      → setAsideSpending, contractCount, satSpending, microSpending,
 *        sub-agency hierarchy, office codes
 *
 *   2. Pain points — shared sourced reader (living GAO first, legacy JSON fallback)
 *      → painPointCount, painPointCategories; sourced vs legacy distinguishable
 *
 *   3. SAM opportunities — from sam_opportunities table
 *      → openOppCount (current active SAM solicitations at this agency)
 *
 *   4. SAM events — from sam_events table per PRD-federal-events-database.md
 *      → upcomingEventCount (industry days / RFIs / webinars next 90 days)
 *
 * Pre-computed sort metrics per row so the UI can switch lenses
 * without re-fetching:
 *   - top_spending = setAsideSpending
 *   - easy_entry_sat = satContractCount / contractCount (% under SAT)
 *   - contracts = contractCount
 *   - vendor_density = (read from primes count when we add primes layer)
 *
 * Cached 24h in agency_target_data_cache keyed by
 * (naics, business_type, veteran_status). Cache miss = ~3-8s. Cache
 * hit = ~50ms.
 *
 * Pro-gated. Free users get a smaller teaser slice.
 */
import { NextRequest, NextResponse } from 'next/server';
import { assertRankingComplete } from '@/lib/integrity/postconditions';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import { createClient } from '@supabase/supabase-js';
import { verifyMIAccess, verifyClaimedIdentity, identityFailureResponse } from '@/lib/api-auth';
import { expandNAICSCodes, parseNAICSInput } from '@/lib/utils/naics-expansion';
import {
  getPainPointsForAgency,
  getPainPointsByNaics,
} from '@/lib/agency-hierarchy/pain-points-linker';
import { getAgencySourcedIntelligence } from '@/lib/strategic-intel/sourced-pain-points';
import { matchedPrimesForRow, agencyIdentity, type MatchedPrime } from '@/lib/target-list/prime-match';
import { snapshotForRow } from '@/lib/target-list/target-snapshot';
import { getEnhancedAgencyInfo, getAllCommands } from '@/lib/utils/command-info';
import { keywordCoverage, CoverageDeadlineError, KeywordCoverageNotEstablishedError, deriveCoverageKeywords, buildSearchKeywords, buildMarketFilter, marketFilterToUsaspending } from '@/lib/market/keyword-coverage';
import { internalBaseUrl } from '@/lib/utils/internal-base-url';
import { excludeDodRows, type CategoryRowIdentity } from '@/lib/market/category-dod-filter';
import { countCategoryActivityRows, emptyMarketResponse, isUsableCategoryRow, UNCONFIRMED_EMPTY_MESSAGE, type RosterOutcome } from '@/lib/market/find-agencies-outcome';
import { MARKET_SPEND_WINDOW, MARKET_SPEND_WINDOW_LABEL, setAsideMap, veteranMap, getStateFromZip } from '@/lib/utils/usaspending-helpers';
import { pickLocationWidening } from '@/lib/market/location-widening-note';
import { SIMPLIFIED_ACQUISITION_THRESHOLD } from '@/lib/utils/agency-priority';

// Bounded per-agency contract-count calls (anchored rows, cache-miss only) push the
// worst case past the default; give the function room. Cache hits are instant.
export const maxDuration = 120;
import { dodaacCodesForAgency } from '@/lib/gov-contacts/dodaac-directory';
import { normalizeAgencyKey } from '@/lib/gov-contacts/agency-key';
import { observeProGateIdentity } from '@/lib/auth-observability';
import { shadowEntitlement } from '@/lib/entitlements/shadow';
import { parseCategoryPass, resolveTmrSetAside } from '@/lib/market/tmr-set-aside';
import { buildSpendScope, type TotalSpendingBasis, type SpendScope } from '@/lib/target-list/spend-incumbents';

const FREE_TIER_ROW_LIMIT = 10;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const EVENT_HORIZON_DAYS = 90;

// Normalize an agency name to a stable key by stripping department/agency
// filler and keeping the core tokens. Makes "DEPT OF DEFENSE",
// "Department of Defense", and "VETERANS AFFAIRS, DEPARTMENT OF" all match
// their spending-side equivalents. Used to join sam_opportunities /
// sam_events (keyed by top-level DEPARTMENT) to the spending agency rows.
// normalizeAgencyKey is the SHARED canonical (src/lib/gov-contacts/agency-key.ts) — it was
// EXTRACTED from this very route so the open_opp_count backfill counts opportunities the same way
// this view does (its docstring says so). It was extracted but this route kept a byte-identical
// private copy instead of importing it — the exact FM-07 drift trap (tune the canonical, this copy
// silently diverges, agency joins stop reconciling). Now imported. (2026-07-28 dedup.)

/** Best sub-agency category total from spending_by_category for ranking. */
function categoryTotalForAgency(
  categoryTotalByKey: Record<string, number>,
  subAgency?: string,
  parentAgency?: string,
  name?: string,
): number {
  // Only fall back to the PARENT department total for a department-level row
  // (no distinct sub-agency, or sub-agency === the department). A real
  // sub-agency (e.g. FERC under Department of Energy) must NOT inherit the
  // department-wide total — that's how FERC read $65.9B (Energy's number).
  // It keys off its own sub-agency/name total, falling to its sampled award
  // spend when it isn't in the category response.
  const subKey = normalizeAgencyKey(subAgency || '');
  const parentKey = normalizeAgencyKey(parentAgency || '');
  const isDeptRow = !subKey || subKey === parentKey;
  const lookups = isDeptRow ? [subAgency, parentAgency, name] : [subAgency, name];
  const keys = lookups.map((s) => normalizeAgencyKey(s || '')).filter(Boolean);
  return keys.reduce((best, k) => Math.max(best, categoryTotalByKey[k] || 0), 0);
}

/**
 * Look up a set-aside category value while preserving ABSENCE (`undefined`) vs a REPORTED
 * non-positive amount (`0` or negative deobligation), AND verifying buyer identity/parent
 * so a same-named sub-agency under a different department (or an ambiguous key collision)
 * can never supply an established $0 or spend figure for this row.
 */
function verifiedSetAsideForAgency(
  setAsideByKey: Record<string, number>,
  entryByKey: Map<string, CategoryRowIdentity>,
  ambiguousKeys: Set<string>,
  tierEntryByKey: Map<string, CategoryRowIdentity>,
  subAgency?: string,
  parentAgency?: string,
  name?: string,
): number | undefined {
  const subKey = normalizeAgencyKey(subAgency || '');
  const parentKey = normalizeAgencyKey(parentAgency || '');
  const isDeptRow = !subKey || subKey === parentKey;
  const lookups = isDeptRow ? [subAgency, parentAgency, name] : [subAgency, name];
  const keys = lookups.map((s) => normalizeAgencyKey(s || '')).filter(Boolean);
  let best: number | undefined;
  for (const k of keys) {
    if (ambiguousKeys.has(k)) continue;
    if (!Object.prototype.hasOwnProperty.call(setAsideByKey, k)) continue;
    const setAsideEntry = entryByKey.get(k);
    if (!tierEntryMatchesRow(setAsideEntry, parentAgency)) continue;
    // When the total category pass also identified THIS buyer (matching parent), compare
    // category codes via categoryEntriesMatch so a same-named buyer under the same parent
    // with a different code cannot supply $0 or spend.
    const rosterEntry = tierEntryByKey.get(`awarding_subagency|${k}`)
      ?? (isDeptRow ? tierEntryByKey.get(`awarding_agency|${k}`) : undefined);
    if (rosterEntry && tierEntryMatchesRow(rosterEntry, parentAgency) && !categoryEntriesMatch(rosterEntry, setAsideEntry)) {
      continue;
    }
    const v = setAsideByKey[k];
    best = best === undefined ? v : Math.max(best, v);
  }
  return best;
}

/**
 * Verify a returned set-aside category entry agrees with a `cat:` roster entry:
 * if either carries a parent agency, BOTH must carry the same parent (an uncorroborated
 * name-only entry cannot attach a confirmed $0 or spend to a parent-scoped buyer), and
 * if both carry codes they must agree. When `setAsideEntry` is absent (`undefined`),
 * absence semantics remain controlled by `passComplete && rosterUnambiguous`.
 */
function categoryEntriesMatch(
  rosterEntry: CategoryRowIdentity | undefined,
  setAsideEntry: CategoryRowIdentity | undefined,
): boolean {
  if (!rosterEntry || !setAsideEntry) return true;
  const parentOf = (e: CategoryRowIdentity) =>
    agencyIdentity(e.agency_name || '')
    || agencyIdentity((e.agency_slug || '').replace(/-/g, ' '))
    || agencyIdentity(e.agency_abbreviation || '');
  const pA = parentOf(rosterEntry);
  const pB = parentOf(setAsideEntry);
  if ((pA || pB) && (!pA || !pB || pA !== pB)) return false;
  const cA = (rosterEntry.code || '').trim().toUpperCase();
  const cB = (setAsideEntry.code || '').trim().toUpperCase();
  if (cA && cB && cA !== cB) return false;
  return true;
}

// Derive SEARCH KEYWORDS moved to @/lib/market/keyword-coverage (deriveCoverageKeywords).

/**
 * Apply the market's place-of-performance state scope to a raw USASpending filter
 * object, matching how find-agencies scopes its search. Centralized so EVERY
 * USASpending call in this route scopes states the same way — the $116B/FERC bug
 * was the states dimension reaching find-agencies but NOT spending_by_category
 * because each call hand-built its own filter. Any new USASpending call must run
 * its filter through this (and read scope from the single `marketScope` object).
 */
function applyStateScope(filter: Record<string, unknown>, states: string[]): Record<string, unknown> {
  if (states.length > 0) {
    filter.place_of_performance_locations = states.map((state) => ({ country: 'USA', state }));
  }
  return filter;
}

/**
 * Dev/observability tripwire: the headline market total and the displayed rows
 * must be in the same ballpark, and no sub-agency can out-spend its own parent
 * department. When either invariant breaks, the numbers came from MISMATCHED
 * scopes (e.g. national total vs state-scoped rows) — log loudly so it's caught
 * in review/logs instead of by a user staring at $116B. Never throws.
 */
function reconcileMarketTotals(opts: {
  authoritativeMarketTotal: number;
  rows: Array<{ name?: string; totalSpending?: number | null; metric_top_total?: number }>;
  states: string[];
}): number {
  const { authoritativeMarketTotal, rows, states } = opts;
  try {
    if (!rows.length) return authoritativeMarketTotal;
    // Sum of the DISTINCT top-level (parent-department) rows — a conservative
    // floor for the market total. We use the max per parent so multiple offices
    // under one department don't double-count.
    const byParent = new Map<string, number>();
    for (const r of rows) {
      const key = (r.name || '').trim().toLowerCase();
      const v = r.metric_top_total || r.totalSpending || 0;
      if (key && v > byParent.get(key)!) byParent.set(key, v);
      else if (key && !byParent.has(key)) byParent.set(key, v);
    }
    const topRow = Math.max(0, ...rows.map((r) => r.metric_top_total || r.totalSpending || 0));
    // A single agency/office can't exceed the WHOLE market total. When it does,
    // the headline came from a narrower scope than the rows (the $14.5M-headline-
    // over-$1.8B-CMS-row bug, Jul 8). Floor the headline at the largest single
    // component so it can never be smaller than a number shown beneath it.
    if (authoritativeMarketTotal > 0 && topRow > authoritativeMarketTotal * 2) {
      console.warn(
        `[target-market-research] RECONCILE: top row ($${Math.round(topRow / 1e6)}M) exceeds the ` +
        `market total ($${Math.round(authoritativeMarketTotal / 1e6)}M) by >2× — flooring headline to ` +
        `the largest component. states=[${states.join(',')}]`,
      );
      return Math.max(authoritativeMarketTotal, topRow);
    }
    return authoritativeMarketTotal;
  } catch {
    return authoritativeMarketTotal; // never let reconciliation break the response
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

// OSBP resolver (#29): match the contracting OFFICE/command against the stable
// 170-command directory FIRST (so NAVFAC → its own OSBP, not the Navy-wide one),
// then fall back to sub-agency/parent. Built once, cached.
type SmallBizOffice = { name?: string; director?: string; email?: string; phone?: string; address?: string };
let _commandOsbpIndex: Array<{ keys: string[]; sb: SmallBizOffice }> | null = null;
function commandOsbpIndex() {
  if (_commandOsbpIndex) return _commandOsbpIndex;
  _commandOsbpIndex = [];
  for (const c of getAllCommands()) {
    const sb = (c as { smallBusinessOffice?: SmallBizOffice }).smallBusinessOffice;
    if (!sb?.director) continue;
    const keys = [c.abbreviation, c.fullName].filter(Boolean).map(s => String(s).toUpperCase());
    _commandOsbpIndex.push({ keys, sb });
  }
  return _commandOsbpIndex;
}
function resolveOsbp(office?: string, subAgency?: string, parentAgency?: string): SmallBizOffice | null {
  const officeU = (office || '').toUpperCase();
  if (officeU) {
    // Command-specific match: the office name contains the command's abbrev/name.
    for (const entry of commandOsbpIndex()) {
      if (entry.keys.some(k => k.length >= 3 && (officeU.includes(k) || k.includes(officeU)))) return entry.sb;
    }
  }
  // Fall back to the agency-level OSBP (sub-agency, then parent). Generic
  // fallbacks are labeled, not asserted as that agency's OSBP.
  const primary = getEnhancedAgencyInfo(office || subAgency || parentAgency || '', subAgency || '', parentAgency || '');
  if (primary.osbpSource === 'directory' && primary.smallBusinessContact) return primary.smallBusinessContact;
  const secondary = getEnhancedAgencyInfo(subAgency || '', subAgency || '', parentAgency || '');
  if (secondary.osbpSource === 'directory' && secondary.smallBusinessContact) return secondary.smallBusinessContact;
  return null;
}

interface FindAgenciesAgency {
  id: string;
  name: string;
  contractingOffice?: string;
  subAgency?: string;
  parentAgency?: string;
  hasSpecificOffice?: boolean;
  isEstimated?: boolean;
  agencyCode?: string;
  subAgencyCode?: string;
  officeId?: string;
  location?: string;
  setAsideSpending: number;
  contractCount: number;
  satSpending?: number;
  satContractCount?: number;
  microSpending?: number;
  microContractCount?: number;
  priorityScore?: number;
  avgBidders?: number | null;        // Added 2026-05-25: USAspending Number of Offers avg
  uniqueVendorCount?: number;        // Added 2026-05-25: distinct primes who won at this office
}

interface TargetMarketResearchRow {
  // Identity
  id: string;
  name: string;
  contractingOffice: string;
  subAgency: string;
  parentAgency: string;
  officeId: string;
  location: string;

  // USASpending money signals
  /** null = not established for this row (render "—", never $0). */
  setAsideSpending: number | null;
  /** ALL contracts (no set-aside filter); null when the buyer appeared only in the set-aside pass (outside top-100 total). */
  totalSpending: number | null;
  /**
   * How totalSpending was measured. Only 'agency_category' (the authoritative spending_by_category
   * total) is complete; office rows are always 'office_sampled' (find-agencies caps award pagination).
   * My Target List saves totalSpending only for 'agency_category' (src/lib/target-list/spend-incumbents.ts).
   * metric_top_total is NOT the row's own total on office rows (it is the sub-agency category total).
   */
  totalSpendingBasis: TotalSpendingBasis;
  /**
   * The total a saved target may persist: the authoritative spending_by_category amount of this
   * rollup's OWN tier (awarding_subagency for a sub-agency, awarding_agency for a department), never
   * the merged ranking value. null for office rows and when the tier entry is absent or ambiguous.
   */
  savedTotalSpending: number | null;
  /**
   * Row's own award-sample total from find-agencies (null when not sampled, e.g. `cat:` roster rows).
   * Shown in the drawer/modal for `agency_sampled` rollups whose tier/parent check rejected the
   * merged category total — never the rejected merged `totalSpending`.
   */
  sampledTotalSpending?: number | null;
  /** Response-time only (never cached): the signed snapshot carries a saved total. */
  snapshot_has_total?: boolean;
  /** Response-time only (never cached): what this response's category totals were measured for. */
  spend_scope_label?: string | null;
  /** The spend window totalSpending was measured over (MARKET_SPEND_WINDOW_LABEL). */
  totalSpendingWindow: string;
  contractCount: number;
  satSpending: number;
  satContractCount: number;

  // Pre-computed sort metrics. Each is a number 0..∞ so the UI
  // can just sort DESC on whichever the user picked.
  /** = setAsideSpending for NAICS searches (null = not established); keyword-grounded total for keyword searches. */
  metric_top_spending: number | null;
  metric_top_total: number;        // = totalSpending — surfaces market giants like USACE
  metric_contracts: number;        // = contractCount
  metric_easy_entry: number;       // satContractCount / max(contractCount,1)
  metric_budget_growth: number;    // YoY % growth (not yet computed — 0 for v1)

  // Enrichments
  painPointCount: number;          // # pain points logged for this agency
  openOppCount: number;            // # current SAM opps (office-anchored for DoD sub-agencies)
  // For a DoDAAC-anchored DoD sub-agency, the broader department-wide open count
  // — so the UI can be honest when the office count is 0 ("none open at DARPA now;
  // N at DoD-wide"). null for agencies that aren't office-anchored.
  oppCountDodWide?: number | null;
  upcomingEventCount: number;      // # events in next 90 days

  // Decision intel added 2026-05-25 for the triage card (StartTrackingModal).
  // Surfaces competitive density signals so users can pick smart targets,
  // not just biggest-spender targets.
  avgBidders: number | null;       // Avg # of offers received per contract; null if no data
  uniqueVendorCount: number;       // Distinct primes who won at this office (Recipient Name dedupe)
  smallBizPercent: number | null;  // From SBA Goaling Report (FY23). Null if no data for parent.
  /**
   * Top 3 primes from the static prime DB matched by agency NAME (never office-level), each with
   * what actually matched (matched_level / matched_name; see src/lib/target-list/prime-match.ts).
   */
  topPrimes: MatchedPrime[];
  /**
   * Server-signed snapshot for saving this row to My Target List (src/lib/target-list/target-snapshot.ts).
   * Added at RESPONSE time, never stored in the cache; null for an unverified caller.
   */
  target_snapshot?: string | null;

  // Display flags so the UI can render chips inline with the row
  hasOSBP: boolean;                // We have an OSBP contact for this agency
  osbp: { name?: string; director?: string; email?: string; phone?: string; address?: string } | null;  // Small Business office (stable command directory)
  isSubAgency: boolean;
  /** True for agency/sub-agency rollup rows (false for specific contracting offices). */
  isRollup?: boolean;
  /** True when satSpending was established (SAT category pass succeeded/covered this buyer, or sampled awards had SAT). */
  satEstablished?: boolean;
  /** True when spending was distributed by a static formula (expandGenericDoDAgency) rather than sampled from awards. */
  isEstimated?: boolean;
  satRatio: number;                // 0..1, for the "Easy Entry" badge
  /** Office row whose sub-agency ALSO has a rollup row here. Sum one or the other, never both. */
  coveredByRollup?: boolean;
}

interface FindAgenciesPayload {
  success: boolean;
  agencies?: FindAgenciesAgency[];
  totalCount?: number;
  totalSpending?: number;
  satSummary?: unknown;
  error?: string;
  // When find-agencies rejects the NAICS itself (validateNaicsCode failed),
  // it returns error:'invalid_naics' plus a human message + replacement codes.
  // Pass these through so the user gets a recovery path, not a dead end.
  naicsValidationError?: string;
  suggestedNaicsCodes?: Array<{ code: string; name: string }>;
  message?: string;
  /** At least one USAspending request errored: an empty `agencies` is unconfirmed. */
  upstream_failed?: boolean;
  /** 1 = state only, 2 = + bordering, 3 = + extended region, 4 = nationwide. */
  locationTier?: number;
  searchedState?: string | null;
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();

  try {
    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const {
      naicsCode: rawNaicsCode,
      keyword: rawKeyword,
      profileKeywords: rawProfileKeywords,
      businessType = '',
      veteranStatus = '',
      zipCode = '',
      pscCode = '',
      excludeDOD = false,
      locationStates = [],
      email,
    } = body as {
      naicsCode?: string;
      keyword?: string;        // KEYWORD-FIRST (#59): "drones" → Mindy auto-derives the NAICS set
      profileKeywords?: string[]; // Auto mode: saved profile keywords unioned into agency discovery
      businessType?: string;
      veteranStatus?: string;
      zipCode?: string;
      pscCode?: string;
      excludeDOD?: boolean;
      locationStates?: string[]; // States filter — scopes spend to these states (place of perf)
      email?: string;
      refresh?: boolean;       // staff-only: bypass the 24h cache to force a fresh compute (verification)
    };

    // R0 observability (behaviour-neutral): records whether this claimed email carried a verified identity.
    observeProGateIdentity(request, email);
    if (!email) {
      return NextResponse.json({ error: 'email is required' }, { status: 400 });
    }
    // A bare NAICS code sent as a keyword is a CODE, not a phrase — route it as
    // NAICS so we rank by the exact industry, not a text-match on the digits (which
    // derives nonsense keywords and ranks the wrong agencies). Defense for any
    // caller (MCP, deep-link, direct) that passes keyword="236220".
    let keyword = rawKeyword;
    let rawNaicsForMap = rawNaicsCode;
    if (keyword && keyword.trim() && !(rawNaicsCode && rawNaicsCode.trim()) && /^\d{2,6}$/.test(keyword.trim())) {
      rawNaicsForMap = keyword.trim();
      keyword = undefined;
    }
    const wantRefresh = Boolean((body as { refresh?: boolean }).refresh);

    // DEFAULT THE SET-ASIDE TO SMALL BUSINESS (Eric, Jun 23, 2026). With no
    // business type chosen, the WITH-set-aside pass collapsed to raw total, so
    // the "Set-Aside $" column mirrored "Total $" on every row (meaningless).
    // Default to general Total Small Business set-aside (setAsideMap['Small
    // Business'] = SBA/SBP) so the column always shows a real carve-out. A user
    // who picks a specific socioeconomic type (8(a)/SDVOSB/WOSB/HUBZone) still
    // overrides this. The no-set-aside TOTAL pass below stays at '' regardless.
    const effectiveBusinessType = (businessType || '').trim() || 'Small Business';

    // KEYWORD-FIRST resolution (#59 — Eric: NAICS is the wrong primary key; a
    // keyword like "drones" sprawls across 70+ codes and the obvious code is both
    // over-broad AND incomplete). When a keyword is given (and no explicit NAICS),
    // auto-derive the NAICS set that covers ~90% of that keyword's real market —
    // the user never manages codes. We attach coverage stats for the UI.
    let naicsCode = rawNaicsForMap;
    let coverage: Awaited<ReturnType<typeof keywordCoverage>> | null = null;
    // A "keyword" that is really NAICS code(s) (e.g. "236220" or "236220, 238220")
    // must NOT be text-searched — keywordCoverage would run a USASpending keyword
    // search for the literal number (matches nothing meaningful, then ranked NASA
    // for 236220) and balloon it into related codes. Treat it as an exact NAICS
    // input instead. Eric, Jul 15 2026 (defense-in-depth for any caller incl. MCP).
    const kwTrim = (keyword || '').trim();
    const kwTokens = kwTrim ? kwTrim.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean) : [];
    const keywordIsNaics = kwTokens.length > 0 && kwTokens.every((t) => /^\d{2,6}$/.test(t));
    const keywordForCoverage = keywordIsNaics && !(rawNaicsCode && rawNaicsCode.trim())
      ? '' // a numeric NAICS keyword is not a discovery term — use the code path
      : kwTrim;
    if (keywordIsNaics && !(rawNaicsCode && rawNaicsCode.trim())) {
      naicsCode = kwTokens.join(', '); // exact NAICS ranking, no coverage expansion
    } else if (keywordForCoverage) {
      // Always compute coverage when a keyword is present — it powers the LESSON
      // banner (total market, code count, hidden %). Sport mode also pins
      // suggest-codes chips into formData for report generation — but the agency
      // search MUST use the full 90%-coverage set from the keyword, not those
      // top-8 chips (Eric: every keyword returned the same ~96 agencies).
      try {
        coverage = await keywordCoverage(keywordForCoverage);
      } catch (err) {
        if (err instanceof KeywordCoverageNotEstablishedError || err instanceof CoverageDeadlineError) {
          return NextResponse.json({
            error: 'Market coverage is not established',
            evidence_status: 'NOT_ESTABLISHED',
          }, { status: 503 });
        }
        throw err;
      }
      if (coverage && coverage.coverageCodes.length) {
        naicsCode = coverage.coverageCodes.join(', ');
      }
    }

    // At least one classifier required — NAICS OR PSC OR a resolvable keyword.
    const hasNaics = !!(naicsCode && naicsCode.trim());
    const hasPsc = !!(pscCode && pscCode.trim());
    if (!hasNaics && !hasPsc) {
      return NextResponse.json({
        error: keywordForCoverage ? `Couldn't find a federal market for "${keywordForCoverage}". Try a broader term.` : 'naicsCode, pscCode, or keyword is required',
      }, { status: 400 });
    }
    // Normalize to definite strings for all downstream uses (cache key
    // + find-agencies bodies). Either may be '' now that PSC-only is
    // valid — find-agencies crosswalks PSC→NAICS when NAICS is blank.
    const naics = (naicsCode || '').trim();
    const psc = (pscCode || '').trim();

    const profileKeywords = Array.isArray(rawProfileKeywords)
      ? rawProfileKeywords.map((k) => String(k).trim()).filter((k) => k.length >= 3).slice(0, 5)
      : [];
    const searchKeywords = buildSearchKeywords({ keyword: keywordForCoverage, coverage, profileKeywords });
    const marketFilter = buildMarketFilter({ coverage, pscCode: psc, keyword: keywordForCoverage });

    // Tier check. Free users still see data, just fewer rows.
    // R1: only a VERIFIED identity can raise the tier. An anonymous caller gets the Free result
    // (the same rows a Free account sees); a claim that contradicts the session is refused.
    const identity = await verifyClaimedIdentity(request, email);
    if (identity.status === 'mismatch') return identityFailureResponse(identity);
    const access = identity.status === 'verified'
      ? await verifyMIAccess(identity.email)
      : { tier: 'free' as const, isStaff: false };
    const isFree = access.tier === 'free' && !access.isStaff;
    if (identity.status === 'verified') {
      shadowEntitlement({ route: 'app/target-market-research POST', capability: 'market_research.full', email: identity.email, identityVerified: true, currentAllow: !isFree });
    }

    // Normalize the states filter so it participates in the cache key (different
    // state selections = different markets = different cache rows). No states column
    // exists on the cache table, so fold it into naics_code (avoids a migration).
    const normStates = (Array.isArray(locationStates) ? locationStates : [])
      .map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)).sort();
    const stateSuffix = normStates.length ? `|st:${normStates.join(',')}` : '';
    // A ZIP with no States filter scopes find-agencies to the ZIP's state (then widens it
    // when results are thin), so the ZIP's state is a different market too. Without it a
    // ZIP search could be served another location's cached rows (and widening note).
    const zipState = !normStates.length && typeof zipCode === 'string' && zipCode.trim()
      ? getStateFromZip(zipCode)
      : null;
    const zipSuffix = zipState ? `|zip:${zipState}` : '';

    // SINGLE SOURCE OF TRUTH for the market scope. Every USASpending call below
    // derives its filter from THIS object — the $116B/FERC bug was the `states`
    // dimension reaching find-agencies but not spending_by_category because each
    // call hand-assembled its own filter. To add a filter dimension: add it here,
    // then thread it into both the find-agencies body AND the category filter.
    const spendScope = buildSpendScope({ marketFilter, naics, sourceTerm: keywordForCoverage || null, states: normStates, excludeDOD: !!excludeDOD });
    // Snapshots are issued only to a verified caller (they bind to that email).
    const snapshotEmail = identity.status === 'verified' ? identity.email : null;
    const marketScope = {
      naics,
      psc,
      searchKeywords,
      marketFilter,
      states: normStates,                 // place of performance (2-letter codes)
      businessType: effectiveBusinessType,
      veteranStatus: veteranStatus || '',
      zipCode,
      excludeDOD,
    };

    // The keyword_coverage payload (#59 lesson banner + derived keywords). Built
    // ONCE here so it can be both returned live AND persisted to the cache — that
    // way a keyword search can be cached without the coverage vanishing on a hit
    // (the original reason keyword searches skipped the cache).
    // Coverage NAICS/PSC shares are measured distribution, not market identity.
    // Ranking stays on the keyword (or a curated term-of-art PSC pin).
    const keywordCoveragePayload = coverage ? {
      keyword: coverage.keyword,
      total_market: coverage.totalMarket,
      naics_count: coverage.naicsCount,
      codes_used: coverage.coverageCodes.length,
      coverage_pct: Math.round(coverage.coveragePct * 100),
      top_code_pct: Math.round(coverage.topCodePct * 100),
      psc_count: coverage.pscCount,
      top_psc: coverage.topPsc,
      top_psc_pct: Math.round(coverage.topPscPct * 100),
      ranking_mode: marketFilter?.mode || 'keyword',
      ranking_label: marketFilter?.rankingLabel || `keyword "${coverage.keyword}"`,
      naics_identity_status: coverage.naicsIdentityStatus,
      uses_psc_ranking: marketFilter?.mode === 'keyword_psc',
      keywords: deriveCoverageKeywords(coverage),
      // Phase 0 semantic split — must not be read as MARKET_SPEND_WINDOW $
      fiscal_year: coverage.fiscalYear,
      window_kind: coverage.windowKind,
      window_label: coverage.windowLabel,
      question_kind: coverage.questionKind,
    } : null;

    // Cache schema version. Bump when the COMPUTED figures change so stale rows
    // (24h TTL) don't serve old numbers. sv2 = state-scoped authoritative total +
    // sub-agencies no longer inherit the parent department's national total.
    // sv4 = keyword searches are now cached (keyed on the phrase) — bump so the
    // first post-deploy hit for any keyword recomputes once and then stays put.
    // sv5 = agency roster anchored to spending_by_category (complete + stable buyer
    // list); bump so any sv4 rows recompute with the full roster.
    // sv6 = anchored rows now carry authoritative Set-Aside $ + SAT $ columns.
    // sv7 = anchored rows now carry contract COUNT (bounded per-agency count calls).
    // sv8 = fleet-wide flush of any lingering pre-Jul-8 rows (the broadened-sample
    // fallback that showed State #1 at $13.5B for NAICS 236220 vs its true $2.9B,
    // and a $45.1B headline vs the real $94.4B). The compute has been correct since
    // 40fb9413 (Jul 8); this bump orphans every old entry so no stale render survives.
    // sv9 = keyword coverage no longer collapses ranking to the lead NAICS from a
    // BQ description-match share (HVAC≠236220, drones≠336411). Stale sv8 rows that
    // stored ranking_mode=naics for those phrases must recompute.
    // sv10 = Phase 0 window/question labels on keyword_coverage (1-FY description
    // match ≠ MARKET_SPEND_WINDOW 3-FY market size).
    // sv11 = Set-Aside $ is now null ("—") where it was never established instead of
    // a fabricated $0. Every office row had been zeroed (veteranStatus "Not
    // Applicable" was read as a specific set-aside); sv10 rows carry those zeros, and
    // the Free view (first 10 rows = DoD/Army offices) showed $0 on every row.
    // sv12 = "Exclude DoD" now filters the category roster + department total and is
    // part of the key (|xdod); sv11 rows were shared between Exclude-DoD and
    // unrestricted searches, so either could serve the other's market for 24h.
    // sv13 = rows now carry totalSpendingBasis / totalSpendingWindow / topPrimesScope and the response
    // carries spend_scope (My Target List saves Total spend only from an 'agency_category' row, with its
    // window + scope). sv12 rows lack the basis, so they would save every total as unknown for 24h.
    // sv14 = topPrimes items carry matched_level/matched_name (topPrimesScope removed) and the cache
    // entry stores spend_scope in source_versions; a hit signs snapshots with the STORED scope.
    // sv15 = incumbents matched by agency IDENTITY + alias table (no substring matching), so cached
    // topPrimes from sv14 would carry substring matches (Coast Guard ← "STATE" primes).
    // sv16 = a row find-agencies flagged hasSpecificOffice is never 'agency_category' (sv15 rows could
    // carry that basis for an office whose label equals its parent's).
    // sv17 = such a row is classified as an OFFICE everywhere (its own spend, no set-aside, and it no
    // longer suppresses its sub-agency's category rollup row).
    // sv18 = rows carry savedTotalSpending (tier-specific, never the merged ranking total) and a rollup
    // that shares an office's exact name is tracked as "<Agency> (all offices)".
    // sv19 = (superseded tracking-name experiment, reverted).
    // sv20 = tier totals are keyed on the category row's identity (name + code + parent), not the display
    // name alone; two entries for one key that disagree on identity are ambiguous (null). Rollups are
    // tracked under their bare agency name again, as before sv18.
    // sv21 = a sub-agency rollup's saved total requires the category entry's parent to agree with the
    // row's parent (a same-named sub-agency under another department is not this buyer).
    // sv22 = append set-aside-only sub-agencies (outside top-100 by total, with totalSpending=null) and
    // carry rollup SAT provenance (`isRollup`, `satEstablished`) for honest SAT fallback math.
    // sv23 = rows carry sampledTotalSpending (own award sample, never the merged category total) so
    // agency_sampled rollups never show a rejected merged total, and setAsideSpending is capped against
    // the reconciled display total (tierTotal when established) so set-aside never exceeds displayed total.
    // sv24 = inconsistent set-aside > parent total resolves to null (unknown) and logs instead of
    // silently clamping or exceeding the displayed sample total; formula-estimated DoD commands carry
    // isEstimated so pop-ups never label them as award samples (Issue #3173).
    const SPEND_SCHEMA_VERSION = 'sv24';
    // Stable cache token. KEYWORD searches key on the normalized phrase — the
    // derived NAICS coverage set can drift run-to-run (keywordCoverage re-queries
    // live), so keying on it would miss every repeat and recompute different
    // numbers each time (Eric: "different even using the same search terms").
    // Keying on the phrase makes repeats deterministic + instant. Code searches
    // key on the NAICS set, folding in any profile keywords that also scope it.
    const kwNorm = (keywordForCoverage || '').trim().toLowerCase();
    const cacheToken = kwNorm
      ? `kw:${kwNorm}`
      : `${naics}${searchKeywords.length ? `|sk:${searchKeywords.join(',').toLowerCase()}` : ''}`;
    // Exclude DoD changes the market (roster, department total, find-agencies rows),
    // so it splits the key the same way states do (no column — folded into the string).
    const dodSuffix = excludeDOD ? '|xdod' : '';
    const cacheKey = {
      naics_code: `${cacheToken}${stateSuffix}${zipSuffix}${dodSuffix}|${SPEND_SCHEMA_VERSION}`,
      psc_code: psc,
      business_type: effectiveBusinessType,
      veteran_status: veteranStatus || '',
    };

    // Try cache first. 24h TTL. Cache misses (no row OR old row) fall
    // through to the live merge. Stale rows are overwritten by the
    // upsert at the bottom of the success path.
    const supabase = getSupabase();
    // Keyword searches are now CACHEABLE: the cache key is keyed on the phrase
    // (cacheToken above) and keyword_coverage is persisted in source_versions and
    // returned on a hit, so the lesson banner + derived keywords survive. This
    // makes repeat keyword research deterministic (same phrase → same numbers)
    // AND instant — the fix for "different even using the same search terms" and
    // the "still loading" wait. (Previously keyword/profile-keyword searches
    // skipped the cache, recomputing a live, slightly-different result each time.)
    // Staff can force a fresh compute (bypass the 24h cache) with { refresh: true }
    // — needed to verify a fix without waiting out the TTL. Non-staff can't, so a
    // user can't hammer the expensive USASpending fan-out on demand.
    const skipCache = wantRefresh && access.isStaff;
    try {
      const { data: cacheRow } = skipCache ? { data: null } : await supabase
        .from('agency_target_data_cache')
        .select('*')
        .eq('naics_code', cacheKey.naics_code)
        .eq('psc_code', cacheKey.psc_code)
        .eq('business_type', cacheKey.business_type)
        .eq('veteran_status', cacheKey.veteran_status)
        .maybeSingle();

      if (cacheRow && cacheRow.generated_at) {
        const age = Date.now() - new Date(cacheRow.generated_at).getTime();
        const rows = (cacheRow.agencies || []) as TargetMarketResearchRow[];

        // Freshness gate. We used to ALSO force-refetch any cache whose
        // rows all had satSpending=0, to recover from an old broken code
        // path that wrote zeros for everyone. But that wrongly rejects
        // LEGITIMATE no-SAT results — e.g. PSC D316 (IT/cyber data
        // backup) buys above the $350K SAT threshold, so every row
        // genuinely has satSpending=0 and the cache could never hit.
        // The all-zero bug is moot now that the cache is psc-keyed on a
        // freshly-created table, so we trust any NON-EMPTY cached row
        // set and only treat an empty payload as stale.
        const cacheUsable = rows.length > 0;

        if (age < CACHE_TTL_MS && cacheUsable) {
          // The scope the CACHED totals were measured for, as stored with them. An entry without it
          // gets no saved total (the snapshot's total is null), never the newly resolved scope.
          const storedScope = parseStoredSpendScope(cacheRow.source_versions?.spend_scope);
          const sliced = withTargetSnapshots(isFree ? rows.slice(0, FREE_TIER_ROW_LIMIT) : rows, snapshotEmail, storedScope);
          return NextResponse.json({
            success: true,
            agencies: sliced,
            total_count: rows.length,
            total_spending: cacheRow.total_spending,
            // Reconciled figure stashed in source_versions; fall back to total_spending.
            relevant_spending: cacheRow.source_versions?.relevant_spending || cacheRow.total_spending || 0,
            spend_window_label: MARKET_SPEND_WINDOW_LABEL,
            spend_scope: storedScope,
            sat_summary: cacheRow.sat_summary,
            // #59 lesson banner survives the cache hit (persisted on write below).
            keyword_coverage: cacheRow.source_versions?.keyword_coverage || null,
            set_aside_complete: cacheRow.source_versions?.set_aside_complete === true,
            // How far find-agencies widened a ZIP search (null on entries written before this field).
            location_tier: typeof cacheRow.source_versions?.location_tier === 'number' ? cacheRow.source_versions.location_tier : null,
            searched_state: typeof cacheRow.source_versions?.searched_state === 'string' ? cacheRow.source_versions.searched_state : null,
            cached: true,
            cache_age_ms: age,
            free_tier_limited: isFree && rows.length > FREE_TIER_ROW_LIMIT,
          });
        }
      }
    } catch (cacheErr) {
      // Cache lookup is best-effort. Log and proceed to live merge.
      console.warn('[target-market-research] cache lookup failed (proceeding live):', cacheErr);
    }

    // Cache miss / stale. Two parallel find-agencies calls:
    //   (1) WITH set-aside filter -> per-office SET-ASIDE spend (existing)
    //   (2) WITHOUT set-aside filter -> per-office TOTAL spend
    // The second pass uses businessType/veteranStatus='' which short-
    // circuits the set-aside code build inside find-agencies, so we
    // get the raw total-contract spending per office (still filtered
    // by naics + state). Lets USACE/NAVFAC surface as the giants they
    // are even though only a slice of their work is set-aside.
    const findAgenciesStart = Date.now();
    // SAME-ORIGIN base URL from the incoming request — never a stale env var that may
    // point at an old (now-redirecting) domain. See internalBaseUrl() for the full bug.
    const baseUrl = internalBaseUrl(request);
    const findAgenciesInit = {
      method: 'POST' as const,
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow' as const, // belt + suspenders if a redirect ever sneaks in
    };
    const findAgenciesBody = (withSetAside: boolean) => JSON.stringify({
      naicsCode: marketScope.marketFilter ? '' : marketScope.naics,
      businessType: withSetAside ? marketScope.businessType : '',
      veteranStatus: withSetAside ? marketScope.veteranStatus : '',
      zipCode: marketScope.zipCode,
      locationStates: marketScope.states,   // states from the single scope object
      pscCode: marketScope.marketFilter ? '' : marketScope.psc,
      excludeDOD: marketScope.excludeDOD,
      searchKeywords: marketScope.searchKeywords,
      marketFilter: marketScope.marketFilter || undefined,
    });
    const [findRes, totalRes] = await Promise.all([
      fetch(`${baseUrl}/api/usaspending/find-agencies`, {
        ...findAgenciesInit,
        body: findAgenciesBody(true),
      }),
      fetch(`${baseUrl}/api/usaspending/find-agencies`, {
        ...findAgenciesInit,
        body: findAgenciesBody(false),
      }),
    ]);
    // find-agencies fans out to USASpending and, on a giant national market (e.g.
    // NAICS 561720 with no state), can itself hit its function budget → Vercel
    // returns a 504 HTML page, NOT JSON. A bare .json() there throws and the whole
    // route 500s with an unparseable-JSON error. Parse defensively: a non-JSON
    // primary response means the upstream timed out → return a clean, actionable
    // "narrow it down" result the panel already knows how to render, instead of a
    // 500. (Bug fix 2026-07-09 — reported as Market Research "Network error".)
    const safeJson = async (res: Response): Promise<FindAgenciesPayload> => {
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !ct.includes('application/json')) {
        return { success: false, error: res.status >= 500 ? 'upstream_timeout' : 'upstream_error' } as FindAgenciesPayload;
      }
      return (await res.json().catch(() => ({ success: false, error: 'upstream_error' }))) as FindAgenciesPayload;
    };
    const findData = await safeJson(findRes);
    const totalData = await safeJson(totalRes);
    const findAgenciesMs = Date.now() - findAgenciesStart;
    // How far find-agencies widened a ZIP-only search (state → bordering → region → nationwide).
    const locationWidening = pickLocationWidening(findData, totalData);

    // Upstream (find-agencies) timed out on a market too big to break down in the
    // budget. Tell the user how to make it succeed rather than dead-ending. The
    // panel keys on error==='market_too_large' to show the "narrow it down" copy.
    if (findData.error === 'upstream_timeout') {
      return NextResponse.json({
        success: false,
        error: 'market_too_large',
        message:
          'This market is large enough that the full breakdown timed out. Narrow it down — pick a state, add a set-aside, or use a more specific NAICS/PSC — then try again.',
        agencies: [],
        total_count: 0,
      });
    }

    // Only an explicit find-agencies FAILURE returns here. A successful but EMPTY
    // set-aside sample does NOT: a keyword search can have no set-aside awards while
    // the unrestricted search and the category roster find buyers, so the request
    // continues and the roster anchors the rows. Whether an empty result is a
    // CONFIRMED empty market is decided after the roster (emptyMarketResponse).
    if (!findData.success) {
      // If find-agencies rejected the NAICS itself (invalid_naics), surface the
      // real reason + suggested replacement codes instead of a dead end. This is
      // what a profile with a stale / malformed NAICS hits (e.g. a code
      // half-replaced in onboarding) — the user needs to know the code is bad.
      const isInvalidNaics = findData.error === 'invalid_naics';
      return NextResponse.json({
        success: false,
        error: isInvalidNaics ? 'invalid_naics' : (findData.error || 'upstream_error'),
        message: isInvalidNaics
          ? (findData.message || findData.naicsValidationError || `The NAICS code "${naics}" isn't valid. Pick a suggested code or update your profile.`)
          : UNCONFIRMED_EMPTY_MESSAGE,
        naicsValidationError: findData.naicsValidationError,
        suggestedNaicsCodes: findData.suggestedNaicsCodes,
        empty_confirmed: false,
        agencies: [],
        total_count: null,
      });
    }

    const findAgencies = findData.agencies || [];

    // ACCURATE TOTAL SPEND (Eric: USACE/NAVFAC weren't surfacing — the sampled
    // award re-aggregation under-counts the giants). USASpending's
    // spending_by_category gives the TRUE aggregate spend per subagency for the
    // NAICS — the same source the FPDS leaderboard uses. We map it by normalized
    // agency name and use it as the authoritative metric_top_total. Falls back
    // to the sampled total when an agency isn't in the category response.
    const categoryTotalByKey: Record<string, number> = {};
    // TIER-SPECIFIC totals for what a saved target may persist (2026-12-05). categoryTotalByKey merges
    // both tiers by normalized name and keeps the larger, so a sub-agency sharing its department's key
    // would inherit the department total. That merged map still drives the displayed ranking; a SAVED
    // total reads only its own tier. null = ambiguous: two entries for one normalized key whose identity
    // (display name + code + parent agency, as far as the response carries them) disagrees.
    const subagencyTierByKey = new Map<string, number | null>();
    const departmentTierByKey = new Map<string, number | null>();
    const tierIdentityByKey = new Map<string, string>();
    // The first (identity-consistent) entry per tier slot, so a saved total can be checked against the
    // row's own parent before it is trusted (see tierEntryMatchesRow).
    const tierEntryByKey = new Map<string, CategoryRowIdentity>();
    // Authoritative sub-agency roster (name + true total) from spending_by_category.
    // This is the COMPLETE, deterministic list of buyers in this market — used below
    // to anchor the agency rows so the chart/table can't be missing a real buyer just
    // because it didn't land in the sampled-award set (Eric: "it should not change
    // that drastically"). The sampled awards only ENRICH (offices, vendors, SAT).
    const subagencyCategoryTotals: Array<{ name: string; amount: number; parentAgency: string }> = [];
    // Authoritative per-sub-agency SET-ASIDE $ and SAT-eligible $ (≤ SAT threshold),
    // both from spending_by_category with the matching filter — deterministic, like
    // the total. Used to fill the Set-Aside $ and Easy-Entry/SAT columns on the
    // category-anchored rows (the buyers the award sample missed). Keyed by
    // normalizeAgencyKey(name).
    const setAsideCatByKey: Record<string, number> = {};
    // Buyer identity/parent metadata for set-aside category rows (mirrors subagencyTierByKey)
    // so a same-named sub-agency under another department or an ambiguous collision stays unknown.
    const setAsideIdentityByKey = new Map<string, string>();
    const setAsideEntryByKey = new Map<string, CategoryRowIdentity>();
    const setAsideAmbiguousKeys = new Set<string>();
    const setAsideCategoryEntries: Array<{ name: string; amount: number; parentAgency: string }> = [];
    const satCatByKey: Record<string, number> = {};
    // Whether the set-aside category pass actually ran + succeeded, and whether its
    // response was complete (fewer rows than the page limit). Without these, a
    // failed or truncated pass was indistinguishable from "this agency has $0
    // set-aside" — see resolveTmrSetAside (unknown is never zero).
    let setAsidePassEstablished = false;
    let setAsidePassComplete = false;
    // Same provenance for the SAT category pass so SAT fallback math never suppresses
    // covered offices behind a rollup whose SAT pass failed or truncated without it.
    let satPassEstablished = false;
    let satPassComplete = false;
    // A set-aside pass was REQUESTED (this business type / veteran status maps to
    // codes). If it was requested and did not establish, the result is not cached.
    let setAsidePassRequested = false;
    // Authoritative market total from spending_by_category at the DEPARTMENT level
    // (awarding_agency). Departments don't overlap, so summing them gives the true
    // market size WITHOUT the double-count you'd get summing sampled award rows.
    // This is what the top "Relevant spending" card should show (#2 reconciliation).
    let authoritativeMarketTotal = 0;
    const keywordGrounded = Boolean(marketFilter);
    // Shared category filter — hoisted out of the try so the anchored-row contract
    // COUNT calls below can reuse the exact same market scope.
    // expandFullCodes=false: 6-digit codes stay EXACT so the authoritative
    // "Relevant spending" total reflects the SEARCHED market, not the whole
    // 3-digit subsector (was inflating 541512 → all of 541xxx, 7×). Prefixes
    // still expand. Matches find-agencies + fpds-top-n.
    const expanded = expandNAICSCodes(parseNAICSInput(naics), false);
    const catFilterBase: Record<string, unknown> = {
      // Canonical 3-FY window shared with find-agencies + fpds-top-n so the
      // accurate-total figures reconcile with the rest of the dashboard.
      time_period: [{ start_date: MARKET_SPEND_WINDOW.start_date, end_date: MARKET_SPEND_WINDOW.end_date }],
      award_type_codes: ['A', 'B', 'C', 'D'],
    };
    if (marketFilter) {
      Object.assign(catFilterBase, marketFilterToUsaspending(marketFilter));
    } else if (expanded.length > 0) {
      catFilterBase.naics_codes = expanded;
    }
    // Scope the authoritative total to the SAME states as the agency search
    // (place of performance), via the shared helper + single marketScope. Without
    // this the headline "Relevant spending" + the Total $ column showed NATIONAL
    // figures while the agency list was state-scoped — FL/GA janitorial read as
    // $116B and FERC inherited Department of Energy's national $65.9B.
    applyStateScope(catFilterBase, marketScope.states);
    const catScopeUsable = Boolean(marketFilter || expanded.length > 0);
    // Tracks whether the AUTHORITATIVE department total (the headline "Relevant
    // spending") was actually obtained. When USASpending's aggregation endpoint
    // 5xx/times-out, this stays false and the headline would silently fall back to
    // the sampled row-sum — a 14× understatement with no signal (e.g. $2.79B shown
    // for a market that's truly $40B). We retry it, and if it STILL fails we flag
    // the response as partial so the UI/caller knows the headline is degraded
    // instead of trusting a wrong-but-plausible number. (Bug found by the
    // verify:data harness, Jul 9 2026.)
    let authoritativeTotalObtained = false;
    // Whether the sub-agency roster was obtained — part of the evidence for a
    // CONFIRMED empty market (an unknown roster is not "no buyers").
    let rosterOutcome: RosterOutcome = 'not_fetched';
    // Same, for the DEPARTMENT aggregate: spend there means the market is not empty.
    let departmentOutcome: RosterOutcome = 'not_fetched';
    // Bounded fetch helper with one retry for a slow/5xx category call. The
    // department total is the headline, so it's worth a second attempt.
    const fetchCategory = async (category: string, retries = 0): Promise<{ results: Array<{ name: string; amount: number } & CategoryRowIdentity>; complete: boolean } | null> => {
      for (let attempt = 0; attempt <= retries; attempt++) {
        try {
          const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_category', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(20_000),
            body: JSON.stringify({ category, filters: catFilterBase, subawards: false, limit: 100, page: 1 }),
          });
          if (res.ok) {
            // A 200 without a results ARRAY is not an answer — leave it null (failed)
            // so a malformed response can never count as a confirmed-empty roster.
            const payload = await res.json().catch(() => null);
            if (Array.isArray(payload?.results)) {
              const results = payload.results as Array<{ name: string; amount: number } & CategoryRowIdentity>;
              const hasNext = payload?.page_metadata?.hasNext === true;
              return { results, complete: results.length < 100 && !hasNext };
            }
          }
        } catch { /* fall through to retry / null */ }
      }
      return null;
    };
    try {
      if (catScopeUsable) {
        rosterOutcome = 'failed'; // until the sub-agency call answers
        departmentOutcome = 'failed'; // until the department call answers
        // Sub-agency + parent department totals (keyword or NAICS). Parent-level
        // keys let DoD/HHS rank correctly; sub-agency keys surface USACE/Navy.
        for (const category of ['awarding_subagency', 'awarding_agency'] as const) {
          // Retry ONLY the department total (the headline). The sub-agency roster
          // enriches rows and can degrade gracefully, but a missing headline is the
          // silent-wrong-number bug — so give it a second chance.
          const catResponse = await fetchCategory(category, category === 'awarding_agency' ? 2 : 0);
          if (!catResponse) continue;
          const { results: rawCatResults, complete: catComplete } = catResponse;
          // Assess row usability BEFORE Exclude-DoD filtering: any unusable/unparsed row
          // (even a DoD-tagged one) means the response cannot confirm an empty market.
          const allRawRowsUsable = rawCatResults.every(isUsableCategoryRow);
          // "Exclude DoD" applies to the category evidence too (USAspending has no
          // negation filter), so the roster, the department total and the
          // confirmed-empty decision describe the market the user selected.
          const catResults = excludeDodRows(rawCatResults, marketScope.excludeDOD);
          const tierMap = category === 'awarding_subagency' ? subagencyTierByKey : departmentTierByKey;
          for (const r of catResults) {
            if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
            const rawName = typeof r.name === 'string' ? r.name : '';
            const k = normalizeAgencyKey(rawName);
            if (k) categoryTotalByKey[k] = Math.max(categoryTotalByKey[k] || 0, typeof r.amount === 'number' && Number.isFinite(r.amount) ? r.amount : 0);
            if (k && typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount > 0) {
              const slot = `${category}|${k}`;
              const identity = JSON.stringify([
                rawName.trim(), (typeof r.code === 'string' ? r.code : '').trim(),
                (typeof r.agency_abbreviation === 'string' && r.agency_abbreviation.trim())
                  || (typeof r.agency_slug === 'string' && r.agency_slug.trim())
                  || (typeof r.agency_name === 'string' && r.agency_name.trim())
                  || '',
              ]);
              if (!tierMap.has(k)) { tierMap.set(k, r.amount); tierIdentityByKey.set(slot, identity); tierEntryByKey.set(slot, r); }
              else if (tierIdentityByKey.get(slot) !== identity) tierMap.set(k, null); // ambiguous buyer
              else if (tierMap.get(k) !== r.amount) tierMap.set(k, null); // same buyer, conflicting totals
            }
          }
          // Keep the SUB-AGENCY roster (true totals) to anchor the agency rows below.
          if (category === 'awarding_subagency') {
            for (const r of catResults) {
              if (isUsableCategoryRow(r) && r.amount > 0) {
                subagencyCategoryTotals.push({ name: r.name, amount: r.amount, parentAgency: typeof r.agency_name === 'string' ? r.agency_name : '' });
              }
            }
            // Assess emptiness from raw category rows (post Exclude-DoD), never the
            // display-filtered roster: unusable/unparsed rows, unnamed rows, negative
            // net obligations, or a truncated page cannot confirm an empty market.
            const activityCount = countCategoryActivityRows(catResults);
            rosterOutcome = !allRawRowsUsable || (!catComplete && activityCount === 0)
              ? 'failed'
              : { count: activityCount };
          }
          // Department-level pass = the authoritative non-overlapping market total.
          if (category === 'awarding_agency') {
            // Same raw-row emptiness rule: only complete, usable finite $0 rows leave it empty.
            departmentOutcome = { count: countCategoryActivityRows(catResults) };
            if (!allRawRowsUsable || (!catComplete && departmentOutcome.count === 0)) {
              departmentOutcome = 'failed';
            }
            // Only mark the department total authoritative when EVERY row had a usable finite
            // amount; a malformed/null row mixed with valid rows leaves the subtotal partial.
            const allDeptRowsValid = allRawRowsUsable;
            // Discard malformed department aggregates entirely so a partial subtotal is never
            // promoted as an unqualified Relevant Spending headline.
            authoritativeMarketTotal = allDeptRowsValid
              ? catResults.reduce((s, r) => s + r.amount, 0)
              : 0;
            authoritativeTotalObtained = allDeptRowsValid && authoritativeMarketTotal > 0;
          }
        }

        // TWO more deterministic sub-agency aggregates so the anchored rows get real
        // Set-Aside $ and SAT $ columns (not just the total). Same scope/filter as the
        // total — just adds (a) the SB set-aside codes for this businessType/veteran
        // status, and (b) the ≤ SAT-threshold amount bound. One call each, not per
        // agency, so it stays cheap + deterministic.
        const setAsideTypeCodes = [
          ...(setAsideMap[effectiveBusinessType] || []),
          ...(veteranMap[veteranStatus || ''] || []),
        ];
        const extraPasses: Array<{ key: 'setAside' | 'sat'; filters: Record<string, unknown> }> = [];
        if (setAsideTypeCodes.length > 0) {
          setAsidePassRequested = true;
          extraPasses.push({ key: 'setAside', filters: { ...catFilterBase, set_aside_type_codes: setAsideTypeCodes } });
        }
        extraPasses.push({
          key: 'sat',
          filters: { ...catFilterBase, award_amounts: [{ lower_bound: 1, upper_bound: SIMPLIFIED_ACQUISITION_THRESHOLD }] },
        });
        await Promise.all(extraPasses.map(async ({ key, filters }) => {
          try {
            const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_category', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: AbortSignal.timeout(20_000),
              body: JSON.stringify({ category: 'awarding_subagency', filters, subawards: false, limit: 100, page: 1 }),
            });
            if (!res.ok) return;
            // A 200 with missing/null/malformed `results` is NOT a pass: parse
            // first, and only mark the set-aside pass established (and possibly
            // complete) AFTER every row has been folded in without throwing.
            const parsed = parseCategoryPass(await res.json(), 100);
            if (!parsed) return;
            const filteredResults = excludeDodRows(parsed.results, marketScope.excludeDOD);
            const target = key === 'setAside' ? setAsideCatByKey : satCatByKey;
            for (const r of filteredResults) {
              const k = normalizeAgencyKey(r.name);
              if (!k) continue;
              if (key === 'setAside') {
                const identity = JSON.stringify([
                  r.name.trim(), (r.code || '').trim(),
                  (r.agency_abbreviation || r.agency_slug || r.agency_name || '').trim(),
                ]);
                if (!setAsideIdentityByKey.has(k)) {
                  setAsideIdentityByKey.set(k, identity);
                  setAsideEntryByKey.set(k, r);
                  setAsideCatByKey[k] = r.amount;
                } else if (setAsideIdentityByKey.get(k) !== identity || setAsideCatByKey[k] !== r.amount) {
                  setAsideAmbiguousKeys.add(k);
                }
                if (r.name && r.amount > 0) {
                  setAsideCategoryEntries.push({ name: r.name, amount: r.amount, parentAgency: r.agency_name || '' });
                }
              } else {
                target[k] = Math.max(target[k] ?? r.amount, r.amount);
              }
            }
            if (key === 'setAside') {
              setAsidePassEstablished = true;
              setAsidePassComplete = parsed.complete;
            } else if (key === 'sat') {
              satPassEstablished = true;
              satPassComplete = parsed.complete;
            }
          } catch { /* best-effort; set-aside column becomes unknown (null), never 0 */ }
        }));
      }
    } catch (catErr) {
      console.warn('[target-market-research] spending_by_category total failed:', catErr);
    }

    // Build officeId -> totalSpending map from the no-set-aside pass.
    // Same officeId scheme as the primary pass (find-agencies dedupes
    // by parentAgency+subAgency+contractingOffice), so the lookup is
    // a straight string match. Falls back to 0 when the office didn't
    // appear in the total pass at all (rare: would mean it has set-
    // aside spend but no other spend, which can't happen).
    const totalSpendingByOffice: Record<string, number> = {};
    if (totalData.success && Array.isArray(totalData.agencies)) {
      for (const t of totalData.agencies) {
        const key = t.officeId || t.subAgencyCode || t.agencyCode || t.id || '';
        if (key) totalSpendingByOffice[key] = t.setAsideSpending || 0;
      }
    }

    // Enrichment 1: open SAM opps per agency. Counts were ALWAYS 0 because
    // the old code matched sam_opportunities.department EXACTLY against the
    // spending-side agency names — but the formats differ ("DEPT OF DEFENSE"
    // vs "Department of Defense", "VETERANS AFFAIRS, DEPARTMENT OF" vs
    // "Department of Veterans Affairs"). Exact .in() never matched. Fix: pull
    // ALL future-deadline opps grouped by department and bucket by a NORMALIZED
    // key (core agency tokens, filler stripped), then look up rows by the same
    // normalized key. (Eric 2026-06-04: "open opportunities column shows 0".)
    const oppsStart = Date.now();
    const oppCounts: Record<string, number> = {};   // keyed by normalizeAgencyKey()
    // DoDAAC-anchored count: opps grouped by the 6-char DoDAAC prefix of their
    // solicitation_number. A DoD sub-agency (DARPA/MDA) shares ONE department
    // label, so the department count over-counts the whole DoD; the prefix count
    // is the agency's REAL open-opp number (mirrors the contacts fix). Eric, Jun 25.
    const oppCountsByDodaac: Record<string, number> = {};
    try {
      // These rows become PER-AGENCY OPEN-OPPORTUNITY COUNTS on the research panel.
      // Measured 2026-08-23: 15,065 open notices — an unpaginated read saw ~1,000 (6.6%),
      // so every agency's "open opps" figure was a fraction of the truth and the ranking
      // between agencies was decided by whichever rows landed in the first page.
      let oppRows: { department: string | null; solicitation_number: string | null }[] = [];
      let oppRowsErr: { message: string } | null = null;
      try {
        oppRows = await fetchAllPaged<{ department: string | null; solicitation_number: string | null }>(() => supabase
          // truncation-ok: fetchAllPaged drains all pages; the .select shape alone is not a population cap
          .from('sam_opportunities')
          .select('department, solicitation_number')
          .gte('response_deadline', new Date().toISOString())
          .order('solicitation_number', { ascending: true }));
      } catch (e) {
        oppRowsErr = { message: e instanceof Error ? e.message : String(e) };
      }
      if (oppRowsErr) console.error('[target-market-research] sam query error:', oppRowsErr.message);
      for (const row of oppRows || []) {
        const key = normalizeAgencyKey(row.department || '');
        if (key) oppCounts[key] = (oppCounts[key] || 0) + 1;
        const sol = (row.solicitation_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (sol.length >= 6) {
          const code = sol.slice(0, 6);
          oppCountsByDodaac[code] = (oppCountsByDodaac[code] || 0) + 1;
        }
      }
      // INT-010 POSTCONDITION. These per-agency counts ORDER the agencies a user sees, and no
      // population figure is rendered anywhere — so a partial read produces a wrong ranking
      // that looks completely normal. That is exactly what shipped: 1,000 of 15,065 notices
      // (6.6%), with "which agency is #1" decided by whichever rows landed in the first page.
      //
      // The read above is paged, so this should always hold. Asserting it turns that from a
      // comment into a self-check that fires if the pagination is ever removed.
      const { count: openOppTotal } = await supabase
        .from('sam_opportunities')
        .select('*', { count: 'exact', head: true })
        .gte('response_deadline', new Date().toISOString());
      const ranking = assertRankingComplete('agency open-opp counts', oppRows.length, openOppTotal);
      if (!ranking.presentable) {
        // Don't render an order we cannot defend — drop the counts rather than mislead.
        console.error('[target-market-research] INT-010:', ranking.detail);
        for (const k of Object.keys(oppCounts)) delete oppCounts[k];
        for (const k of Object.keys(oppCountsByDodaac)) delete oppCountsByDodaac[k];
      }
    } catch (oppErr) {
      console.warn('[target-market-research] sam_opportunities count failed:', oppErr);
    }
    const oppsMs = Date.now() - oppsStart;

    // Enrichment 2: upcoming events per agency (next 90 days). Same
    // pattern. Uses sam_events from
    // tasks/PRD-federal-events-database.md.
    const eventsStart = Date.now();
    const eventHorizon = new Date();
    eventHorizon.setDate(eventHorizon.getDate() + EVENT_HORIZON_DAYS);
    const eventCounts: Record<string, number> = {};          // keyed by normalizeAgencyKey()
    const eventCountsByDodaac: Record<string, number> = {};   // keyed by 6-char inferred DoDAAC
    const eventCountsByOffice: Record<string, number> = {};   // keyed by normalized inferred_office name
    try {
      // backfill-event-offices tags each event's REAL buying office via the
      // solicitation-number DoDAAC (`inferred_dodaac`). Pull it alongside `agency`
      // so a specific DoD office gets ITS event count, not the whole-DoD bucket —
      // the same anchoring the opportunities count uses. (sam_events.agency is
      // department-level, so without this every DARPA/USACE office inherits all of
      // DoD's events.)
      //
      // Also pull `inferred_office` — SAM's OWN office name, populated on
      // pre-award notices (RFI/Sources Sought/Industry Day) where FPDS has no
      // DoDAAC-award office yet. 94% of undecodable-DoDAAC events are pre-award
      // (audit 2026-07-10), so this office-name bucket rescues the events the
      // DoDAAC path can't anchor. Keyed by normalizeAgencyKey(office) so it
      // matches the row's contractingOffice/name the same way.
      const { data: eventRows, error: eventRowsErr } = await supabase
        .from('sam_events')
        // truncation-ok: bounded by the event-date horizon — measured 2026-08-23 at 594 rows in the
        // today..+1y window (sam_events is 4,330 total).
        .select('agency, inferred_dodaac, inferred_office')
        .gte('event_date', new Date().toISOString().slice(0, 10))
        .lte('event_date', eventHorizon.toISOString().slice(0, 10));
      if (eventRowsErr) console.error('[target-market-research] events query error:', eventRowsErr.message);
      for (const row of eventRows || []) {
        const key = normalizeAgencyKey(row.agency || '');
        if (key) eventCounts[key] = (eventCounts[key] || 0) + 1;
        const dod = String(row.inferred_dodaac || '').toUpperCase().trim();
        if (dod.length >= 6) {
          const code = dod.slice(0, 6);
          eventCountsByDodaac[code] = (eventCountsByDodaac[code] || 0) + 1;
        }
        const officeKey = normalizeAgencyKey(String(row.inferred_office || ''));
        if (officeKey) eventCountsByOffice[officeKey] = (eventCountsByOffice[officeKey] || 0) + 1;
      }
    } catch (eventErr) {
      console.warn('[target-market-research] sam_events count failed:', eventErr);
    }
    const eventsMs = Date.now() - eventsStart;

    // Enrichment 3: pain points per agency. Synchronous JSON lookup —
    // no async cost. Pre-warm a NAICS-keyed list once so we know which
    // agencies have NAICS-aligned pain points specifically (vs any
    // pain point logged at the agency).
    const painStart = Date.now();
    // PSC-only searches have no NAICS — getPainPointsByNaics('')
    // returns nothing, which is the right behavior (pain points are
    // NAICS-indexed; PSC alignment isn't available here).
    const naicsAlignedPainAgencies = new Set(
      naics ? getPainPointsByNaics(naics).map((r) => r.agency.toLowerCase()) : []
    );
    const painMs = Date.now() - painStart;

    // Enrichment 4 (triage card intel v1, 2026-05-25): SBA Goaling
    // small-business share per parent agency. One bulk query for the
    // whole FY (~200 rows total — multiple rows per dept, one per
    // category like 'Not a Small Business', 'Small Business', etc).
    //
    // Computation mirrors /api/sba-goaling/bulk: share = 1 - (nonSB / total).
    // Name matching uses normalizeAgency() — lowercase, strip
    // 'department of', 'dept', 'the', punctuation — then bidirectional
    // substring match. Fixes 'Interior, Department of' (SBA Goaling
    // format) vs 'Department of the Interior' (USAspending format).
    //
    // Stores TWO maps: by-normalized for lookup, by-display for debug.
    // Lookup at row-time normalizes the parentAgency the same way.
    const sbaStart = Date.now();
    const normalizeSbaAgency = (name: string): string =>
      (name || '')
        .toLowerCase()
        .replace(/,/g, ' ')
        .replace(/\bdepartment of\b/g, '')
        .replace(/\bdept(\.|of)?\b/g, '')
        .replace(/\bthe\b/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    const smallBizByNormalized = new Map<string, number>();
    try {
      const { data: goalingRows, error: goalingRowsErr } = await supabase
        .from('sba_goaling')
        .select('funding_department, category, dollars, total')
        .eq('fiscal_year', 2023);
      if (goalingRowsErr) console.error('[target-market-research] goaling query error:', goalingRowsErr.message);
      const deptStats = new Map<string, { total: number; nonSb: number; normalized: string }>();
      for (const row of (goalingRows || []) as Array<{ funding_department: string; category: string; dollars: number; total: number }>) {
        const dept = row.funding_department;
        if (!dept) continue;
        if (!deptStats.has(dept)) {
          deptStats.set(dept, {
            total: Number(row.total || 0),
            nonSb: 0,
            normalized: normalizeSbaAgency(dept),
          });
        }
        if (row.category === 'Not a Small Business') {
          const stats = deptStats.get(dept)!;
          stats.nonSb = Number(row.dollars || 0);
        }
      }
      for (const { total, nonSb, normalized } of deptStats.values()) {
        if (total > 0 && normalized) {
          smallBizByNormalized.set(normalized, 1 - (nonSb / total));
        }
      }
    } catch (sbaErr) {
      console.warn('[target-market-research] SBA Goaling fetch failed:', sbaErr);
    }
    const sbaMs = Date.now() - sbaStart;
    // Bidirectional substring match — mirrors /api/sba-goaling/bulk.
    // Tries exact normalized match first, then either-direction
    // substring fallback so 'navy' matches 'department of the navy'.
    const lookupSmallBiz = (parentAgency: string): number | null => {
      const wanted = normalizeSbaAgency(parentAgency);
      if (!wanted) return null;
      const exact = smallBizByNormalized.get(wanted);
      if (exact !== undefined) return exact;
      for (const [normalized, share] of smallBizByNormalized.entries()) {
        if (normalized.includes(wanted) || wanted.includes(normalized)) return share;
      }
      return null;
    };

    // Enrichment 5 (triage card intel v1, 2026-05-25): top-3 incumbent
    // primes per office. Pre-build a (subAgency|parentAgency) -> top 3
    // primes map by sorting prime-contractors-database.json entries by
    // contract value. getPrimesByAgency() does a fuzzy substring match
    // so we just call it once per unique lookup key.
    const primesStart = Date.now();
    // 2026-12-05: matchedPrimesForRow records which agency string each prime ACTUALLY matched, so a
    // FERC row is labelled "Department of Energy primes", not FERC's (substring match on "ENERGY").
    // Keyed on the (sub-agency, parent) pair: every office under one sub-agency shares one lookup. The
    // row name only matters (and only joins the key) when both are absent. matchedPrimesForRow reads an
    // identity index built once per process, so even a miss is a map read, not a scan of all primes.
    const primesByAgencyPair = new Map<string, MatchedPrime[]>();
    function primesForRow(row: { subAgency?: string; parentAgency?: string; name?: string }): MatchedPrime[] {
      const pair = row.subAgency || row.parentAgency
        ? { subAgency: row.subAgency || '', parentAgency: row.parentAgency || '' }
        : { subAgency: '', parentAgency: '', name: row.name || '' };
      const k = `${pair.subAgency}|${pair.parentAgency}${'name' in pair ? `|name:${pair.name}` : ''}`;
      let v = primesByAgencyPair.get(k);
      if (!v) { v = matchedPrimesForRow(pair); primesByAgencyPair.set(k, v); }
      return v;
    }
    const primesMs = Date.now() - primesStart;

    // Pre-resolve each agency's DoDAAC office codes (async) so the row map below
    // can look up the DoDAAC-anchored opp count synchronously. Only sub-agencies
    // in dodaac_directory resolve; others stay on the department count.
    //
    // TIME BUDGET (Bug fix 2026-07-09 — big national markets 504'd): on a cache
    // miss the DoDAAC directory cold-loads (pages up to 60k rows once) and then
    // this fans out one resolve per unique sub-agency. On a large market (e.g.
    // NAICS 561720, hundreds of agencies) that pushed the whole request past the
    // 120s function limit → HTTP 504 + a useless "Network error" for the user.
    // This enrichment is a NICE-TO-HAVE (office-anchored opp counts); the core
    // deliverable is the spend + agency table. So we skip it when we're already
    // past a soft budget, letting rows fall back to the department-wide opp count.
    // Partial (department-level) data beats a 504.
    const DODAAC_BUDGET_MS = 75_000; // leave ~45s headroom under the 120s cap
    const dodaacByAgency = new Map<string, string[]>();
    let dodaacEnrichmentSkipped = false;
    if (Date.now() - startedAt > DODAAC_BUDGET_MS) {
      dodaacEnrichmentSkipped = true;
      console.warn(
        `[target-market-research] skipping DoDAAC enrichment — already ${Math.round((Date.now() - startedAt) / 1000)}s in (budget ${DODAAC_BUDGET_MS / 1000}s)`,
      );
    } else {
      await Promise.all(
        Array.from(new Set(findAgencies.map((a) => a.subAgency || a.name).filter(Boolean) as string[]))
          .map(async (nm) => {
            try { dodaacByAgency.set(nm, await dodaacCodesForAgency(nm)); } catch { /* skip */ }
          }),
      );
    }

    // (Removed `isSpecificSetAside`, 2026-12-05.) It tested Boolean(veteranStatus),
    // and the panel's default veteranStatus is the truthy string "Not Applicable",
    // so EVERY general Small Business search was treated as a specific set-aside and
    // every office row's Set-Aside $ was forced to 0. The broadened-sample concern it
    // guarded (find-agencies relaxing the set-aside filter — WOSB reading $4.2B at
    // CMS, Jul 9) now applies to ALL office rows, so resolveTmrSetAside never uses
    // the find-agencies sampled figure at all: office rows are null (not
    // established), rollup rows use only the authoritative category pass.

    // Preload shared sourced intelligence counts (living GAO first, legacy fallback).
    // One read per unique lookup key — not a per-row query inside the map.
    const painCountByKey = new Map<string, number>();
    const painKeys = [...new Set(
      findAgencies.map((a) => a.subAgency || a.parentAgency || a.name).filter(Boolean) as string[],
    )];
    await Promise.all(painKeys.map(async (key) => {
      try {
        const bundle = await getAgencySourcedIntelligence(key, { sourcedLimit: 40, legacyLimit: 40 });
        painCountByKey.set(
          key,
          bundle.meta.sourcedCount + bundle.meta.legacyCount + bundle.meta.legacyPriorityCount,
        );
      } catch {
        const painData = getPainPointsForAgency(key);
        painCountByKey.set(
          key,
          painData ? (painData.painPoints?.length || 0) + (painData.priorities?.length || 0) : 0,
        );
      }
    }));

    // Build the merged research rows. Each row gets all 4 sort
    // metrics pre-computed so the UI can sort without re-fetching.
    // Office-level rows (Set-Aside $ not established). Tracked by identity so the
    // roster builder below can tell an office from a rollup without re-deriving it.
    const officeLevelRows = new WeakSet<TargetMarketResearchRow>();
    const rows: TargetMarketResearchRow[] = findAgencies.map((a) => {
      const lookupKey = a.subAgency || a.parentAgency || a.name;
      const painPointCount = painCountByKey.get(lookupKey || '') ?? 0;
      // Match opps/events by NORMALIZED agency key. SAM opps/events are keyed
      // by top-level DEPARTMENT, so try the row's parent department first, then
      // sub-agency / name. (This is what fixed the always-0 columns.)
      const oppKeyCandidates = [a.parentAgency, a.subAgency, a.name, lookupKey]
        .map(s => normalizeAgencyKey(s || ''))
        .filter(Boolean);
      // DoDAAC-anchored count first: if this (sub-)agency maps to office codes,
      // sum the opps whose solicitation prefix is one of those codes — the REAL
      // count (DARPA ≠ all-of-DoD). Fall back to the department count otherwise.
      const dodaacCodes = dodaacByAgency.get(a.subAgency || a.name || '') || [];
      const dodaacOppCount = dodaacCodes.reduce((n, c) => n + (oppCountsByDodaac[c] || 0), 0);
      const deptWideOppCount = oppKeyCandidates.reduce((n, k) => n || oppCounts[k] || 0, 0);
      const isOfficeAnchored = dodaacCodes.length > 0;
      // Is this row a SPECIFIC office (vs a department / sub-agency)? A distinct
      // contractingOffice names an actual buying office (e.g. "Engineer District
      // Tulsa"). Such a row must NEVER inherit the whole-department count — for
      // BOTH opps and events (the "295 on every Army district" leak). It shows its
      // own DoDAAC/office count, or 0. Department/sub-agency-tier rows (empty
      // contractingOffice) legitimately keep the rolled-up dept count.
      const officeName = (a.contractingOffice || '').trim();
      const isSpecificOffice =
        isOfficeAnchored
        || (officeName.length > 0
            && normalizeAgencyKey(officeName) !== normalizeAgencyKey(a.subAgency || '')
            && normalizeAgencyKey(officeName) !== normalizeAgencyKey(a.parentAgency || ''));
      // A specific office shows its own DoDAAC opps, or 0 — never dept-wide.
      // (Opps have no inferred_office bucket — sam_opportunities lacks that column
      // — so the office signal here is the DoDAAC count only.)
      const openOppCount = isSpecificOffice ? dodaacOppCount : deptWideOppCount;
      // Expose the department-wide number for specific offices so the card can say
      // "0 open at DARPA now · N dept-wide" honestly.
      const oppCountDodWide = isSpecificOffice ? deptWideOppCount : null;
      // Events anchor the SAME way as opps: an office-anchored agency counts only
      // events tagged to ITS DoDAACs (via inferred_dodaac), not the whole-DoD bucket.
      const dodaacEventCount = dodaacCodes.reduce((n, c) => n + (eventCountsByDodaac[c] || 0), 0);
      const deptWideEventCount = oppKeyCandidates.reduce((n, k) => n || eventCounts[k] || 0, 0);
      // SAM-office match: for pre-award notices (RFI/Sources Sought) with no
      // decodable DoDAAC, SAM's inferred_office still names the buying office.
      // Match it to this row's office/name. This is office-specific (like the
      // DoDAAC path), so it's safe to prefer over the whole-department count.
      const officeEventKeys = [a.contractingOffice, a.name, a.subAgency]
        .map(s => normalizeAgencyKey(s || ''))
        .filter(Boolean);
      const officeEventCount = officeEventKeys.reduce((n, k) => n || eventCountsByOffice[k] || 0, 0);
      // Events use the SAME isSpecificOffice gate (computed above with opps), plus
      // the SAM-office bucket for pre-award notices the DoDAAC path can't anchor.
      const upcomingEventCount = isSpecificOffice
        ? (dodaacEventCount || officeEventCount) // office's own events, or 0 — never dept-wide
        : (officeEventCount || deptWideEventCount);
      const satRatio = (a.contractCount && a.contractCount > 0)
        ? (a.satContractCount || 0) / a.contractCount
        : 0;
      const naicsAligned = naicsAlignedPainAgencies.has((lookupKey || '').toLowerCase());

      const lookupOfficeKey = a.officeId || a.subAgencyCode || a.agencyCode || a.id || '';
      // PER-OFFICE spend (Eric bug: every Army office showed the same $22.5B —
      // the sub-agency-wide category total was being stamped on each office row).
      // For an office-level row, use the office's OWN accumulated award spend
      // (a.totalSpending / a.setAsideSpending from find-agencies). The sub-agency
      // category aggregate is only the right number for a SUB-AGENCY-level row
      // (no distinct contractingOffice) — never stamp it on every office.
      // ONE office classification, shared by spend selection, set-aside resolution, the snapshot basis
      // and rollup generation (officeLevelRows). A row is an office when its label differs from its
      // sub-agency/parent OR find-agencies flagged a distinct contracting office (hasSpecificOffice) —
      // an office whose label happens to equal its agency's is still an office (Codex, 2026-12-05).
      const isOfficeLevel = !!(a.contractingOffice && a.contractingOffice !== a.subAgency && a.contractingOffice !== a.parentAgency)
        || a.hasSpecificOffice === true;
      // The office's OWN total award spend. Prefer the UNFILTERED pass
      // (totalSpendingByOffice, keyed by a.officeId — the exact key totalData is
      // built with) so the Total $ column is the real total, NOT the set-aside
      // number. Without this, Total $ == Set-Aside $ on every office row (State
      // $207.3M/$207.3M, VA $250M/$250M — Jul 8), because a.setAsideSpending is
      // the set-aside-filtered spend from findData.
      // IMPORTANT: key ONLY on a.officeId (never lookupOfficeKey, which falls back
      // to subAgencyCode → the whole sub-agency total = the $22.5B-on-every-Army-
      // office bug). Fall back to a.setAsideSpending only when this office isn't in
      // the unfiltered set.
      const officeTrueTotal = a.officeId ? (totalSpendingByOffice[a.officeId] || 0) : 0;
      const officeOwnTotal = officeTrueTotal > 0
        ? Math.max(officeTrueTotal, a.setAsideSpending || 0)
        : (a.setAsideSpending || 0);
      const accurateTotal = categoryTotalForAgency(
        categoryTotalByKey,
        a.subAgency,
        a.parentAgency,
        a.name,
      );
      // Authoritative SET-ASIDE for this sub-agency (server-computed over ALL
      // matching records, same scope as accurateTotal) — resolved by the SAME key
      // logic as the total. This is the real set-aside number ($3M for NPS wood),
      // vs the find-agencies SAMPLED a.setAsideSpending which over-counted to equal
      // the total ($43M/$43M was the Jul 8 bug — total == setaside on rollup rows).
      const accurateSetAside = verifiedSetAsideForAgency(
        setAsideCatByKey,
        setAsideEntryByKey,
        setAsideAmbiguousKeys,
        tierEntryByKey,
        a.subAgency,
        a.parentAgency,
        a.name,
      );
      // Office row → its own spend. Agency/sub-agency rollup row → the AUTHORITATIVE
      // category total whenever present (server-computed over ALL matching records),
      // NOT max(accurate, sampled): the find-agencies sample over-counts (NPS wood
      // showed $43M sampled vs $20M real — Jul 8), so taking the max kept the
      // inflated number. Fall back to the sample only when the category pass had no
      // match for this row.
      const totalSpending = isOfficeLevel
        ? officeOwnTotal
        : (accurateTotal > 0 ? accurateTotal : officeOwnTotal);
      // Provenance for a saved target's Total spend. An office row's figure comes from find-agencies'
      // award SAMPLE (pagination is capped, and officeOwnTotal may take the set-aside sample), so it is
      // never a complete office total: 'office_sampled', never saved. Only the authoritative
      // spending_by_category total of a rollup row is 'agency_category' (Codex review, 2026-12-05).
      // isOfficeLevel already folds in hasSpecificOffice (see above): the same classification decides
      // which rows count as rollups when the category roster rows are generated below.
      const isRollupRow = !isOfficeLevel;
      // The total a saved target may persist: this rollup's OWN tier only. A department rollup (no
      // distinct sub-agency) reads the awarding_agency total; a sub-agency rollup reads only the
      // awarding_subagency total. Absent or ambiguous → null (never the other tier's number).
      const isDepartmentRollup = !a.subAgency || a.subAgency === a.parentAgency;
      // A sub-agency entry is trusted only if its parent agrees with this row's parent: a same-named
      // sub-agency under a DIFFERENT department (the right buyer fell outside the 100-row page) must not
      // be signed as this row's total. No parent on the entry while the row has one → unsure → null.
      // Codes are NOT compared: find-agencies and spending_by_category use different code systems.
      const subKey = normalizeAgencyKey(a.subAgency || '');
      const tierTotal = !isRollupRow
        ? null
        : isDepartmentRollup
          ? (departmentTierByKey.get(normalizeAgencyKey(a.parentAgency || a.subAgency || a.name || '')) ?? null)
          : (tierEntryMatchesRow(tierEntryByKey.get(`awarding_subagency|${subKey}`), a.parentAgency)
            ? (subagencyTierByKey.get(subKey) ?? null)
            : null);
      const totalSpendingBasis: TotalSpendingBasis = !isRollupRow
        ? 'office_sampled'
        : (tierTotal !== null ? 'agency_category' : 'agency_sampled');
      // Set-Aside column: prefer the authoritative server figure for rollup rows;
      // fall back to the sampled number only for office rows / when the category
      // pass had no match. Never let it exceed the row's own total (a subset can't
      // be larger than the whole).
      //
      // For a SPECIFIC socioeconomic/veteran set-aside, the find-agencies fallback
      // (a.setAsideSpending) is the BROADENED figure, not the requested type — so we
      // trust ONLY the authoritative category pass and use 0 when it has no entry
      // (that agency genuinely has no spend in this set-aside type). For the general
      // "Small Business" default the sampled fallback is fine (it wasn't broadened
      // past small-business). This is what fixes WOSB reading ~$13.6B when the true
      // figure is <$120M.
      //
      // 2026-12-05: the sampled fallback is gone for every row. An office row has no
      // authoritative per-office set-aside source (FPDS rows carry unfiltered
      // obligations, static-expanded commands are a weighted split, sampled rows may
      // be broadened) so it is NULL = "—", not $0. See resolveTmrSetAside.
      // Validate set-aside against this row's own displayed parent total:
      // - verified tier total (`tierTotal`) when established;
      // - else the row's own award sample (`officeOwnTotal`) when positive (what pop-ups display);
      // - else `accurateTotal` when positive (what the main table cell shows when unsampled);
      // - else `null` (parent total not established).
      // When categorySetAside exceeds that parent total, resolveTmrSetAside logs the inconsistency and
      // returns `null` (unknown) — never clamping to 100% and never returning set-aside > total.
      const setAsideParentTotal = isOfficeLevel
        ? (officeOwnTotal > 0 ? officeOwnTotal : null)
        : (tierTotal !== null
          ? tierTotal
          : (officeOwnTotal > 0 ? officeOwnTotal : (accurateTotal > 0 ? accurateTotal : null)));
      const resolvedSetAside = resolveTmrSetAside({
        isOfficeLevel,
        totalSpending: setAsideParentTotal,
        categorySetAside: accurateSetAside,
        passEstablished: setAsidePassEstablished,
        passComplete: setAsidePassComplete,
        // A findAgencies row's key may be a department name that never appears as an
        // awarding_subagency key, so its absence there proves nothing.
        keyIsCategoryKey: false,
        buyerLabel: a.contractingOffice || a.subAgency || a.name,
      });
      // Keyword searches: ONLY USAspending category totals for this keyword — never
      // the NAICS-sample setAsideSpending (Eric: DOE $2B / NASA $6B on Set-Aside lens
      // while real keyword "excel" has DoD ~$380M, DOE ~$20M per spending_by_category).
      const metric_top_total = keywordGrounded
        ? accurateTotal
        : (accurateTotal > 0 ? accurateTotal : totalSpending);

      const row: TargetMarketResearchRow = {
        id: a.id,
        name: a.name,
        contractingOffice: a.contractingOffice || a.name,
        subAgency: a.subAgency || '',
        parentAgency: a.parentAgency || '',
        officeId: a.officeId || a.subAgencyCode || a.agencyCode || '',
        location: a.location || '',

        setAsideSpending: resolvedSetAside,
        totalSpending,
        totalSpendingBasis,
        savedTotalSpending: tierTotal,
        sampledTotalSpending: officeOwnTotal > 0 ? officeOwnTotal : null,
        totalSpendingWindow: MARKET_SPEND_WINDOW_LABEL,
        contractCount: a.contractCount || 0,
        satSpending: a.satSpending || 0,
        satContractCount: a.satContractCount || 0,

        // Pre-computed sort metrics. Higher is better for all of them.
        // Set-Aside lens sort = the resolved set-aside (null = unknown; the client sorts it
        // last and never crowns it Biggest Spender), never the
        // find-agencies sample (unfiltered FPDS obligations on DoD office rows).
        metric_top_spending: keywordGrounded ? accurateTotal : resolvedSetAside,
        metric_top_total,
        metric_contracts: a.contractCount || 0,
        // Easy Entry score combines SAT ratio (% of contracts under
        // $250K) with raw SAT count, so agencies with 80% SAT but only
        // 2 contracts don't beat agencies with 60% SAT and 50
        // contracts. Sqrt smoothing on count to avoid runaway.
        metric_easy_entry: satRatio * Math.sqrt(a.satContractCount || 0),
        metric_budget_growth: 0, // TODO: compute from FY/FY budget delta in Slice 2

        painPointCount: painPointCount + (naicsAligned ? 5 : 0), // boost for NAICS-aligned
        openOppCount,
        oppCountDodWide,
        upcomingEventCount,

        // Decision intel: passed through from find-agencies aggregation
        avgBidders: a.avgBidders ?? null,
        uniqueVendorCount: a.uniqueVendorCount || 0,
        // Small biz % from SBA Goaling FY23 (parent-agency level).
        // Uses bidirectional substring match — handles 'Department of
        // the Interior' (USAspending) vs 'Interior, Department of'
        // (SBA Goaling) name format differences.
        smallBizPercent: lookupSmallBiz(a.parentAgency || a.subAgency || a.name || ''),
        // Top 3 incumbent primes for this office (fuzzy match on
        // sub-agency name first, falls back to parent). Cached per key
        // in this request scope.
        topPrimes: primesForRow({ subAgency: a.subAgency, parentAgency: a.parentAgency, name: a.name }),

        // OSBP from the stable 170-command directory (#29). Most-specific first:
        // match the contracting OFFICE/command directly (NAVFAC → Noel Rodriguez,
        // not the Navy-wide OSBP), else fall back to the sub-agency/parent OSBP.
        ...(() => {
          const sb = resolveOsbp(a.contractingOffice, a.subAgency, a.parentAgency);
          const osbp = sb?.director && !/ OSBP Director$/.test(sb.director)
            ? { name: sb.name, director: sb.director, email: sb.email, phone: sb.phone, address: sb.address }
            : (sb ? { name: sb.name, email: sb.email, phone: sb.phone, address: sb.address } : null); // keep office even if director is generic
          return { osbp, hasOSBP: !!osbp };
        })(),
        isSubAgency: !!a.subAgency && a.subAgency !== a.parentAgency,
        isRollup: isRollupRow,
        satEstablished: (typeof a.satSpending === 'number' && a.satSpending > 0) || (typeof a.satContractCount === 'number' && a.satContractCount > 0),
        ...(a.isEstimated === true ? { isEstimated: true } : {}),
        satRatio,
      };
      if (isOfficeLevel) officeLevelRows.add(row);
      return row;
    });

    // ---- Roster anchoring (Eric, Jun 26 2026) ----
    // Append an agency-level row for every authoritative sub-agency buyer the
    // SAMPLED award set missed. The sampled-award path only sees ~5k awards, so a
    // real buyer that didn't make the slice vanished from the chart/table and
    // reappeared on the next run (the "it should not change that drastically" bug).
    // spending_by_category gives the COMPLETE, deterministic buyer list with true
    // totals — anchor to it. Double-count-safe: each sampled office row already
    // carries its sub-agency's accurate total in metric_top_total and
    // rollupChartBuyers takes the MAX per agency, so an already-present agency keeps
    // its value; only genuinely-missing buyers get a new row. Award-sample-only
    // fields (contractCount, set-aside split, SAT, bidders) stay 0/null — honest:
    // we have the true spend but didn't sample this buyer's individual awards.
    // Only a ROLLUP row represents its sub-agency. An office row's Set-Aside $ is
    // null (not established; see resolveTmrSetAside), so if an office "stood in"
    // for its sub-agency, the measured sub-agency aggregate would vanish from the
    // Set-Aside ranking and a smaller buyer would win Biggest Spender (Codex,
    // 2026-12-05). The aggregate becomes its own `cat:` row instead; it is never
    // assigned to the office.
    const representedKeys = new Set<string>();
    for (const r of rows) {
      if (officeLevelRows.has(r)) continue;
      for (const cand of [r.subAgency, r.parentAgency, r.name]) {
        const k = normalizeAgencyKey(cand || '');
        if (k) representedKeys.add(k);
      }
    }
    // Anchor rows for every sub-agency in the total roster PLUS any sub-agency that
    // fell outside the top-100-by-total yet appeared in the set-aside category pass
    // (Q5 Gap 1: otherwise the Set-Aside lens can crown the wrong buyer and the SB mix
    // can claim full coverage while omitting measured set-aside spend).
    const catRowSources: Array<{ name: string; amount: number | null; parentAgency: string }> = [
      ...subagencyCategoryTotals.map(({ name, amount, parentAgency }) => ({ name, amount, parentAgency })),
      ...setAsideCategoryEntries.map(({ name, parentAgency }) => ({ name, amount: null, parentAgency })),
    ];
    for (const { name, amount, parentAgency } of catRowSources) {
      const key = normalizeAgencyKey(name);
      if (!key || representedKeys.has(key)) continue;
      representedKeys.add(key); // guard against category-response dupes

      const nk = normalizeAgencyKey(name);
      const openOppCount = oppCounts[nk] || 0;
      // These are DEPARTMENT/sub-agency spend-total rows (buyers present in the
      // spend rollup but NOT sampled as individual offices) — so the dept-level
      // event count is the RIGHT granularity here. Do NOT add the office-name
      // match used in the findAgencies rows above: there's no specific office to
      // anchor to at this level.
      const upcomingEventCount = eventCounts[nk] || 0;
      let painPointCount = painCountByKey.get(name);
      if (painPointCount === undefined) {
        try {
          // Rare path: spend-rollup agency not in findAgencies — one shared-reader call.
          // Synchronous fallback keeps this branch from blocking the whole response on miss.
          const painData = getPainPointsForAgency(name);
          painPointCount = painData
            ? (painData.painPoints?.length || 0) + (painData.priorities?.length || 0)
            : 0;
        } catch {
          painPointCount = 0;
        }
      }
      const naicsAligned = naicsAlignedPainAgencies.has(name.toLowerCase());
      const topPrimes = primesForRow({ subAgency: name, parentAgency, name });
      const sb = resolveOsbp('', name, parentAgency);
      const osbp = sb?.director && !/ OSBP Director$/.test(sb.director)
        ? { name: sb.name, director: sb.director, email: sb.email, phone: sb.phone, address: sb.address }
        : (sb ? { name: sb.name, email: sb.email, phone: sb.phone, address: sb.address } : null);

      // Authoritative dollar columns from the extra category passes (deterministic).
      // Verify the set-aside entry's buyer identity agrees with this roster row so a same-named
      // sub-agency under another department cannot supply its spend or $0 to this buyer.
      // For a set-aside-only buyer (outside top-100 total, amount === null), its own set-aside
      // entry is the source: require only that the set-aside key is unambiguous, and pass null as
      // totalSpending cap so resolveTmrSetAside keeps the measured set-aside figure uncapped.
      const rosterEntry = tierEntryByKey.get(`awarding_subagency|${key}`);
      const setAsideEntry = setAsideEntryByKey.get(key);
      const rosterUnambiguous = subagencyTierByKey.get(key) != null;
      const setAsideIdentityOk = amount === null
        ? !setAsideAmbiguousKeys.has(key)
        : rosterUnambiguous
          && !setAsideAmbiguousKeys.has(key)
          && categoryEntriesMatch(rosterEntry, setAsideEntry);
      const setAsideSpending = resolveTmrSetAside({
        isOfficeLevel: false,
        totalSpending: amount !== null ? (subagencyTierByKey.get(key) ?? null) : null,
        categorySetAside: setAsideIdentityOk ? setAsideCatByKey[key] : undefined,
        passEstablished: setAsidePassEstablished,
        passComplete: setAsidePassComplete,
        keyIsCategoryKey: setAsideIdentityOk, // unambiguous, identity-compatible awarding_subagency key
        buyerLabel: name,
      });
      const satEstablished = satPassEstablished
        && (satPassComplete || Object.prototype.hasOwnProperty.call(satCatByKey, key));
      const satSpending = satCatByKey[key] || 0;
      // Dollar-based SAT ratio (sample-free): share of this buyer's spend that's
      // under the SAT threshold. Stands in for the count-based ratio the sampled
      // rows use (no per-agency contract-count aggregate exists in USASpending).
      const satRatio = amount !== null && amount > 0 ? Math.min(1, satSpending / amount) : 0;

      rows.push({
        id: `cat:${key}`,
        name,
        contractingOffice: name,
        subAgency: name,
        parentAgency,
        officeId: '',
        location: '',
        setAsideSpending,
        totalSpending: amount,
        // A roster row IS an awarding_subagency entry (no parent of its own to disagree with): its saved
        // total is that tier's own (null when two distinct buyers collapsed onto this key or when the
        // buyer appeared only in the set-aside pass with no measured total).
        totalSpendingBasis: amount !== null && subagencyTierByKey.get(key) != null ? 'agency_category' : 'agency_sampled',
        savedTotalSpending: amount !== null ? (subagencyTierByKey.get(key) ?? null) : null,
        sampledTotalSpending: null,
        totalSpendingWindow: MARKET_SPEND_WINDOW_LABEL,
        contractCount: 0,
        satSpending,
        satContractCount: 0,
        // Set-Aside lens sort: real set-aside $ for NAICS searches; keyword searches rank
        // consistently on keyword-grounded total (null/unknown when total was not measured —
        // never mix set-aside dollars into an all-contracts keyword ranking).
        metric_top_spending: keywordGrounded ? amount : setAsideSpending,
        metric_top_total: amount !== null ? amount : 0,
        metric_contracts: 0,
        // Easy-Entry magnitude: SAT $ scaled by the SAT ratio (replaces the
        // count-based score the sampled rows use). Ranks SAT-friendly buyers up.
        metric_easy_entry: satRatio * Math.sqrt(satSpending),
        metric_budget_growth: 0,
        painPointCount: painPointCount + (naicsAligned ? 5 : 0),
        openOppCount,
        oppCountDodWide: null,
        upcomingEventCount,
        avgBidders: null,
        uniqueVendorCount: 0,
        smallBizPercent: lookupSmallBiz(parentAgency || name),
        topPrimes,
        osbp,
        hasOSBP: !!osbp,
        isSubAgency: true,
        isRollup: true,
        satEstablished,
        satRatio,
      });
    }

    // Tracking identity is the bare contractingOffice (saved office_name; user_target_list is unique on
    // user_email + office_name). KNOWN LIMIT (accepted 2026-12-05): when an office and its agency rollup
    // share the exact same name, they share one tracking identity, so tracking either marks both as
    // tracked and only one can be saved. The snapshot row key uses the same bare identity.

    // An office whose sub-agency now has a rollup row describes a subset of the same
    // awards. Flag it so any client-side SUM (e.g. the SAT-spend fallback) uses the
    // rollup or its offices, never both.
    for (const r of rows) {
      if (officeLevelRows.has(r) && representedKeys.has(normalizeAgencyKey(r.subAgency || ''))) {
        r.coveredByRollup = true;
      }
    }

    // Default sort: top total $ (matches UI default lens + FPDS leaderboards).
    rows.sort((x, y) => y.metric_top_total - x.metric_top_total);

    // Fill contract COUNT on the top category-anchored rows. There's no grouped
    // count aggregate in USASpending, so it's one spending_by_award_count call per
    // agency — bounded to the highest-spend anchored rows (the ones that actually
    // show) and run in small parallel batches so it stays inside maxDuration. Only
    // the recovered rows (id 'cat:') need it; sampled rows already counted real
    // awards. Runs only on a cache MISS (cache hits already carry the counts).
    // COST BUDGET (Bug fix 2026-07-09): this contract-count enrichment is the last
    // — and, on a scoped-but-large market, most expensive — step: up to 20 per-
    // agency USASpending calls after the whole request has already spent time on
    // find-agencies + category aggregates + opp/event scans. It's cosmetic (fills
    // the "contracts" column on recovered rows; they show "—" without it). If
    // we're already past the budget, SKIP it and ship the spend + agency table
    // we've built — a complete table beats a 504 with no data at all.
    const COUNT_BUDGET_MS = 90_000; // ~30s headroom under the 120s cap for the upsert + response
    if (catScopeUsable && Date.now() - startedAt < COUNT_BUDGET_MS) {
      const ANCHORED_COUNT_CAP = 20;
      const CONC = 6;
      const needCount = rows
        .filter((r) => r.id.startsWith('cat:'))
        .sort((a, b) => (b.totalSpending !== null ? b.totalSpending : -1) - (a.totalSpending !== null ? a.totalSpending : -1))
        .slice(0, ANCHORED_COUNT_CAP);
      for (let i = 0; i < needCount.length; i += CONC) {
        // Re-check the budget between batches so a slow first round doesn't drag
        // the request to the cliff.
        if (Date.now() - startedAt >= COUNT_BUDGET_MS) break;
        const batch = needCount.slice(i, i + CONC);
        await Promise.all(batch.map(async (r) => {
          try {
            const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award_count/', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: AbortSignal.timeout(15_000),
              body: JSON.stringify({
                filters: { ...catFilterBase, agencies: [{ type: 'awarding', tier: 'subtier', name: r.name }] },
              }),
            });
            if (!res.ok) return;
            const j = await res.json();
            const c = j?.results?.contracts;
            if (typeof c === 'number' && c > 0) {
              r.contractCount = c;
              r.metric_contracts = c;
            }
          } catch { /* leave 0 → table shows "—" for unsampled rows */ }
        }));
      }
    }

    // No rows from the sample OR the roster: answer empty, but say "confirmed" only
    // when the set-aside sample, the unrestricted sample and the roster all answered
    // and all came back empty. Anything less is unknown, never 0.
    if (rows.length === 0) {
      return NextResponse.json(emptyMarketResponse({ primary: findData, unrestricted: totalData, roster: rosterOutcome, department: departmentOutcome }));
    }

    // FULL-MARKET total for the "Relevant spending" headline + SB-mix denominator.
    // CRITICAL: findData is the WITH-set-aside pass (defaulted to Small Business),
    // so findData.totalSpending is the SET-ASIDE number, NOT the market. totalData
    // is the no-set-aside pass = the real market. Use the authoritative category
    // total first; fall back to the no-set-aside total (NEVER the set-aside one).
    // Using findData here is what made the headline collapse to $160M and pushed
    // the SB mix past 100% ($646M ÷ $160M = 403%) when the category call returned 0.
    const noSetAsideMarketTotal = (totalData.success && typeof totalData.totalSpending === 'number' && totalData.totalSpending > 0)
      ? totalData.totalSpending
      : (findData.totalSpending || 0);
    const rawRelevantSpending = authoritativeMarketTotal || noSetAsideMarketTotal || 0;

    // DEGRADED-HEADLINE SIGNAL (Bug found Jul 9): if the authoritative department
    // total couldn't be obtained (USASpending 5xx/timeout even after retry), the
    // headline above is the SAMPLED row-sum, which can be many times too low. Flag
    // it so the response can tell the UI "this number is approximate / partial"
    // instead of presenting a silently-wrong figure as authoritative.
    const spendingIsPartial = !authoritativeTotalObtained;
    if (spendingIsPartial) {
      console.warn(
        `[target-market-research] PARTIAL: authoritative department total unavailable after retry — headline $${Math.round(rawRelevantSpending / 1e6)}M is the sampled fallback, not the true market total. naics=${naics} states=[${marketScope.states.join(',')}]`,
      );
    }

    // Reconcile (#3): the headline total and the rows must come from the SAME
    // scope. If the top row dwarfs the market total (national vs state-scoped, or
    // a sub-agency carrying a parent figure), floor the headline to the largest
    // component so a $1.8B CMS bar can never sit under a $14.5M headline (Jul 8).
    const relevantSpending = reconcileMarketTotals({
      authoritativeMarketTotal: rawRelevantSpending,
      rows,
      states: marketScope.states,
    });

    // Persist to cache. Idempotent upsert. Failures are non-fatal — we
    // still return the live data to the user.
    // BUT never cache a PARTIAL (degraded-headline) result: it would freeze a
    // silently-wrong "Relevant spending" figure for 24h. Skip the write so the next
    // request recomputes when USASpending is healthy again. The user still gets this
    // response (flagged partial); we just don't persist the bad number.
    // Same for a requested set-aside pass that did not establish: every Set-Aside $
    // would be unknown, and caching it would freeze that for 24h.
    const setAsideUnestablished = setAsidePassRequested && !setAsidePassEstablished;
    const setAsideComplete = setAsidePassEstablished && setAsidePassComplete;
    if (spendingIsPartial) {
      console.warn('[target-market-research] skipping cache write — result is partial (degraded headline)');
    } else if (findData.upstream_failed || totalData.upstream_failed || totalData.success === false) {
      // A sample that hit USAspending errors (rows may be category-only fallback), or an
      // unrestricted call that failed outright (504 → safeJson success:false, no flag):
      // serve it live, never freeze it for 24h.
      console.warn('[target-market-research] skipping cache write — a find-agencies sample reported upstream_failed');
    } else if (setAsideUnestablished) {
      console.warn('[target-market-research] skipping cache write — set-aside pass did not establish');
    } else try {
      await supabase
        .from('agency_target_data_cache')
        .upsert({
          naics_code: cacheKey.naics_code,
          psc_code: cacheKey.psc_code,
          business_type: cacheKey.business_type,
          veteran_status: cacheKey.veteran_status,
          agencies: rows,
          total_count: rows.length,
          total_spending: noSetAsideMarketTotal,
          sat_summary: findData.satSummary || null,
          generated_at: new Date().toISOString(),
          generation_ms: Date.now() - startedAt,
          source_versions: {
            find_agencies_ms: findAgenciesMs,
            opps_ms: oppsMs,
            events_ms: eventsMs,
            pain_ms: painMs,
            // Authoritative category total stashed here (no schema change needed) so
            // cache hits also serve the reconciled "Relevant spending" figure.
            relevant_spending: relevantSpending,
            // #59 coverage payload so keyword searches keep their lesson banner on a hit.
            keyword_coverage: keywordCoveragePayload,
            set_aside_complete: setAsideComplete,
            // What the stored totals were measured for: a cache hit signs snapshots with THIS scope.
            spend_scope: spendScope,
            location_tier: locationWidening.location_tier,
            searched_state: locationWidening.searched_state,
          },
        }, { onConflict: 'naics_code,psc_code,business_type,veteran_status' });
    } catch (cacheWriteErr) {
      console.warn('[target-market-research] cache write failed:', cacheWriteErr);
    }

    const sliced = withTargetSnapshots(isFree ? rows.slice(0, FREE_TIER_ROW_LIMIT) : rows, snapshotEmail, spendScope);

    return NextResponse.json({
      // The set-aside category pass ran, validated, and was not truncated — the
      // only evidence the client may treat a set-aside mix as market-wide.
      set_aside_complete: setAsideComplete,
      success: true,
      agencies: sliced,
      total_count: rows.length,
      total_spending: noSetAsideMarketTotal,
      // Authoritative market total from spending_by_category (department level) —
      // the figure the "Relevant spending" card should show. Falls back to the
      // NO-SET-ASIDE market total (never the set-aside pass), then 0, if the
      // category pass returned nothing (#2 reconciliation).
      relevant_spending: relevantSpending,
      // True when the authoritative department total couldn't be obtained and the
      // headline is the sampled fallback (USASpending was degraded) — the UI should
      // mark "Relevant spending" as approximate rather than present it as exact.
      spending_is_partial: spendingIsPartial,
      spend_window_label: MARKET_SPEND_WINDOW_LABEL,
      // What the authoritative category totals (Relevant spending, rollup rows' Total $) were measured
      // for — the scope a saved target's total_spending is stored with. Server-derived, never form input.
      spend_scope: spendScope,
      sat_summary: findData.satSummary,
      // KEYWORD-FIRST coverage (#59) — when researched by keyword, tell the UI the
      // full market: "drones = $245M across 70+ codes; we covered 90%". Lets the
      // panel show coverage instead of asking the user to manage codes. Built once
      // above (keywordCoveragePayload) so the cache write persists the same shape.
      keyword_coverage: keywordCoveragePayload,
      // find-agencies locationTier: 1 = ZIP's state only, 2 = + bordering, 3 = + region, 4 = nationwide.
      location_tier: locationWidening.location_tier,
      searched_state: locationWidening.searched_state,
      cached: false,
      generation_ms: Date.now() - startedAt,
      source_versions: {
        find_agencies_ms: findAgenciesMs,
        opps_ms: oppsMs,
        events_ms: eventsMs,
        pain_ms: painMs,
      },
      free_tier_limited: isFree && rows.length > FREE_TIER_ROW_LIMIT,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[target-market-research] error:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/** Validate a spend scope stored in a cache entry's source_versions. Anything else → null (unknown). */
function parseStoredSpendScope(v: unknown): SpendScope | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  return typeof o.kind === 'string' && typeof o.label === 'string' && o.label.trim()
    ? { kind: o.kind as SpendScope['kind'], label: o.label }
    : null;
}

/**
 * Attach a freshly signed target_snapshot to each row at RESPONSE time. Returns new row objects, so
 * the rows written to the cache never carry a snapshot.
 */
function withTargetSnapshots(rows: TargetMarketResearchRow[], email: string | null, scope: SpendScope | null): TargetMarketResearchRow[] {
  const now = Date.now();
  return rows.map((r) => {
    const snap = snapshotForRow(r, { email, scopeLabel: scope?.label ?? null, now });
    return { ...r, target_snapshot: snap.token, snapshot_has_total: snap.hasTotal, spend_scope_label: scope?.label ?? null };
  });
}

/**
 * Whether a sub-agency category entry may stand for a row whose parent department is `rowParent`.
 * The entry's parent comes from agency_name, else agency_slug, else agency_abbreviation (resolved through
 * the same identity/alias table the incumbents use). Conservative: a conflicting parent → false; an entry
 * with no parent field while the row has a parent → false (unsure); a row with no parent → true.
 */
function tierEntryMatchesRow(entry: CategoryRowIdentity | undefined, rowParent: string | undefined): boolean {
  if (!entry) return false;
  const rowKey = agencyIdentity(rowParent || '');
  if (!rowKey) return true;
  const entryKey = agencyIdentity(entry.agency_name || '')
    || agencyIdentity((entry.agency_slug || '').replace(/-/g, ' '))
    || agencyIdentity(entry.agency_abbreviation || '');
  return !!entryKey && entryKey === rowKey;
}
