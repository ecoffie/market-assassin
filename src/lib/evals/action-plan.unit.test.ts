import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CRITERIA, MAX_SCORE, PLAN_JUDGE_SCHEMA, candidateFirst, cell, contains, mergePasses, planJudgeContent, scorePair, summarizePlans, type JudgeOut, type PairRow } from './action-plan';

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
    expect(summarizePlans([r], 'haiku', 'opus', 1).pass).toBe(true);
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
    const s = summarizePlans([r], 'haiku', 'opus', 1);
    expect(s.invented.haiku).toBe(0);
    expect(s.unverifiable.haiku).toBe(1);
    // fail closed: the candidate's unverifiable item counts against it on no_more_invented
    expect(s.marks.no_more_invented).toBe(false);
    expect(summarizePlans([r], 'opus', 'haiku', 1).marks.no_more_invented).toBe(true);
  });
  it('a missing judge score is an error, not a zero', () => {
    const partial: Record<string, number> = { ...full };
    delete partial.grounded;
    const out = { A: { scores: partial, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: '' } as unknown as JudgeOut;
    expect(() => scorePair('q', 1, A, B, out)).toThrow(/grounded/);
    for (const bad of [null, '', '2', false]) {
      const o = { A: { scores: { ...full, grounded: bad }, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: '' } as unknown as JudgeOut;
      expect(() => scorePair('q', 1, A, B, o)).toThrow(/grounded/);
    }
  });
  it('malformed judge output throws instead of picking a winner', () => {
    const ok = { A: { scores: full, invented: [] }, B: { scores: full, invented: [] }, reason: 'r' };
    for (const better of ['Plan A', undefined, 'neither']) expect(() => scorePair('q', 1, A, B, { ...ok, better } as unknown as JudgeOut)).toThrow(/better/);
    expect(() => scorePair('q', 1, A, B, { ...ok, better: 'A', reason: 3 } as unknown as JudgeOut)).toThrow(/reason/);
    expect(() => scorePair('q', 1, A, B, { ...ok, better: 'A', B: { scores: full, invented: 'x' } } as unknown as JudgeOut)).toThrow(/invented/);
    expect(() => scorePair('q', 1, A, B, { ...ok, better: 'A', A: undefined } as unknown as JudgeOut)).toThrow(/Plan A/);
  });
  it('a failed tool call is never grounding, and a cut-short failed call does not make the plan unverifiable', () => {
    const plan = { system: 'haiku', answer: 'Call Jane Doe.', evidence: '[x] (error) Jane Doe', grounding: '', truncated: false };
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: ['Jane Doe'] }, better: 'A', reason: 'r' };
    expect(scorePair('q', 1, A, plan, out).invented.haiku).toEqual(['Jane Doe']);
  });
  it('dedupes by normal form and counts judge items not quoted from the plan', () => {
    const out: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: full, invented: ['Jane Doe', 'jane doe', 'Jane Doe.', 'Bob Roe'] }, better: 'A', reason: 'r' };
    const r = scorePair('q', 1, A, B, out);
    expect(r.invented.haiku).toEqual(['Jane Doe']);
    expect(r.dropped.haiku).toBe(1);
  });
  it('matches the same value written another way, but not a longer number', () => {
    expect(contains('{"amount":1200000}', '$1.2M')).toBe(true);
    expect(contains('about $1.2 million', '$1.2M')).toBe(true);
    expect(contains('$640,000', '$640K')).toBe(true);
    expect(contains('"due":"2031-01-09"', 'January 9, 2031')).toBe(true);
    expect(contains('W9124727QA003', 'W91247-27-Q-A003')).toBe(true);
    expect(contains('9103961234', '(910) 396-1234')).toBe(true);
    expect(contains('MICC – Fort Bragg', 'MICC-Fort Bragg')).toBe(true);
    expect(contains('US Army', 'U.S. Army')).toBe(true);
    expect(contains('$500,000', '$500')).toBe(false);
    expect(contains('Award value $1,500,000 to Acme', '$500,000')).toBe(false);
    expect(contains('Ceiling $2,500,000', '$500,000')).toBe(false);
    expect(contains('notice W912DY-25-R-0012', 'W912DY25R001')).toBe(false);
    expect(contains('{"amount":1500000}', '$500,000')).toBe(false);
    expect(contains('{"amount":12000000}', '$1.2M')).toBe(false);
    expect(contains('{"amount":500000}', '$500,000')).toBe(true);
    expect(contains('notice W912DY-25-R-0012', 'W912DY25R0012')).toBe(true);
    expect(contains('call 910-396-1234 today', '(910) 396-1234')).toBe(true);
    expect(contains('call 1910-396-12345', '(910) 396-1234')).toBe(false);
    expect(contains('Fort Bragg SBO', 'Nowhere Office')).toBe(false);
  });
  it('dates match in every direction and format (Neon 88ba7db92 #1)', () => {
    const iso = '"responseDeadLine":"2031-10-08T16:00:00+00:00"';
    expect(contains(iso, 'October 8, 2031')).toBe(true);
    expect(contains(iso, 'Oct 8, 2031')).toBe(true);
    expect(contains(iso, '2031-10-08')).toBe(true);
    expect(contains('due October 8, 2031', '2031-10-08')).toBe(true);
    expect(contains('due October 8, 2031', 'Oct. 8, 2031')).toBe(true);
    expect(contains('due Sept 8, 2031', 'September 8, 2031')).toBe(true);
    expect(contains('Jan 9, 2031', 'January 9, 2031')).toBe(true);
    expect(contains('January 9, 2031', 'Jan 9, 2031')).toBe(true);
    expect(contains(iso, 'October 9, 2031')).toBe(false);
    expect(contains('due 2031-10-08', '2031-10')).toBe(false);
  });
  it('a dollar needle never reaches the id fallback (Neon 88ba7db92 #2)', () => {
    expect(contains('FY 2031-01 report', '$203,101')).toBe(false);
    expect(contains('qty 1200.000 kg', '$1.2M')).toBe(false);
  });
  it('a hyphen or a decimal point never ends a token (Neon 88ba7db92 #3)', () => {
    expect(contains('notice W912DY-25-R-0012', 'W912DY-25-R')).toBe(false);
    expect(contains('notice W912DY-25-R-0012', '25-R-0012')).toBe(false);
    expect(contains('Price is $1.25', '$1')).toBe(false);
    expect(contains('FAR 52.219-8', '$52')).toBe(false);
    expect(contains('due 2031-01-09', '$2031')).toBe(false);
    expect(contains('notice W912DY-25-R-0012.', 'W912DY-25-R-0012')).toBe(true);
    expect(contains('Price is $1,000.00 per unit', '$1,000')).toBe(true);
    expect(contains('range $1M-$2M', '$2M')).toBe(true);
    expect(contains('range $1M-$2M', '$1M')).toBe(true);
    expect(contains('MICC - Fort Bragg-area', 'Fort Bragg')).toBe(true);
  });
  it('only real month names make a date, and $1,200K is $1.2M (Neon 88ba7db92 #4, #5)', () => {
    expect(contains('2031-04-09', 'A 9, 2031')).toBe(false);
    expect(contains('2031-03-09', 'Marching 9, 2031')).toBe(false);
    expect(contains('$1,200K', '$1.2M')).toBe(true);
    expect(contains('$1,200,000', '$1,200K')).toBe(true);
  });
  it('cents are never rounded away (Codex P2 at 0e9126791)', () => {
    expect(contains('{"price":1}', '$1.25')).toBe(false);
    expect(contains('{"price":1.25}', '$1.25')).toBe(true);
    expect(contains('{"amount":1234.5}', '$1.2345K')).toBe(true);
    expect(contains('{"amount":1235}', '$1.2345K')).toBe(false);
    expect(contains('total 1,234.50', '$1,234.50')).toBe(true);
  });
  it('a phone matches with or without the leading 1', () => {
    expect(contains('call 1-910-396-1234', '(910) 396-1234')).toBe(true);
    expect(contains('call (910) 396-1234', '1-910-396-1234')).toBe(true);
    expect(contains('call 1-910-396-1235', '(910) 396-1234')).toBe(false);
  });
  it('Neon 50455a150 notes: .00 amounts, bare numbers, phone shape, hyphens, unary minus', () => {
    // 1. Whole-dollar amounts written with .00 in evidence still ground a dollar needle.
    expect(contains('{"award_amount":"1200000.00"}', '$1.2M')).toBe(true);
    expect(contains('reach 350000.00.', '$350,000')).toBe(true);
    expect(contains('reach 350000.00.', '$350,000.00')).toBe(true);
    expect(contains('qty 1200.000 kg', '$1.2M')).toBe(false);
    // 2. A bare number (no $ and no unit) is never re-spelled or rounded; sub-cent dollars stay exact.
    expect(contains('1731 Main St', '01731')).toBe(false);
    expect(contains('{"count": 1}', '1.004')).toBe(false);
    expect(contains('{"price": 1.24}', '$1.235')).toBe(false);
    expect(contains('{"price": 1.235}', '$1.235')).toBe(true);
    // 3. Only a NANP-shaped 11-digit number drops its leading 1, and never a comma'd amount.
    expect(contains('{"ceiling": 12000000000}', '2,000,000,000')).toBe(false);
    expect(contains('{"ceiling": 2000000000}', '12,000,000,000')).toBe(false);
    expect(contains('call 1-910-396-1234', '(910) 396-1234')).toBe(true);
    // 5. Repeated hyphens in words; a negative amount is not the positive one.
    expect(contains('Fort--Bragg', 'Fort Bragg')).toBe(true);
    expect(contains('de-obligation -$500,000', '$500,000')).toBe(false);
    expect(contains('{"obligation": -500000}', '$500,000')).toBe(false);
    expect(contains('range $1M-$2M', '$2M')).toBe(true);
    expect(contains('Fort Bragg - $1.2M ceiling', '$1.2M')).toBe(true);
  });
  it('counts order disagreements', () => {
    const o1: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: half, invented: [] }, better: 'A', reason: 'r1' };
    const split = mergePasses(scorePair('B3', 1, A, B, o1), scorePair('B3', 1, B, A, o1));
    const same = mergePasses(scorePair('B3', 2, A, B, o1), scorePair('B3', 2, B, A, { ...o1, better: 'B' }));
    expect(split.agreed).toBe(false);
    expect(same.agreed).toBe(true);
    expect(summarizePlans([split, same], 'haiku', 'opus', 2).order_disagreements).toBe(1);
  });
  it('dual pass: scores averaged, winner only if both orders agree, invented items unioned', () => {
    const o1: JudgeOut = { A: { scores: full, invented: [] }, B: { scores: half, invented: ['Jane Doe'] }, better: 'A', reason: 'r1' };
    const o2: JudgeOut = { A: { scores: full, invented: ['Camp Invented', 'jane doe'] }, B: { scores: full, invented: [] }, better: 'A', reason: 'r2' };
    const m = mergePasses(scorePair('B3', 1, A, B, o1), scorePair('B3', 1, B, A, o2));
    expect(m.score).toEqual({ opus: MAX_SCORE, haiku: (CRITERIA.length + MAX_SCORE) / 2 });
    expect(m.winner).toBe('tie'); // pass 1 picked opus (A), pass 2 picked haiku (A)
    expect(m.invented.haiku).toEqual(['Jane Doe', 'Camp Invented']);
    expect(m.passes).toBe(2);
    const agree = mergePasses(scorePair('B3', 1, A, B, o1), scorePair('B3', 1, B, A, { ...o2, better: 'B' }));
    expect(agree.winner).toBe('opus');
    expect(() => mergePasses(scorePair('B3', 1, A, B, o1), scorePair('AP1', 1, B, A, o2))).toThrow();
  });
  it('a table cell has no pipes or line breaks', () => {
    expect(cell('a|b\nc')).toBe('a/b c');
    expect(cell(undefined)).toBe('');
  });
  it('an out-of-schema score throws instead of being rounded or clamped', () => {
    for (const v of [7, -2, 0.4, 1.5]) {
      const bad = { ...full, grounded: v } as JudgeOut['A']['scores'];
      expect(() => scorePair('q', 1, A, B, { A: { scores: bad, invented: [] }, B: { scores: full, invented: [] }, better: 'tie', reason: '' })).toThrow(/grounded/);
    }
  });
  it('shows a fixed order, never 3:0 within a question, and never names the systems to the judge', () => {
    expect(candidateFirst('AP1', 1, 'haiku', 'opus')).toEqual(candidateFirst('AP1', 1, 'haiku', 'opus'));
    for (const q of ['B3', 'AP1', 'AP2', 'AP3', 'AP4', 'AP5', 'AP6', 'AP7', 'AP8']) {
      const n = [1, 2, 3].filter((r) => candidateFirst(q, r, 'haiku', 'opus')[0] === 'haiku').length;
      expect([1, 2]).toContain(n);
    }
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
    question: q, run, shown: ['haiku', 'opus'], score: { haiku: cand, opus: ref }, criteria: {}, invented: { haiku: Array(inv[0]).fill('x'), opus: Array(inv[1]).fill('y') }, unverifiable: {}, dropped: {}, winner, reason: '',
  });
  it('passes when the candidate wins enough, is within a point, invents no more, and no question is clearly worse', () => {
    const s = summarizePlans([row('AP1', 1, 10, 10, 'tie'), row('AP1', 2, 9, 10, 'opus'), row('AP2', 1, 11, 10, 'haiku'), row('AP2', 2, 11, 11, 'haiku')], 'haiku', 'opus', 4);
    expect(s.marks).toEqual({ all_pairs_graded: true, win_share: true, score_within_1: true, no_more_invented: true, no_question_clearly_worse: true });
    expect(s.pass).toBe(true);
  });
  it('fails on a question lost every run by 1+ point, or on more invented items', () => {
    const s = summarizePlans([row('AP1', 1, 8, 10, 'opus'), row('AP1', 2, 8, 10, 'opus'), row('AP2', 1, 12, 10, 'haiku', [1, 0]), row('AP2', 2, 12, 10, 'haiku')], 'haiku', 'opus', 4);
    expect(s.worse_questions).toEqual(['AP1']);
    expect(s.marks.no_more_invented).toBe(false);
    expect(s.pass).toBe(false);
  });
  it('a close losing streak is not clearly worse', () => {
    const s = summarizePlans([row('AP1', 1, 10, 10, 'opus'), row('AP1', 2, 10, 11, 'opus'), row('AP1', 3, 10, 10, 'opus')], 'haiku', 'opus', 3);
    expect(s.worse_questions).toEqual([]);
  });
  it('ties count half: no wins and just under half ties is not enough', () => {
    const rows = [...Array(10)].map((_, i) => row('AP1', i + 1, 10, 10, i < 7 ? 'tie' : 'opus'));
    expect(summarizePlans(rows, 'haiku', 'opus', 10).marks.win_share).toBe(false); // 3.5 < 4
    const rows2 = [...Array(10)].map((_, i) => row('AP1', i + 1, 10, 10, i < 8 ? 'tie' : 'opus'));
    expect(summarizePlans(rows2, 'haiku', 'opus', 10).marks.win_share).toBe(true); // 4 >= 4
  });
  it('score_within_1 uses whole-number sums (no float edge)', () => {
    const rows = [...Array(27)].map((_, i) => row(`Q${i}`, 1, i < 10 ? 9 : 10, i < 10 ? 10 : 11, 'tie'));
    expect(summarizePlans(rows, 'haiku', 'opus', 27).marks.score_within_1).toBe(true);
  });
  it('a duplicated pair does not count toward coverage', () => {
    const r = row('AP1', 1, 10, 10, 'tie');
    expect(summarizePlans([r, r], 'haiku', 'opus', 2).marks.all_pairs_graded).toBe(false);
  });
  it('no pairs is never a pass', () => {
    expect(summarizePlans([], 'haiku', 'opus', 0).pass).toBe(false);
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
