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

/** A label is kept whole or not at all: a truncated scope would describe a different market. */
function cleanScopeLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= MAX_SPEND_SCOPE_LEN ? s : null;
}

/**
 * Server-side (TMR route): the scope the authoritative category totals were measured for, built from
 * the SAME inputs the category filter uses (the resolved marketFilter, else the NAICS set), plus the
 * state and Exclude-DoD narrowing. Null if it cannot be stated within MAX_SPEND_SCOPE_LEN.
 */
export function buildSpendScope(opts: {
  marketFilter: { mode: SpendScopeKind; rankingLabel: string } | null;
  naics: string;
  states?: string[];
  excludeDOD?: boolean;
}): SpendScope | null {
  let kind: SpendScopeKind;
  let label: string;
  if (opts.marketFilter) {
    kind = opts.marketFilter.mode;
    label = opts.marketFilter.rankingLabel;
  } else {
    const codes = opts.naics.split(',').map((c) => c.trim()).filter(Boolean);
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
