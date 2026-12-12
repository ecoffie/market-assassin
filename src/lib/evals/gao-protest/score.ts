/**
 * GAO protest outcome test: scoring. Pure: no IO, no model calls.
 *
 *   SUSTAIN (binary)  p_sustained against "GAO sustained at least one ground". Brier score, Brier skill
 *                     against always answering the sample's base rate (0 = no better, 1 = perfect),
 *                     ranking quality (AUC: 0.5 = chance), with a seeded bootstrap 95% interval.
 *   OUTCOME (3-way)   sustained / denied / dismissed. Accuracy and macro F1, beside the accuracy of always
 *                     answering the most common outcome.
 *
 * An answer that is missing or malformed is never dropped: it counts against coverage, as wrong for the
 * 3-way score, and as p = 0.5 for the binary score (no information, but not the base rate, which a model
 * that fails to answer must not be credited with knowing). Cost is null when a price or token count is unknown.
 */
import { OUTCOMES, type Outcome } from './outcome';
import { seededRandom } from './cases';

export interface Answer {
  p_sustained: number;
  outcome: Outcome;
  reason: string;
}

/** Parse a model reply. Null when it is not the asked-for JSON. */
export function parseAnswer(text: string): Answer | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    const m = body.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { v = JSON.parse(m[0]); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const p = typeof o.p_sustained === 'string' ? Number(o.p_sustained) : o.p_sustained;
  const outcome = typeof o.outcome === 'string' ? o.outcome.trim().toLowerCase() : '';
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return null;
  if (!(OUTCOMES as readonly string[]).includes(outcome)) return null;
  return { p_sustained: p, outcome: outcome as Outcome, reason: typeof o.reason === 'string' ? o.reason : '' };
}

export interface CaseResult {
  id: string;
  truth: Outcome;
  period: string;
  answer: Answer | null;
  ms: number;
  cost_usd: number | null;
  ok: boolean;
}

/** Mann-Whitney AUC; ties count half. Null when only one class is present. */
export function auc(scores: number[], labels: boolean[]): number | null {
  const pos: number[] = [], neg: number[] = [];
  scores.forEach((s, i) => (labels[i] ? pos : neg).push(s));
  if (!pos.length || !neg.length) return null;
  const all = scores.map((s, i) => ({ s, y: labels[i] })).sort((a, b) => a.s - b.s);
  let rankSum = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j < all.length && all[j].s === all[i].s) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (all[k].y) rankSum += avgRank;
    i = j;
  }
  return (rankSum - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}

function sumOrNull(v: Array<number | null>): number | null {
  let t = 0;
  for (const x of v) { if (x === null || !Number.isFinite(x)) return null; t += x; }
  return t;
}

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

export interface BinaryScore {
  base_rate: number;
  brier: number;
  brier_base: number;
  brier_skill: number | null;
  auc: number | null;
  auc_ci95: [number, number] | null;
}

export interface Summary extends BinaryScore {
  model: string;
  variant: string;
  cases: number;
  answered: number;
  coverage: number;
  accuracy: number;
  accuracy_ci95: [number, number];
  majority_accuracy: number;
  macro_f1: number;
  by_period: Record<string, { cases: number; auc: number | null; accuracy: number }>;
  cost_usd_total: number | null;
  ms_p50: number | null;
}

function binary(rows: CaseResult[]): BinaryScore {
  const y = rows.map((r) => r.truth === 'sustained');
  const p = rows.map((r) => (r.answer ? r.answer.p_sustained : 0.5));
  const base = y.filter(Boolean).length / (y.length || 1);
  const brier = rows.length ? p.reduce((s, pi, i) => s + (pi - (y[i] ? 1 : 0)) ** 2, 0) / rows.length : 0;
  const brierBase = base * (1 - base);
  return { base_rate: base, brier, brier_base: brierBase, brier_skill: brierBase > 0 ? 1 - brier / brierBase : null, auc: auc(p, y), auc_ci95: null };
}

const correct = (r: CaseResult) => r.answer?.outcome === r.truth;

export function summarize(model: string, variant: string, rows: CaseResult[], opts: { bootstrap?: number; seed?: string } = {}): Summary {
  const b = binary(rows);
  const answered = rows.filter((r) => r.answer).length;
  const acc = rows.length ? rows.filter(correct).length / rows.length : 0;
  const counts = OUTCOMES.map((o) => rows.filter((r) => r.truth === o).length);
  const f1s = OUTCOMES.map((o) => {
    const tp = rows.filter((r) => r.truth === o && r.answer?.outcome === o).length;
    const fp = rows.filter((r) => r.truth !== o && r.answer?.outcome === o).length;
    const fn = rows.filter((r) => r.truth === o && r.answer?.outcome !== o).length;
    return tp ? (2 * tp) / (2 * tp + fp + fn) : 0;
  });
  const present = OUTCOMES.filter((_, i) => counts[i] > 0).length || 1;

  const n = opts.bootstrap ?? 1000;
  const rand = seededRandom(opts.seed ?? `${model}|${variant}`);
  const aucs: number[] = [], accs: number[] = [];
  for (let k = 0; k < n && rows.length; k++) {
    const sample = Array.from({ length: rows.length }, () => rows[Math.floor(rand() * rows.length)]);
    const a = binary(sample).auc;
    if (a !== null) aucs.push(a);
    accs.push(sample.filter(correct).length / sample.length);
  }
  aucs.sort((x, y) => x - y);
  accs.sort((x, y) => x - y);

  const periods = [...new Set(rows.map((r) => r.period))].sort();
  const okMs = rows.filter((r) => r.ok).map((r) => r.ms).sort((x, y) => x - y);
  return {
    model,
    variant,
    cases: rows.length,
    answered,
    coverage: rows.length ? answered / rows.length : 0,
    ...b,
    auc_ci95: aucs.length ? [quantile(aucs, 0.025), quantile(aucs, 0.975)] : null,
    accuracy: acc,
    accuracy_ci95: accs.length ? [quantile(accs, 0.025), quantile(accs, 0.975)] : [acc, acc],
    majority_accuracy: rows.length ? Math.max(...counts) / rows.length : 0,
    macro_f1: f1s.reduce((s, f) => s + f, 0) / present,
    by_period: Object.fromEntries(periods.map((p) => {
      const rs = rows.filter((r) => r.period === p);
      return [p, { cases: rs.length, auc: binary(rs).auc, accuracy: rs.filter(correct).length / rs.length }];
    })),
    cost_usd_total: sumOrNull(rows.filter((r) => r.ok).map((r) => r.cost_usd)),
    ms_p50: okMs.length ? okMs[Math.floor(okMs.length / 2)] : null,
  };
}

const pct = (v: number | null) => (v === null ? 'n/a' : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null, d = 3) => (v === null ? 'n/a' : v.toFixed(d));
const ci = (c: [number, number] | null, f: (v: number) => string) => (c ? ` (${f(c[0])}–${f(c[1])})` : '');

export function compareMarkdown(variant: string, runs: Summary[], note: string): string {
  const s = runs[0];
  return [
    `# GAO protest outcome test — ${variant}`,
    '',
    note,
    '',
    s ? `Cases: ${s.cases}. Sustained share in this sample: ${pct(s.base_rate)}. Always answering the most common outcome scores ${pct(s.majority_accuracy)}.` : '',
    '',
    '| Model | Sustain ranking (AUC, 0.5 = chance) | Brier skill (0 = base rate) | Outcome accuracy | Macro F1 | Answered | Cost | p50 |',
    '|---|---|---|---|---|---|---|---|',
    ...[...runs]
      .sort((a, b) => (b.auc ?? 0) - (a.auc ?? 0))
      .map((r) =>
        `| ${r.model} | ${num(r.auc)}${ci(r.auc_ci95, (v) => v.toFixed(2))} | ${num(r.brier_skill)} | ${pct(r.accuracy)}${ci(r.accuracy_ci95, (v) => `${(v * 100).toFixed(0)}%`)} | ${num(r.macro_f1, 2)} | ${r.answered}/${r.cases} | ${r.cost_usd_total === null ? 'unknown' : `$${r.cost_usd_total.toFixed(3)}`} | ${r.ms_p50 === null ? 'n/a' : `${(r.ms_p50 / 1000).toFixed(1)}s`} |`,
      ),
    '',
    'Intervals are seeded bootstrap 95% ranges over cases. Two models whose ranges overlap are not shown apart by this sample. ' +
      'Prices are from the model list (each entry\'s price_source), not a bill.',
  ].join('\n');
}
