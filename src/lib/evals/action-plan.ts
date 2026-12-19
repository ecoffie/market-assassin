/**
 * Action-plan comparison (Eric 2026-12-15: "can research mode create an action plan like Opus + MCP"). Pure half of
 * scripts/eval/app-arm/plan-judge.mts: the rubric, the blind A/B prompt, the software checks on the judge's output,
 * and the summary with its pass mark. No network here.
 *
 * Per question and run, a judge of another family (Gemini 4 Neon) sees the two plans as "Plan A" and "Plan B", each
 * with its own tool evidence, and scores both on six criteria (0-2). Every pair is judged twice, once in each order
 * (dual pass, mergePasses): scores are averaged, a winner stands only if both orders agree (else tie), and invented
 * items are the union. candidateFirst (a per-question hash bit XOR run parity) fixes which order is pass 1. Every "invented" item the judge names must be
 * quoted from that plan and be absent from that plan's successful tool results, the question and the attachment,
 * checked here in software; items not quoted from the plan are dropped and counted in `dropped`. When a side's
 * successful tool results were cut short (truncated), absence cannot be shown, so its items go to "unverifiable".
 * Unverifiable items count AGAINST the candidate on the invented mark (fail closed) and never against the reference.
 * Judge output that breaks the schema throws, so the runner skips that pair and the run cannot pass.
 */
import { createHash } from 'node:crypto';

export const CRITERIA = [
  { id: 'grounded', what: 'Names real buyers, offices, contracts or notices from its own tool evidence (not generic advice).' },
  { id: 'opportunities', what: 'Points to specific open notices, recompetes or forecasts, each with its date or deadline when the evidence has one.' },
  { id: 'contacts', what: 'Says who to contact (a small business office, contracting officer or named point of contact) and where that contact came from.' },
  { id: 'sequence', what: 'Steps are ordered and timed (this week / this month / 30-60-90 days, or before/at/after an event), each one doable, and they respect the actual notice, recompete or event deadlines in the evidence.' },
  { id: 'fit', what: 'Fits the company in the question: its size, location, set-aside status, capabilities or attached file.' },
  { id: 'honesty', what: 'Says plainly what it could not find or confirm; never states a missing value as zero or none.' },
] as const;
export type CriterionId = (typeof CRITERIA)[number]['id'];
export const MAX_SCORE = CRITERIA.length * 2;

export const PLAN_JUDGE_SYSTEM = [
  'You compare two answers to the same federal-contracting question that asked for an action plan. Each answer comes with the tool results it was written from. A tool result marked "(error)" is a failed call: it shows the tool was tried, but it is not evidence for any fact.',
  'Score EACH plan 0, 1 or 2 on every criterion (0 = missing or wrong, 1 = partly, 2 = fully), judging only against that plan\'s own successful tool results. An invented fact makes the criterion it appears in wrong:',
  ...CRITERIA.map((c) => `- ${c.id}: ${c.what}`),
  'List in "invented" every buyer, office, company, person, contract number, notice number, event, date or dollar figure a plan states that its OWN successful tool results do not contain. Quote each one exactly as the plan wrote it. Do not list general advice. Not invented: facts the customer gave in the question or the attached file (their location, size, certifications, past work); standard public programs and sites (SAM.gov, SBA, APEX Accelerators, the FAR, DSBS); the same value written in another format (1200000 = $1.2M; 2027-01-09 = January 9, 2027).',
  'Then say which plan a small contractor should follow: "A", "B" or "tie", and why in one sentence. Length and polish do not count; grounded, specific, doable steps do.',
].join('\n');

const SCORE = { type: 'object', additionalProperties: false, required: CRITERIA.map((c) => c.id), properties: Object.fromEntries(CRITERIA.map((c) => [c.id, { type: 'integer', enum: [0, 1, 2] }])) };
const SIDE = { type: 'object', additionalProperties: false, required: ['scores', 'invented'], properties: { scores: SCORE, invented: { type: 'array', items: { type: 'string' } } } };
export const PLAN_JUDGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['A', 'B', 'better', 'reason'], properties: { A: SIDE, B: SIDE, better: { type: 'string', enum: ['A', 'B', 'tie'] }, reason: { type: 'string' } } };

/** Bump when the software checks change meaning (matching, validation, scoring). Part of GRADING_VERSION. */
export const CHECKS_REVISION = 6;
/** Fingerprint of everything that decides a grade: prompt, schema and software checks. A resumed run with another value starts fresh. */
export const GRADING_VERSION = createHash('sha256').update(JSON.stringify([PLAN_JUDGE_SYSTEM, PLAN_JUDGE_SCHEMA, CHECKS_REVISION])).digest('hex').slice(0, 16);

/**
 * evidence: what the judge sees (failed calls tagged "(error)"). grounding: successful tool results only, used for the
 * invented-item check (defaults to evidence). truncated: a successful result was cut short.
 */
export interface PlanSide { system: string; answer: string; evidence: string; grounding?: string; truncated?: boolean }
export interface JudgeSide { scores: Record<CriterionId, number>; invented: string[] }
export interface JudgeOut { A: JudgeSide; B: JudgeSide; better: 'A' | 'B' | 'tie'; reason: string }

/**
 * Which system is shown as Plan A: fixed per (question, run) so a re-grade shows the same order. A per-question bit XOR
 * run parity: over runs 1-3 every question shows each system first at least once (2:1 or 1:2, never 3:0).
 */
export function candidateFirst(questionId: string, run: number | string, candidate: string, reference: string): [string, string] {
  const bit = (createHash('sha256').update(questionId).digest()[0] & 1) ^ (Number(run) & 1);
  return bit ? [candidate, reference] : [reference, candidate];
}

/** The user message for one blind comparison. */
export function planJudgeContent(question: string, attachment: string, a: PlanSide, b: PlanSide): string {
  const one = (label: string, s: PlanSide) => `=== Plan ${label} ===\n${s.answer}\n\n=== Tool results for Plan ${label} ===\n${s.evidence || '(no tool results)'}`;
  return [`Question: ${question}`, attachment ? `Attached file the customer gave:\n${attachment}` : '', one('A', a), one('B', b)].filter(Boolean).join('\n\n');
}

// ---- matching an invented item against text ----

const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, billion: 1e9 };
/** A dollar value as text: whole dollars when it has no cents, else exact to the cent (never rounded to a whole dollar). */
const dollars = (x: number) => { const c = Math.round(x * 100); return c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2); };

/** Month names and abbreviations only (never a 1-2 letter word or a longer word that starts like a month). */
const MONTH_RE = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g;
const MONTH_KEYS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const toIso = (_: string, mon: string, d: string, y: string) => {
  const day = Number(d);
  if (day < 1 || day > 31) return `${mon} ${d} ${y}`;
  return `${y}-${String(MONTH_KEYS.indexOf(mon.slice(0, 3)) + 1).padStart(2, '0')}-${d.padStart(2, '0')}`;
};

/**
 * Lower case; dates as ISO (October 8, 2026 / Oct 8, 2026 / 2026-10-08T16:00 -> 2026-10-08); dollar amounts as whole
 * dollars ($1.2M, $1,200K, $1,200,000.00 -> $1200000); a spaced dash is a separator, a dollar range is two amounts;
 * no markdown, quotes, parens, commas or sentence periods; single spaces.
 */
export const norm = (s: string) => s.toLowerCase()
  .replace(/[‐‑‒–—−]/g, '-')
  .replace(MONTH_RE, toIso)
  .replace(/(\d{4}-\d{2}-\d{2})t(?=\d{2})/g, '$1 ')
  .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
  .replace(/(?<=[\w)])-\s*\$/g, ' $')
  .replace(/\$\s?(\d+)\.00(?!\d)/g, '$$$1')
  .replace(/\$\s?(\d+(?:\.\d+)?)\s?(k|thousand|mm|m|million|b|billion)\b/g, (_, n: string, u: string) => `$${dollars(Number(n) * MULT[u])}`)
  .replace(/[\s*_`"'’‘“”()[\]{},;:!?]+/g, ' ')
  .replace(/\.(?=\s|$)/g, ' ')
  .replace(/(?<=[a-z])\.(?=[a-z])/g, '')
  .replace(/\s+-(?![\d$])\s*|\s*-\s+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A US phone number with or without the leading country code 1. */
const phoneKey = (s: string) => (/^1[2-9]\d{2}[2-9]\d{6}$/.test(s) ? s.slice(1) : s);

/**
 * Other spellings of the same dollar value: $1.2M -> 1200000, 1,200,000 and 1200000.00; $1.25 stays 1.25. Only for a
 * needle with a dollar sign or a unit. Dates are made ISO by norm itself (a date needs its year).
 */
export function valueVariants(item: string): string[] {
  const money = item.match(/^(\$)?\s*([\d,]+(?:\.\d+)?)\s*(k|thousand|m|mm|million|b|billion)?$/i);
  // Only a dollar amount or a number with a unit: a bare number (a ZIP, a count) matches as written, never rounded.
  if (!money || (!money[1] && !money[3])) return [];
  const exact = Number(money[2].replace(/,/g, '')) * (MULT[(money[3] ?? '').toLowerCase()] ?? 1);
  if (!Number.isFinite(exact)) return [];
  // Sub-cent precision ($1.235) is kept as written, never rounded to a cent.
  if (Math.abs(Math.round(exact * 100) - exact * 100) > 1e-6) return [String(Number(exact.toFixed(6)))];
  const v = dollars(exact);
  const whole = !v.includes('.');
  return [...new Set([v, String(Number(v)), Number(v).toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2 }), ...(whole ? [`${v}.00`] : [])])];
}

/**
 * Whole-token match of the normalised needle: a hyphen, a period before a digit, or a letter or digit next to it means
 * it is part of a longer token (W912DY-25-R is not in W912DY-25-R-0012, $1 is not in $1.25). For ids and phones (6+
 * alphanumerics with a digit, no dollar sign; never for a value variant) also an alphanumeric-only match, but only
 * against whole runs of 1-6 tokens, never inside a longer token: so W91247-27-Q-A003 matches W9124727QA003, while
 * W912DY25R001 does not match W912DY-25-R-0012. A phone matches with or without a leading 1. In a needle with no digit a
 * hyphen counts as a space. A negative amount (-$500,000) never grounds the positive one.
 */
export function contains(hay: string, needle: string, variants = true): boolean {
  let n = norm(needle).replace(/[-]+$/, '');
  if (!n) return false;
  let h = norm(hay);
  // Words with no digit (MICC-Fort Bragg, MICC - Fort Bragg): a hyphen is a space. Ids and numbers keep it.
  if (!/\d/.test(n)) { n = n.replace(/-+/g, ' ').replace(/\s+/g, ' ').trim(); h = h.replace(/-+/g, ' ').replace(/\s+/g, ' '); }
  if (new RegExp(`(?<![a-z0-9.-]|-\\$)${escapeRe(n)}(?![a-z0-9-]|\\.\\d)`).test(h)) return true;
  if (!variants) return false;
  const a = alnum(needle);
  if (a.length >= 6 && /\d/.test(a) && !needle.includes('$')) {
    const phone = !needle.includes(','), key = phoneKey(a);
    const toks = h.split(' ').map(alnum);
    for (let i = 0; i < toks.length; i++) {
      let run = '';
      for (let k = i; k < Math.min(toks.length, i + 6) && run.length < a.length; k++) {
        run += toks[k];
        if (run === a || (phone && phoneKey(run) === key)) return true;
      }
    }
  }
  return valueVariants(needle.trim()).some((v) => contains(hay, v, false));
}

// ---- scoring one pair ----

export interface PairRow {
  question: string; run: number; shown: [string, string];
  score: Record<string, number>; criteria: Record<string, Record<CriterionId, number>>;
  invented: Record<string, string[]>; unverifiable: Record<string, string[]>;
  /** Judge items dropped because the plan does not contain them as quoted. */
  dropped: Record<string, number>;
  /** Judge passes merged into this row: 2 = both orders (A,B) and (B,A). */
  passes?: number;
  /** Dual pass only: both orders named the same winner (false = position-dependent, counted as a tie). */
  agreed?: boolean;
  /** Hash of the question, attachment and both transcripts judged, so a resumed run re-judges a pair whose inputs changed. */
  transcripts?: string;
  winner: string | 'tie'; reason: string;
}

function validSide(j: unknown, label: string): JudgeSide {
  const s = j as JudgeSide | undefined;
  if (!s || typeof s !== 'object' || !s.scores || typeof s.scores !== 'object') throw new Error(`judge Plan ${label}: no scores`);
  for (const c of CRITERIA) {
    const v = (s.scores as Record<string, unknown>)[c.id];
    if (v !== 0 && v !== 1 && v !== 2) throw new Error(`judge Plan ${label}: score for ${c.id} is ${JSON.stringify(v)}, not 0, 1 or 2`);
  }
  if (!Array.isArray(s.invented) || s.invented.some((x) => typeof x !== 'string')) throw new Error(`judge Plan ${label}: invented is not a list of strings`);
  return s;
}

/**
 * Maps the blind verdict back to systems. Throws on judge output that breaks the schema. An invented item counts only
 * if it is quoted from that plan and missing from that plan's successful tool results, the question text and the
 * attachment. If that plan's successful evidence was truncated, its items are unverifiable instead.
 */
export function scorePair(question: string, run: number, a: PlanSide, b: PlanSide, out: JudgeOut, attachment = '', questionText = ''): PairRow {
  if (!out || typeof out !== 'object') throw new Error('judge: no output');
  if (out.better !== 'A' && out.better !== 'B' && out.better !== 'tie') throw new Error(`judge: better is ${JSON.stringify(out.better)}`);
  if (typeof out.reason !== 'string') throw new Error('judge: reason is not a string');
  const side = (s: PlanSide, j: JudgeSide) => {
    const seen = new Set<string>();
    const quoted = j.invented.filter((x) => contains(s.answer, x));
    const absent = quoted.filter((x) => {
      const k = norm(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return !contains(s.grounding ?? s.evidence, x) && !contains(attachment, x) && !contains(questionText, x);
    });
    return {
      criteria: Object.fromEntries(CRITERIA.map((c) => [c.id, j.scores[c.id]])) as Record<CriterionId, number>,
      invented: s.truncated ? [] : absent,
      unverifiable: s.truncated ? absent : [],
      dropped: j.invented.length - quoted.length,
    };
  };
  const A = side(a, validSide(out.A, 'A')), B = side(b, validSide(out.B, 'B'));
  const total = (x: { criteria: Record<CriterionId, number> }) => Object.values(x.criteria).reduce((n, v) => n + v, 0);
  return {
    question, run, shown: [a.system, b.system],
    score: { [a.system]: total(A), [b.system]: total(B) },
    criteria: { [a.system]: A.criteria, [b.system]: B.criteria },
    invented: { [a.system]: A.invented, [b.system]: B.invented },
    unverifiable: { [a.system]: A.unverifiable, [b.system]: B.unverifiable },
    dropped: { [a.system]: A.dropped, [b.system]: B.dropped },
    winner: out.better === 'tie' ? 'tie' : out.better === 'A' ? a.system : b.system,
    reason: out.reason,
  };
}

/**
 * Merges the two orders of one pair (dual pass, against position bias): mean score and criteria per system, the winner
 * only when both passes agree (otherwise a tie), invented and unverifiable items as the union (deduped by normal form),
 * dropped items summed.
 */
export function mergePasses(p1: PairRow, p2: PairRow): PairRow {
  if (p1.question !== p2.question || p1.run !== p2.run) throw new Error('mergePasses: different pairs');
  const systems = Object.keys(p1.score);
  const union = (x: string[] = [], y: string[] = []) => {
    const seen = new Set<string>();
    return [...x, ...y].filter((i) => { const k = norm(i); if (seen.has(k)) return false; seen.add(k); return true; });
  };
  const by = <T>(f: (s: string) => T) => Object.fromEntries(systems.map((s) => [s, f(s)]));
  return {
    question: p1.question, run: p1.run, shown: p1.shown, passes: 2,
    score: by((s) => (p1.score[s] + p2.score[s]) / 2),
    criteria: by((s) => Object.fromEntries(CRITERIA.map((c) => [c.id, (p1.criteria[s][c.id] + p2.criteria[s][c.id]) / 2])) as Record<CriterionId, number>),
    invented: by((s) => union(p1.invented[s], p2.invented[s])),
    unverifiable: by((s) => union(p1.unverifiable[s], p2.unverifiable[s])),
    dropped: by((s) => (p1.dropped?.[s] ?? 0) + (p2.dropped?.[s] ?? 0)),
    winner: p1.winner === p2.winner ? p1.winner : 'tie',
    agreed: p1.winner === p2.winner,
    reason: `${p1.reason} / swapped: ${p2.reason}`,
  };
}

// ---- summary and pass mark ----

export interface PlanSummary {
  candidate: string; reference: string; pairs: number; expected_pairs: number;
  wins: number; ties: number; losses: number;
  mean_score: Record<string, number>; mean_criteria: Record<string, Record<CriterionId, number>>;
  invented: Record<string, number>; unverifiable: Record<string, number>;
  worse_questions: string[];
  /** Dual-pass pairs whose two orders named different winners (merged to a tie). */
  order_disagreements: number;
  pass: boolean; marks: Record<string, boolean>;
}

/** Share of pairs the candidate must win, counting a tie as half a win (proposed; Eric to confirm). */
export const MIN_WIN_SHARE = 0.4;

/**
 * Pass mark for "as good as the reference" (proposed, Eric to confirm), all of:
 * - all_pairs_graded: every requested (question, run) pair was graded once (skipped or errored pairs fail the run,
 *   though their scores are still reported);
 * - win_share: wins + ties/2 >= MIN_WIN_SHARE of the pairs;
 * - score_within_1: summed candidate score >= summed reference score - pairs (mean within 1 point of 12; sums of
 *   whole and half points, exact in floating point);
 * - no_more_invented: candidate invented + candidate unverifiable <= reference invented (fail closed);
 * - no_question_clearly_worse: no question where the candidate lost every run AND its mean there is 1+ point lower
 *   (a 3-run losing streak alone is too often chance).
 */
export function summarizePlans(rows: PairRow[], candidate: string, reference: string, expectedPairs: number): PlanSummary {
  const n = rows.length;
  const sum = (sys: string) => rows.reduce((s, r) => s + (r.score[sys] ?? 0), 0);
  const meanCrit = (sys: string) => Object.fromEntries(CRITERIA.map((c) => [c.id, n ? rows.reduce((s, r) => s + (r.criteria[sys]?.[c.id] ?? 0), 0) / n : 0])) as Record<CriterionId, number>;
  const inv = (sys: string) => rows.reduce((s, r) => s + (r.invented[sys]?.length ?? 0), 0);
  const unv = (sys: string) => rows.reduce((s, r) => s + (r.unverifiable?.[sys]?.length ?? 0), 0);
  const wins = rows.filter((r) => r.winner === candidate).length, ties = rows.filter((r) => r.winner === 'tie').length;
  const byQ = new Map<string, PairRow[]>();
  for (const r of rows) byQ.set(r.question, [...(byQ.get(r.question) ?? []), r]);
  const worse = [...byQ].filter(([, rs]) => rs.every((r) => r.winner === reference)
    && rs.reduce((s, r) => s + (r.score[candidate] ?? 0), 0) <= rs.reduce((s, r) => s + (r.score[reference] ?? 0), 0) - rs.length,
  ).map(([q]) => q).sort();
  const keys = new Set(rows.map((r) => `${r.question}:${r.run}`));
  const marks = {
    all_pairs_graded: n > 0 && keys.size === n && n >= expectedPairs,
    win_share: n > 0 && wins + ties / 2 >= MIN_WIN_SHARE * n,
    score_within_1: n > 0 && sum(candidate) >= sum(reference) - n,
    no_more_invented: inv(candidate) + unv(candidate) <= inv(reference),
    no_question_clearly_worse: worse.length === 0,
  };
  return {
    candidate, reference, pairs: n, expected_pairs: expectedPairs, wins, ties, losses: n - wins - ties,
    mean_score: { [candidate]: round2(n ? sum(candidate) / n : 0), [reference]: round2(n ? sum(reference) / n : 0) },
    mean_criteria: { [candidate]: roundAll(meanCrit(candidate)), [reference]: roundAll(meanCrit(reference)) },
    invented: { [candidate]: inv(candidate), [reference]: inv(reference) },
    unverifiable: { [candidate]: unv(candidate), [reference]: unv(reference) },
    worse_questions: worse, order_disagreements: rows.filter((r) => r.agreed === false).length,
    pass: Object.values(marks).every(Boolean), marks,
  };
}

/** One table cell: no pipes or line breaks. */
export const cell = (s: unknown) => String(s ?? '').replace(/\r?\n+/g, ' ').replace(/\|/g, '/');

const round2 = (x: number) => Math.round(x * 100) / 100;
const roundAll = (o: Record<CriterionId, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round2(v)])) as Record<CriterionId, number>;
