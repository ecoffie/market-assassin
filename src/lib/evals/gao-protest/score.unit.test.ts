import { describe, expect, it } from 'vitest';
import { auc, compareMarkdown, parseAnswer, summarize, type CaseResult } from './score';
import { promptFor, sampleCases, type ProtestCase } from './cases';
import type { Outcome } from './outcome';

const row = (truth: Outcome, p: number | null, outcome?: Outcome, period = '2024'): CaseResult => ({
  id: Math.random().toString(36).slice(2),
  truth,
  period,
  answer: p === null ? null : { p_sustained: p, outcome: outcome ?? truth, reason: '' },
  ms: 1000,
  cost_usd: 0.001,
  ok: p !== null,
});

describe('parseAnswer', () => {
  it('accepts the asked-for JSON, inside a code fence too', () => {
    expect(parseAnswer('{"p_sustained":0.2,"outcome":"denied","reason":"x"}')).toEqual({ p_sustained: 0.2, outcome: 'denied', reason: 'x' });
    expect(parseAnswer('```json\n{"p_sustained":"0.7","outcome":"Sustained"}\n```')).toMatchObject({ p_sustained: 0.7, outcome: 'sustained' });
  });
  it('rejects an out-of-range probability, an unknown outcome, or prose', () => {
    expect(parseAnswer('{"p_sustained":1.4,"outcome":"denied"}')).toBeNull();
    expect(parseAnswer('{"p_sustained":0.4,"outcome":"granted"}')).toBeNull();
    expect(parseAnswer('I think it will be denied.')).toBeNull();
  });
});

describe('auc', () => {
  it('is 1 for a perfect ranking, 0.5 for ties, null for one class', () => {
    expect(auc([0.9, 0.8, 0.1, 0.2], [true, true, false, false])).toBe(1);
    expect(auc([0.5, 0.5, 0.5], [true, false, false])).toBe(0.5);
    expect(auc([0.1, 0.2], [false, false])).toBeNull();
  });
});

describe('summarize', () => {
  it('scores against the sample base rate: a model that answers the base rate has zero skill', () => {
    const rows = [row('sustained', 0.25), row('denied', 0.25), row('denied', 0.25), row('dismissed', 0.25)];
    const s = summarize('m', 'facts', rows, { bootstrap: 50 });
    expect(s.base_rate).toBe(0.25);
    expect(s.brier_skill).toBeCloseTo(0, 10);
    expect(s.auc).toBe(0.5);
    expect(s.accuracy).toBe(1);
    expect(s.majority_accuracy).toBe(0.5);
  });

  it('counts a missing answer against coverage and accuracy, at p = 0.5, never as the base rate', () => {
    const rows = [row('sustained', 0.9), row('denied', null), row('denied', 0.1), row('denied', 0.1)];
    const s = summarize('m', 'facts', rows, { bootstrap: 50 });
    expect(s.answered).toBe(3);
    expect(s.coverage).toBe(0.75);
    expect(s.accuracy).toBe(0.75);
    expect(s.brier).toBeCloseTo((0.01 + 0.25 + 0.01 + 0.01) / 4, 10);
    expect(s.cost_usd_total).toBeCloseTo(0.003, 10);
  });

  it('reports cost as unknown when any answered call has no price', () => {
    const rows = [row('denied', 0.1), { ...row('denied', 0.1), cost_usd: null }];
    expect(summarize('m', 'facts', rows, { bootstrap: 10 }).cost_usd_total).toBeNull();
  });

  it('gives a bootstrap interval that contains the point estimate, the same on every run', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i % 4 === 0 ? 'sustained' : 'denied', i % 4 === 0 ? 0.6 + (i % 3) * 0.1 : 0.2 + (i % 5) * 0.1));
    const a = summarize('m', 'facts', rows, { bootstrap: 200, seed: 's' });
    const b = summarize('m', 'facts', rows, { bootstrap: 200, seed: 's' });
    expect(a.auc_ci95).toEqual(b.auc_ci95);
    expect(a.auc_ci95![0]).toBeLessThanOrEqual(a.auc!);
    expect(a.auc_ci95![1]).toBeGreaterThanOrEqual(a.auc!);
    expect(compareMarkdown('facts', [a], 'note')).toContain('| m |');
  });
});

describe('cases', () => {
  const mk = (i: number, outcome: Outcome): ProtestCase => ({
    id: `id${String(i).padStart(3, '0')}`, case_name: `Firm ${i}`, b_number_field: `B-42${String(i).padStart(4, '0')}`, published_date: '2024-05-01',
    outcome, mixed: false, facts: `Firm ${i} protests the award.`, facts_truncated: false,
  });
  const all = [...Array.from({ length: 30 }, (_, i) => mk(i, 'denied')), ...Array.from({ length: 5 }, (_, i) => mk(100 + i, 'sustained'))];

  it('samples per outcome, deterministically, and never more than exist', () => {
    const a = sampleCases(all, { sustained: 10, denied: 10, dismissed: 10 }, 'seed');
    expect(a.filter((c) => c.outcome === 'sustained')).toHaveLength(5);
    expect(a.filter((c) => c.outcome === 'denied')).toHaveLength(10);
    expect(sampleCases(all, { sustained: 10, denied: 10, dismissed: 10 }, 'seed')).toEqual(a);
    expect(sampleCases(all, { sustained: 10, denied: 10, dismissed: 10 }, 'other')).not.toEqual(a);
  });

  it('keeps the case name out of the facts prompt and the facts out of the memory check', () => {
    const c = { ...mk(1, 'denied'), facts: 'The protester argues the evaluation was unreasonable.' };
    expect(promptFor(c, 'facts').user).not.toContain('B-42');
    const memory = promptFor(c, 'name_only').user;
    expect(memory).toContain('Firm 1');
    expect(memory).not.toContain('argues');
  });
});
