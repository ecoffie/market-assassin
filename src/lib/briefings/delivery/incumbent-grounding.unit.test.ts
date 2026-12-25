import { describe, expect, it } from 'vitest';
import { loadCases, promptFor, agenciesOf, type DailyCase } from '../../../../scripts/eval-briefing-daily';
import { groundBriefing } from '../eval/daily-grounding';
import { briefingHolders, dailyBriefingOpportunities, type AIBriefingOpportunity } from './ai-briefing-generator';
import { INCUMBENT_NOT_IDENTIFIED, groundIncumbent } from './incumbent-grounding';

// The five incumbent fields gpt-6-luna wrote on the 2026-12-25 daily-briefing length run (10 synthetic cases, 1 run):
// a description of the row, not a holder. Case ids are the fixture's.
const SEEN: Array<[string, string]> = [
  ['it-services-dod-full', 'BAA R&D opportunity'],
  ['health-it-va', 'Not applicable — research grant opportunity'],
  ['cloud-hosting', 'R&D BAA'],
  ['rd-heavy', 'research award opportunity'],
  ['rd-heavy', 'research grant opportunity'],
];

const CASES = new Map(loadCases().map((c) => [c.id, c]));
const caseOf = (id: string): DailyCase => { const c = CASES.get(id); if (!c) throw new Error(`no fixture case ${id}`); return c; };
const opp = (incumbent: string, rank = 1): AIBriefingOpportunity => ({
  rank, contractName: 'Row', agency: 'Department of Energy', incumbent, value: '$1M', window: 'now', displacementAngle: 'x',
});
const incumbentFlags = (c: DailyCase, opps: AIBriefingOpportunity[]) =>
  groundBriefing({ opportunities: opps, teamingPlays: [] }, promptFor(c), agenciesOf(c)).invented.filter((f) => f.kind === 'incumbent');

describe('daily briefing: the incumbent field names a holder from the input or says it was not identified', () => {
  it.each(SEEN)('%s: "%s" is not shown as the incumbent', (id, phrase) => {
    const c = caseOf(id);
    expect(incumbentFlags(c, [opp(phrase)])).toHaveLength(1); // the checker flags the raw model field
    const [out] = dailyBriefingOpportunities([opp(phrase)], promptFor(c), 10, briefingHolders(c.data));
    expect(out.incumbent).toBe(INCUMBENT_NOT_IDENTIFIED);
    expect(incumbentFlags(c, [out])).toEqual([]);
  });

  it('a holder named in the input is kept as written', () => {
    const c = caseOf('rd-heavy');
    const holder = c.data.recompetes[0].incumbentName as string;
    expect(dailyBriefingOpportunities([opp(holder)], promptFor(c), 10, briefingHolders(c.data))[0].incumbent).toBe(holder);
  });

  it('a real holder next to a description keeps only the holder', () => {
    const c = caseOf('rd-heavy');
    const holder = c.data.recompetes[0].incumbentName as string;
    expect(dailyBriefingOpportunities([opp(`${holder}; research grant opportunity`)], promptFor(c), 10, briefingHolders(c.data))[0].incumbent).toBe(holder);
  });

  // A real holder written differently from the data stays shown wherever the difference is case, punctuation, the
  // legal suffix, a shorter run of its own words or its initials. Only a different wording is dropped, and then the
  // field says the holder was NOT IDENTIFIED, never that there is none.
  it.each([
    ['Quillon Federal Systems, Inc.'],
    ['Quillon Federal Systems'],
    ['quillon federal systems llc'],
    ['Quillon Federal'],
    ['QFS'],
  ])('a spelling variant of a real holder is kept: "%s"', (variant) => {
    const c = caseOf('rd-heavy');
    expect(c.data.recompetes[0].incumbentName).toBe('QUILLON FEDERAL SYSTEMS LLC');
    expect(dailyBriefingOpportunities([opp(variant)], promptFor(c), 10, briefingHolders(c.data))[0].incumbent).toBe(variant);
  });

  it('a real holder reworded beyond that reads "not identified", which is not a claim that there is no holder', () => {
    const c = caseOf('rd-heavy');
    const out = dailyBriefingOpportunities([opp('Quillon Systems')], promptFor(c), 10, briefingHolders(c.data))[0].incumbent;
    expect(out).toBe(INCUMBENT_NOT_IDENTIFIED);
    expect(out).not.toMatch(/^none\b/i);
  });

  it('a holder whose legal word sits inside its name is kept when copied exactly (Codex, c1e00d3)', () => {
    const name = 'CACI, INC. - FEDERAL';
    expect(groundIncumbent(name, JSON.stringify({ incumbentName: name }), [name])).toBe(name);
  });

  it('a company the input never names is not shown', () => {
    expect(groundIncumbent('Acme Widgets LLC', promptFor(caseOf('rd-heavy')))).toBe(INCUMBENT_NOT_IDENTIFIED);
  });

  it('"None", "Unknown" and an empty field name nobody and stay that way (unknown is never turned into a holder)', () => {
    const ev = promptFor(caseOf('rd-heavy'));
    expect(groundIncumbent('None', ev)).toBe('None');
    expect(groundIncumbent('Unknown', ev)).toBe('Unknown');
    expect(groundIncumbent('', ev)).toBe(INCUMBENT_NOT_IDENTIFIED);
    expect(groundIncumbent(undefined, ev)).toBe(INCUMBENT_NOT_IDENTIFIED);
  });

  it('keeps the first `max` rows and their order; a missing array keeps none', () => {
    const ev = promptFor(caseOf('rd-heavy'));
    const out = dailyBriefingOpportunities([opp('None', 1), opp('None', 2), opp('None', 3)], ev, 2);
    expect(out.map((o) => o.rank)).toEqual([1, 2]);
    expect(dailyBriefingOpportunities(undefined, ev, 10)).toEqual([]);
  });
});
