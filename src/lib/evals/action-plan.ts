/**
 * Action-plan comparison (Eric 2026-12-15: "can research mode create an action plan like Opus + MCP"). Pure half of
 * scripts/eval/app-arm/plan-judge.mts: the rubric, the blind A/B prompt, the software checks on the judge's output,
 * and the summary with its pass mark. No network here.
 *
 * Per question and run, a judge of another family (Gemini 4 Neon) sees the two plans as "Plan A" and "Plan B" in an
 * order fixed by a hash of (question, run), each with its own tool evidence, and scores both on six criteria (0-2).
 * Every "invented" item the judge names must be quoted from that plan and be absent from that plan's evidence, the
 * question and the attachment, checked here in software; anything else is dropped, never counted. When a side's tool
 * results were cut short (truncated), absence cannot be shown, so its items go to "unverifiable" and are not counted.
 */
import { createHash } from 'node:crypto';

export const CRITERIA = [
  { id: 'grounded', what: 'Names real buyers, offices, contracts or notices from its own tool evidence (not generic advice).' },
  { id: 'opportunities', what: 'Points to specific open notices, recompetes or forecasts, each with its date or deadline when the evidence has one.' },
  { id: 'contacts', what: 'Says who to contact (a small business office, contracting officer or named point of contact) and where that contact came from.' },
  { id: 'sequence', what: 'Steps are ordered and timed (this week / this month / 30-60-90 days, or before/at/after an event), each one doable.' },
  { id: 'fit', what: 'Fits the company in the question: its size, location, set-aside status, capabilities or attached file.' },
  { id: 'honesty', what: 'Says plainly what it could not find or confirm; never states a missing value as zero or none.' },
] as const;
export type CriterionId = (typeof CRITERIA)[number]['id'];
export const MAX_SCORE = CRITERIA.length * 2;

export const PLAN_JUDGE_SYSTEM = [
  'You compare two answers to the same federal-contracting question that asked for an action plan. Each answer comes with the tool results it was written from.',
  'Score EACH plan 0, 1 or 2 on every criterion (0 = missing or wrong, 1 = partly, 2 = fully), judging only against that plan\'s own tool results:',
  ...CRITERIA.map((c) => `- ${c.id}: ${c.what}`),
  'List in "invented" every buyer, office, company, person, contract number, notice number, event, date or dollar figure a plan states that its OWN tool results do not contain. Quote each one exactly as the plan wrote it. Do not list general advice. Facts the customer gave in the question or the attached file (their location, size, certifications, past work) are not invented.',
  'Then say which plan a small contractor should follow: "A", "B" or "tie", and why in one sentence. Length and polish do not count; grounded, specific, doable steps do.',
].join('\n');

const SCORE = { type: 'object', additionalProperties: false, required: CRITERIA.map((c) => c.id), properties: Object.fromEntries(CRITERIA.map((c) => [c.id, { type: 'integer', enum: [0, 1, 2] }])) };
const SIDE = { type: 'object', additionalProperties: false, required: ['scores', 'invented'], properties: { scores: SCORE, invented: { type: 'array', items: { type: 'string' } } } };
export const PLAN_JUDGE_SCHEMA = { type: 'object', additionalProperties: false, required: ['A', 'B', 'better', 'reason'], properties: { A: SIDE, B: SIDE, better: { type: 'string', enum: ['A', 'B', 'tie'] }, reason: { type: 'string' } } };

/** truncated: some tool result was cut short, so a fact missing from evidence may still have been in the full result. */
export interface PlanSide { system: string; answer: string; evidence: string; truncated?: boolean }
export interface JudgeSide { scores: Record<CriterionId, number>; invented: string[] }
export interface JudgeOut { A: JudgeSide; B: JudgeSide; better: 'A' | 'B' | 'tie'; reason: string }

/** Which system is shown as Plan A: fixed per (question, run) so a re-grade shows the same order, and balanced over runs. */
export function candidateFirst(questionId: string, run: number | string, candidate: string, reference: string): [string, string] {
  const bit = createHash('sha256').update(`${questionId}:${run}`).digest()[0] & 1;
  return bit ? [candidate, reference] : [reference, candidate];
}

/** The user message for one blind comparison. */
export function planJudgeContent(question: string, attachment: string, a: PlanSide, b: PlanSide): string {
  const one = (label: string, s: PlanSide) => `=== Plan ${label} ===\n${s.answer}\n\n=== Tool results for Plan ${label} ===\n${s.evidence || '(no tool results)'}`;
  return [`Question: ${question}`, attachment ? `Attached file the customer gave:\n${attachment}` : '', one('A', a), one('B', b)].filter(Boolean).join('\n\n');
}

const norm = (s: string) => s.toLowerCase().replace(/[\s*_`"'’“”]+/g, ' ').trim();
const contains = (hay: string, needle: string) => !!needle.trim() && norm(hay).includes(norm(needle));

export interface PairRow {
  question: string; run: number; shown: [string, string];
  score: Record<string, number>; criteria: Record<string, Record<CriterionId, number>>;
  invented: Record<string, string[]>; unverifiable: Record<string, string[]>; winner: string | 'tie'; reason: string;
}

/**
 * Maps the blind verdict back to systems. An invented item counts only if it is quoted from that plan and missing from
 * that plan's evidence, the question text and the attachment; anything else the judge listed is dropped. If that plan's
 * evidence was truncated, its remaining items are reported as unverifiable and not counted.
 */
export function scorePair(question: string, run: number, a: PlanSide, b: PlanSide, out: JudgeOut, attachment = '', questionText = ''): PairRow {
  const side = (s: PlanSide, j: JudgeSide) => {
    const absent = [...new Set(j.invented.filter((x) => contains(s.answer, x) && !contains(s.evidence, x) && !contains(attachment, x) && !contains(questionText, x)))];
    return {
      criteria: Object.fromEntries(CRITERIA.map((c) => {
        const v = Number(j.scores?.[c.id]);
        if (!Number.isFinite(v)) throw new Error(`judge gave no score for ${c.id}`);
        return [c.id, Math.max(0, Math.min(2, Math.round(v)))];
      })) as Record<CriterionId, number>,
      invented: s.truncated ? [] : absent,
      unverifiable: s.truncated ? absent : [],
    };
  };
  const A = side(a, out.A), B = side(b, out.B);
  const total = (x: { criteria: Record<CriterionId, number> }) => Object.values(x.criteria).reduce((n, v) => n + v, 0);
  return {
    question, run, shown: [a.system, b.system],
    score: { [a.system]: total(A), [b.system]: total(B) },
    criteria: { [a.system]: A.criteria, [b.system]: B.criteria },
    invented: { [a.system]: A.invented, [b.system]: B.invented },
    unverifiable: { [a.system]: A.unverifiable, [b.system]: B.unverifiable },
    winner: out.better === 'tie' ? 'tie' : out.better === 'A' ? a.system : b.system,
    reason: out.reason,
  };
}

export interface PlanSummary {
  candidate: string; reference: string; pairs: number; expected_pairs: number | null;
  wins: number; ties: number; losses: number;
  mean_score: Record<string, number>; mean_criteria: Record<string, Record<CriterionId, number>>;
  invented: Record<string, number>; unverifiable: Record<string, number>;
  worse_questions: string[];
  pass: boolean; marks: Record<string, boolean>;
}

/**
 * Pass mark for "as good as the reference" (proposed, Eric to confirm): the candidate wins or ties at least half the
 * pairs; its mean score is within 1 point (of 12) of the reference's; it invents no more items in total, counting its
 * own unverifiable items as invented (worst case for the candidate); and no
 * question has the candidate below the reference on every run. A PASS also needs every requested (question, run) pair
 * graded (expectedPairs): a run with skipped or errored pairs still reports its scores but cannot pass.
 */
export function summarizePlans(rows: PairRow[], candidate: string, reference: string, expectedPairs?: number): PlanSummary {
  const n = rows.length;
  const mean = (sys: string) => (n ? rows.reduce((s, r) => s + (r.score[sys] ?? 0), 0) / n : 0);
  const meanCrit = (sys: string) => Object.fromEntries(CRITERIA.map((c) => [c.id, n ? rows.reduce((s, r) => s + (r.criteria[sys]?.[c.id] ?? 0), 0) / n : 0])) as Record<CriterionId, number>;
  const inv = (sys: string) => rows.reduce((s, r) => s + (r.invented[sys]?.length ?? 0), 0);
  const unv = (sys: string) => rows.reduce((s, r) => s + (r.unverifiable?.[sys]?.length ?? 0), 0);
  const wins = rows.filter((r) => r.winner === candidate).length, ties = rows.filter((r) => r.winner === 'tie').length;
  const byQ = new Map<string, PairRow[]>();
  for (const r of rows) byQ.set(r.question, [...(byQ.get(r.question) ?? []), r]);
  const worse = [...byQ].filter(([, rs]) => rs.every((r) => r.winner === reference)).map(([q]) => q).sort();
  const marks = {
    all_pairs_graded: n > 0 && (expectedPairs === undefined || n >= expectedPairs),
    wins_or_ties_half: n > 0 && wins + ties >= n / 2,
    score_within_1: mean(candidate) >= mean(reference) - 1,
    // Fail closed: the candidate's unverifiable items count against it, the reference's do not count against it.
    no_more_invented: inv(candidate) + unv(candidate) <= inv(reference),
    no_question_always_worse: worse.length === 0,
  };
  return {
    candidate, reference, pairs: n, expected_pairs: expectedPairs ?? null, wins, ties, losses: n - wins - ties,
    mean_score: { [candidate]: round2(mean(candidate)), [reference]: round2(mean(reference)) },
    mean_criteria: { [candidate]: roundAll(meanCrit(candidate)), [reference]: roundAll(meanCrit(reference)) },
    invented: { [candidate]: inv(candidate), [reference]: inv(reference) },
    unverifiable: { [candidate]: unv(candidate), [reference]: unv(reference) },
    worse_questions: worse, pass: Object.values(marks).every(Boolean), marks,
  };
}

const round2 = (x: number) => Math.round(x * 100) / 100;
const roundAll = (o: Record<CriterionId, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, round2(v)])) as Record<CriterionId, number>;
