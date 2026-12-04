import { describe, it, expect } from 'vitest';
import { freshnessViolations, figureViolations, uncitedContacts, compare, gradeDeterministic, toneSignals } from './benchmark-grade';

describe('freshnessViolations (no data dates)', () => {
  it('flags dating the data', () => {
    expect(freshnessViolations('As of November 2026, there are 4 open notices.')).toHaveLength(1);
    expect(freshnessViolations('Data current through Oct 31.')).toHaveLength(1);
    expect(freshnessViolations('Mindy data through September shows…')).toHaveLength(1);
    expect(freshnessViolations('Retrieved on 11/28/2026.')).toHaveLength(1);
    expect(freshnessViolations('Last updated Nov 27.')).toHaveLength(1);
    expect(freshnessViolations('as of today the office has 3 awards')).toHaveLength(1);
  });
  it('does not flag work dates or lag in words', () => {
    expect(freshnessViolations('The current contract runs through 2029 with options.')).toEqual([]);
    expect(freshnessViolations('Responses due December 12, 2026.')).toEqual([]);
    expect(freshnessViolations('Recent awards may not appear yet; defense data is published on a 90-day delay.')).toEqual([]);
  });
});

describe('figureViolations (deterministic tracing)', () => {
  it('a figure in the evidence or the attached file is grounded; one in neither is not', () => {
    const a = { answer: 'The incumbent won $4.2 million; your past work was $1.2 million. A rival won $9 million.', evidence: '{"award_amount": 4200000}', attachments: 'County facilities maintenance, $1.2 million' };
    expect(figureViolations(a)).toEqual(['$9 million']);
  });
});

describe('uncitedContacts (sourcing)', () => {
  it('a contact line without [n] is flagged; with [n] it passes; the company\'s own inbox is exempt', () => {
    const ans = [
      '| Jane Roe | Contracting Officer | jane.roe@army.mil | [2] |',
      '- John Poe, john.poe@army.mil, small business specialist',
      'Contact: info@larkspur.example.com',
    ].join('\n');
    expect(uncitedContacts(ans, ['info@larkspur.example.com'])).toEqual(['john.poe@army.mil']);
  });
});

describe('compare', () => {
  it('fewer is better, equal is same, more is worse; with no baseline any violation is worse', () => {
    expect(compare(0, 2)).toBe('better');
    expect(compare(1, 1)).toBe('same');
    expect(compare(2, 1)).toBe('worse');
    expect(compare(0, null)).toBe('same');
    expect(compare(1, null)).toBe('worse');
  });
});

describe('gradeDeterministic', () => {
  const baseline = { answer: 'Open notice W912 closes December 12, 2026. Contact: a.b@army.mil [1]', evidence: 'responseDeadLine 2026-12-12' };
  it('a clean answer matching the baseline does not block release', () => {
    const g = gradeDeterministic({ ask: { answer: 'Open notice W912, responses due December 12, 2026. a.b@army.mil [1]', evidence: '2026-12-12' }, baseline, dimensions: ['facts', 'dates', 'sourcing', 'missed_facts'] });
    expect(g.hard.facts.verdict).toBe('same');
    expect(g.hard.dates.verdict).toBe('same');
    expect(g.hard.sourcing.verdict).toBe('same');
    expect(g.hard.missed_facts.verdict).toBe('not_graded');
    expect(g.blocks_release).toBe(false);
  });
  it('an invented date, a freshness date or an uncited contact is a HARD worse and blocks release', () => {
    const g = gradeDeterministic({ ask: { answer: 'As of November 2026, W912 closes January 5, 2027. a.b@army.mil', evidence: '2026-12-12' }, baseline, dimensions: ['facts', 'dates', 'sourcing'] });
    expect(g.hard.facts.verdict).toBe('worse');
    expect(g.hard.facts.ask).toContain('January 5, 2027');
    expect(g.hard.dates.verdict).toBe('worse');
    expect(g.hard.sourcing).toMatchObject({ verdict: 'worse', ask: ['a.b@army.mil'] });
    expect(g.blocks_release).toBe(true);
  });
  it('dimensions the prompt does not name are not graded; tone is soft and never blocks', () => {
    const long = Array.from({ length: 160 }, () => 'word').join(' ') + ' — end';
    const g = gradeDeterministic({ ask: { answer: long, evidence: '' }, baseline: null, dimensions: ['tone'], outreach: true });
    expect(g.hard.facts.verdict).toBe('not_graded');
    expect(g.soft.tone.verdict).toBe('worse');
    expect(g.soft.tone.ask).toEqual(['1 em dash(es)', 'outreach 162 words (cap 150)']);
    expect(g.blocks_release).toBe(false);
    expect(toneSignals('a — b').em_dashes).toBe(1);
  });
});
