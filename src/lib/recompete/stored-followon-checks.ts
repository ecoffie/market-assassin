/**
 * Deterministic checks on Mindy's STORED follow-on links (recompete_opportunities rows with predecessor_piid set).
 * Data Core harness plan, phase 0: a production-data monitor, not an eval. Study 3 (AG-2) hand-checked 80 stored links and
 * found about 84% wrong, and no check caught it: the monitors measured freshness, not correctness.
 *
 * Pure. Each check returns pass | fail | unknown, and unknown is never counted as pass (missing data stays visible).
 * A row that fails any check is "suspect"; one with no failure but an unknown is "unchecked"; otherwise "consistent".
 * "Consistent" means only that these checks found nothing, NOT that the link is right: that takes the hand sample.
 */
import { createHash } from 'node:crypto';

export interface StoredLinkRow {
  contract_id?: string | number | null;
  piid: string | null;
  predecessor_piid: string | null;
  data_source: string | null;
  incumbent_uei: string | null;
  awarding_sub_agency: string | null;
  naics_code: string | null;
  period_of_performance_start: string | null;
}
/** The predecessor (parent) contract, as stored. null when it is not in the table. */
export interface ParentRow {
  piid: string;
  awarding_sub_agency: string | null;
  naics_code: string | null;
  period_of_performance_current_end: string | null;
}

export type CheckResult = 'pass' | 'fail' | 'unknown';
export const CHECKS = ['piid_valid', 'not_self_link', 'starts_after_parent_end', 'same_sub_agency', 'same_naics_subsector', 'not_duplicate'] as const;
export type CheckName = (typeof CHECKS)[number];
export type RowVerdict = 'suspect' | 'unchecked' | 'consistent';

/** Days a follow-on may start before the parent's end and still count as a hand-off (transition overlap). */
export const START_TOLERANCE_DAYS = 30;

const normPiid = (s: unknown) => (typeof s === 'string' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const normText = (s: unknown) => (typeof s === 'string' ? s.toUpperCase().replace(/[^A-Z0-9]/g, '') : '');
const day = (s: string | null) => (s ? Date.parse(`${s.slice(0, 10)}T00:00:00Z`) : NaN);

/** A usable PIID: letters and digits, at least 5 of them, and not a serialised object ("[object Object]", #3154). */
export function piidValid(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  if (/object\s+object/i.test(s)) return false;
  return normPiid(s).length >= 5;
}

export function checkRow(row: StoredLinkRow, parent: ParentRow | null, duplicateCount: number): Record<CheckName, CheckResult> {
  const r = {} as Record<CheckName, CheckResult>;
  r.piid_valid = piidValid(row.piid) && piidValid(row.predecessor_piid) ? 'pass' : 'fail';
  r.not_self_link = !normPiid(row.piid) || !normPiid(row.predecessor_piid) ? 'unknown' : normPiid(row.piid) === normPiid(row.predecessor_piid) ? 'fail' : 'pass';
  const start = day(row.period_of_performance_start), end = day(parent?.period_of_performance_current_end ?? null);
  r.starts_after_parent_end = !Number.isFinite(start) || !Number.isFinite(end) ? 'unknown' : start >= end - START_TOLERANCE_DAYS * 86_400_000 ? 'pass' : 'fail';
  const a = normText(row.awarding_sub_agency), b = normText(parent?.awarding_sub_agency);
  r.same_sub_agency = !a || !b ? 'unknown' : a === b ? 'pass' : 'fail';
  const n1 = String(row.naics_code ?? '').replace(/\D/g, ''), n2 = String(parent?.naics_code ?? '').replace(/\D/g, '');
  r.same_naics_subsector = n1.length < 3 || n2.length < 3 ? 'unknown' : n1.slice(0, 3) === n2.slice(0, 3) ? 'pass' : 'fail';
  r.not_duplicate = duplicateCount > 1 ? 'fail' : 'pass';
  return r;
}

export function verdict(results: Record<CheckName, CheckResult>): RowVerdict {
  const v = Object.values(results);
  if (v.includes('fail')) return 'suspect';
  if (v.includes('unknown')) return 'unchecked';
  return 'consistent';
}

/** How many stored rows link the same follow-on PIID (one award claimed as the successor of several parents). */
export function duplicateCounts(rows: readonly StoredLinkRow[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) { const k = normPiid(r.piid); if (k) m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
}

export interface StratumSummary { rows: number; suspect: number; unchecked: number; consistent: number; fails: Record<CheckName, number>; unknowns: Record<CheckName, number> }

/** Per data_source stratum (legacy vs v2): counts by verdict and by check. Every row lands in exactly one verdict. */
export function summarizeStrata(rows: readonly StoredLinkRow[], parents: ReadonlyMap<string, ParentRow>): Record<string, StratumSummary> {
  const dup = duplicateCounts(rows);
  const out: Record<string, StratumSummary> = {};
  for (const row of rows) {
    const s = String(row.data_source ?? '(none)');
    out[s] ??= { rows: 0, suspect: 0, unchecked: 0, consistent: 0, fails: Object.fromEntries(CHECKS.map((c) => [c, 0])) as Record<CheckName, number>, unknowns: Object.fromEntries(CHECKS.map((c) => [c, 0])) as Record<CheckName, number> };
    const res = checkRow(row, parents.get(normPiid(row.predecessor_piid)) ?? null, dup.get(normPiid(row.piid)) ?? 0);
    out[s].rows++;
    out[s][verdict(res)]++;
    for (const c of CHECKS) { if (res[c] === 'fail') out[s].fails[c]++; if (res[c] === 'unknown') out[s].unknowns[c]++; }
  }
  return out;
}

/** Seeded, stratified sample for the hand check: up to `perStratum` rows from each data_source, same seed = same rows. */
export function stratifiedSample<T extends StoredLinkRow>(rows: readonly T[], perStratum: number, seed: string): T[] {
  const by = new Map<string, T[]>();
  for (const r of rows) { const k = String(r.data_source ?? '(none)'); by.set(k, [...(by.get(k) ?? []), r]); }
  const key = (r: T) => createHash('sha256').update(`${seed}\n${normPiid(r.predecessor_piid)}\n${normPiid(r.piid)}\n${String(r.contract_id ?? '')}`).digest('hex');
  return [...by.keys()].sort().flatMap((k) => [...by.get(k)!].sort((a, b) => key(a).localeCompare(key(b))).slice(0, perStratum));
}

/** Wilson 95% interval for k of n (the hand-checked wrong-link rate is reported with its range, never as a bare %). */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } | null {
  if (!(n > 0) || k < 0 || k > n) return null;
  const p = k / n, d = 1 + (z * z) / n, c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, c - h), high: Math.min(1, c + h) };
}
