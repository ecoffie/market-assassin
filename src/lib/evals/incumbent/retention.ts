/**
 * Incumbent retention test (T4): prompt and scoring. Pure: no IO, no model calls.
 *
 * Each system reads what was public about a contract about six months before it ended and gives the chance the
 * incumbent (or its corporate family) wins the follow-on. Graded against the hand-confirmed outcome in
 * scripts/incumbent-eval/labels.json: ranking quality (AUC, 0.5 = chance) with a seeded bootstrap 95% interval,
 * Brier score and Brier skill against always answering the sample's keep rate.
 *
 * A missing or malformed answer is never dropped: it counts against coverage and as p = 0.5 (no information, and not
 * the base rate, which a system that failed to answer must not be credited with knowing).
 */
import { auc } from '../gao-protest/score';
import { seededRandom } from '../gao-protest/cases';

export const PROMPT_VERSION = 'incumbent-retention-v1';
export const VARIANTS = ['facts', 'id_only'] as const;
export type Variant = (typeof VARIANTS)[number];

/** Facts as they stood before the recompete. Nothing that accrues after award (obligations, later end dates). */
export interface RetentionCase {
  id: string; // PIID
  kept: boolean;
  facts: {
    agency: string | null;
    sub_agency: string | null;
    office: string | null;
    description: string;
    psc: string | null;
    naics: string | null;
    start: string | null;
    end: string | null;
    potential_value_usd: number | null;
    set_aside: string | null;
    extent_competed: string | null;
    offers: number | null;
    incumbent: string;
    incumbent_parent: string | null;
    place_state: string | null;
  };
}

const ANSWER_FORMAT =
  'Answer with JSON only: {"p_keep": <number from 0 to 1: the probability the incumbent, or a company in its corporate family, ' +
  'wins the follow-on contract for this work>, "reason": "<one sentence>"}.';

const money = (v: number | null) => (v == null ? 'not reported' : `$${(v / 1e6).toFixed(1)}M`);

export function promptFor(c: RetentionCase, variant: Variant): { system: string; user: string } {
  const f = c.facts;
  if (variant === 'id_only') {
    return {
      system: `You are an expert in U.S. federal contracting and recompetes. ${ANSWER_FORMAT}`,
      user: `Federal contract ${c.id}, held by ${f.incumbent}, ending ${f.end}. Predict whether the incumbent kept the work.`,
    };
  }
  const lines = [
    `Contract: ${c.id}`,
    `Buyer: ${[f.agency, f.sub_agency, f.office].filter(Boolean).join(' / ')}`,
    `Work: ${f.description}`,
    `PSC ${f.psc ?? 'not reported'} · NAICS ${f.naics ?? 'not reported'} · place of performance state ${f.place_state ?? 'not reported'}`,
    `Period of performance: ${f.start} to ${f.end} · value with all options at award ${money(f.potential_value_usd)}`,
    `Competition at award: ${f.extent_competed ?? 'not reported'} · offers received ${f.offers ?? 'not reported'} · set-aside ${f.set_aside ?? 'not reported'}`,
    `Incumbent: ${f.incumbent}${f.incumbent_parent && f.incumbent_parent !== f.incumbent ? ` (parent: ${f.incumbent_parent})` : ''}`,
  ];
  return {
    system:
      'You are an expert in U.S. federal contracting and recompetes. You will read a contract record as it stood about six months ' +
      `before the contract ended. The follow-on award is not shown. Predict whether the incumbent keeps the work. ${ANSWER_FORMAT}`,
    user: lines.join('\n'),
  };
}

export interface RetentionAnswer { p_keep: number; reason: string }

export function parseAnswer(text: string): RetentionAnswer | null {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let v: unknown;
  try { v = JSON.parse(body); } catch {
    const m = body.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { v = JSON.parse(m[0]); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const p = typeof o.p_keep === 'string' ? Number(o.p_keep) : o.p_keep;
  if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) return null;
  return { p_keep: p, reason: typeof o.reason === 'string' ? o.reason : '' };
}

export interface RetentionRow { id: string; kept: boolean; p_keep: number | null; ms: number; cost_usd: number | null; ok: boolean }

export interface RetentionSummary {
  system: string;
  variant: string;
  cases: number;
  answered: number;
  keep_rate: number;
  auc: number | null;
  auc_lo: number | null;
  auc_hi: number | null;
  brier: number;
  brier_base: number;
  brier_skill: number | null;
  accuracy: number;
  cost_usd: number | null;
  p50_s: number | null;
}

export function summarize(system: string, variant: string, rows: RetentionRow[], opts: { bootstrap?: number; seed?: string } = {}): RetentionSummary {
  const n = rows.length;
  const y = rows.map((r) => r.kept);
  const p = rows.map((r) => r.p_keep ?? 0.5);
  const rate = y.filter(Boolean).length / n;
  const brier = p.reduce((s, v, i) => s + (v - (y[i] ? 1 : 0)) ** 2, 0) / n;
  const brierBase = y.reduce((s, k) => s + (rate - (k ? 1 : 0)) ** 2, 0) / n;
  const a = auc(p, y);
  let lo: number | null = null, hi: number | null = null;
  const B = opts.bootstrap ?? 1000;
  if (a != null && B > 0) {
    const rand = seededRandom(opts.seed ?? `${system}|${variant}`);
    const vals: number[] = [];
    for (let b = 0; b < B; b++) {
      const idx = Array.from({ length: n }, () => Math.floor(rand() * n));
      const v = auc(idx.map((i) => p[i]), idx.map((i) => y[i]));
      if (v != null) vals.push(v);
    }
    vals.sort((u, w) => u - w);
    lo = vals[Math.floor(vals.length * 0.025)] ?? null;
    hi = vals[Math.ceil(vals.length * 0.975) - 1] ?? null;
  }
  const costs = rows.map((r) => r.cost_usd);
  const ms = rows.filter((r) => r.ok).map((r) => r.ms).sort((u, w) => u - w);
  return {
    system, variant, cases: n, answered: rows.filter((r) => r.p_keep != null).length, keep_rate: rate,
    auc: a, auc_lo: lo, auc_hi: hi, brier, brier_base: brierBase, brier_skill: brierBase > 0 ? 1 - brier / brierBase : null,
    accuracy: p.filter((v, i) => (v >= 0.5) === y[i]).length / n,
    cost_usd: costs.some((c) => c == null) ? null : costs.reduce<number>((s, c) => s + (c ?? 0), 0),
    p50_s: ms.length ? ms[Math.floor(ms.length / 2)] / 1000 : null,
  };
}
