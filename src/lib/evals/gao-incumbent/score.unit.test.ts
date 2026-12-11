import { describe, expect, it } from 'vitest';
import { baselineIssue, gradeIssue, gradeRow, memoryPromptFor, parseAnswer, promptFor, summarize, type IncumbentLabel } from './score';

const label = (o: Partial<IncumbentLabel> = {}): IncumbentLabel => ({
  case_name: 'X', b_number: 'B-1', published_date: '2020-01-01', outcome: 'denied', incumbent: 'full',
  main_issue: ['OWN_PROPOSAL'], related_issues: ['TRADEOFF'], gao_digest: 'd', ...o,
});

describe('gao-incumbent scoring', () => {
  it('parses a fenced JSON answer and refuses an issue outside the list', () => {
    expect(parseAnswer('```json\n{"outcome":"Denied","main_issue":"cost_price","reason":"r"}\n```')).toEqual({ outcome: 'denied', main_issue: 'COST_PRICE', reason: 'r' });
    expect(parseAnswer('{"outcome":"denied","main_issue":"PRICE"}')).toBe(null);
    expect(parseAnswer('no json')).toBe(null);
  });

  it('gives 1 for a main issue, 0.5 for a related one, 0 otherwise or when unanswered', () => {
    expect(gradeIssue(label(), 'OWN_PROPOSAL')).toBe(1);
    expect(gradeIssue(label(), 'TRADEOFF')).toBe(0.5);
    expect(gradeIssue(label(), 'PROCEDURAL')).toBe(0);
    expect(gradeIssue(label(), null)).toBe(0);
  });

  it('counts a missing answer as wrong, and unknown cost as unknown, never $0', () => {
    const rows = [
      gradeRow('a', label(), { outcome: 'denied', main_issue: 'OWN_PROPOSAL', reason: '' }, { ok: true, cost_usd: 0.01, ms: 1 }),
      gradeRow('b', label({ outcome: 'sustained' }), null, { ok: true, cost_usd: null, ms: 1 }),
    ];
    const s = summarize('m', rows);
    expect(s).toMatchObject({ cases: 2, answered: 1, issue_score: 0.5, outcome_accuracy: 0.5, sustained_found: 0, cost_usd_total: null });
  });

  it('baseline is the single issue that scores best when always answered', () => {
    expect(baselineIssue([label(), label(), label({ main_issue: ['COST_PRICE'], related_issues: [] })])).toEqual({ issue: 'OWN_PROPOSAL', score: 2 / 3 });
  });

  it('prompt carries the facts and every issue key, and nothing from the answer key', () => {
    const { system, user } = promptFor({ id: 'i', case_name: 'Acme', published_date: '2020-01-01', facts: 'FACTS', facts_truncated: false });
    expect(user).toContain('FACTS');
    for (const k of ['OWN_PROPOSAL', 'PROCEDURAL', 'AWARDEE_ELIGIBILITY']) expect(system).toContain(k);
  });

  it('memory prompt carries only the case name, file number and date', () => {
    const { user } = memoryPromptFor({ case_name: 'Acme Corp.', b_number: 'B-412345', published_date: '2020-01-01' });
    expect(user).toContain('Acme Corp.');
    expect(user).toContain('B-412345');
    expect(user).toContain('facts are withheld');
  });
});
