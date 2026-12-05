/**
 * Total spend + incumbents saved on a My Target List row (2026-12-05): shared types and helpers.
 *
 * The values themselves arrive ONLY in a server-signed snapshot (./target-snapshot.ts), issued by
 * /api/app/target-market-research per row and verified by the save routes. There is no client-field
 * path for these columns: a client-supplied amount, scope or incumbent list is ignored.
 *
 * DATA PROVENANCE: only an `agency_category` total is ever saved.
 * - `metric_top_total` on an OFFICE row is the SUB-AGENCY/department category total (the old "$22.5B
 *   on every Army office" figure). Never saved.
 * - `totalSpending` on an OFFICE row comes from find-agencies' award SAMPLE (capped pagination; it may
 *   take the set-aside sample). Not a complete office total: `office_sampled`, saves NULL, always.
 * - A rollup row's `totalSpending` is the authoritative spending_by_category total (`agency_category`)
 *   when the category pass matched, else a sampled sum (`agency_sampled`, saves NULL).
 * A total is saved only with its window and its scope (what it was measured for). The scope comes from
 * the cache entry that produced the totals, never from the current request. Unknown is NULL, never 0.
 *
 * INCUMBENTS: the largest primes in the static prime-contractor database whose agency string matched
 * the row's sub-agency (falling back to the parent department) by name. Each carries what actually
 * matched (`matched_level` + `matched_name`; see ./prime-match.ts). Never office-specific, never
 * NAICS-scoped. Capped at MAX_TARGET_INCUMBENTS.
 *
 * Also here:
 *   - insertTargetRow()   inserts, retrying without the new columns before the migration runs.
 *   - buildSpendScope()   the scope the TMR category totals were measured for.
 */

import { parseNAICSInput } from '@/lib/utils/naics-expansion';

/** The columns added by 20261205_target_list_total_spend_incumbents.sql. */
export const TARGET_SPEND_COLUMNS = ['total_spending', 'total_spending_window', 'total_spending_scope', 'incumbents'] as const;

/** Hard cap on saved incumbent entries (also stated in the migration comment and on the card). */
export const MAX_TARGET_INCUMBENTS = 10;

/** Max length of a saved spend-scope label. */
export const MAX_SPEND_SCOPE_LEN = 120;

/** How a TMR row's `totalSpending` was measured. Only 'agency_category' is saved. */
export type TotalSpendingBasis =
  | 'office_sampled'   // office row: find-agencies award sample (capped pagination), never complete
  | 'agency_category'  // sub-agency/agency rollup row, authoritative spending_by_category total
  | 'agency_sampled';  // rollup row with no category match: sampled sum, approximate

export const SAVABLE_TOTAL_BASES: ReadonlySet<TotalSpendingBasis> = new Set(['agency_category']);

export type SpendScopeKind = 'naics' | 'psc' | 'keyword' | 'keyword_psc' | 'keyword_naics';

/** What the TMR category totals were measured for. */
export interface SpendScope {
  kind: SpendScopeKind;
  label: string;
}

/** The level a prime list was matched at: the row's own sub-agency, or a department/broader agency string. */
export type IncumbentMatchLevel = 'sub_agency' | 'department';

export interface TargetIncumbent {
  name: string;
  uei?: string;
  matched_level: IncumbentMatchLevel;
  /** The agency the prime list ACTUALLY matched (e.g. "Department of Energy" for a FERC row). */
  matched_name: string;
}

export interface TargetSpendFields {
  total_spending: number | null;
  total_spending_window: string | null;
  total_spending_scope: string | null;
  incumbents: TargetIncumbent[] | null;
}

export const ROLLUP_TRACKING_SUFFIX = ' (all offices)';

/**
 * The STABLE tracking name of an agency rollup row: always "<Agency> (all offices)", whatever offices
 * this search's sample happened to contain. It is the saved office_name, the dedupe key and the snapshot
 * row identity, and keeps an agency rollup distinct from a same-named office (user_target_list is unique
 * on user_email + office_name). Lookups (SAM search, contacts, events) use the raw agency name instead.
 */
export function rollupTrackingName(agencyName: string): string {
  const raw = lookupNameFromTrackingName(agencyName);
  return `${raw}${ROLLUP_TRACKING_SUFFIX}`;
}

/** The raw agency/office name for lookups: a tracking name with the rollup suffix removed. */
export function lookupNameFromTrackingName(name: string | null | undefined): string {
  const s = (name || '').trim();
  return s.endsWith(ROLLUP_TRACKING_SUFFIX) ? s.slice(0, -ROLLUP_TRACKING_SUFFIX.length).trim() : s;
}

/** The name a TMR row is tracked (saved, deduped, signed) under. */
export function rowTrackingName(row: { trackingName?: string | null; contractingOffice?: string; name?: string }): string {
  return row.trackingName || row.contractingOffice || row.name || '';
}

/**
 * The saved target id for a row, if it is tracked. Read-only legacy compatibility: a rollup saved
 * before the stable "(all offices)" name existed was saved under its bare agency name, so that name
 * also counts as tracked for a rollup row. No data is migrated.
 */
export function trackedTargetId(
  row: { trackingName?: string | null; contractingOffice?: string; name?: string },
  saved: Record<string, string>,
): string | undefined {
  const key = rowTrackingName(row);
  if (saved[key]) return saved[key];
  const legacy = row.contractingOffice || row.name || '';
  return key !== legacy && legacy ? saved[legacy] : undefined;
}

/** A label is kept whole or not at all: a truncated scope would describe a different market. */
function cleanScopeLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= MAX_SPEND_SCOPE_LEN ? s : null;
}

/** The predicates of a MarketFilter the category query applies (marketFilterToUsaspending). */
export interface ScopeMarketFilter {
  mode: SpendScopeKind;
  rankingLabel: string;
  keywords?: string[];
  psc_codes?: string[];
  naics_codes?: string[];
}

function keywordPredicate(keywords: string[]): string {
  const quoted = keywords.map((k) => `"${k}"`);
  if (quoted.length === 1) return `keyword ${quoted[0]}`;
  const full = `keywords ${quoted.join(' / ')}`;
  return full.length <= 80 ? full : `keyword ${quoted[0]} + ${quoted.length - 1} more search terms`;
}

/**
 * Server-side (TMR route): the scope the authoritative category totals were measured for, built from
 * the PREDICATES the category query actually applies (the resolved marketFilter's keywords / PSC /
 * NAICS, else the NAICS set), plus the state and Exclude-DoD narrowing. Never the filter's ranking
 * label: a pinned term-of-art PSC (EOD → PSC 1385/1386) carries NO keyword predicate, so it reads
 * 'PSC 1385, 1386 (from term "EOD")', not 'keyword "EOD" + PSC …'. Null if it cannot be stated within
 * MAX_SPEND_SCOPE_LEN.
 */
export function buildSpendScope(opts: {
  marketFilter: ScopeMarketFilter | null;
  naics: string;
  /** The user's term that produced the filter (for "from term" on a keyword-free filter). */
  sourceTerm?: string | null;
  states?: string[];
  excludeDOD?: boolean;
}): SpendScope | null {
  let kind: SpendScopeKind;
  let label: string;
  const mf = opts.marketFilter;
  if (mf) {
    kind = mf.mode;
    const codes: string[] = [];
    if (mf.psc_codes?.length) codes.push(`PSC ${mf.psc_codes.join(', ')}`);
    if (mf.naics_codes?.length) codes.push(`NAICS ${mf.naics_codes.join(', ')}`);
    const kw = mf.keywords?.length ? keywordPredicate(mf.keywords) : '';
    if (kw && codes.length) label = `${kw} in ${codes.join(' and ')}`;
    else if (kw) label = kw;
    else if (codes.length) {
      const term = (opts.sourceTerm || '').trim();
      label = codes.join(' and ') + (term && mf.mode !== 'psc' && mf.mode !== 'naics' ? ` (from term "${term}")` : '');
    } else return null;
  } else {
    // The SAME codes the category query is built from (parseNAICSInput accepts commas, semicolons and
    // whitespace and drops invalid tokens); valid prefixes stay as shorthand ("NAICS 541").
    const codes = parseNAICSInput(opts.naics);
    if (!codes.length) return null;
    kind = 'naics';
    label = `NAICS ${codes.join(', ')}`;
  }
  if (opts.states?.length) label += ` · in ${opts.states.join(', ')}`;
  if (opts.excludeDOD) label += ' · excluding DoD';
  const clean = cleanScopeLabel(label);
  return clean ? { kind, label: clean } : null;
}

interface PgError { code?: string; message?: string; details?: string | null; hint?: string | null }

/**
 * True when the error says one of the new columns does not exist yet: Postgres 42703
 * (undefined_column) or PostgREST PGRST204 ("Could not find the 'x' column ... in the schema cache").
 */
export function isMissingSpendColumnError(err: PgError | null | undefined): boolean {
  if (!err) return false;
  const text = `${err.message || ''} ${err.details || ''}`;
  const namesColumn = TARGET_SPEND_COLUMNS.some((c) => text.includes(c));
  return namesColumn && (err.code === '42703' || err.code === 'PGRST204' || /does not exist|schema cache/i.test(text));
}

function withoutSpendColumns(payload: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...payload };
  for (const c of TARGET_SPEND_COLUMNS) delete copy[c];
  return copy;
}

/**
 * Insert one user_target_list row. If the insert fails because the spend/incumbent columns are not
 * there yet, log a warning and retry once without them, so tracking keeps working before the migration.
 */
export async function insertTargetRow(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  payload: Record<string, unknown>,
  logPrefix: string,
): Promise<{ data: Record<string, unknown> | null; error: PgError | null; droppedSpendColumns: boolean }> {
  const first = await supabase.from('user_target_list').insert(payload).select().single();
  if (!first.error || !isMissingSpendColumnError(first.error)) {
    return { data: first.data ?? null, error: first.error ?? null, droppedSpendColumns: false };
  }
  console.warn(`${logPrefix} user_target_list spend/incumbent columns missing; saving without them:`, first.error.message);
  const retry = await supabase.from('user_target_list').insert(withoutSpendColumns(payload)).select().single();
  return { data: retry.data ?? null, error: retry.error ?? null, droppedSpendColumns: true };
}
