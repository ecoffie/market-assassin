/**
 * One record per row of a tool result: the shared answer to "which records did this call return?".
 *
 * Why this exists (docs/agents/known-traps.md, trap C): several harness and eval helpers each grew their own way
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
 *   - a horizon whose status is not "grounded" is reported in `unknown`, never as zero rows.
 *
 * Pure: no I/O. Tested on the live find_opportunities shape and on real tool code output
 * (record-keys.unit.test.ts).
 */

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
  /** Horizons (or sections) the tool could not answer: unknown, never zero. */
  unknown: string[];
}

/** Row identity fields, most specific first. Never a UEI. */
const ROW_ID_FIELDS = [
  'notice_id', 'noticeId',
  'piid', 'awardId', 'award_id', 'award_id_piid', 'contract_number',
  'contract_id', 'generatedId', 'generated_internal_id', 'generatedInternalId', 'generated_unique_award_id',
  'forecast_id', 'forecastId',
  'solicitation_number', 'solicitationNumber',
  'id',
] as const;
const SOLICITATION_FIELDS = ['solicitation_number', 'solicitationNumber'] as const;

/** Arrays of top-level rows per tool. Anything not named here is never walked. */
const ROW_ARRAYS: Record<string, string[]> = {
  search_past_contracts: ['awards', 'announced_awards'],
  get_expiring_contracts: ['contracts'],
  search_sam_opportunities: ['opportunities', 'results'],
  get_agency_forecasts: ['forecasts'],
  search_idv_contracts: ['idvs', 'contracts', 'results'],
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Upper case, no spaces, hyphens or underscores; a generated USAspending key reduces to its own PIID. */
export function normalizeRecordId(raw: string): string {
  const s = raw.trim().toUpperCase();
  const gen = /^CONT_(?:AWD|IDV)_([A-Z0-9-]+)_/.exec(s);
  return (gen ? gen[1] : s).replace(/[\s_-]/g, '');
}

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
  const sol = firstString(row, SOLICITATION_FIELDS);
  return { key, procurement: sol ? normalizeRecordId(sol) : key };
}

function rowsOf(list: unknown, horizon: string, out: RecordRow[]): void {
  if (!Array.isArray(list)) return;
  for (const r of list) {
    const k = rowKey(r);
    if (k) out.push({ ...k, horizon });
  }
}

/**
 * The records a tool call returned, one per top-level row. `payload` is the parsed tool result (an object), or its
 * JSON text. Unparseable text is unknown (`unknown: ['payload']`), never "no records".
 */
export function recordKeys(tool: string, payload: unknown): RecordKeys {
  let p = payload;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { return { rows: [], unknown: ['payload'] }; }
  }
  const rows: RecordRow[] = [];
  const unknown: string[] = [];
  if (!isObj(p)) return { rows, unknown: ['payload'] };

  if (tool === 'find_opportunities' && isObj(p.horizons)) {
    for (const [name, h] of Object.entries(p.horizons)) {
      if (!isObj(h)) { unknown.push(name); continue; }
      if (h.status !== 'grounded' && h.status !== 'empty') unknown.push(name);
      rowsOf(h.items, name, rows);
    }
    return { rows, unknown };
  }

  if (tool === 'get_award_detail') {
    // Only the award itself. parent_award and successor.candidates are context, not the record inspected.
    if (isObj(p.award)) {
      const k = rowKey(p.award);
      if (k) rows.push({ ...k, horizon: 'award' });
    } else if (p.award === null && isObj(p._meta) && p._meta.degraded) {
      unknown.push('award');
    }
    return { rows, unknown };
  }

  const arrays = ROW_ARRAYS[tool] ?? Object.keys(p).filter((k) => Array.isArray(p[k]) && (p[k] as unknown[]).some(isObj));
  for (const name of arrays) rowsOf(p[name], name, rows);
  if (isObj(p._meta) && p._meta.degraded === true && rows.length === 0) unknown.push('payload');
  return { rows, unknown };
}

/** Distinct record keys per horizon (a horizon in `unknown` maps to null: unknown, not zero). */
export function countByHorizon(r: RecordKeys, by: 'key' | 'procurement' = 'key'): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  const seen: Record<string, Set<string>> = {};
  for (const row of r.rows) (seen[row.horizon] ??= new Set()).add(row[by]);
  for (const [h, s] of Object.entries(seen)) out[h] = s.size;
  for (const h of r.unknown) out[h] = null;
  return out;
}
