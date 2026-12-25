/**
 * Daily AI-spend watch (G5a). Pure: callers pass llm_usage_log rows, this decides what would alert.
 *
 * A day is a UTC day. For each day under review it sums cost_usd in total, per provider and per tool (the feature),
 * and compares against the previous HISTORY_DAYS days:
 *   daily_total  the day's total is above the configured ceiling (config.dailyUsd; see defaultDailyCeiling)
 *   spike        a provider or tool spends more than SPIKE_MULTIPLE x its trailing median AND more than FLOOR_USD
 *   new_spender  a provider or tool with no spend in the history window spends more than FLOOR_USD
 *
 * Honesty rules:
 *   - a row whose cost_usd is null or not a number is UNPRICED: counted and reported, never added as $0;
 *   - the caller says whether its read was complete. An incomplete read gives { kind: 'unknown' }, never "no breach";
 *   - a history day with no rows inside a complete read is a measured $0 (the read covered it).
 */
import { isSpendHold } from './spend-hold-row';

export const HISTORY_DAYS = 7;
export const SPIKE_MULTIPLE = 3;
export const FLOOR_USD = 5;

export type UsageRow = {
  created_at: string;
  provider: string | null;
  tool: string | null;
  model: string | null;
  cost_usd: number | string | null;
};

export type DayAgg = {
  total: number;
  rows: number;
  unpriced: number;
  byProvider: Map<string, number>;
  byTool: Map<string, number>;
  byModel: Map<string, number>;
};

export type SpendBreach =
  | { kind: 'daily_total'; day: string; usd: number; ceiling: number }
  | { kind: 'spike'; day: string; dim: 'provider' | 'tool'; key: string; usd: number; median: number; multiple: number }
  | { kind: 'new_spender'; day: string; dim: 'provider' | 'tool'; key: string; usd: number };

export type SpendDayResult =
  | { kind: 'unknown'; day: string; reason: string }
  | {
      kind: 'measured';
      day: string;
      total: number;
      rows: number;
      unpriced: number;
      ceiling: number | null;
      topModels: Array<{ model: string; usd: number }>;
      breaches: SpendBreach[];
    };

export const utcDay = (iso: string | Date): string => new Date(iso).toISOString().slice(0, 10);

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return utcDay(d);
}

/** A priced cost, or null when the row carries no usable price. */
export function pricedCost(v: UsageRow['cost_usd']): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const bump = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);

export function aggregateByDay(rows: UsageRow[]): Map<string, DayAgg> {
  const out = new Map<string, DayAgg>();
  for (const r of rows) {
    if (isSpendHold(r)) continue; // a turn's spending hold (spend-reservation.ts) is not an LLM call or a cost
    const day = utcDay(r.created_at);
    let a = out.get(day);
    if (!a) {
      a = { total: 0, rows: 0, unpriced: 0, byProvider: new Map(), byTool: new Map(), byModel: new Map() };
      out.set(day, a);
    }
    a.rows += 1;
    const usd = pricedCost(r.cost_usd);
    if (usd === null) { a.unpriced += 1; continue; }
    a.total += usd;
    bump(a.byProvider, r.provider || '(none)', usd);
    bump(a.byTool, r.tool || '(none)', usd);
    bump(a.byModel, r.model || '(none)', usd);
  }
  return out;
}

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const emptyAgg = (): DayAgg => ({ total: 0, rows: 0, unpriced: 0, byProvider: new Map(), byTool: new Map(), byModel: new Map() });

/** The HISTORY_DAYS days before `day`, oldest first; a day with no rows is a measured $0. */
export function historyFor(byDay: Map<string, DayAgg>, day: string): DayAgg[] {
  return Array.from({ length: HISTORY_DAYS }, (_, i) => byDay.get(addDays(day, i - HISTORY_DAYS)) ?? emptyAgg());
}

/** Starting ceiling (Eric 2026-12-05 via Release Bay): 2x the median daily total of the history window. */
export function defaultDailyCeiling(history: DayAgg[]): number | null {
  if (!history.length) return null;
  const m = median(history.map((h) => h.total));
  return m > 0 ? Math.round(m * 2 * 100) / 100 : null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function evaluateSpendDay(
  byDay: Map<string, DayAgg>,
  day: string,
  opts: { complete: boolean; reason?: string; dailyUsd?: number | null },
): SpendDayResult {
  if (!opts.complete) return { kind: 'unknown', day, reason: opts.reason || 'usage read incomplete' };
  const today = byDay.get(day) ?? emptyAgg();
  const history = historyFor(byDay, day);
  const ceiling = opts.dailyUsd ?? defaultDailyCeiling(history);
  const breaches: SpendBreach[] = [];
  if (ceiling !== null && today.total > ceiling) {
    breaches.push({ kind: 'daily_total', day, usd: round2(today.total), ceiling });
  }
  for (const dim of ['provider', 'tool'] as const) {
    const pick = (a: DayAgg) => (dim === 'provider' ? a.byProvider : a.byTool);
    for (const [key, usd] of pick(today)) {
      if (usd <= FLOOR_USD) continue;
      const past = history.map((h) => pick(h).get(key) ?? 0);
      const med = median(past);
      if (past.every((v) => v === 0)) {
        breaches.push({ kind: 'new_spender', day, dim, key, usd: round2(usd) });
      } else if (med > 0 && usd > SPIKE_MULTIPLE * med) {
        breaches.push({ kind: 'spike', day, dim, key, usd: round2(usd), median: round2(med), multiple: round2(usd / med) });
      } else if (med === 0 && usd > FLOOR_USD) {
        // Spent on a minority of history days (median 0) and now above the floor: a spike against nothing typical.
        breaches.push({ kind: 'spike', day, dim, key, usd: round2(usd), median: 0, multiple: Infinity });
      }
    }
  }
  const topModels = [...today.byModel].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([model, usd]) => ({ model, usd: round2(usd) }));
  return { kind: 'measured', day, total: round2(today.total), rows: today.rows, unpriced: today.unpriced, ceiling, topModels, breaches };
}

export function describeSpendBreach(b: SpendBreach): string {
  switch (b.kind) {
    case 'daily_total': return `AI spend ${b.day}: $${b.usd.toFixed(2)} is above the daily ceiling $${b.ceiling.toFixed(2)}`;
    case 'spike': return `AI spend ${b.day}: ${b.dim} ${b.key} $${b.usd.toFixed(2)} vs 7-day median $${b.median.toFixed(2)}` +
      (Number.isFinite(b.multiple) ? ` (${b.multiple}x)` : ' (median $0)');
    case 'new_spender': return `AI spend ${b.day}: new ${b.dim} ${b.key} spent $${b.usd.toFixed(2)} (nothing in the prior 7 days)`;
  }
}
