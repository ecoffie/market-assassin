/**
 * Duplicate awards transactions — pinned, verified cleanup (2026-11-29).
 * Record: tasks/awards-warehouse-duplicate-txn-2026-11-28.md · runbook: tasks/awards-repull-runbook-2026-11-29.md.
 *
 * Claude Local measured (read-only, 2026-11-29): 140 txn_ids each stored exactly twice, $38,462,048.71 counted twice;
 * classes identical_core 107 · redated 25 (same FY) · redated 8 (spans FY). This module RE-DERIVES that set by
 * query (no CSV), refuses unless it reproduces the approved count and dollars exactly, decides ONE keeper per
 * txn_id by an explicit rule, and renders ONE BigQuery transaction that rewrites exactly those rows.
 *
 * Keeper rule:
 *   - identical_core (same action_date, mod_number, obligation): either copy is the same transaction; keep the
 *     copy with the lowest row fingerprint (FARM_FINGERPRINT(TO_JSON_STRING(row))) — deterministic, and when the
 *     two rows are byte-identical it does not matter which survives.
 *   - redated (action_date differs): keep the copy whose action_date equals what USASpending publishes NOW for
 *     that exact transaction. Looked up by id: USASpending's transaction id is 'CONT_TX_' + txn_id (verified
 *     2026-11-29 on CONT_IDV_FA850124D0002_9700). No match, two matches, or a failed lookup → the run REFUSES
 *     (never "keep the newer one" by guess).
 *   - Any pair whose obligations differ, or any changed_same_date pair, → REFUSE (not the approved population).
 *
 * The write (BigQuery cannot delete one of two byte-identical rows by predicate): inside ONE transaction,
 * copy the keepers to a temp table, delete every row of the pinned txn_ids, re-insert the keepers, with an
 * ASSERT after each step (140 kept, 280 deleted, 140 inserted, 140 left). Any mismatch rolls the whole thing back.
 */

/**
 * Re-measured 2026-11-29 after the 1b sol_id fill (the 1c --dry REFUSED on the old $38,462,048.71, as designed): the
 * fill rewrote 9 of the 140 pairs with current USASpending values — both copies now carry May 5–Jun 11 action dates and
 * equal amounts — lowering the double-counted total by $15,268.97. Same 140 txn_ids, still all pairs. Needs Eric's
 * re-approval, then a fresh --dry.
 */
export const APPROVED = { dupKeys: 140, extraObligation: '38446779.74' } as const;

const TXN_ID = /^[A-Za-z0-9_.-]{6,120}$/;
const FP = /^-?\d{1,20}$/;

export interface DupRow {
  txn_id: string;
  award_id: string;
  fiscal_year: number | string | null;
  action_date: string;
  mod_number: string | null;
  /** BIGNUMERIC as string (exact cents). */
  obligation: string | null;
  /** FARM_FINGERPRINT(TO_JSON_STRING(row)) as a string. */
  row_fp: string;
  /**
   * TO_JSON_STRING(row): the whole row, so the keeper rule can see completeness (2026-11-30). Used to choose the keeper and
   * to prove the dropped copy holds nothing the keeper lacks; stripped before the plan payload is written.
   */
  row_json?: string;
}

export type DupClass = 'identical_core' | 'redated' | 'changed_same_date';

export interface DupPair {
  txn_id: string;
  award_id: string;
  cls: DupClass;
  rows: DupRow[];
}

/** Read-only: every row of every txn_id stored more than once. One scan of the table. */
export function dupSelectionSql(awards: string): string {
  return `
    WITH d AS (
      SELECT txn_id FROM ${awards} WHERE txn_id IS NOT NULL AND txn_id != ''
      GROUP BY txn_id HAVING COUNT(*) > 1
    )
    SELECT t.txn_id, t.award_id, t.fiscal_year, CAST(t.action_date AS STRING) AS action_date, t.mod_number,
           CAST(CAST(t.obligation_amount AS BIGNUMERIC) AS STRING) AS obligation,
           CAST(FARM_FINGERPRINT(TO_JSON_STRING(t)) AS STRING) AS row_fp,
           TO_JSON_STRING(t) AS row_json
    FROM ${awards} t JOIN d USING (txn_id)
    ORDER BY t.txn_id, t.action_date`;
}

const cents = (v: string | null) => (v == null || v === '' ? null : Math.round(Number(v) * 100));

export function groupPairs(rows: DupRow[]): DupPair[] {
  const by = new Map<string, DupRow[]>();
  for (const r of rows) by.set(r.txn_id, [...(by.get(r.txn_id) ?? []), r]);
  return [...by.entries()].map(([txn_id, rs]) => {
    const core = new Set(rs.map((r) => `${r.action_date}|${r.mod_number ?? ''}|${cents(r.obligation)}`));
    const dates = new Set(rs.map((r) => r.action_date));
    const cls: DupClass = core.size === 1 ? 'identical_core' : dates.size > 1 ? 'redated' : 'changed_same_date';
    return { txn_id, award_id: rs[0].award_id, cls, rows: rs };
  });
}

export interface Verified { pairs: DupPair[]; extraObligation: string; classes: Record<string, number> }

/** Refuses unless the selection is exactly the approved population: 140 pairs of 2, equal amounts, the approved dollars. */
export function verifyDupPopulation(rows: DupRow[], approved: { dupKeys: number; extraObligation: string } = APPROVED): Verified {
  const pairs = groupPairs(rows);
  const problems: string[] = [];
  if (pairs.length !== approved.dupKeys) problems.push(`${pairs.length} duplicated txn_ids, approved ${approved.dupKeys}`);
  const notTwo = pairs.filter((p) => p.rows.length !== 2);
  if (notTwo.length) problems.push(`${notTwo.length} txn_id(s) not stored exactly twice (e.g. ${notTwo[0].txn_id} ×${notTwo[0].rows.length})`);
  const amountDiffers = pairs.filter((p) => new Set(p.rows.map((r) => cents(r.obligation))).size !== 1);
  if (amountDiffers.length) problems.push(`${amountDiffers.length} pair(s) with differing obligations (e.g. ${amountDiffers[0].txn_id})`);
  const changed = pairs.filter((p) => p.cls === 'changed_same_date');
  if (changed.length) problems.push(`${changed.length} changed_same_date pair(s) (e.g. ${changed[0].txn_id})`);
  for (const r of rows) {
    if (!TXN_ID.test(r.txn_id)) problems.push(`unsafe txn_id ${JSON.stringify(r.txn_id)}`);
    if (!FP.test(r.row_fp)) problems.push(`bad fingerprint for ${r.txn_id}`);
    if (r.fiscal_year == null) problems.push(`${r.txn_id} has a NULL fiscal_year (the partition-bounded delete would miss it)`);
  }
  // Extra = the second copy's amount per pair (amounts are equal within a pair, checked above).
  const extraCents = pairs.reduce((a, p) => a + (cents(p.rows[0].obligation) ?? 0) * (p.rows.length - 1), 0);
  const extraObligation = (extraCents / 100).toFixed(2);
  if (Math.abs(extraCents - Math.round(Number(approved.extraObligation) * 100)) > 0) {
    problems.push(`double-counted obligation ${extraObligation}, approved ${approved.extraObligation}`);
  }
  if (problems.length) throw new Error(`refused: the duplicate set is not the approved population — ${[...new Set(problems)].slice(0, 8).join(' | ')}`);
  const classes: Record<string, number> = {};
  for (const p of pairs) {
    const spans = new Set(p.rows.map((r) => Number(r.fiscal_year))).size > 1;
    // identical_core_spans_fy: same date/mod/amount but the copies sit in different fiscal_year partitions (the keeper
    // rule then keeps the copy in the fiscal year its action_date implies).
    const k = p.cls === 'redated' ? (spans ? 'redated_spans_fy' : 'redated_same_fy') : spans ? `${p.cls}_spans_fy` : p.cls;
    classes[k] = (classes[k] ?? 0) + 1;
  }
  return { pairs, extraObligation, classes };
}

/**
 * Columns excluded from the value-conflict check because they describe the LOAD, not the transaction. The awards schema
 * (awards-schema.ts, 58 columns) has none today; add one here only with a reason.
 */
export const LOAD_METADATA_COLUMNS: ReadonlySet<string> = new Set<string>();

function rowObject(row: Pick<DupRow, 'row_json'>): Record<string, unknown> | null {
  if (!row.row_json) return null;
  try { return JSON.parse(row.row_json) as Record<string, unknown>; } catch { return null; }
}
const isFilled = (v: unknown) => v !== null && v !== undefined && v !== '';

/** Columns with a real value (not null, not ''). Unknown row content (no row_json) → empty set. */
export function filledColumns(row: Pick<DupRow, 'row_json'>): Set<string> {
  const obj = rowObject(row);
  if (!obj) return new Set();
  return new Set(Object.entries(obj).filter(([, v]) => isFilled(v)).map(([k]) => k));
}

export const filledCount = (row: Pick<DupRow, 'row_json'>) => filledColumns(row).size;

export interface DroppedExtra {
  txn_id: string;
  /** Columns the dropped copy fills and the keeper leaves empty. */
  columns: string[];
  /** Columns both copies fill with DIFFERENT values (the dropped value would be lost). Load metadata excluded. */
  conflicts: string[];
}

/**
 * What the cleanup would destroy, per pair: columns a DROPPED copy fills that its keeper lacks, AND columns both fill
 * with different values (Reviewer B on #2796: names alone miss two different exec_* values). Must be empty for every
 * pair; the dry run asserts dropped_extra = 0. Throws when a row's content is unknown (no row_json): unknown is never
 * "nothing lost".
 */
export function droppedExtra(pairs: DupPair[], keepers: Keeper[]): DroppedExtra[] {
  const out: DroppedExtra[] = [];
  for (const p of pairs) {
    if (p.rows.some((r) => !rowObject(r))) throw new Error(`refused: ${p.txn_id} has a row without row_json, so what the cleanup drops is unknown`);
    const k = keepers.find((x) => x.txn_id === p.txn_id);
    if (!k) throw new Error(`refused: no keeper for ${p.txn_id}`);
    const keeperIdx = p.rows.findIndex((r) => r.row_fp === k.keep_fp);
    if (keeperIdx < 0) throw new Error(`refused: keeper fingerprint not found for ${p.txn_id}`);
    const kept = rowObject(p.rows[keeperIdx])!;
    const lost = new Set<string>();
    const conflicts = new Set<string>();
    p.rows.forEach((r, i) => {
      if (i === keeperIdx) return;
      for (const [c, v] of Object.entries(rowObject(r)!)) {
        if (!isFilled(v)) continue;
        if (!isFilled(kept[c])) lost.add(c);
        else if (!LOAD_METADATA_COLUMNS.has(c) && JSON.stringify(kept[c]) !== JSON.stringify(v)) conflicts.add(c);
      }
    });
    if (lost.size || conflicts.size) out.push({ txn_id: p.txn_id, columns: [...lost].sort(), conflicts: [...conflicts].sort() });
  }
  return out;
}

/** The plan payload never carries whole rows: keep only what the apply needs. */
export function stripRowJson(pairs: DupPair[]): DupPair[] {
  return pairs.map((p) => ({ ...p, rows: p.rows.map(({ row_json: _drop, ...r }) => r) }));
}

/** The federal fiscal year an action date falls in (FY starts Oct 1): 2025-10-02 → 2026, 2025-09-30 → 2025. */
export function fiscalYearOf(actionDate: string): number {
  const y = Number(actionDate.slice(0, 4));
  const m = Number(actionDate.slice(5, 7));
  return m >= 10 ? y + 1 : y;
}

/**
 * Sample rows for the dry-run plan: exactly ONE row per pair is marked keep. Byte-identical copies share a fingerprint,
 * so comparing fingerprints alone marked both (a display artifact — the apply always keeps one row per txn_id).
 */
export function sampleRows(p: DupPair, keeper: Keeper): Array<{ fy: number; action_date: string; obligation: string | null; keep: boolean; byte_identical_copies: boolean }> {
  const identical = new Set(p.rows.map((r) => r.row_fp)).size === 1;
  let marked = false;
  return p.rows.map((r) => {
    const keep = !marked && r.row_fp === keeper.keep_fp;
    if (keep) marked = true;
    return { fy: Number(r.fiscal_year), action_date: r.action_date, obligation: r.obligation, keep, byte_identical_copies: identical };
  });
}

/** USASpending's id for one of our transactions. */
export const sourceTransactionId = (txnId: string) => `CONT_TX_${txnId}`;

export interface Keeper { txn_id: string; keep_fp: string; rule: 'identical_lowest_fingerprint' | 'redated_matches_source'; source_action_date?: string }

/**
 * One keeper per pair. `sourceDates` maps txn_id → the action_date USASpending publishes now for
 * 'CONT_TX_' + txn_id (only needed for redated pairs). A redated pair without a usable source date refuses.
 */
export function chooseKeepers(pairs: DupPair[], sourceDates: Map<string, string | null>): Keeper[] {
  const refused: string[] = [];
  const keepers: Keeper[] = [];
  for (const p of pairs) {
    if (p.cls === 'identical_core') {
      // Same action_date / mod / amount, but the copies can still sit in DIFFERENT fiscal_year partitions (the 1b fill
      // aligned dates on pairs that were redated across a fiscal-year boundary). Keep only a copy whose fiscal_year is
      // the one its action_date implies; the lowest fingerprint only breaks ties among those. None → refuse.
      const rightFy = p.rows.filter((r) => Number(r.fiscal_year) === fiscalYearOf(r.action_date));
      if (!rightFy.length) {
        refused.push(`${p.txn_id} (no copy's fiscal_year matches its action_date ${p.rows[0].action_date}: ${p.rows.map((r) => r.fiscal_year).join(' / ')})`);
        continue;
      }
      // Most complete copy first (JOB 34b, 2026-11-30: 24 pairs differed only in exec_1..5 name/amount, one copy filled and
      // the other empty, and in 9 the lowest-fingerprint rule kept the EMPTY copy). Fingerprint only breaks ties.
      const fp = [...rightFy].sort((a, b) => (filledCount(b) - filledCount(a)) || (BigInt(a.row_fp) < BigInt(b.row_fp) ? -1 : 1))[0].row_fp;
      keepers.push({ txn_id: p.txn_id, keep_fp: fp, rule: 'identical_lowest_fingerprint' });
      continue;
    }
    const src = sourceDates.get(p.txn_id) ?? null;
    const match = src ? p.rows.filter((r) => r.action_date === src) : [];
    if (!src || match.length !== 1) {
      refused.push(`${p.txn_id} (source action_date ${src ?? 'unavailable'}; warehouse ${p.rows.map((r) => r.action_date).join(' / ')})`);
      continue;
    }
    keepers.push({ txn_id: p.txn_id, keep_fp: match[0].row_fp, rule: 'redated_matches_source', source_action_date: src });
  }
  if (refused.length) throw new Error(`refused: ${refused.length} pair(s) have no valid keeper (redated: no single copy matching USASpending's current action_date; identical: no copy in the fiscal year its action_date implies) — ${refused.slice(0, 5).join('; ')}`);
  return keepers;
}

/** The one transaction. Every literal is validated; every step asserts its exact count. */
export function dupCleanupScript(awards: string, pairs: DupPair[], keepers: Keeper[]): string {
  if (keepers.length !== pairs.length) throw new Error('refused: a keeper is required for every pair');
  const ids = pairs.map((p) => p.txn_id);
  for (const id of ids) if (!TXN_ID.test(id)) throw new Error(`refused: unsafe txn_id ${id}`);
  for (const k of keepers) if (!FP.test(k.keep_fp)) throw new Error(`refused: bad fingerprint ${k.keep_fp}`);
  const years = [...new Set(pairs.flatMap((p) => p.rows.map((r) => Number(r.fiscal_year))))].sort((a, b) => a - b);
  for (const y of years) if (!Number.isInteger(y) || y < 2000 || y > 2100) throw new Error(`refused: fiscal year ${y}`);
  const rowCount = pairs.reduce((a, p) => a + p.rows.length, 0);
  const n = pairs.length;
  const idList = ids.map((id) => `'${id}'`).join(', ');
  const keepList = keepers.map((k) => `STRUCT('${k.txn_id}' AS txn_id, '${k.keep_fp}' AS fp)`).join(',\n      ');
  return `
BEGIN TRANSACTION;

CREATE TEMP TABLE dup_keep AS
SELECT t.* FROM ${awards} t
WHERE t.fiscal_year IN (${years.join(', ')})
  AND t.txn_id IN (${idList})
  AND STRUCT(t.txn_id AS txn_id, CAST(FARM_FINGERPRINT(TO_JSON_STRING(t)) AS STRING) AS fp) IN UNNEST([
      ${keepList}
  ])
QUALIFY ROW_NUMBER() OVER (PARTITION BY t.txn_id) = 1;
ASSERT (SELECT COUNT(*) FROM dup_keep) = ${n} AS 'dup cleanup: expected ${n} keepers';
ASSERT (SELECT COUNT(DISTINCT txn_id) FROM dup_keep) = ${n} AS 'dup cleanup: expected one keeper per txn_id';

DELETE FROM ${awards}
WHERE fiscal_year IN (${years.join(', ')})
  AND txn_id IN (${idList});
ASSERT @@row_count = ${rowCount} AS 'dup cleanup: expected to delete exactly ${rowCount} rows';

INSERT INTO ${awards} SELECT * FROM dup_keep;
ASSERT @@row_count = ${n} AS 'dup cleanup: expected to re-insert exactly ${n} keepers';

ASSERT (
  SELECT COUNT(*) FROM ${awards} WHERE fiscal_year IN (${years.join(', ')}) AND txn_id IN (${idList})
) = ${n} AS 'dup cleanup: expected exactly one row per pinned txn_id afterwards';

COMMIT TRANSACTION;
`;
}
