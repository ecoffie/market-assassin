/**
 * One record per row of a tool result: the shared answer to "which records did this call return?".
 *
 * Why this exists (docs/agents/known-traps.md, T4 record-identity): several harness and eval helpers each grew their own way
 * of pulling record ids out of a tool result, and Codex review kept finding the same mistakes in them:
 *   - a notice that carries both `notice_id` and `solicitation_number` counted as two records (#3534);
 *   - a task order counted twice because its USAspending key embeds the parent vehicle's PIID (#3534);
 *   - successor candidates nested under `status_checks[]` or `successor.candidates` counted as returned rows (#3534);
 *   - `parent_award` treated as an inspected record (#3534);
 *   - a recipient UEI (`recipientUei`, `incumbent_uei`) read as a record id (#3534);
 *   - rows from one find_opportunities horizon hiding an empty horizon (#3534);
 *   - an unavailable horizon read as "zero rows" (unknown is never zero, CLAUDE.md rule 5).
 *
 * Rules:
 *   - only TOP-LEVEL rows count: never descend into nested candidates, parents or checks;
 *   - one `key` per row: the most specific identity the row has (notice id, then PIID, then generated id);
 *   - `procurement` groups reposts and amendments of one solicitation (same solicitation number), so a caller that
 *     counts procurements counts a reposted notice once;
 *   - a USAspending generated key (CONT_AWD_<piid>_<agency>_<parent piid>_<agency>) reduces to its own PIID;
 *   - a field whose name contains "uei" is never an identity;
 *   - a horizon whose status is not "grounded"/"empty", or a section of a result whose `_meta` says it is incomplete
 *     (degraded, result_state unavailable/partial/not_reported/filter_not_applied, coverage unestablished), is reported
 *     in `unknown`, never as zero rows.
 *
 * Pure: no I/O. Tested on the live find_opportunities shape and on real tool code output
 * (record-keys.unit.test.ts).
 */
import { forecastIdentity, forecastListingKey, type ForecastIdentityLike } from '@/lib/forecasts/forecast-identity';

export interface RecordRow {
  /** One identity per row (normalized: upper case, no spaces or hyphens). */
  key: string;
  /** Groups reposts/amendments: the solicitation number when the row has one, else `key`. */
  procurement: string;
  /** Where the row came from: a find_opportunities horizon, or the array name for other tools. */
  horizon: string;
}

export interface RecordKeys {
  rows: RecordRow[];
  /** Horizons (or sections) the tool answered, including a confirmed empty one: these count 0, never null. */
  answered: string[];
  /** Horizons (or sections) the tool could not answer: unknown, never zero. */
  unknown: string[];
}

/** Row identity fields, most specific first. Never a UEI. */
const ROW_ID_FIELDS = [
  'notice_id', 'noticeId',
  'piid', 'awardId', 'award_id', 'award_id_piid', 'contract_number',
  'contract_id', 'contractId', 'generatedId', 'generated_internal_id', 'generatedInternalId', 'generated_unique_award_id',
  'forecast_id', 'forecastId',
  'solicitation_number', 'solicitationNumber', 'solicitation',
  'id',
] as const;
// searchSam() (src/lib/chat/tier1-tools.ts) writes the solicitation number as `solicitation`.
const SOLICITATION_FIELDS = ['solicitation_number', 'solicitationNumber', 'solicitation'] as const;

/** Arrays of top-level rows per tool. Anything not named here is never walked. */
export const ROW_ARRAYS: Record<string, string[]> = {
  search_past_contracts: ['awards', 'announced_awards'],
  // Orders: expiring_orders_in_window lists every in-window order at top level; unresolved_orders are orders with
  // no recorded parent. vehicles[] are rollups of those same orders, not records, so they are not walked.
  get_expiring_contracts: ['contracts', 'expiring_orders_in_window', 'unresolved_orders'],
  // searchSam() in src/lib/chat/tier1-tools.ts returns `items` (the others are older shapes, kept harmlessly).
  search_sam_opportunities: ['items', 'opportunities', 'results'],
  get_agency_forecasts: ['forecasts'],
  search_idv_contracts: ['idvs', 'contracts', 'results'],
};

/** result_state values (src/lib/mcp/result-contract.ts) that mean the answer is not complete. */
const INCOMPLETE_STATES = new Set(['unavailable', 'partial', 'not_reported', 'filter_not_applied']);
/** Top-level `status` values that mean the tool ran its search. Any other status (needs_refinement, degraded) did not. */
// zero_matching_orders (src/lib/vehicles/task-order-search.ts): the parent scope HAS orders and none match, a verified
// zero. no_parent_orders is NOT (the scope has no orders in the population: not evidence that none exist).
const OK_STATUSES = new Set(['ok', 'grounded', 'results', 'complete', 'success', 'zero_matching_orders']);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Upper case, no spaces, hyphens or underscores; a generated USAspending key reduces to its own PIID. */
export function normalizeRecordId(raw: string): string {
  const s = raw.trim().toUpperCase();
  const gen = /^CONT_(?:AWD|IDV)_([A-Z0-9-]+)_/.exec(s);
  return (gen ? gen[1] : s).replace(/[\s_-]/g, '');
}

const PLACEHOLDER_SOLICITATION = /^(?:[^A-Z0-9]*|N\.?\/?A\.?|TBD|TBA|NONE|NULL|UNKNOWN|0+)$/;

function firstString(row: Record<string, unknown>, fields: readonly string[]): string | null {
  for (const f of fields) {
    if (/uei/i.test(f)) continue;
    const v = row[f];
    if (typeof v === 'string' && v.trim()) return v;
    if (typeof v === 'number' && Number.isFinite(v) && f !== 'id') return String(v);
  }
  return null;
}

/** The one identity of a row, or null when it has none. */
export function rowKey(row: unknown): { key: string; procurement: string } | null {
  if (!isObj(row)) return null;
  const id = firstString(row, ROW_ID_FIELDS);
  if (!id) return null;
  const key = normalizeRecordId(id);
  // A forecast listing ingested twice (`GW-L:7799` and `7799`) is one procurement: the shared forecast identity rule.
  if (typeof row.external_id === 'string' && forecastListingKey(row.external_id)) {
    return { key, procurement: forecastIdentity(row as ForecastIdentityLike) };
  }
  const sol = firstString(row, SOLICITATION_FIELDS);
  const solKey = sol ? normalizeRecordId(sol) : '';
  // A placeholder ("---", "N/A", "TBD") is not a solicitation number: it would merge unrelated notices into one.
  return { key, procurement: solKey && !PLACEHOLDER_SOLICITATION.test(solKey) ? solKey : key };
}

function rowsOf(list: unknown, horizon: string, out: RecordRow[]): void {
  if (!Array.isArray(list)) return;
  for (const r of list) {
    const k = rowKey(r);
    if (k) out.push({ ...k, horizon });
  }
}

/**
 * One row per key WITHIN a section. A record listed in two sections stays in both, so each section's count is right;
 * for the distinct records of the whole call use distinctKeys().
 */
function dedupe(rows: RecordRow[]): RecordRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const id = `${r.horizon}\u0000${r.key}`;
    return seen.has(id) ? false : (seen.add(id), true);
  });
}

/** Distinct records across every section of one call (an order listed in two sections is one record). */
export function distinctKeys(r: RecordKeys, by: 'key' | 'procurement' = 'key'): Set<string> {
  return new Set(r.rows.map((row) => row[by]));
}

/**
 * The records a tool call returned, one per top-level row. `payload` is the parsed tool result (an object), or its
 * JSON text. Unparseable text is unknown (`unknown: ['payload']`), never "no records".
 */
export function recordKeys(tool: string, payload: unknown): RecordKeys {
  let p = payload;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { return { rows: [], answered: [], unknown: ['payload'] }; }
  }
  const rows: RecordRow[] = [];
  const answered: string[] = [];
  const unknown: string[] = [];
  if (!isObj(p)) return { rows, answered, unknown: ['payload'] };
  const meta = isObj(p._meta) ? p._meta : {};
  // The shared result contract (src/lib/mcp/result-contract.ts) says when an answer is not complete (a dropped filter,
  // an outage, no coverage). Then every section is unknown: rows found are kept, but their count is not the answer.
  // An error payload (searchSam's `{ ok: false, error: 'sam_unavailable', count: 0, items: [] }`) is annotated
  // none_found by the contract (count 0), so the error itself must be checked.
  const errored = p.ok === false || (typeof p.error === 'string' && p.error.length > 0);
  const ignoredArgs = Array.isArray(meta.ignored_args) && meta.ignored_args.length > 0;
  // coverage 'partial' / coverage_gaps: some requested publisher has no data (get_agency_forecasts), so 0 is not proven.
  const coverageGap =
    meta.coverage === 'unestablished' || meta.coverage === 'partial' ||
    (Array.isArray(meta.coverage_gaps) && meta.coverage_gaps.length > 0);
  const metaIncomplete =
    errored || ignoredArgs || coverageGap || meta.degraded === true || INCOMPLETE_STATES.has(String(meta.result_state));
  // find_opportunities: each horizon reports its own availability, and the contract derives `unavailable` for the
  // whole payload when any ONE horizon is down. So a payload-level outage is left to the horizon status, but a
  // dropped filter (ignored_args, filter_not_applied, partial) or an unreported state taints every horizon.
  const filterIncomplete =
    errored || ignoredArgs || ['filter_not_applied', 'partial', 'not_reported'].includes(String(meta.result_state)) ||
    meta.coverage === 'unestablished';

  if (tool === 'find_opportunities' && isObj(p.horizons)) {
    for (const [name, h] of Object.entries(p.horizons)) {
      if (!isObj(h)) { unknown.push(name); continue; }
      // narrowed_search: open_now timed out and re-ran over fewer columns, so its empty answer is not a verified zero.
      const narrowed = isObj(h.narrowed_search);
      if (!filterIncomplete && !narrowed && (h.status === 'grounded' || h.status === 'empty')) answered.push(name);
      else unknown.push(name);
      rowsOf(h.items, name, rows);
    }
    return { rows: dedupe(rows), answered, unknown };
  }

  if (tool === 'get_award_detail') {
    // Only the award itself (or, when USAspending has none, the announced award that stands in for it).
    // parent_award and successor.candidates are context, not the record inspected.
    const award = isObj(p.award) ? p.award : isObj(p.announced_award) ? p.announced_award : null;
    const k = award ? rowKey(award) : null;
    if (k) rows.push({ ...k, horizon: 'award' });
    // Answered vs unknown is decided apart from whether a key was found: a found award with a dropped argument
    // (result_state partial) is kept as a row but its count is unknown.
    // "No such award" needs positive evidence that the lookup ran: result_state none_found, or the announcement
    // check said none_found. An unsearched call (`{}` or `{ award: null }` with nothing else) is unknown, not 0.
    const provenNone = meta.result_state === 'none_found' || meta.announced_award_check === 'none_found';
    const awardIncomplete =
      metaIncomplete || (award !== null && !k) || (!isObj(p.award) && meta.announced_award_check === 'unavailable') ||
      (award === null && !provenNone);
    (awardIncomplete ? unknown : answered).push('award');
    return { rows, answered, unknown };
  }

  const named = ROW_ARRAYS[tool];
  const arrays = named ?? Object.keys(p).filter((k) => Array.isArray(p[k]) && (p[k] as unknown[]).some(isObj));
  for (const name of arrays) rowsOf(p[name], name, rows);
  // A tool's own top-level status other than a success (e.g. search_idv_contracts 'needs_refinement': "Not searched")
  // means nothing was searched. Fail closed: an empty answer counts 0 only with positive evidence that the search ran
  // (rows came back, or result_state says results/none_found); anything else is unknown.
  const incomplete = metaIncomplete || (typeof p.status === 'string' && !OK_STATUSES.has(p.status));
  const ran = rows.length > 0 || meta.result_state === 'results' || meta.result_state === 'none_found';
  const present = arrays.filter((name) => Array.isArray(p[name]));
  if (incomplete || !ran) unknown.push(...(present.length ? present : ['payload']));
  else answered.push(...present);
  return { rows: dedupe(rows), answered, unknown };
}

/**
 * Distinct record keys per horizon: an answered horizon with no rows is 0, a horizon in `unknown` is null (unknown,
 * not zero). A horizon the payload never mentions is absent.
 */
export function countByHorizon(r: RecordKeys, by: 'key' | 'procurement' = 'key'): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const h of r.answered) out[h] = 0;
  const seen: Record<string, Set<string>> = {};
  for (const row of r.rows) (seen[row.horizon] ??= new Set()).add(row[by]);
  for (const [h, s] of Object.entries(seen)) out[h] = s.size;
  for (const h of r.unknown) out[h] = null;
  return out;
}
