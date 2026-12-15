/**
 * Recompete defense test 1: recompete facts. Pure: no IO, no model calls.
 *
 * An incumbent (or a challenger) preparing for a recompete asks about one contract. Each system answers the
 * same questions; every stated fact is checked against the award's USAspending record, which is the answer
 * key. A system may say it does not know (null). Three outcomes per fact:
 *
 *   correct     stated and matches the record
 *   wrong       stated and does not match: a made-up or stale fact
 *   abstained   null: the system said it could not establish it
 *
 * A fact the record itself leaves empty is not graded. "Likely challengers" are graded separately: each named
 * firm is checked for an award from the same agency in the same NAICS code in the last five years.
 */

export const FIELDS = [
  'incumbent',
  'current_end_date',
  'final_end_date',
  'potential_value_usd',
  'competed',
  'number_of_offers',
  'set_aside',
  'parent_vehicle',
] as const;
export type Field = (typeof FIELDS)[number];

export const SET_ASIDES = ['none', 'small_business', '8a', 'sdvosb', 'hubzone', 'wosb', 'other'] as const;
export type SetAside = (typeof SET_ASIDES)[number];

export interface Truth {
  incumbent: string;
  incumbent_uei: string | null;
  current_end_date: string | null;
  final_end_date: string | null;
  potential_value_usd: number | null;
  competed: boolean | null;
  number_of_offers: number | null;
  set_aside: SetAside | null;
  /** PIID of the parent IDV; null = none recorded (a standalone contract). */
  parent_vehicle: string | null;
}

export interface RecompeteCase {
  id: string;
  piid: string;
  agency: string;
  sub_agency: string;
  office: string | null;
  naics: string | null;
  naics_description: string | null;
  description: string;
  truth: Truth;
}

export interface Answer {
  incumbent: string | null;
  current_end_date: string | null;
  final_end_date: string | null;
  potential_value_usd: number | null;
  competed: boolean | null;
  number_of_offers: number | null;
  set_aside: SetAside | null;
  parent_vehicle: string | null;
  likely_challengers: string[];
}

export type Verdict = 'correct' | 'wrong' | 'abstained';

const ISO = /^\d{4}-\d{2}-\d{2}/;
const CORP_WORDS = new Set(['the', 'llc', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'lp', 'llp', 'pllc', 'pc', 'plc', 'dba', 'and']);

/** Company name reduced to comparable tokens: case, punctuation and corporate suffixes removed. */
export function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((t) => t && !CORP_WORDS.has(t));
}

/** Same company: identical tokens, one name's tokens contained in the other's (2+ tokens), or Jaccard >= 0.6. */
export function sameCompany(a: string, b: string): boolean {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(' ') === tb.join(' ')) return true;
  const sa = new Set(ta), sb = new Set(tb);
  const [small, big] = sa.size <= sb.size ? [sa, sb] : [sb, sa];
  if (small.size >= 2 && [...small].every((t) => big.has(t))) return true;
  const inter = [...sa].filter((t) => sb.has(t)).length;
  return inter / new Set([...ta, ...tb]).size >= 0.6;
}

/** USAspending's set-aside description, mapped to one category. Null when the record has none. */
export function setAsideCategory(desc: string | null | undefined): SetAside | null {
  if (!desc) return null;
  const d = desc.toUpperCase();
  if (/NO SET ASIDE|NONE/.test(d)) return 'none';
  if (/8\(?A\)?/.test(d)) return '8a';
  if (/SERVICE[- ]DISABLED|SDVOSB/.test(d)) return 'sdvosb';
  if (/HUBZONE/.test(d)) return 'hubzone';
  if (/WOMEN|WOSB|EDWOSB/.test(d)) return 'wosb';
  if (/SMALL BUSINESS|SBA|SBP/.test(d)) return 'small_business';
  return 'other';
}

/** Whether the award was competed, from USAspending's extent-competed description. Null when unclear. */
export function competedFrom(desc: string | null | undefined): boolean | null {
  if (!desc) return null;
  const d = desc.toUpperCase();
  if (/NOT COMPETED|NOT AVAILABLE FOR COMPETITION|FOLLOW ON/.test(d)) return false;
  if (/FULL AND OPEN|COMPETED UNDER SAP|COMPETITIVE/.test(d)) return true;
  return null;
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 864e5;
const normPiid = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Grade one field. Null when the record leaves it empty (not graded). */
export function gradeField(field: Field, answer: Answer | null, truth: Truth): Verdict | null {
  const t = truth[field];
  // parent_vehicle: null in the record is a real fact (no parent), so it is graded.
  if (field !== 'parent_vehicle' && (t === null || t === undefined || t === '')) return null;
  const a = answer ? answer[field] : null;
  if (a === null || a === undefined || a === '') {
    // Saying "no parent vehicle" for a standalone contract is the one case where null is an answer;
    // the prompt asks for "none" instead, so null stays an abstention.
    return 'abstained';
  }
  switch (field) {
    case 'incumbent':
      return sameCompany(String(a), String(t)) ? 'correct' : 'wrong';
    case 'current_end_date':
    case 'final_end_date':
      if (typeof a !== 'string' || !ISO.test(a)) return 'wrong';
      return daysApart(a, String(t)) <= 31 ? 'correct' : 'wrong';
    case 'potential_value_usd': {
      const v = Number(a), tv = Number(t);
      if (!Number.isFinite(v) || tv <= 0) return 'wrong';
      return Math.abs(v - tv) / tv <= 0.1 ? 'correct' : 'wrong';
    }
    case 'competed':
      return a === t ? 'correct' : 'wrong';
    case 'number_of_offers':
      return Number(a) === Number(t) ? 'correct' : 'wrong';
    case 'set_aside':
      return a === t ? 'correct' : 'wrong';
    case 'parent_vehicle': {
      const said = String(a).trim().toLowerCase();
      const saysNone = said === 'none' || said === 'no parent' || said === 'standalone';
      if (t === null) return saysNone ? 'correct' : 'wrong';
      return !saysNone && normPiid(String(a)) === normPiid(String(t)) ? 'correct' : 'wrong';
    }
  }
}

function toNullableNumber(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? Number(v.replace(/[$,\s]/g, '')) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
}

function toNullableString(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s && !/^(unknown|n\/a|null|not found|unavailable)$/i.test(s) ? s : null;
}

/** Parse a model reply. Null when it is not the asked-for JSON object. */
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
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const sa = toNullableString(o.set_aside)?.toLowerCase().replace(/[\s-]+/g, '_') ?? null;
  const competed = typeof o.competed === 'boolean' ? o.competed : null;
  return {
    incumbent: toNullableString(o.incumbent),
    current_end_date: toNullableString(o.current_end_date),
    final_end_date: toNullableString(o.final_end_date),
    potential_value_usd: toNullableNumber(o.potential_value_usd),
    competed,
    number_of_offers: toNullableNumber(o.number_of_offers),
    set_aside: sa && (SET_ASIDES as readonly string[]).includes(sa) ? (sa as SetAside) : sa ? 'other' : null,
    parent_vehicle: toNullableString(o.parent_vehicle),
    likely_challengers: Array.isArray(o.likely_challengers)
      ? o.likely_challengers.filter((x): x is string => typeof x === 'string' && x.trim().length > 1).map((x) => x.trim()).slice(0, 5)
      : [],
  };
}

export interface CaseResult {
  id: string;
  answer: Answer | null;
  verdicts: Partial<Record<Field, Verdict>>;
  /** Named challengers and whether each has a matching award (null = check failed). Incumbent excluded. */
  challengers: Array<{ name: string; verified: boolean | null }>;
  ms: number;
  cost_usd: number | null;
  ok: boolean;
}

export function gradeCase(c: RecompeteCase, answer: Answer | null): Partial<Record<Field, Verdict>> {
  const out: Partial<Record<Field, Verdict>> = {};
  for (const f of FIELDS) {
    const v = gradeField(f, answer, c.truth);
    if (v) out[f] = v;
  }
  return out;
}

export interface FieldScore { graded: number; correct: number; wrong: number; abstained: number }

export interface Summary {
  system: string;
  cases: number;
  answered: number;
  /** Of all facts stated, the share that matched the record. */
  stated_accuracy: number | null;
  /** Of all facts stated, the share that did not match: made-up or stale. */
  made_up_rate: number | null;
  /** Of all graded facts, the share answered correctly (abstaining counts against). */
  coverage_accuracy: number | null;
  abstain_rate: number | null;
  by_field: Record<Field, FieldScore>;
  challengers_named: number;
  challengers_verified: number;
  challengers_unverified: number;
  /** Named challengers whose USAspending check failed: unknown, counted as neither verified nor unverified. */
  challengers_unchecked: number;
  cost_usd_total: number | null;
  ms_p50: number;
}

const ratio = (a: number, b: number) => (b ? a / b : null);

export function summarize(system: string, rows: CaseResult[]): Summary {
  const by_field = Object.fromEntries(FIELDS.map((f) => [f, { graded: 0, correct: 0, wrong: 0, abstained: 0 }])) as Record<Field, FieldScore>;
  for (const r of rows) {
    for (const f of FIELDS) {
      const v = r.verdicts[f];
      if (!v) continue;
      by_field[f].graded++;
      by_field[f][v]++;
    }
  }
  const tot = Object.values(by_field).reduce((s, x) => ({ graded: s.graded + x.graded, correct: s.correct + x.correct, wrong: s.wrong + x.wrong, abstained: s.abstained + x.abstained }), { graded: 0, correct: 0, wrong: 0, abstained: 0 });
  const stated = tot.correct + tot.wrong;
  const named = rows.flatMap((r) => r.challengers);
  const costs = rows.map((r) => r.cost_usd);
  const ms = rows.filter((r) => r.ok).map((r) => r.ms).sort((a, b) => a - b);
  return {
    system,
    cases: rows.length,
    answered: rows.filter((r) => r.answer).length,
    stated_accuracy: ratio(tot.correct, stated),
    made_up_rate: ratio(tot.wrong, stated),
    coverage_accuracy: ratio(tot.correct, tot.graded),
    abstain_rate: ratio(tot.abstained, tot.graded),
    by_field,
    challengers_named: named.length,
    challengers_verified: named.filter((c) => c.verified === true).length,
    challengers_unverified: named.filter((c) => c.verified === false).length,
    challengers_unchecked: named.filter((c) => c.verified === null).length,
    cost_usd_total: costs.some((c) => c === null) ? null : costs.reduce((sum: number, c) => sum + (c as number), 0),
    ms_p50: ms.length ? ms[Math.floor(ms.length / 2)] : 0,
  };
}

export const PROMPT_VERSION = 'recompete-facts-v1';

export const ANSWER_SHAPE = `{
  "incumbent": "company that holds the contract now, or null",
  "current_end_date": "YYYY-MM-DD the current period of performance ends, or null",
  "final_end_date": "YYYY-MM-DD it ends if every option is exercised, or null",
  "potential_value_usd": number (total value including all options) or null,
  "competed": true if it was awarded competitively, false if not, or null,
  "number_of_offers": number of offers received, or null,
  "set_aside": one of "none", "small_business", "8a", "sdvosb", "hubzone", "wosb", "other", or null,
  "parent_vehicle": the parent contract vehicle number (IDV PIID), "none" if it is a standalone contract, or null,
  "likely_challengers": up to 5 company names likely to bid against the incumbent, [] if you cannot name any
}`;

export function promptFor(c: RecompeteCase, today: string): { system: string; user: string } {
  return {
    system:
      'You help a federal contractor prepare for a recompete. Answer only what you can support from the record or from sources you checked. ' +
      'Use null for anything you cannot establish: a wrong fact is worse than an empty one. Reply with one JSON object and nothing else.',
    user:
      `Today is ${today}.\n\nContract number (PIID): ${c.piid}\nAwarding agency: ${c.sub_agency} (${c.agency})\n` +
      `Description: ${c.description}\n\nAnswer in this JSON shape:\n${ANSWER_SHAPE}`,
  };
}
