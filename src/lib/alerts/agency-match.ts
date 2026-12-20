/**
 * Does a saved profile agency ("VA", "NIST", "Navy") name the buyer on a SAM notice?
 *
 * ⚠️ WHY THIS EXISTS. Alert scoring used `\`${department} ${subTier}\`.toLowerCase().includes(a)`.
 * Measured on a real customer's Sep 24 2026 alert:
 *   - "NIST" matched FDA and the Federal Highway Administration — "admi-NIST-ration".
 *   - "VA" never matched "VETERANS AFFAIRS, DEPARTMENT OF" (no alias resolution), while
 *     substring "va" does match "NAVAL …".
 *   - "State" matches "UNITED STATES …".
 * Each false hit was worth +30 of ranking, so the wrong notices led the email.
 *
 * Contract (same as src/lib/strategic-intel/agency-resolver.ts):
 *   1. Matching is ANCHORED — whole normalized organisation names, never `includes`.
 *   2. Department identity goes through the canonical resolver (aliases + "X, DEPARTMENT OF").
 *   3. Sub-agencies (NIST, FAA, Navy…) match the notice's sub-tier by their curated
 *      full name from agency-aliases.json / component-agency-rules.json.
 *   4. Unresolved free-text / typos (e.g. "IT services", "Federal Civilian") are NEVER
 *      treated as a filter — if no entry resolves to a known agency, the filter falls
 *      back to unfiltered results and logs a warning.
 *   5. Provenance gate: ONLY explicitly customer-chosen lists ('user_confirmed') enforce
 *      the hard filter. Auto-seeded lists ('auto_seeded') and rows with unknown provenance
 *      (NULL / undefined) keep soft-boost ranking only.
 */
import AGENCY_ALIASES from '@/data/agency-aliases.json';
import TOPTIER_CODES from '@/data/agency-toptier-codes.json';
import COMPONENT_AGENCY_RULES from '@/data/component-agency-rules.json';
import { resolveAgency } from '@/lib/strategic-intel/agency-resolver';
import {
  isAutoSeededAgencies,
  shouldEnforceAgencyFilter,
  type AgenciesProvenance,
} from '@/lib/profile/agencies-provenance';

interface AgencyAliasesData {
  aliases: Record<string, string>;
  parentMappings?: Record<string, string>;
}

interface ComponentNode {
  name?: string;
  fullName?: string;
  aliases?: string[];
  subComponents?: ComponentNode[];
}

interface ComponentRulesData {
  departmentRules?: Record<string, { components?: ComponentNode[] }>;
}

const ALIAS_DATA = AGENCY_ALIASES as AgencyAliasesData;
const ALIASES = ALIAS_DATA.aliases;
const PARENT_MAPPINGS = ALIAS_DATA.parentMappings ?? {};
const COMPONENT_RULES = (COMPONENT_AGENCY_RULES as ComponentRulesData).departmentRules ?? {};

const GENERIC_ORG_NAMES = new Set([
  'DEPARTMENT', 'DEPT', 'OF', 'THE', 'OFFICE', 'AGENCY', 'ADMINISTRATION',
  'BUREAU', 'COMMISSION', 'BOARD', 'SERVICE', 'US', 'USA', 'FEDERAL',
  'NATIONAL', 'GENERAL', 'GOVERNMENT', 'GENERAL GOVERNMENT', 'UNITED STATES',
  'CORPORATION', 'AUTHORITY', 'COUNCIL', 'INDEPENDENT', 'VARIOUS', 'OTHER',
  'UNKNOWN', 'N A', 'NONE', 'MISC', 'MISCELLANEOUS',
]);

/** Uppercase, drop parentheticals/punctuation and the "Department of (the)" wrapper. */
export function normalizeOrgName(raw: string | null | undefined): string {
  let s = String(raw || '').toUpperCase();
  s = s.replace(/\([^)]*\)/g, ' ').replace(/&/g, ' AND ');
  s = s.replace(/[.,;:'"]/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/\b(?:DEPARTMENT|DEPT) OF(?: THE)?$/, '').trim();     // "COMMERCE, DEPARTMENT OF", "INTERIOR, DEPARTMENT OF THE"
  s = s.replace(/^(?:THE )?(?:DEPARTMENT|DEPT) OF (?:THE )?/, '');     // "DEPT OF THE NAVY"
  s = s.replace(/^U S /, '').replace(/^US /, '');                      // "U.S. PATENT AND …"
  return s.replace(/\s+/g, ' ').trim();
}

function aliasFor(term: string): string | null {
  const t = term.trim();
  return ALIASES[t] ?? ALIASES[t.toUpperCase()] ?? null;
}

const MAX_CACHE_ENTRIES = 4096;
const toptierCache = new Map<string, string | null>();
const buyerToptierCache = new Map<string, string | null>();

function boundedSet<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
  cache.set(key, value);
  return value;
}

function toptierOf(name: string | null | undefined): string | null {
  const raw = String(name || '').trim();
  if (!raw) return null;
  if (toptierCache.has(raw)) return toptierCache.get(raw) ?? null;

  const direct = resolveAgency({ agencyName: raw });
  if (direct.canonicalAgency) return boundedSet(toptierCache, raw, direct.canonicalAgency);

  const withoutParens = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (withoutParens && withoutParens !== raw) {
    const stripped = resolveAgency({ agencyName: withoutParens });
    if (stripped.canonicalAgency) return boundedSet(toptierCache, raw, stripped.canonicalAgency);
  }

  const candidate = withoutParens || raw;
  // SAM writes some departments as "DEPT OF DEFENSE" rather than "DEFENSE, DEPARTMENT OF".
  const m = candidate.toUpperCase().match(/^(?:DEPT|DEPARTMENT) OF (?:THE )?(.+)$/);
  if (m) {
    const rebuilt = resolveAgency({ agencyName: `${m[1]}, DEPARTMENT OF` }).canonicalAgency;
    if (rebuilt) return boundedSet(toptierCache, raw, rebuilt);
  }
  return boundedSet(toptierCache, raw, null);
}

/**
 * Curated known agency/sub-agency normalized names (for recognizing spelled-out
 * sub-agencies like "National Institutes of Health" or "Naval Sea Systems Command"
 * without admitting arbitrary free text like "IT services" or "Federal Civilian").
 */
const KNOWN_ORG_NAMES = new Set<string>();
const SUB_AGENCY_TO_TOPTIER = new Map<string, string>();

function registerKnownOrg(raw: string | undefined | null, parentToptier?: string | null): void {
  if (!raw) return;
  const n = normalizeOrgName(raw);
  if (!n || GENERIC_ORG_NAMES.has(n)) return;
  KNOWN_ORG_NAMES.add(n);
  if (parentToptier && !SUB_AGENCY_TO_TOPTIER.has(n)) {
    SUB_AGENCY_TO_TOPTIER.set(n, parentToptier);
  }
}

function resolveParentToptier(parentName: string): string | null {
  const direct = toptierOf(parentName);
  if (direct) return direct;
  const n = normalizeOrgName(parentName);
  if (n === 'NAVY' || n === 'ARMY' || n === 'AIR FORCE' || n === 'MARINE CORPS') {
    return 'Department of Defense';
  }
  return null;
}

// Seed KNOWN_ORG_NAMES and SUB_AGENCY_TO_TOPTIER once from curated registries.
{
  for (const name of Object.keys(TOPTIER_CODES as Record<string, unknown>)) {
    registerKnownOrg(name);
  }

  for (const target of Object.values(ALIASES)) {
    registerKnownOrg(target);
  }

  // Service branches belong to DoD for buyer rollup (never promoted for profile terms).
  for (const branch of ['Department of the Navy', 'Department of the Army', 'Department of the Air Force', 'U.S. Marine Corps']) {
    registerKnownOrg(branch, 'Department of Defense');
  }

  const walkComponent = (node: ComponentNode, parentToptier: string | null) => {
    registerKnownOrg(node.name, parentToptier);
    registerKnownOrg(node.fullName, parentToptier);
    for (const a of node.aliases ?? []) {
      const n = normalizeOrgName(a);
      if (n && !GENERIC_ORG_NAMES.has(n) && parentToptier && !SUB_AGENCY_TO_TOPTIER.has(n)) {
        SUB_AGENCY_TO_TOPTIER.set(n, parentToptier);
      }
    }
    for (const child of node.subComponents ?? []) {
      walkComponent(child, parentToptier);
    }
  };

  for (const [deptName, rule] of Object.entries(COMPONENT_RULES)) {
    const parentToptier = resolveParentToptier(deptName);
    for (const comp of rule.components ?? []) {
      walkComponent(comp, parentToptier);
    }
  }

  for (const [subKey, parentName] of Object.entries(PARENT_MAPPINGS)) {
    const parentToptier = resolveParentToptier(parentName);
    if (!parentToptier) continue;
    const keyNorm = normalizeOrgName(subKey);
    if (keyNorm && !GENERIC_ORG_NAMES.has(keyNorm) && !SUB_AGENCY_TO_TOPTIER.has(keyNorm)) {
      SUB_AGENCY_TO_TOPTIER.set(keyNorm, parentToptier);
    }
    const aliasTarget = aliasFor(subKey);
    if (aliasTarget) {
      registerKnownOrg(aliasTarget, parentToptier);
      const secondHop = aliasFor(aliasTarget);
      if (secondHop) registerKnownOrg(secondHop, parentToptier);
    }
  }
}

/**
 * Resolve a BUYER string (from a SAM notice, weekly opportunity, or grant) to its
 * canonical toptier department. Unlike `toptierOf` (which is used for profile terms
 * and never promotes a sub-agency), this maps sub-agency-only buyer fields such as
 * "NATIONAL INSTITUTES OF HEALTH" -> "Department of Health and Human Services" and
 * "NAVAL SEA SYSTEMS COMMAND" -> "Department of Defense" so toptier-only profiles
 * match them on surfaces that only carry a single `agency` string.
 */
function buyerToptierOf(
  department: string | null | undefined,
  subTier: string | null | undefined,
): string | null {
  const deptRaw = String(department || '').trim();
  const subRaw = String(subTier || '').trim();
  if (!deptRaw && !subRaw) return null;
  const cacheKey = `${deptRaw}\u0000${subRaw}`;
  if (buyerToptierCache.has(cacheKey)) return buyerToptierCache.get(cacheKey) ?? null;

  const fromDept = toptierOf(deptRaw);
  if (fromDept) return boundedSet(buyerToptierCache, cacheKey, fromDept);

  if (deptRaw) {
    const deptNorm = normalizeOrgName(deptRaw);
    const subMapped = SUB_AGENCY_TO_TOPTIER.get(deptNorm);
    if (subMapped) return boundedSet(buyerToptierCache, cacheKey, subMapped);
    const deptAlias = aliasFor(deptRaw);
    if (deptAlias) {
      const fromAlias = toptierOf(deptAlias) ?? SUB_AGENCY_TO_TOPTIER.get(normalizeOrgName(deptAlias)) ?? null;
      if (fromAlias) return boundedSet(buyerToptierCache, cacheKey, fromAlias);
    }
  }

  if (subRaw) {
    const fromSub = toptierOf(subRaw);
    if (fromSub) return boundedSet(buyerToptierCache, cacheKey, fromSub);
    const subMapped = SUB_AGENCY_TO_TOPTIER.get(normalizeOrgName(subRaw));
    if (subMapped) return boundedSet(buyerToptierCache, cacheKey, subMapped);
  }

  return boundedSet(buyerToptierCache, cacheKey, null);
}

export interface ProfileAgencyIdentity {
  term: string;
  toptier: string | null;
  /** Parent toptier department for sub-agencies (or `toptier` itself for toptier terms). */
  parentToptier: string | null;
  orgNames: Set<string>;
  /** True only when `term` matches a known agency (toptier, curated alias, or curated org name). */
  resolved: boolean;
}

const identityCache = new Map<string, ProfileAgencyIdentity>();

export function profileAgencyIdentity(term: string): ProfileAgencyIdentity {
  const key = term.trim();
  const hit = identityCache.get(key);
  if (hit) return hit;

  const alias = aliasFor(key);
  const secondHop = alias ? aliasFor(alias) : null;
  const toptier = toptierOf(key) ?? (alias ? toptierOf(alias) : null);
  const normalizedKey = normalizeOrgName(key);
  const knownByName = normalizedKey.length > 0 && KNOWN_ORG_NAMES.has(normalizedKey);
  const resolved = toptier !== null || alias !== null || knownByName;
  const parentToptier =
    toptier
    ?? SUB_AGENCY_TO_TOPTIER.get(normalizedKey)
    ?? (alias ? SUB_AGENCY_TO_TOPTIER.get(normalizeOrgName(alias)) : undefined)
    ?? (secondHop ? SUB_AGENCY_TO_TOPTIER.get(normalizeOrgName(secondHop)) : undefined)
    ?? null;

  const orgNames = new Set<string>();
  if (resolved) {
    if (alias) {
      const n = normalizeOrgName(alias);
      if (n) orgNames.add(n);
    }
    if (secondHop) {
      const n = normalizeOrgName(secondHop);
      if (n) orgNames.add(n);
    }
    // Only admit the normalized input itself when it is a known agency name
    // (never arbitrary free text like "IT services" or bare 2–4 letter codes).
    if (knownByName && (key.length > 4 || /\s/.test(key))) {
      orgNames.add(normalizedKey);
    }
    orgNames.delete('');
  }

  const id: ProfileAgencyIdentity = { term: key, toptier, parentToptier, orgNames, resolved };
  return boundedSet(identityCache, key, id);
}

export interface ProfileAgencyFilterOptions {
  /** Provenance from user_notification_settings.agencies_source. Only 'user_confirmed' enables hard filtering. */
  agenciesSource?: AgenciesProvenance | string | null;
  /** Optional non-PII label included in fallback warning logs (e.g. 'sam-cache', 'weekly-briefing'). */
  logContext?: string;
  /**
   * When true, a sub-agency-only profile target (e.g. NOAA, NIH, Navy) also matches
   * a row that carries ONLY the parent toptier department name and no distinct sub-tier
   * (such as legacy/cached weekly briefing templates). When a distinct sub-tier IS
   * present on the row (e.g. Commerce / NIST), sub-agency scoping remains strict.
   */
  matchSubAgencyToParentWhenSubTierMissing?: boolean;
}

export type ProfileAgencyFilterReason =
  | 'applied'
  | 'empty'
  | 'auto_seeded'
  | 'not_user_confirmed'
  | 'all_unresolvable';

export interface CompiledProfileAgencies {
  applied: boolean;
  reason: ProfileAgencyFilterReason;
  resolved: ProfileAgencyIdentity[];
  unresolvedTerms: string[];
  toptiers: Set<string>;
  orgNames: Set<string>;
  matches: (department: string | null | undefined, subTier: string | null | undefined) => boolean;
}

/**
 * Compile a profile's target agencies once for O(1) per-row matching, applying the
 * provenance gate and separating known agencies from unresolved free text / typos.
 */
export function compileProfileAgencies(
  profileAgencies: string[] | null | undefined,
  opts?: ProfileAgencyFilterOptions,
): CompiledProfileAgencies {
  const noop = (reason: ProfileAgencyFilterReason, unresolvedTerms: string[] = []): CompiledProfileAgencies => ({
    applied: false,
    reason,
    resolved: [],
    unresolvedTerms,
    toptiers: new Set(),
    orgNames: new Set(),
    matches: () => true,
  });

  const list = (profileAgencies || []).map((a) => String(a || '').trim()).filter(Boolean);
  if (list.length === 0) {
    return noop('empty');
  }

  if (!shouldEnforceAgencyFilter(opts?.agenciesSource)) {
    return noop(isAutoSeededAgencies(opts?.agenciesSource) ? 'auto_seeded' : 'not_user_confirmed');
  }

  const resolved: ProfileAgencyIdentity[] = [];
  const unresolvedTerms: string[] = [];
  const toptiers = new Set<string>();
  const parentToptiers = new Set<string>();
  const orgNames = new Set<string>();

  for (const term of list) {
    const id = profileAgencyIdentity(term);
    if (!id.resolved) {
      unresolvedTerms.push(term);
      continue;
    }
    resolved.push(id);
    if (id.toptier) toptiers.add(id.toptier);
    if (id.parentToptier) parentToptiers.add(id.parentToptier);
    for (const org of id.orgNames) orgNames.add(org);
  }

  if (resolved.length === 0) {
    return noop('all_unresolvable', unresolvedTerms);
  }

  const matchSubAgencyToParent = Boolean(opts?.matchSubAgencyToParentWhenSubTierMissing);

  return {
    applied: true,
    reason: 'applied',
    resolved,
    unresolvedTerms,
    toptiers,
    orgNames,
    matches: (department, subTier) => {
      if (toptiers.size > 0) {
        const deptTop = buyerToptierOf(department, subTier);
        if (deptTop && toptiers.has(deptTop)) return true;
      }
      if (orgNames.size > 0) {
        const subName = normalizeOrgName(subTier);
        if (subName && orgNames.has(subName)) return true;
        const subAlias = subTier ? aliasFor(subTier) : null;
        if (subAlias && orgNames.has(normalizeOrgName(subAlias))) return true;
        const deptName = normalizeOrgName(department);
        if (deptName && orgNames.has(deptName)) return true;
        const deptAlias = department ? aliasFor(department) : null;
        if (deptAlias && orgNames.has(normalizeOrgName(deptAlias))) return true;
      }
      if (matchSubAgencyToParent && parentToptiers.size > 0) {
        const deptRaw = String(department || '').trim();
        const subRaw = String(subTier || '').trim();
        const hasDistinctSubTier =
          subRaw.length > 0 && normalizeOrgName(subRaw) !== normalizeOrgName(deptRaw);
        if (!hasDistinctSubTier) {
          // Only match parent-only records (department itself resolves to a toptier);
          // sub-agency-only strings in `department` (e.g. NAVSEA vs Army) stay scoped.
          const deptTop = toptierOf(deptRaw);
          if (deptTop && parentToptiers.has(deptTop)) return true;
        }
      }
      return false;
    },
  };
}

/**
 * True when the profile should enforce a hard agency boundary:
 *   - agencies provenance is explicitly 'user_confirmed' (never 'auto_seeded' or NULL/undefined), AND
 *   - at least one entry resolves to a known agency (not all typos / free text).
 */
export function hasResolvableProfileAgencies(
  profileAgencies: string[] | null | undefined,
  opts?: ProfileAgencyFilterOptions,
): boolean {
  return compileProfileAgencies(profileAgencies, opts).applied;
}

export interface ProfileAgencyFilterResult<T> {
  rows: T[];
  droppedOffAgency: number;
  applied: boolean;
  reason: ProfileAgencyFilterReason;
  unresolvedTerms: string[];
}

/**
 * Enforce customer-chosen target agencies as a market boundary (not merely a soft score boost).
 *   - Empty lists pass through unchanged.
 *   - Only 'user_confirmed' lists enforce the hard filter; 'auto_seeded' and NULL/undefined
 *     (unknown provenance) pass through unchanged (keeping soft-boost behavior).
 *   - Unrecognized free-text entries / typos are ignored; if NONE of a profile's entries
 *     match a known agency, falls back to unfiltered results and logs a warning so a profile
 *     never gets zero results or a skipped email due to bad entries.
 */
export function filterByProfileAgencies<T>(
  rows: T[],
  profileAgencies: string[] | null | undefined,
  getBuyer: (row: T) => { department?: string | null; subTier?: string | null },
  opts?: ProfileAgencyFilterOptions,
): ProfileAgencyFilterResult<T> {
  const compiled = compileProfileAgencies(profileAgencies, opts);
  if (!compiled.applied) {
    if (compiled.reason === 'all_unresolvable') {
      const ctx = opts?.logContext ? ` [${opts.logContext}]` : '';
      console.warn(
        `[agency-filter]${ctx} All ${compiled.unresolvedTerms.length} profile agency entries matched no known agency — falling back to unfiltered results`,
      );
    }
    return {
      rows,
      droppedOffAgency: 0,
      applied: false,
      reason: compiled.reason,
      unresolvedTerms: compiled.unresolvedTerms,
    };
  }

  const kept: T[] = [];
  let droppedOffAgency = 0;
  for (const row of rows) {
    const buyer = getBuyer(row);
    if (compiled.matches(buyer.department, buyer.subTier)) {
      kept.push(row);
    } else {
      droppedOffAgency++;
    }
  }
  return {
    rows: kept,
    droppedOffAgency,
    applied: true,
    reason: 'applied',
    unresolvedTerms: compiled.unresolvedTerms,
  };
}

/** The profile agencies that name this notice's buyer, each by an anchored rule. */
export function matchProfileAgencies(
  profileAgencies: string[] | null | undefined,
  department: string | null | undefined,
  subTier: string | null | undefined,
): string[] {
  const list = (profileAgencies || []).map((a) => String(a || '').trim()).filter(Boolean);
  if (list.length === 0) return [];
  const deptTop = buyerToptierOf(department, subTier);
  const deptName = normalizeOrgName(department);
  const deptAliasName = department ? normalizeOrgName(aliasFor(department)) : '';
  const subName = normalizeOrgName(subTier);
  const subAliasName = subTier ? normalizeOrgName(aliasFor(subTier)) : '';
  const out: string[] = [];
  for (const term of list) {
    const id = profileAgencyIdentity(term);
    if (!id.resolved) continue;
    const byDepartment = !!id.toptier && !!deptTop && id.toptier === deptTop;
    const byOrg =
      (!!subName && id.orgNames.has(subName))
      || (!!subAliasName && id.orgNames.has(subAliasName))
      || (!!deptName && id.orgNames.has(deptName))
      || (!!deptAliasName && id.orgNames.has(deptAliasName));
    if (byDepartment || byOrg) out.push(term);
  }
  return out;
}
