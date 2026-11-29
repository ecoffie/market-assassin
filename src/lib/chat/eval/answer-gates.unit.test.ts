import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerGates, unsourcedContacts } from './answer-gates';

const fx = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/answer-gates/cases.json'), 'utf8')) as { cases: Array<{ id: string; answer: string; evidence: string; expect: string[] }> };

describe('answer-text gates: the case corpus', () => {
  it.each(fx.cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    expect([...new Set(answerGates(c.answer, c.evidence).map((v) => v.gate))].sort()).toEqual([...c.expect].sort());
  });
  it('covers every gate with a failing and a passing case', () => {
    for (const g of ['freshness_date', 'unsourced_contact', 'unsupported_absence', 'unavailable_as_zero']) {
      expect(fx.cases.some((c) => c.expect.includes(g)), g).toBe(true);
    }
    expect(fx.cases.filter((c) => !c.expect.length).length).toBeGreaterThanOrEqual(8);
  });
  it('every case is synthetic (example.com addresses, 555 numbers, Mindy domains only)', () => {
    for (const c of fx.cases) {
      for (const e of `${c.answer} ${c.evidence}`.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi) ?? []) expect(e, c.id).toMatch(/army\.mil$|example\.com$|getmindy\.ai$/i);
      for (const p of `${c.answer} ${c.evidence}`.match(/\+?1?[\s.(-]*\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g) ?? []) expect(p.replace(/\D/g, '').slice(-10).slice(3, 6), c.id).toBe('555');
    }
  });
});

describe('gate details', () => {
  it('allowContacts exempts the customer\'s own file addresses', () => {
    expect(unsourcedContacts('Reach Larkspur at info@larkspur.example.com.', '{}', { allowContacts: ['info@larkspur.example.com'] })).toEqual([]);
  });
  it('each violation names the exact text', () => {
    const v = answerGates('As of Nov 2026, call (703) 555-0142; there is no incumbent.', '{}');
    expect(v.map((x) => [x.gate, x.text])).toEqual([['freshness_date', 'As of Nov 2026'], ['unsourced_contact', '(703) 555-0142'], ['unsupported_absence', 'there is no incumbent']]);
  });
});

describe('CI sweep: customer-facing text that exists today', () => {
  it('every help-register answer passes all four gates (no evidence: only first-party contacts allowed)', async () => {
    const { HELP_ENTRIES } = await import('@/lib/ask-mindy/help-answers');
    const hits = Object.values(HELP_ENTRIES).flatMap((e) => answerGates(e.answer, '').map((v) => `${e.id}: ${v.gate} "${v.text}"`));
    expect(hits).toEqual([]);
  });
});

describe('the graders use the gates (benchmark, competition; the scheduled regression inherits both)', () => {
  it('benchmark: an unsourced contact or an unsupported absence is an invented fact (HARD facts dimension)', async () => {
    const { gradeDeterministic } = await import('./benchmark-grade');
    const g = gradeDeterministic({ ask: { answer: 'There is no incumbent. Call (703) 555-0142.', evidence: '{}' }, baseline: null, dimensions: ['facts'] });
    expect(g.hard.facts.verdict).toBe('worse');
    expect(g.hard.facts.ask).toEqual(expect.arrayContaining(['unsourced_contact: (703) 555-0142', 'unsupported_absence: There is no incumbent']));
    expect(g.blocks_release).toBe(true);
  });
  it('competition: an answer_gates check fails on unavailable stated as zero', async () => {
    const { gradeCompetition } = await import('./competition-grade');
    const g = gradeCompetition({ id: 'C1', group: 'A', prompt: 'q', surface: 'app', trade_terms: ['plumbing'] }, { answer: 'There are 0 open opportunities for plumbing.', evidence: '{"horizons":{"open":{"status":"unavailable"}}}', tools: ['find_opportunities'] });
    expect(g.checks.find((c) => c.check === 'answer_gates')).toMatchObject({ pass: false });
  });
});

describe('Reviewer A fixes (#2730)', () => {
  it('the competition grader honours ownEmails as allowed contacts', async () => {
    const { gradeCompetition } = await import('./competition-grade');
    const fx2 = JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/ask-mindy-competition.json'), 'utf8')) as { prompts: Array<{ id: string }> };
    const p = fx2.prompts.find((x) => x.id === 'C1') as never;
    const turn = { answer: 'Write to me@example.com.', evidence: '{}', tools: [] } as never;
    const gate = (o: object) => gradeCompetition(p, turn, o).checks.find((c) => c.check === 'answer_gates')?.pass;
    expect(gate({})).toBe(false);
    expect(gate({ ownEmails: ['me@example.com'] })).toBe(true);
  });
  it('an evidence digit run inside a longer number is not a phone', () => {
    expect(unsourcedContacts('Call 5550100123.', '{"amount":"95550100123"}')).toHaveLength(1);
  });
});
