/**
 * Total spend + incumbents saved on a My Target List row (2026-12-05).
 *
 * A tracked office used to keep only set-aside $, contract count and the signal counts, so the
 * TOTAL SPEND and INCUMBENTS the user saw on the Start Tracking card (and the agency drawer) were
 * dropped at save time. This module is the single place that decides what may be saved:
 *
 *   - targetSnapshotFromRow()  client side: turns a /api/app/target-market-research row (+ the
 *                              response's spend_scope) into the saved fields, refusing any value that
 *                              is not an authoritative total.
 *   - parseTargetSpendFields() server side: validates whatever the client sent (both save routes).
 *   - insertTargetRow()        server side: inserts, and retries without the new columns when the
 *                              migration has not been applied yet, so tracking never breaks.
 *   - buildSpendScope()        server side (TMR route): the scope the category totals were measured for.
 *
 * DATA PROVENANCE: only an `agency_category` total is ever saved.
 * - `metric_top_total` on an OFFICE row is the SUB-AGENCY/department category total (the old "$22.5B
 *   on every Army office" figure). Never saved.
 * - `totalSpending` on an OFFICE row comes from find-agencies' award SAMPLE, which caps pagination, and
 *   may be the larger of that sample and the set-aside sample. It is not a complete office total, so
 *   office rows are labelled `office_sampled` and save NULL, always (Codex review of a28772007).
 * - `totalSpending` on a rollup row is the authoritative spending_by_category total (`agency_category`)
 *   when the category pass matched; otherwise a sampled sum (`agency_sampled`, saves NULL).
 * A row with no basis (a pre-basis cached response) saves NULL.
 *
 * Unknown is NULL, never 0 (CLAUDE.md Bug Prevention Rule #11). A total is saved only together with
 * its window AND its scope (what it was measured for, e.g. "NAICS 484230"); missing either, nothing.
 *
 * INCUMBENTS come from the TMR row's `topPrimes`: the largest primes in the static prime-contractor
 * database matched to the row's SUB-AGENCY (falling back to the parent department) by name. They are
 * NOT office-specific and NOT NAICS-scoped, so every saved entry carries the scope it was matched at
 * (`scope` + `scope_name`) and the card says so. Capped at MAX_TARGET_INCUMBENTS.
 */

/** The columns added by 20261205_target_list_total_spend_incumbents.sql. */
export const TARGET_SPEND_COLUMNS = ['total_spending', 'total_spending_window', 'total_spending_scope', 'incumbents'] as const;

/** Hard cap on saved incumbent entries (also stated in the migration comment and on the card). */
export const MAX_TARGET_INCUMBENTS = 10;

/** Max length of a saved spend-scope label. */
export const MAX_SPEND_SCOPE_LEN = 120;

const MAX_NAME_LEN = 200;
const MAX_WINDOW_LEN = 80;

/** How a TMR row's `totalSpending` was measured. Only 'agency_category' is saved. */
export type TotalSpendingBasis =
  | 'office_sampled'   // office row: find-agencies award sample (capped pagination), never complete
  | 'agency_category'  // sub-agency/agency rollup row, authoritative spending_by_category total
  | 'agency_sampled';  // rollup row with no category match: sampled sum, approximate

export const SAVABLE_TOTAL_BASES: ReadonlySet<TotalSpendingBasis> = new Set(['agency_category']);

export type SpendScopeKind = 'naics' | 'psc' | 'keyword' | 'keyword_psc' | 'keyword_naics';

/** What the TMR category totals were measured for. Returned once per TMR response. */
export interface SpendScope {
  kind: SpendScopeKind;
  label: string;
}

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
  total_spending_scope: string | null;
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

/** A label is kept whole or not at all: a truncated scope would describe a different market. */
function cleanScopeLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\s+/g, ' ').trim();
  return s && s.length <= MAX_SPEND_SCOPE_LEN ? s : null;
}

/** A positive finite number, else null. A saved total of 0 or less is not a measurement. */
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

/** total + window + scope travel together: any one missing drops all three. */
function provenancedTotal(total: number | null, window: string | null, scope: string | null) {
  return total !== null && window !== null && scope !== null
    ? { total_spending: total, total_spending_window: window, total_spending_scope: scope }
    : { total_spending: null, total_spending_window: null, total_spending_scope: null };
}

/** Server-side validation of the fields from a request body. Null stays null. */
export function parseTargetSpendFields(body: Record<string, unknown> | null | undefined): TargetSpendFields {
  const b = body || {};
  return {
    ...provenancedTotal(
      positiveAmount(b.total_spending),
      cleanText(b.total_spending_window, MAX_WINDOW_LEN),
      cleanScopeLabel(b.total_spending_scope),
    ),
    incumbents: parseIncumbents(b.incumbents),
  };
}

/**
 * Client-side: what a TMR row may contribute to a saved target. Saves `totalSpending` only for an
 * `agency_category` row, with the row's window and the response's spend scope label. Never
 * `metric_top_total`, never an office row's sampled total.
 */
export function targetSnapshotFromRow(
  row: TmrRowSpendLike | null | undefined,
  spendScope?: { label?: string | null } | null,
): TargetSpendFields {
  if (!row) return { total_spending: null, total_spending_window: null, total_spending_scope: null, incumbents: null };
  const savable = !!row.totalSpendingBasis && SAVABLE_TOTAL_BASES.has(row.totalSpendingBasis);
  const primeScope = row.topPrimesScope && SCOPES.has(row.topPrimesScope.level) ? row.topPrimesScope : null;
  const incumbents = parseIncumbents(
    (row.topPrimes || []).map((p) => ({
      name: p?.name,
      uei: p?.uei ?? undefined,
      ...(primeScope ? { scope: primeScope.level, scope_name: primeScope.name } : {}),
    })),
  );
  return {
    ...provenancedTotal(
      savable ? positiveAmount(row.totalSpending) : null,
      cleanText(row.totalSpendingWindow, MAX_WINDOW_LEN),
      cleanScopeLabel(spendScope?.label),
    ),
    incumbents,
  };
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
