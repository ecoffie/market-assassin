/**
 * Agency spending DETAIL — the "who inside this department buys, and can a small
 * business actually win here" read. Complements get_agency_intel (identity + top NAICS)
 * with two things it doesn't have:
 *   1. sub-agency (component) breakdown — which components spend the money, and
 *   2. set-aside distribution — how much of the agency's contract dollars go out as
 *      Small Business / 8(a) / SDVOSB / WOSB / HUBZone set-asides (the small-business
 *      "easy entry" signal).
 *
 * Small-business percentages are TWO different metrics and must not be mixed:
 *   set_aside_share              — competed as a small-business set-aside code
 *   recipient_small_business_share — won by a small-business recipient (USASpending
 *                                    recipient_type_names: small_business)
 * Neither is the SBA 23% goaling figure (different eligible-dollar base).
 *
 * Measured FY2025 (A/B/C/D): Navy subtier $176.56B; DoD toptier $491.77B;
 * Navy small-business recipients $22.13B (12.5%). Awarding_agency still labels
 * the Navy slice "Department of Defense" — toptier_code 097 is the parent, not
 * a claim that these dollars are all of DoD.
 *
 * All figures are live USASpending contract obligations for the fiscal year.
 */
import { fetchAllUSASpendingAgencies } from '@/lib/utils/agency-list-builder';
import { logToolError, ToolNames, ErrorTypes } from '@/lib/tool-errors';
import { fiscalYearTimePeriod, latestCompleteFiscalYear } from '@/lib/utils/fiscal-year';
import { DOD_SUBTIER_ALIASES } from '@/lib/usaspending/awarding-agency-filter';
import {
  identityEstablishedEqual,
  identityKey,
  resolveIdentitySpendingGrain,
  type CommandSpendingStatus,
  type RequestedIdentity,
  type SpendingScope,
} from '@/lib/gov-contacts/agency-identity';

const USASPENDING = 'https://api.usaspending.gov/api/v2';
const CONTRACT_AWARD_TYPES = ['A', 'B', 'C', 'D'];

// WOSB/EDWOSB include their SOLE-SOURCE codes (WOSBSS, EDWOSBSS), as admin set-aside-stats and the map
// already do — the bucket used to count only the competed codes, understating WOSB (VA report 2026-11-22).
// VA's veteran codes (VSA "Veteran Set Aside" / veteran sole source) are deliberately NOT in SDVOSB: they
// are Veteran-Owned (VOSB), a wider group, and counting them would overstate SDVOSB against its goal (3% through FY2024, 5% from FY2025).
// SBA is "Total Small Business Set-Aside (FAR 19.5)": TOTAL means the whole requirement was set aside, as
// opposed to SBP "Partial". It is NOT an aggregate of all set-asides. The old label "Small Business (total
// set-aside)" read as one (0.6% beside a 9.4% combined share for VA FY2026). The combined share is
// set_aside_share, the sum of every disjoint bucket below.
export const SET_ASIDE_BUCKETS: Array<{ label: string; codes: string[] }> = [
  { label: 'Small Business set-aside (SBA/SBP)', codes: ['SBA', 'SBP'] },
  { label: '8(a)', codes: ['8A', '8AN'] },
  { label: 'SDVOSB', codes: ['SDVOSBC', 'SDVOSBS'] },
  { label: 'WOSB / EDWOSB', codes: ['WOSB', 'WOSBSS', 'EDWOSB', 'EDWOSBSS'] },
  { label: 'HUBZone', codes: ['HZC', 'HZS'] },
];

// Veteran-Owned (VOSB) set-aside codes are VA-only (open.gsa.gov SAM set-aside table: VSA "Veteran-Owned
// Small Business Set-Aside (specific to Department of Veterans Affairs)", VSS its sole source). A DISTINCT
// bucket, never merged into SDVOSB, and only queried for VA: for any other agency the category does not
// apply, so it is omitted rather than shown as $0. FY2026 live: VSA $33,153,515 + VSS −$2,350,278 net.
export const VA_TOPTIER_CODE = '036';
export const VA_VOSB_BUCKET: { label: string; codes: string[] } = { label: 'VOSB (VA only)', codes: ['VSA', 'VSS'] };

/** The set-aside buckets that apply to this agency. VOSB only for VA (and never for a DoD sub-tier). */
export function setAsideBucketsFor(toptierCode: string | null | undefined, subAgency?: string): Array<{ label: string; codes: string[] }> {
  return toptierCode === VA_TOPTIER_CODE && !subAgency ? [...SET_ASIDE_BUCKETS, VA_VOSB_BUCKET] : SET_ASIDE_BUCKETS;
}

export interface AgencySpendingDetailInput {
  agency: string;
  fiscalYear?: number;
}

/** amount / pct_of_total are null when that bucket's lookup FAILED (unknown, never $0). */
export interface SetAsideSlice { label: string; codes: string[]; amount: number | null; pct_of_total: number | null }
export interface SubAgencySlice { name: string; amount: number; pct_of_total: number }
export type SubAgencyStructure =
  | 'breakdown'
  | 'single_self_named'
  | 'sub_agency_scoped'
  | 'sub_agency_not_supported'
  | 'none'
  | 'unavailable'
  | 'not_applicable';

export interface NestedSpending {
  scope: SpendingScope;
  scope_name: string | null;
  /** USASpending agency filter tier used for these figures ('subtier' for sub-agencies/services, 'toptier' for departments). */
  scope_tier?: 'toptier' | 'subtier' | null;
  /** Parent toptier department when scoped to (or checked under) a sub-agency. */
  parent_agency?: string | null;
  total: number | null;
}

export interface AgencySpendingDetailResult {
  agency: string | null;
  toptier_code: string | null;
  fiscal_year: number;
  window: { start_date: string; end_date: string };
  /**
   * Dollars at the REQUESTED grain only. Null when the requested entity is a
   * command whose own spend is NOT_ESTABLISHED — parent-service dollars live
   * on `spending.total`, never here.
   */
  total_obligated: number | null;
  /** null = the sub-agency lookup FAILED (unknown, never "none"); [] = see sub_agency_structure. */
  sub_agencies: SubAgencySlice[] | null;
  /**
   * breakdown                — component sub-agencies listed.
   * single_self_named        — USASpending files every award under ONE sub-agency named like the department
   *                            (VA: "Department of Veterans Affairs", $90.61B FY2026, confirmed live 2026-11-22);
   *                            spending splits by contracting OFFICE, not sub-agency. Not an empty breakdown.
   * sub_agency_scoped        — the requested entity is itself a USASpending awarding sub-agency (e.g. U.S. Coast Guard
   *                            under DHS); all figures are scoped to this sub-agency, with no further sub-agency tier.
   * sub_agency_not_supported — the requested entity is a recognized component under a parent department, but USASpending
   *                            does not report it as a separate awarding sub-agency for this fiscal year.
   * none                     — the lookup succeeded and returned no rows.
   * unavailable              — the lookup failed (sub_agencies null).
   * not_applicable           — a command/service request whose own spend is not established (parent-service path).
   */
  sub_agency_structure: SubAgencyStructure;
  set_aside_breakdown: SetAsideSlice[];
  /** Set-aside-code share (SBA+8(a)+SDVOSB+WOSB+HUBZone) ÷ requested total. Not goaling. */
  small_business_share: number | null;
  set_aside_share: number | null;
  /** Recipient-type small_business ÷ requested total. Not goaling, not set-aside. */
  recipient_small_business_amount: number | null;
  recipient_small_business_share: number | null;
  requested_identity: RequestedIdentity;
  spending: NestedSpending;
  command_spending: { status: CommandSpendingStatus };
  degraded: boolean;
  trace: string[];
}

const EMPTY_IDENTITY: RequestedIdentity = { command: null, service: null, parent: null };

let _agencyList: Array<{ name: string; toptierCode: string; abbreviation: string }> | null = null;
async function agencyList() {
  if (!_agencyList) {
    const all = await fetchAllUSASpendingAgencies();
    _agencyList = all.map((a) => ({ name: a.name, toptierCode: a.toptierCode, abbreviation: a.abbreviation }));
  }
  return _agencyList;
}

function acronymOf(name: string): string {
  const skip = new Set(['OF', 'THE', 'AND', 'FOR', '&', '-']);
  return name.toUpperCase().replace(/[^A-Z\s&-]/g, ' ').split(/\s+/).filter((w) => w && !skip.has(w)).map((w) => w[0]).join('');
}

function findDod(list: Array<{ name: string; toptierCode: string; abbreviation: string }>) {
  return list.find((a) => a.toptierCode === '097' || identityEstablishedEqual(a.name, 'Department of Defense'));
}

/** Exact / alias / acronym only. Substring containment cannot establish a toptier. */
async function resolveToptier(
  input: string,
): Promise<{ name: string; toptierCode: string; subAgency?: string } | null> {
  const raw = input.trim();
  if (!raw) return null;
  const list = await agencyList();
  const rl = raw.toLowerCase();
  const dod = findDod(list);
  const alias = DOD_SUBTIER_ALIASES.find((x) => x.re.test(raw));
  if (alias && dod) {
    return { name: dod.name, toptierCode: dod.toptierCode, subAgency: alias.subAgency };
  }
  return (
    list.find((a) => a.name.toLowerCase() === rl) ||
    list.find((a) => a.abbreviation && a.abbreviation.toLowerCase() === rl) ||
    list.find((a) => acronymOf(a.name) === raw.toUpperCase().replace(/[^A-Z]/g, '')) ||
    list.find((a) => identityEstablishedEqual(a.name, raw)) ||
    null
  );
}

interface CategoryRow { name?: string; amount?: number }

async function spendingByCategory(
  category: 'awarding_agency' | 'awarding_subagency',
  agencyName: string,
  window: { start_date: string; end_date: string },
  setAsideCodes?: string[],
  subAgency?: string,
  recipientTypeNames?: string[],
): Promise<CategoryRow[]> {
  // Navy/Army/AF under DoD 097: filter tier:'subtier' with the service NAME.
  // Measured FY2025: Navy subtier → $176.56B (not the stale $135B comment, not DoD $491.77B).
  const agencyFilter = subAgency
    ? { type: 'awarding', tier: 'subtier', name: subAgency }
    : { type: 'awarding', tier: 'toptier', name: agencyName };
  const filters: Record<string, unknown> = {
    agencies: [agencyFilter],
    time_period: [window],
    award_type_codes: CONTRACT_AWARD_TYPES,
  };
  if (setAsideCodes && setAsideCodes.length) filters.set_aside_type_codes = setAsideCodes;
  if (recipientTypeNames && recipientTypeNames.length) filters.recipient_type_names = recipientTypeNames;
  const body = JSON.stringify({ filters, category, limit: category === 'awarding_subagency' ? 50 : 5, page: 1 });

  // ONE bounded retry, inside the same 20 s budget the single call always had. Only a transient failure is
  // retried (network error, 5xx, 429); a 4xx is a bad request and a timeout has already spent the budget.
  const deadline = Date.now() + CATEGORY_BUDGET_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${USASPENDING}/search/spending_by_category/${category}/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (!res.ok) throw new UsaspendingHttpError(res.status, `spending_by_category/${category} → ${res.status}`);
      const j = (await res.json()) as { results?: CategoryRow[] };
      return j.results || [];
    } catch (e) {
      const backoff = RETRY_BASE_MS + Math.floor(Math.random() * RETRY_JITTER_MS);
      const budgetLeft = deadline - Date.now() - backoff;
      if (attempt >= 2 || !isRetryableUsaspendingError(e) || budgetLeft < RETRY_MIN_BUDGET_MS) throw e;
      await new Promise((r) => setTimeout(r, backoff));
    }
  }
}

const CATEGORY_BUDGET_MS = 20_000;
const RETRY_BASE_MS = 150;
const RETRY_JITTER_MS = 250;
/** A retry is only worth sending with at least this much of the budget left. */
const RETRY_MIN_BUDGET_MS = 2_000;

export class UsaspendingHttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'UsaspendingHttpError'; }
}

/** Network error, 5xx or 429. Never a 4xx, never a timeout/abort (the budget is already spent). */
export function isRetryableUsaspendingError(e: unknown): boolean {
  if (e instanceof UsaspendingHttpError) return e.status === 429 || e.status >= 500;
  const name = (e as { name?: string } | null)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return false;
  return e instanceof TypeError; // undici: "fetch failed" (DNS, reset, refused)
}

/**
 * Why a set-aside answer is incomplete, or null when every bucket answered. Set as `_meta.incomplete_reason`
 * by get_agency_spending_detail and get_sba_goaling_share, which makes result_state 'partial'
 * (result-contract.ts) while grounded/degraded stay truthful: the total and the other buckets are real.
 */
export function setAsideIncompleteReason(breakdown: SetAsideSlice[]): string | null {
  const failed = breakdown.filter((b) => b.amount === null).map((b) => b.label);
  if (!failed.length) return null;
  return `Set-aside bucket${failed.length > 1 ? 's' : ''} ${failed.join(', ')} unavailable from USASpending; the combined set-aside share is unknown (not zero).`;
}

function emptyResult(
  fy: number,
  window: { start_date: string; end_date: string },
  trace: string[],
  extras: Partial<AgencySpendingDetailResult> = {},
): AgencySpendingDetailResult {
  return {
    agency: null,
    toptier_code: null,
    fiscal_year: fy,
    window,
    total_obligated: null,
    sub_agencies: [],
    sub_agency_structure: 'not_applicable',
    set_aside_breakdown: [],
    small_business_share: null,
    set_aside_share: null,
    recipient_small_business_amount: null,
    recipient_small_business_share: null,
    requested_identity: EMPTY_IDENTITY,
    spending: { scope: 'NOT_ESTABLISHED', scope_name: null, total: null },
    command_spending: { status: 'NOT_APPLICABLE' },
    degraded: false,
    trace,
    ...extras,
  };
}


/**
 * Sub-agency breakdown with an explicit structure. The self-named row ("Department of Veterans Affairs" under
 * Department of Veterans Affairs) is dropped as a duplicate of the department — but when it is the ONLY row,
 * the department records every award under one sub-agency: that is a fact about the source, not an empty
 * breakdown. A FAILED fetch (rows null) is unknown, never "none".
 */
export function classifySubAgencies(
  rows: Array<{ name?: string | null; amount?: number | null }> | null,
  departmentName: string,
  parentService: boolean,
  pct: (n: number) => number,
): { sub_agencies: SubAgencySlice[] | null; sub_agency_structure: SubAgencyStructure } {
  if (parentService) return { sub_agencies: [], sub_agency_structure: 'not_applicable' };
  if (rows === null) return { sub_agencies: null, sub_agency_structure: 'unavailable' };
  const dept = departmentName.toLowerCase();
  const positive = rows.filter((r) => (r.name || '') && (r.amount || 0) > 0);
  const listed = positive
    .filter((r) => String(r.name).toLowerCase() !== dept)
    .map((r) => ({ name: String(r.name), amount: r.amount || 0, pct_of_total: pct(r.amount || 0) }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 15);
  if (listed.length) return { sub_agencies: listed, sub_agency_structure: 'breakdown' };
  if (positive.some((r) => String(r.name).toLowerCase() === dept)) return { sub_agencies: [], sub_agency_structure: 'single_self_named' };
  return { sub_agencies: [], sub_agency_structure: 'none' };
}

function subAgencyIdentityKey(s: string): string {
  return identityKey((s || '').replace(/&/g, ' AND '));
}

/**
 * Match a recognized sub-agency (e.g. "U.S. Coast Guard") against the parent department's live
 * USASpending awarding_subagency rows. Exact case-insensitive match or unique identity-key match
 * only — never substring, and never the parent's own self-named row (so a component under VA
 * can never borrow VA's department-wide dollars).
 */
export function matchAwardingSubAgency(
  displayName: string,
  parentName: string,
  rows: Array<{ name?: string | null; amount?: number | null }>,
): { name: string; amount: number | null } | null {
  const target = displayName.trim();
  if (!target) return null;
  const targetLower = target.toLowerCase();
  const targetKey = subAgencyIdentityKey(target);
  const parentLower = parentName.trim().toLowerCase();

  const candidates = rows
    .filter((r) => {
      const name = String(r.name ?? '').trim();
      if (!name) return false;
      if (name.toLowerCase() === parentLower || identityEstablishedEqual(name, parentName)) return false;
      return true;
    })
    .map((r) => ({ name: String(r.name).trim(), amount: typeof r.amount === 'number' && Number.isFinite(r.amount) ? r.amount : null }));

  const exact = candidates.filter((c) => c.name.toLowerCase() === targetLower);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;

  if (!targetKey) return null;
  const byKey = candidates.filter((c) => subAgencyIdentityKey(c.name) === targetKey);
  return byKey.length === 1 ? byKey[0] : null;
}

export async function getAgencySpendingDetail(input: AgencySpendingDetailInput): Promise<AgencySpendingDetailResult> {
  const trace: string[] = [];
  const fy = input.fiscalYear || latestCompleteFiscalYear();
  const window = fiscalYearTimePeriod(fy);
  const grain = resolveIdentitySpendingGrain(input.agency || '');

  if (grain.established) {
    trace.push(
      `identity "${input.agency}" → command=${grain.identity.command ?? 'none'} ` +
      `service=${grain.identity.service ?? 'none'} parent=${grain.identity.parent ?? 'none'} ` +
      `spend=${grain.spendingScope}`,
    );
  }

  let resolved: { name: string; toptierCode: string; subAgency?: string } | null = null;
  let subAgencyResolvedFromParent = false;
  let subAgencyParentToptier: { name: string; toptierCode: string } | null = null;
  try {
    if (grain.serviceFetch) {
      const list = await agencyList();
      const dod = findDod(list);
      if (!dod) {
        trace.push('DoD toptier 097 missing from USASpending agency list');
      } else {
        resolved = { name: dod.name, toptierCode: dod.toptierCode, subAgency: grain.serviceFetch.subAgency };
      }
    } else if (grain.toptierName) {
      resolved = await resolveToptier(grain.toptierName);
    } else if (grain.established && grain.spendingScope === 'NOT_ESTABLISHED') {
      if (grain.identity.parent) {
        const parent = await resolveToptier(grain.identity.parent);
        if (parent && !parent.subAgency) {
          subAgencyParentToptier = { name: parent.name, toptierCode: parent.toptierCode };
        }
      }
    } else if (!grain.established) {
      resolved = await resolveToptier(input.agency || '');
    }
  } catch (e) {
    trace.push(`agency resolve failed: ${e instanceof Error ? e.message : String(e)}`);
    return emptyResult(fy, window, trace, {
      agency: grain.displayName,
      requested_identity: grain.identity,
      spending: { scope: grain.spendingScope, scope_name: grain.spendingScopeName, total: null },
      command_spending: { status: grain.commandSpending },
      degraded: true,
    });
  }

  if (grain.established && grain.spendingScope === 'NOT_ESTABLISHED') {
    if (subAgencyParentToptier && grain.displayName) {
      let parentSubRows: CategoryRow[];
      try {
        parentSubRows = await spendingByCategory('awarding_subagency', subAgencyParentToptier.name, window);
      } catch (e) {
        trace.push(`subagency lookup under ${subAgencyParentToptier.name} failed: ${e instanceof Error ? e.message : String(e)}`);
        return emptyResult(fy, window, trace, {
          agency: grain.displayName,
          toptier_code: subAgencyParentToptier.toptierCode,
          sub_agencies: null,
          sub_agency_structure: 'unavailable',
          requested_identity: grain.identity,
          spending: {
            scope: 'NOT_ESTABLISHED',
            scope_name: null,
            scope_tier: null,
            parent_agency: subAgencyParentToptier.name,
            total: null,
          },
          command_spending: { status: 'NOT_ESTABLISHED' },
          degraded: true,
        });
      }
      const matchedSub = matchAwardingSubAgency(grain.displayName, subAgencyParentToptier.name, parentSubRows);
      if (matchedSub) {
        resolved = {
          name: subAgencyParentToptier.name,
          toptierCode: subAgencyParentToptier.toptierCode,
          subAgency: matchedSub.name,
        };
        subAgencyResolvedFromParent = true;
        trace.push(`matched awarding sub-agency "${matchedSub.name}" under ${subAgencyParentToptier.name} (${subAgencyParentToptier.toptierCode})`);
      } else {
        trace.push(`"${grain.displayName}" is not a separate USASpending awarding sub-agency under ${subAgencyParentToptier.name} for FY${fy}`);
        return emptyResult(fy, window, trace, {
          agency: grain.displayName,
          toptier_code: subAgencyParentToptier.toptierCode,
          sub_agencies: [],
          sub_agency_structure: 'sub_agency_not_supported',
          requested_identity: grain.identity,
          spending: {
            scope: 'NOT_ESTABLISHED',
            scope_name: null,
            scope_tier: null,
            parent_agency: subAgencyParentToptier.name,
            total: null,
          },
          command_spending: { status: 'NOT_ESTABLISHED' },
        });
      }
    } else {
      trace.push(`command spend NOT_ESTABLISHED for "${grain.displayName}" — not borrowing parent dollars`);
      return emptyResult(fy, window, trace, {
        agency: grain.displayName,
        sub_agencies: [],
        sub_agency_structure: 'sub_agency_not_supported',
        requested_identity: grain.identity,
        spending: {
          scope: 'NOT_ESTABLISHED',
          scope_name: null,
          scope_tier: null,
          parent_agency: grain.identity.parent,
          total: null,
        },
        command_spending: { status: 'NOT_ESTABLISHED' },
      });
    }
  }

  if (!resolved) {
    trace.push(`no toptier agency matched "${input.agency}"`);
    return emptyResult(fy, window, trace, grain.established
      ? {
          agency: grain.displayName,
          requested_identity: grain.identity,
          spending: { scope: grain.spendingScope, scope_name: grain.spendingScopeName, total: null },
          command_spending: { status: grain.commandSpending },
        }
      : {});
  }

  const sub = resolved.subAgency;
  const displayName = grain.displayName || sub || resolved.name;
  trace.push(`resolved "${input.agency}" → ${displayName}${sub ? ` (sub-tier under ${resolved.name})` : ''} (${resolved.toptierCode})`);

  const parentService = grain.spendingScope === 'PARENT_SERVICE';
  const buckets = setAsideBucketsFor(resolved.toptierCode, sub);
  const bucketFailures: Array<{ label: string; codes: string[]; message: string }> = [];

  const [totalRows, subRows, recipientSbRows, ...bucketRows] = await Promise.all([
    spendingByCategory('awarding_agency', resolved.name, window, undefined, sub).catch((e) => { trace.push(`total: ${e.message}`); return null; }),
    parentService || subAgencyResolvedFromParent
      ? Promise.resolve([] as CategoryRow[])
      : spendingByCategory('awarding_subagency', resolved.name, window, undefined, sub).catch((e) => { trace.push(`subagency: ${e.message}`); return null; }),
    spendingByCategory('awarding_agency', resolved.name, window, undefined, sub, ['small_business']).catch((e) => { trace.push(`recipient_sb: ${e.message}`); return null; }),
    ...buckets.map((b) =>
      spendingByCategory('awarding_agency', resolved!.name, window, b.codes, sub).catch((e) => {
        trace.push(`${b.label}: ${e.message}`);
        bucketFailures.push({ label: b.label, codes: b.codes, message: String(e?.message ?? e) });
        return null;
      }),
    ),
  ]);

  // Persist bucket failures (after the retry) so the real failure rate is measurable; the trace is in-memory only.
  if (bucketFailures.length) {
    await logToolError({
      tool: ToolNames.AGENCY_SPENDING_DETAIL,
      errorType: ErrorTypes.API_ERROR,
      errorMessage: `USASpending set-aside bucket lookup failed after retry: ${bucketFailures.map((f) => `${f.label} (${f.message})`).join('; ')}`,
      requestPath: 'usaspending/search/spending_by_category/awarding_agency',
      requestParams: { agency: resolved.name, sub_agency: sub ?? null, fiscal_year: fy, failed_buckets: bucketFailures.map((f) => f.codes.join('/')), bucket_count: buckets.length },
    }).catch(() => null);
  }

  const identityFields = grain.established
    ? {
        requested_identity: grain.identity,
        command_spending: { status: subAgencyResolvedFromParent ? ('NOT_APPLICABLE' as const) : grain.commandSpending } as { status: CommandSpendingStatus },
      }
    : {
        requested_identity: {
          command: null,
          service: sub || null,
          parent: sub ? 'Department of Defense' : displayName,
        } satisfies RequestedIdentity,
        command_spending: { status: 'NOT_APPLICABLE' as const },
      };

  const spendingScope: SpendingScope = subAgencyResolvedFromParent
    ? 'REQUESTED'
    : grain.established
      ? grain.spendingScope
      : 'REQUESTED';
  const spendingScopeName = subAgencyResolvedFromParent
    ? displayName
    : grain.established
      ? grain.spendingScopeName
      : displayName;
  const spendingMeta = {
    scope: spendingScope,
    scope_name: spendingScopeName || displayName,
    scope_tier: (sub ? 'subtier' : 'toptier') as 'toptier' | 'subtier',
    ...(sub ? { parent_agency: resolved.name } : {}),
  };

  if (totalRows === null) {
    return emptyResult(fy, window, trace, {
      agency: displayName,
      toptier_code: resolved.toptierCode,
      sub_agencies: null,
      sub_agency_structure: 'unavailable',
      ...identityFields,
      spending: { ...spendingMeta, total: null },
      degraded: true,
    });
  }

  const total = (totalRows || []).reduce((s, r) => s + (r.amount || 0), 0);
  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 1000) / 10 : 0);

  const { sub_agencies, sub_agency_structure } = subAgencyResolvedFromParent
    ? { sub_agencies: [] as SubAgencySlice[], sub_agency_structure: 'sub_agency_scoped' as SubAgencyStructure }
    : classifySubAgencies(subRows, resolved.name, parentService, pct);

  // A small nonzero bucket keeps two decimals (VA VOSB is 0.034%): one decimal printed it as "0.0%".
  const bucketPct = (n: number) => {
    const p = total > 0 ? (n / total) * 100 : 0;
    return p !== 0 && Math.abs(p) < 0.1 ? Math.round(p * 100) / 100 : pct(n);
  };
  const set_aside_breakdown: SetAsideSlice[] = buckets.map((b, i) => {
      const rows = bucketRows[i];
      // A failed bucket lookup is UNKNOWN — summing `null` rows to 0 printed "$0 / 0%" for a lookup that never answered.
      if (rows === null) return { label: b.label, codes: b.codes, amount: null, pct_of_total: null };
      // Signed NET of de-obligations (VSS FY2026 is negative) — never clamped, never gross.
      const amount = rows.reduce((s, r) => s + (r.amount || 0), 0);
      return { label: b.label, codes: b.codes, amount, pct_of_total: bucketPct(amount) };
    });

  // The combined set-aside share is only known when every bucket answered. It sums every applicable
  // set-aside code, including VA's VOSB bucket (a set-aside code; FY2026 it moves 9.4% by 0.03 points).
  const anyBucketFailed = set_aside_breakdown.some((b) => b.amount === null);
  const sbTotal = set_aside_breakdown.reduce((s, b) => s + (b.amount ?? 0), 0);
  const set_aside_share = total <= 0 || anyBucketFailed ? null : Math.round((sbTotal / total) * 1000) / 10;
  const recipientAmount = recipientSbRows === null
    ? null
    : (recipientSbRows || []).reduce((s, r) => s + (r.amount || 0), 0);
  const recipientShare = recipientAmount == null || total <= 0
    ? null
    : Math.round((recipientAmount / total) * 1000) / 10;

  return {
    agency: displayName,
    toptier_code: resolved.toptierCode,
    fiscal_year: fy,
    window,
    total_obligated: parentService ? null : total,
    sub_agencies,
    sub_agency_structure,
    set_aside_breakdown,
    small_business_share: set_aside_share,
    set_aside_share,
    recipient_small_business_amount: recipientAmount,
    recipient_small_business_share: recipientShare,
    ...identityFields,
    spending: {
      ...spendingMeta,
      total,
    },
    degraded: false,
    trace,
  };
}
