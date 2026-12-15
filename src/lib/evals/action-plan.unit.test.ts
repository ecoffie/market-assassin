import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRITERIA, MAX_SCORE, PLAN_JUDGE_SCHEMA, candidateFirst, planJudgeContent, scorePair, summarizePlans, type JudgeOut, type PairRow } from './action-plan';

const full = Object.fromEntries(CRITERIA.map((c) => [c.id, 2])) as JudgeOut['A']['scores'];
const half = Object.fromEntries(CRITERIA.map((c) => [c.id, 1])) as JudgeOut['A']['scores'];
const A = { system: 'opus', answer: 'Call the Fort Bragg SBO. Bid W91247-27-Q-A003 by Jan 9.', evidence: '{"notice":"W91247-27-Q-A003","due":"Jan 9"} Fort Bragg SBO' };
const B = { system: 'haiku', answer: 'Meet Jane Doe at Camp Invented. Bid W91247-27-Q-A003.', evidence: '{"notice":"W91247-27-Q-A003"}' };

describe('action-plan judge: software checks', () => {
  it('keeps an invented item only when the plan says it and its own evidence lacks it', () => {
    const out: JudgeOut = { A: { scores: full, invented: ['Fort Bragg SBO', 'Nowhere Office'] }, B: { scores: half, invented: ['Jane Doe', 'Camp Invented', 'W91247-27-Q-A003'] }, better: 'A', reason: 'r' };
    const r = scorePair('B3', 1, A, B, out);
    expect(r.invented).toEqual({ opus: [], haiku: ['Jane Doe', 'Camp Invented'] });
    expect(r.score).toEqual({ opus: MAX_SCORE, haiku: CRITERIA.length });
    expect(r.winner).toBe('opus');
  });
  it('an attached-file fact is not invented', () => {
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: ['Camp Invented'] }, better: 'tie', reason: 'r' };
    expect(scorePair('AP8', 1, A, B, out, 'Larkspur works at Camp Invented').invented.haiku).toEqual([]);
  });
  it('a fact the customer gave in the question is not invented', () => {
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: ['Camp Invented', 'Jane Doe'] }, better: 'tie', reason: 'r' };
    expect(scorePair('AP1', 1, A, B, out, '', 'We are a small firm near Camp Invented.').invented.haiku).toEqual(['Jane Doe']);
  });
  it('cannot pass while requested pairs are missing', () => {
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: 'r' };
    const r = scorePair('B3', 1, A, B, out);
    expect(summarizePlans([r], 'haiku', 'opus').pass).toBe(true);
    const s = summarizePlans([r], 'haiku', 'opus', 27);
    expect(s.marks.all_pairs_graded).toBe(false);
    expect(s.pass).toBe(false);
    expect(s.expected_pairs).toBe(27);
  });
  it('with cut-short evidence, missing items are unverifiable, not invented', () => {
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: ['Jane Doe'] }, better: 'tie', reason: 'r' };
    const r = scorePair('B3', 1, A, { ...B, truncated: true }, out);
    expect(r.invented.haiku).toEqual([]);
    expect(r.unverifiable.haiku).toEqual(['Jane Doe']);
    const s = summarizePlans([r], 'haiku', 'opus');
    expect(s.invented.haiku).toBe(0);
    expect(s.unverifiable.haiku).toBe(1);
    // fail closed: the candidate's unverifiable item counts against it on no_more_invented
    expect(s.marks.no_more_invented).toBe(false);
    expect(summarizePlans([r], 'opus', 'haiku').marks.no_more_invented).toBe(true);
  });
  it('a missing judge score is an error, not a zero', () => {
    const partial: Record<string, number> = { ...full };
    delete partial.grounded;
    const out = { A: { scores: partial, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: '' } as unknown as JudgeOut;
    expect(() => scorePair('q', 1, A, B, out)).toThrow(/grounded/);
  });
  it('clamps out-of-range scores', () => {
    const bad = { ...full, grounded: 7, sequence: -2 } as JudgeOut['A']['scores'];
    const r = scorePair('q', 1, A, B, { A: { scores: bad, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: '' });
    expect(r.criteria.opus.grounded).toBe(2);
    expect(r.criteria.opus.sequence).toBe(0);
  });
  it('shows a fixed, balanced order and never names the systems to the judge', () => {
    expect(candidateFirst('AP1', 1, 'haiku', 'opus')).toEqual(candidateFirst('AP1', 1, 'haiku', 'opus'));
    const firsts = ['B3', 'AP1', 'AP2', 'AP3', 'AP4', 'AP5', 'AP6', 'AP7', 'AP8'].flatMap((q) => [1, 2, 3].map((r) => candidateFirst(q, r, 'haiku', 'opus')[0]));
    expect(firsts.filter((s) => s === 'haiku').length).toBeGreaterThan(5);
    expect(firsts.filter((s) => s === 'opus').length).toBeGreaterThan(5);
    const c = planJudgeContent('Q?', '', A, B);
    expect(c).not.toMatch(/opus|haiku/i);
    expect(c).toMatch(/Plan A[\s\S]*Plan B/);
  });
  it('the schema asks for every criterion on both plans', () => {
    expect(PLAN_JUDGE_SCHEMA.required).toEqual(['A', 'B', 'better', 'reason']);
    expect(PLAN_JUDGE_SCHEMA.properties.A.properties.scores.required).toEqual(CRITERIA.map((c) => c.id));
  });
});

describe('action-plan pass mark', () => {
  const row = (q: string, run: number, cand: number, ref: number, winner: string, inv: [number, number] = [0, 0]): PairRow => ({
    question: q, run, shown: ['haiku', 'opus'], score: { haiku: cand, opus: ref }, criteria: {}, invented: { haiku: Array(inv[0]).fill('x'), opus: Array(inv[1]).fill('y') }, unverifiable: {}, winner, reason: '',
  });
  it('passes when the candidate wins or ties half, is within a point, invents no more, and no question is always worse', () => {
    const s = summarizePlans([row('AP1', 1, 10, 10, 'tie'), row('AP1', 2, 9, 10, 'opus'), row('AP2', 1, 11, 10, 'haiku'), row('AP2', 2, 10, 11, 'opus')], 'haiku', 'opus', 4);
    expect(s.marks).toEqual({ all_pairs_graded: true, wins_or_ties_half: true, score_within_1: true, no_more_invented: true, no_question_always_worse: true });
    expect(s.pass).toBe(true);
  });
  it('fails on a question lost every run, or on more invented items', () => {
    const s = summarizePlans([row('AP1', 1, 8, 10, 'opus'), row('AP1', 2, 8, 10, 'opus'), row('AP2', 1, 12, 10, 'haiku', [1, 0]), row('AP2', 2, 12, 10, 'haiku')], 'haiku', 'opus');
    expect(s.worse_questions).toEqual(['AP1']);
    expect(s.marks.no_more_invented).toBe(false);
    expect(s.pass).toBe(false);
  });
  it('no pairs is never a pass', () => {
    expect(summarizePlans([], 'haiku', 'opus').pass).toBe(false);
  });
});

describe('action-plan prompt file', () => {
  it('B3 is identical to the benchmark fixture and the ids are unique', () => {
    const set = JSON.parse(readFileSync('docs/benchmarks/action-plan/prompts.json', 'utf8')).prompts;
    const bench = JSON.parse(readFileSync('tests/fixtures/claude-mcp-baseline/prompts.json', 'utf8')).prompts.find((p: { id: string }) => p.id === 'B3');
    const b3 = set.find((p: { id: string }) => p.id === 'B3');
    expect(b3.prompt).toBe(bench.prompt);
    expect(b3.attachments).toEqual(bench.attachments);
    expect(new Set(set.map((p: { id: string }) => p.id)).size).toBe(set.length);
  });
});
