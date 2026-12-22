/**
 * "My profile" on the Map, bounded by the customer's CONFIRMED agencies (Release Bay, 2026-12-22; issue #3564).
 *
 * The decision is the ALERT boundary's own: compileProfileAgencies (src/lib/alerts/agency-match.ts) decides which
 * (department, sub_tier) pairs belong to the customer, so the Map, the daily alert and Today's Lens can never
 * disagree about whose work is "theirs". Same rules: only an agencies_source = 'user_confirmed' list narrows; an
 * entry that names no known agency is not a filter; no resolvable entry means no boundary.
 *
 * The database never sees agency names as patterns. The matcher runs in JS over the real pairs, and the result is
 * sent as EXACT values: a department whose every known pair is accepted becomes `department.in.(…)` (so a new
 * sub-tier under it is accepted too); otherwise `and(department.eq.X, sub_tier.in.(…))`. Exact values cost no regex
 * (Postgres caches only 32 compiled regexes per backend; measured on #3624) and stay short in the URL.
 */
import { compileProfileAgencies, type CompiledProfileAgencies } from '@/lib/alerts/agency-match';
import { isMissingAgenciesSourceColumn } from '@/lib/profile/agencies-write-guard';

export type AgencyPair = readonly [department: string | null, subTier: string | null];

export type ProfileBoundary =
  | { state: 'none' | 'not_confirmed' | 'all_unresolvable'; predicate: null; unresolved: string[] }
  /** Applied: rows must satisfy `predicate`. `acceptedPairs` 0 means the confirmed agencies have no work here. */
  | { state: 'applied'; predicate: string; acceptedPairs: number; unresolved: string[] };

/** PostgREST value list: every value double-quoted, `\` and `"` escaped (names contain commas). */
const quote = (v: string) => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const list = (vs: string[]) => `(${vs.map(quote).join(',')})`;

/**
 * Fail closed: a confirmed boundary that accepts no known pair shows NO work, never the whole market. `notice_id.is.null`
 * matches nothing (every notice row has a notice_id).
 */
export const MATCH_NOTHING = 'notice_id.is.null';

export function compileBoundary(agencies: unknown, source: string | null | undefined): CompiledProfileAgencies {
  const listIn = Array.isArray(agencies) ? agencies.filter((a): a is string => typeof a === 'string') : [];
  return compileProfileAgencies(listIn, { agenciesSource: source ?? null });
}

/**
 * The exact predicate for the pairs the boundary accepts. `pairs` is the universe of (department, sub_tier) values
 * the rows can carry; a pair outside it is decided by its department only when that whole department is accepted.
 */
export function boundaryPredicate(compiled: CompiledProfileAgencies, pairs: readonly AgencyPair[]): ProfileBoundary {
  if (!compiled.applied) {
    const state = compiled.reason === 'all_unresolvable' ? 'all_unresolvable'
      : compiled.reason === 'empty' ? 'none' : 'not_confirmed';
    return { state, predicate: null, unresolved: compiled.unresolvedTerms };
  }
  const byDept = new Map<string | null, { accepted: Set<string | null>; rejected: number }>();
  let acceptedPairs = 0;
  for (const [d, s] of pairs) {
    const key = d ?? null;
    const g = byDept.get(key) ?? { accepted: new Set<string | null>(), rejected: 0 };
    byDept.set(key, g);
    if (compiled.matches(d, s)) { g.accepted.add(s ?? null); acceptedPairs++; } else g.rejected++;
  }
  const wholeDepts: string[] = [];
  const parts: string[] = [];
  for (const [dept, g] of byDept) {
    if (g.accepted.size === 0) continue;
    if (dept !== null && g.rejected === 0) { wholeDepts.push(dept); continue; }
    const subs = [...g.accepted];
    const named = subs.filter((s): s is string => s !== null);
    const subClause = [
      ...(named.length ? [`sub_tier.in.${list(named)}`] : []),
      ...(subs.includes(null) ? ['sub_tier.is.null'] : []),
    ];
    const sub = subClause.length === 1 ? subClause[0] : `or(${subClause.join(',')})`;
    parts.push(`and(${dept === null ? 'department.is.null' : `department.eq.${quote(dept)}`},${sub})`);
  }
  if (wholeDepts.length) parts.unshift(`department.in.${list(wholeDepts.sort())}`);
  return {
    state: 'applied',
    predicate: parts.length ? parts.join(',') : MATCH_NOTHING,
    acceptedPairs,
    unresolved: compiled.unresolvedTerms,
  };
}

/** JS twin of the predicate (tests): does a row pass the boundary as the SQL would decide it? */
export function boundaryAdmits(compiled: CompiledProfileAgencies, pairs: readonly AgencyPair[], row: AgencyPair): boolean {
  if (!compiled.applied) return true;
  const known = pairs.some(([d, s]) => (d ?? null) === (row[0] ?? null) && (s ?? null) === (row[1] ?? null));
  if (known) return compiled.matches(row[0], row[1]);
  // An unknown pair passes only when its whole department is accepted (every known pair of it accepted).
  const same = pairs.filter(([d]) => (d ?? null) === (row[0] ?? null));
  return row[0] !== null && same.length > 0 && same.every(([d, s]) => compiled.matches(d, s));
}

// ── Server loader ────────────────────────────────────────────────────────────────────────────────────────────────


export interface ProfileScopeRow {
  naics_codes?: string[] | null;
  location_states?: string[] | null;
  agencies?: string[] | null;
  agencies_source?: string | null;
}

/**
 * The boundary as the caller sees it. `unavailable` means a confirmed boundary SHOULD apply but could not be built
 * (the pairs view is missing or failed): the caller shows the market without it and says so; it is never read as
 * "no agencies" and never as zero results.
 */
export type LoadedBoundary =
  | ProfileBoundary
  /** The pairs view is not deployed yet (migration 20261222 not applied): behave exactly as before the boundary. */
  | { state: 'not_deployed'; predicate: null; reason: string }
  /** The view exists but the read failed: the boundary SHOULD apply and could not be built. */
  | { state: 'unavailable'; predicate: null; reason: string };

/** PostgREST / Postgres "relation does not exist" (the view is not deployed yet). */
const isMissingRelation = (e: DbError) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || /does not exist|could not find the table/i.test(e.message ?? ''));

type DbError = { code?: string; message?: string } | null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Read the profile row "my market" needs; before agencies_source exists no list is confirmed (no boundary). */
export async function readProfileScopeRow(db: Db, email: string): Promise<{ data: ProfileScopeRow | null; error: DbError }> {
  const read = (cols: string) => db.from('user_notification_settings').select(cols).eq('user_email', email).maybeSingle();
  const first = await read('naics_codes, location_states, agencies, agencies_source');
  if (isMissingAgenciesSourceColumn(first.error)) return read('naics_codes, location_states');
  return first;
}

const PAIRS_TTL_MS = 5 * 60 * 1000;
let pairsCache: { at: number; pairs: AgencyPair[] } | null = null;
/** Test hook: forget the cached pairs. */
export const resetAgencyPairsCache = () => { pairsCache = null; };

/** The distinct active (department, sub_tier) pairs (view sam_active_agency_pairs, migration 20261222). */
export async function loadActiveAgencyPairs(db: Db, now = Date.now()): Promise<{ pairs: AgencyPair[] } | { error: string; missing: boolean }> {
  if (pairsCache && now - pairsCache.at < PAIRS_TTL_MS) return { pairs: pairsCache.pairs };
  let res: { data: unknown; error: DbError };
  try {
    res = await db.from('sam_active_agency_pairs').select('department, sub_tier').range(0, 9999);
  } catch (e) {
    return { error: (e as Error)?.message || 'pairs read threw', missing: false };
  }
  const { data, error } = res;
  if (error) return { error: `${error.code ?? ''} ${error.message ?? ''}`.trim() || 'pairs read failed', missing: isMissingRelation(error) };
  const pairs = ((data ?? []) as Array<{ department: string | null; sub_tier: string | null }>).map((r) => [r.department ?? null, r.sub_tier ?? null] as const);
  pairsCache = { at: now, pairs };
  return { pairs };
}

/** Profile row → the boundary for "my profile". Reads the pairs only when a confirmed boundary applies. */
export async function loadProfileBoundary(db: Db, row: ProfileScopeRow | null, now = Date.now()): Promise<LoadedBoundary> {
  const compiled = compileBoundary(row?.agencies, row?.agencies_source ?? null);
  if (!compiled.applied) return boundaryPredicate(compiled, []);
  const got = await loadActiveAgencyPairs(db, now);
  if ('error' in got) return { state: got.missing ? 'not_deployed' : 'unavailable', predicate: null, reason: got.error };
  return boundaryPredicate(compiled, got.pairs);
}
