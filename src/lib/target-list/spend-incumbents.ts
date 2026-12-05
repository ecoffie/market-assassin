/**
 * Total spend + incumbents saved on a My Target List row (2026-12-05).
 *
 * A tracked office used to keep only set-aside $, contract count and the signal counts, so the
 * TOTAL SPEND and INCUMBENTS the user saw on the Start Tracking card (and the agency drawer) were
 * dropped at save time. This module is the single place that decides what may be saved:
 *
 *   - targetSnapshotFromRow()  client side: turns a /api/app/target-market-research row into the
 *                              three fields, refusing any value that is not that row's OWN number.
 *   - parseTargetSpendFields() server side: validates whatever the client sent (both save routes).
 *   - insertTargetRow()        server side: inserts, and retries without the three columns when the
 *                              migration has not been applied yet, so tracking never breaks.
 *
 * DATA PROVENANCE (why `totalSpending`, never `metric_top_total`).
 * On an OFFICE row of the TMR response, `metric_top_total` is the SUB-AGENCY/department category
 * total (it exists so the "Top Total $" lens surfaces big buyers) — the old "$22.5B on every Army
 * office" figure. `totalSpending` is the office's own award spend from the unfiltered find-agencies
 * pass, but when that office is absent from the unfiltered pass the route falls back to the SAMPLED
 * SET-ASIDE spend, which is a floor, not a total. The route therefore labels each row with
 * `totalSpendingBasis`, and only an 'office_own' or 'agency_category' basis is saved. Anything else,
 * including a row with no basis (a TMR response cached before the basis existed), saves NULL.
 *
 * Unknown is NULL, never 0 (CLAUDE.md Bug Prevention Rule #11). A total with no window label is not
 * saved either: a dollar figure without its window has no provenance.
 *
 * INCUMBENTS come from the TMR row's `topPrimes`: the largest primes in the static prime-contractor
 * database matched to the row's SUB-AGENCY (falling back to the parent department) by name. They are
 * NOT office-specific and NOT NAICS-scoped, so every saved entry carries the scope it was matched at
 * (`scope` + `scope_name`) and the card says so. Capped at MAX_TARGET_INCUMBENTS.
 */

/** The three columns added by 20261205_target_list_total_spend_incumbents.sql. */
export const TARGET_SPEND_COLUMNS = ['total_spending', 'total_spending_window', 'incumbents'] as const;

/** Hard cap on saved incumbent entries (also stated in the migration comment and on the card). */
export const MAX_TARGET_INCUMBENTS = 10;

const MAX_NAME_LEN = 200;
const MAX_WINDOW_LEN = 80;

/** How a TMR row's `totalSpending` was measured. Only the first two are that row's own total. */
export type TotalSpendingBasis =
  | 'office_own'             // office row, from the unfiltered (no set-aside) pass
  | 'office_set_aside_floor' // office row absent from the unfiltered pass: sampled set-aside $, a floor
  | 'agency_category'        // sub-agency/agency rollup row, authoritative spending_by_category total
  | 'agency_sampled';        // rollup row with no category match: sampled sum, approximate

export const OWN_TOTAL_BASES: ReadonlySet<TotalSpendingBasis> = new Set(['office_own', 'agency_category']);

export type IncumbentScope = 'sub_agency' | 'department' | 'agency';
const SCOPES: ReadonlySet<string> = new Set(['sub_agency', 'department', 'agency']);

export interface TargetIncumbent {
  name: string;
  uei?: string;
  /** The level the prime was matched at. Absent when the caller did not say (legacy string input). */
  scope?: IncumbentScope;
  scope_name?: string;
}

export interface TargetSpendFields {
  total_spending: number | null;
  total_spending_window: string | null;
  incumbents: TargetIncumbent[] | null;
}

/** The subset of a TMR row this module reads. */
export interface TmrRowSpendLike {
  totalSpending?: number | null;
  totalSpendingBasis?: TotalSpendingBasis | null;
  totalSpendingWindow?: string | null;
  topPrimes?: Array<{ name: string; uei?: string | null }> | null;
  topPrimesScope?: { level: IncumbentScope; name: string } | null;
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}

/** A positive finite number, else null. A saved office total of 0 or less is not a measurement. */
function positiveAmount(v: unknown): number | null {
  let n: number | null = null;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && v.trim() !== '') n = Number(v);
  return n !== null && Number.isFinite(n) && n > 0 ? n : null;
}

function parseIncumbents(v: unknown): TargetIncumbent[] | null {
  if (!Array.isArray(v)) return null;
  const out: TargetIncumbent[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (out.length >= MAX_TARGET_INCUMBENTS) break;
    let entry: TargetIncumbent | null = null;
    if (typeof item === 'string') {
      const name = cleanText(item, MAX_NAME_LEN);
      if (name) entry = { name };
    } else if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      const name = cleanText(o.name, MAX_NAME_LEN);
      if (name) {
        entry = { name };
        const uei = typeof o.uei === 'string' ? o.uei.trim().toUpperCase() : '';
        if (/^[A-Z0-9]{12}$/.test(uei)) entry.uei = uei;
        if (typeof o.scope === 'string' && SCOPES.has(o.scope)) entry.scope = o.scope as IncumbentScope;
        const scopeName = cleanText(o.scope_name, MAX_NAME_LEN);
        if (scopeName && entry.scope) entry.scope_name = scopeName;
      }
    }
    if (!entry) continue;
    const key = entry.name.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out.length ? out : null;
}

/**
 * Server-side validation of the three fields from a request body. Null stays null; a total with no
 * window (or a window with no total) is dropped as a pair.
 */
export function parseTargetSpendFields(body: Record<string, unknown> | null | undefined): TargetSpendFields {
  const b = body || {};
  let total = positiveAmount(b.total_spending);
  let window = cleanText(b.total_spending_window, MAX_WINDOW_LEN);
  if (total === null || window === null) { total = null; window = null; }
  return { total_spending: total, total_spending_window: window, incumbents: parseIncumbents(b.incumbents) };
}

/**
 * Client-side: what a TMR row may contribute to a saved target. Reads `totalSpending` only, and only
 * when the route labelled it as this row's own total — never `metric_top_total`, which on an office row
 * is the sub-agency/department total.
 */
export function targetSnapshotFromRow(row: TmrRowSpendLike | null | undefined): TargetSpendFields {
  if (!row) return { total_spending: null, total_spending_window: null, incumbents: null };
  const own = !!row.totalSpendingBasis && OWN_TOTAL_BASES.has(row.totalSpendingBasis);
  const total = own ? positiveAmount(row.totalSpending) : null;
  const window = total !== null ? cleanText(row.totalSpendingWindow, MAX_WINDOW_LEN) : null;
  const scope = row.topPrimesScope && SCOPES.has(row.topPrimesScope.level) ? row.topPrimesScope : null;
  const incumbents = parseIncumbents(
    (row.topPrimes || []).map((p) => ({
      name: p?.name,
      uei: p?.uei ?? undefined,
      ...(scope ? { scope: scope.level, scope_name: scope.name } : {}),
    })),
  );
  return {
    total_spending: total !== null && window !== null ? total : null,
    total_spending_window: total !== null && window !== null ? window : null,
    incumbents,
  };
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
