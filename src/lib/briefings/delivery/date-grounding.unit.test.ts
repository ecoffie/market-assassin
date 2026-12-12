import { describe, it, expect } from 'vitest';
import { dateKeys, groundBriefingDates } from './date-grounding';

/**
 * #3278 eval (2026-12-12): weekly briefings on gpt-4o-mini invented dates in production (only 24 of 67 full dates
 * were in the data). Every date in a generated briefing must trace to the input the model was given; any model that
 * invents one is caught, whatever the model.
 */
describe('dateKeys: one calendar key per date, whatever the format', () => {
  it('normalizes ISO, US, written-out and day-first dates, and fiscal/calendar quarters', () => {
    expect([...dateKeys('ends 2026-03-30T00:00:00Z; due 3/30/2026; "March 30, 2026"; Mar. 30 2026; 30 March 2026')]).toEqual(['2026-03-30']);
    expect([...dateKeys('Expected Q2 2026, or Q3 FY2027')].sort()).toEqual(['Q2-2026', 'Q3-2027']);
  });
  it('ignores numbers that are not dates (dollar values, NAICS codes, counts)', () => {
    expect(dateKeys('$1,250,000 across 541512 and 12 contracts').size).toBe(0);
  });
});

describe('groundBriefingDates', () => {
  const input = 'RECOMPETE DATA: [{"incumbent":"Acme","end_date":"2028-09-30","response_deadline":"2029-01-15"}]';

  it('drops a key date that is not in the input and keeps one that is (any format)', () => {
    const r = groundBriefingDates({
      opportunities: [{
        title: 'Navy IT', keyDates: [
          { label: 'Contract end', date: 'September 30, 2028' },     // in the input (2028-09-30)
          { label: 'Sources Sought Response', date: 'March 30, 2026' }, // invented (the prompt example)
          { label: 'Expected Solicitation', date: 'Q2 2026' },        // invented projection
          { label: 'Industry day', date: 'TBD' },                     // no date: kept as is
        ],
      }],
    }, input);
    expect(r.briefing.opportunities?.[0].keyDates).toEqual([
      { label: 'Contract end', date: 'September 30, 2028' },
      { label: 'Industry day', date: 'TBD' },
    ]);
    expect(r.dropped).toBe(2);
  });

  it('redacts an invented date inside free text, keeps a grounded one, and counts it', () => {
    const r = groundBriefingDates({
      opportunities: [{ title: 'Navy IT', recommendedApproach: 'Respond by March 30, 2026, before the 2028-09-30 expiry.' }],
      teamingPlays: [{ strategyName: 'Prime', suggestedOpener: 'Ahead of the Jan 15, 2029 deadline and the April 15, 2026 industry day…' }],
    }, input);
    expect(r.briefing.opportunities?.[0].recommendedApproach).toBe('Respond by (date not in source data), before the 2028-09-30 expiry.');
    expect(r.briefing.teamingPlays?.[0].suggestedOpener).toBe('Ahead of the Jan 15, 2029 deadline and the (date not in source data) industry day…');
    expect(r.redacted).toBe(2);
  });

  it('dates the system itself supplies (today, the week of) are allowed', () => {
    const r = groundBriefingDates({ marketSignals: [{ headline: 'Week of June 2, 2025', implication: 'x' }] }, input, ['2025-06-02']);
    expect(r.briefing.marketSignals?.[0].headline).toBe('Week of June 2, 2025');
    expect(r.redacted).toBe(0);
  });

  it('a briefing with only grounded dates comes back unchanged', () => {
    const b = { opportunities: [{ title: 'Navy IT', keyDates: [{ label: 'End', date: '2028-09-30' }], recommendedApproach: 'Plan for 9/30/2028.' }] };
    const r = groundBriefingDates(b, input);
    expect(r).toEqual({ briefing: b, dropped: 0, redacted: 0 });
  });
});

describe('weekly generator wiring', () => {
  it('grounds the model output in the user prompt and carries no example dates in its prompt', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./weekly-briefing-generator.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/groundBriefingDates\(\s*\{ opportunities: aiResponse\.opportunities[\s\S]*?userPrompt,/);
    // The production weekly path (generateWeeklyDeepDiveFromContracts) is grounded too, before the overlay reads it.
    expect(src).toMatch(/groundBriefingDates\(\s*\{ opportunities: data\.opportunities[\s\S]*?prompt,[\s\S]*?Object\.assign\(data, dated\.briefing\);\s*analyzed = overlayOpportunityAnalysis/);
    const prompt = src.slice(src.indexOf('const SYSTEM_PROMPT'), src.indexOf('ANALYSIS DEPTH'));
    expect(dateKeys(prompt).size).toBe(0);
  });
});
