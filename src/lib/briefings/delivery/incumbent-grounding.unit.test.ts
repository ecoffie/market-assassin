import { describe, expect, it } from 'vitest';
import { loadCases, promptFor, agenciesOf, type DailyCase } from '../../../../scripts/eval-briefing-daily';
import { groundBriefing } from '../eval/daily-grounding';
import { briefingHolders, dailyBriefingOpportunities, type AIBriefingOpportunity } from './ai-briefing-generator';
import { INCUMBENT_NOT_IDENTIFIED, groundIncumbent, incumbentNotShownAsWritten, usableHolders } from './incumbent-grounding';

const NI = INCUMBENT_NOT_IDENTIFIED;
const CASES = new Map(loadCases().map((c) => [c.id, c]));
const caseOf = (id: string): DailyCase => { const c = CASES.get(id); if (!c) throw new Error(`no fixture case ${id}`); return c; };
const opp = (incumbent: string, rank = 1): AIBriefingOpportunity => ({
  rank, contractName: 'Row', agency: 'Department of Energy', incumbent, value: '$1M', window: 'now', displacementAngle: 'x',
});
/** What the customer reads for one model incumbent on a fixture case, through the production path. */
const shown = (id: string, incumbent: string) => {
  const c = caseOf(id);
  return dailyBriefingOpportunities([opp(incumbent)], briefingHolders(c.data), 10)[0].incumbent;
};
const QUILLON = 'QUILLON FEDERAL SYSTEMS LLC'; // rd-heavy's first recompete incumbent

describe('daily briefing incumbent: a holder from the rows the model saw, as the data writes it, or "not identified"', () => {
  it('the fixture holder is what the tests below assume', () => {
    expect(caseOf('rd-heavy').data.recompetes[0].incumbentName).toBe(QUILLON);
  });

  // The five fields gpt-6-luna wrote on the 2026-12-25 length run (descriptions, not holders).
  it.each([
    ['it-services-dod-full', 'BAA R&D opportunity'],
    ['health-it-va', 'Not applicable — research grant opportunity'],
    ['cloud-hosting', 'R&D BAA'],
    ['rd-heavy', 'research award opportunity'],
    ['rd-heavy', 'research grant opportunity'],
  ])('%s: the model wrote "%s" -> not identified', (id, field) => {
    expect(shown(id, field)).toBe(NI);
  });

  // Gemini 4 Neon at eab5b12: words that appear in the prompt itself (match reasons, notes, agencies, NAICS text)
  // were accepted when the whole prompt was the evidence.
  it.each([
    'R&D opportunity', 'DARPA BAA', 'R&D', 'BAA', 'grant', 'SBIR Phase I', 'NIH grants', 'Broad Agency Announcements',
    'NSF SBIR/STTR solicitations', 'research opportunities', 'No multisite opportunities found', 'Department of Defense',
    'DARPA', 'NIH', 'Computer Systems Design Services', 'Full and Open Competition', 'Not Competed', 'recompete opportunities',
  ])('prompt text "%s" is not a holder', (field) => {
    expect(shown('rd-heavy', field)).toBe(NI);
    expect(shown('facilities-support', field)).toBe(NI);
  });

  // The model's claim that there is no holder is never shown: nothing in the row proves it (unknown is never zero).
  it.each([
    'None', 'No incumbent', 'Greenfield', 'Unknown', '', 'None — research grant opportunity', 'None — R&D BAA',
    'None - Acme Widgets LLC', 'No incumbent — research grant opportunity', 'Not identified — research grant opportunity',
    'Greenfield — research grant opportunity', 'New requirement — R&D BAA', 'Unknown (research grant opportunity)',
    'Unknown (possibly Acme Widgets LLC)', 'Multiple (Acme Widgets LLC, Fake Corp)', 'None Technologies LLC',
    'Greenfield Environmental Services LLC', 'Multiple Systems Inc', 'Not Known Consulting LLC', 'Acme Widgets LLC',
  ])('"%s" -> not identified', (field) => {
    expect(shown('rd-heavy', field)).toBe(NI);
  });

  it('a ";" part that is not wholly a holder name is dropped; the data spelling of the holder is shown', () => {
    for (const f of [`${QUILLON}; research grant opportunity`, `${QUILLON}; Fake Corp LLC`, 'Quillon Federal Systems, Inc.',
      'quillon federal systems', 'The Quillon Federal Systems L.L.C.', QUILLON]) {
      expect(shown('rd-heavy', f)).toBe(QUILLON);
    }
  });

  // Gemini 4 Neon at 553d1f9: every shortened name, initials or holder-plus-words guess named a wrong company in some
  // list. A holder is named only by its whole name; anything else reads not identified.
  it.each([
    `${QUILLON} (research grant opportunity)`, `${QUILLON} (and Fake Corp LLC)`, 'Quillon Federal', 'Quillon Systems',
    'Federal Systems', 'Quillon', 'QFS', 'Quillon Federal Partners LLC', 'None (previously Quillon Federal Systems)',
    'Former Quillon Federal Systems subcontractor',
  ])('rd-heavy: "%s" reads not identified', (field) => {
    expect(shown('rd-heavy', field)).toBe(NI);
  });

  it.each([
    [['GENERAL DYNAMICS CORPORATION', 'GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.'], 'General Dynamics Mission Systems'],
    [['APEX CORP', 'APEX FEDERAL SYSTEMS LLC'], 'Apex Cyber Solutions LLC'],
    [['THE BOEING COMPANY'], 'Not Boeing — Lockheed Martin'],
    [['Multiple Award Solutions Inc'], 'Multiple award IDIQ'],
    [['U.S. FACILITIES, INC.'], 'US Army'],
    [['R & D ENTERPRISES LLC'], 'R&D BAA'],
    [['A & S CONSTRUCTION INC'], 'Not applicable as research grant'],
    [['N & A SERVICES LLC'], 'N/A'],
    [['GREENFIELD INC'], 'Greenfield'],
    [['ALPHA BETA CORP', 'BETA GAMMA LLC'], 'Alpha Beta Gamma LLC'],
    [['CREDENCE MANAGEMENT SOLUTIONS LIMITED LIABILITY COMPANY'], 'CMS'],
    [['AMBERLODE CONSTRUCTION LLC'], 'ACL'],
    [['INFINITY TECHNOLOGY SERVICES LLC'], 'its'],
    [['SCIENCE APPLICATIONS INTERNATIONAL CORPORATION'], 'SAIC'],
    [['GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.', 'GENERAL DYNAMICS MISSION SYSTEMS, INC.'], 'General Dynamics'],
  ])('holders %j: "%s" names no holder (never a wrong one)', (holders, field) => {
    expect(groundIncumbent(field, holders)).toBe(NI);
  });

  // Real holder spellings from the repo (Neon at eab5b12 and 553d1f9), written the way a model writes them.
  it.each([
    ['AT&T ENTERPRISES, LLC', 'AT & T Enterprises'],
    ['D&G SUPPORT SERVICES LLC', 'D & G Support Services'],
    ['B&P SOLUTIONS, LLC', 'B & P Solutions'],
    ['R & K ENTERPRISE SOLUTIONS INC', 'R&K Enterprise Solutions'],
    ['T & D MECHANICAL, INC.', 'T&D Mechanical'],
    ['ARBOR E & T LLC', 'Arbor E&T'],
    ['BREAKFORTH SOLUTIONS INC.', 'Breakforth Solutions Incorporated'],
    ['COLCHESTER GLOBAL INVESTORS LTD', 'Colchester Global Investors Limited'],
    ['CREDENCE MANAGEMENT SOLUTIONS LLC', 'Credence Management Solutions Limited Liability Company'],
    ['ACME (US) FEDERAL LLC', 'ACME (US) FEDERAL LLC'],
    ['L-3 COMMUNICATIONS CORPORATION', 'L3 Communications'],
    ['L3 HARRIS TECHNOLOGIES, INC.', 'L3Harris Technologies'],
    ['CACI, INC. - FEDERAL', 'CACI Federal'],
    ['CACI, INC. - FEDERAL', 'CACI - Federal'],
    ['CACI, INC. - FEDERAL', 'CACI, INC. - FEDERAL'],
    ['BLUE CORD DESIGN AND CONSTRUCTION, LLC', 'BLUE CORD DESIGN AND CONSTRUCTION, LLC; research grant opportunity'],
    ['BLUE CORD DESIGN AND CONSTRUCTION, LLC', 'Blue Cord Design & Construction'],
    ['ADAMS AND ASSOCIATES INC', 'Adams & Associates'],
    ['ERNST & YOUNG LLP', 'Ernst and Young'],
    ['BUCHANAN & EDWARDS, INC.', 'Buchanan and Edwards'],
    ['KEARNEY & COMPANY, P.C.', 'Kearney & Company'],
    ['KEARNEY & COMPANY, P.C.', 'Kearney and Co.'],
    ['DELOITTE & TOUCHE LLP', 'Deloitte & Touche L.L.P.'],
    ['TRAINING, REHABILITATION, & DEVELOPMENT INSTITUTE, INC.', 'TRAINING, REHABILITATION, & DEVELOPMENT INSTITUTE, INC.; research grant opportunity'],
    ['M/A-COM TECHNOLOGY SOLUTIONS INC', 'M/A-COM Technology Solutions; research grant opportunity'],
    ['THE BOEING COMPANY', 'Boeing'],
    ['THE BUILDING PEOPLE LLC', 'The Building People'],
  ])('holder "%s" written as "%s" is shown as the data writes it', (holder, field) => {
    expect(groundIncumbent(field, [holder, QUILLON])).toBe(holder);
  });

  it('several holders in one field are each shown as the data writes it', () => {
    const ATT = 'AT&T ENTERPRISES, LLC';
    expect(groundIncumbent('Quillon Federal Systems and AT & T Enterprises', [QUILLON, ATT])).toBe(`${QUILLON}; ${ATT}`);
    expect(groundIncumbent(`${QUILLON}; THE BUILDING PEOPLE LLC`, [QUILLON, 'THE BUILDING PEOPLE LLC'])).toBe(`${QUILLON}; THE BUILDING PEOPLE LLC`);
    const GDIT = 'GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.';
    const GD = 'GENERAL DYNAMICS CORP';
    expect(groundIncumbent('General Dynamics Information Technology; General Dynamics Corp', [GDIT, GD])).toBe(`${GDIT}; ${GD}`);
    expect(groundIncumbent(GDIT, [GDIT, GD, 'GENERAL DYNAMICS MISSION SYSTEMS, INC.'])).toBe(GDIT);
    expect(groundIncumbent([QUILLON, ATT], [QUILLON, ATT])).toBe(`${QUILLON}; ${ATT}`); // a list from the model
    // Codex review at 6344097: a holder ending in "& Company" followed by "and" and a second holder.
    const KC = 'KEARNEY & COMPANY, P.C.';
    expect(groundIncumbent(`Kearney & Company, P.C., and ${QUILLON}`, [KC, QUILLON])).toBe(`${KC}; ${QUILLON}`);
    expect(incumbentNotShownAsWritten(`Kearney & Company, P.C., and ${QUILLON}`, [KC, QUILLON])).toBe(false);
  });

  // Gemini 4 Neon at 553d1f9 (per-user-snapshot): one company in ALL CAPS and Title Case is one holder.
  it('one company spelled two ways in the data is one holder, shown in its first spelling', () => {
    const holders = usableHolders([QUILLON, 'Quillon Federal Systems LLC', 'BOOZ ALLEN HAMILTON INC', 'BOOZ ALLEN HAMILTON INC.']);
    expect(holders).toEqual([QUILLON, 'BOOZ ALLEN HAMILTON INC']);
    expect(shown('per-user-snapshot', QUILLON)).toBe(QUILLON);
    expect(shown('per-user-snapshot', 'Quillon Federal Systems LLC')).toBe(QUILLON);
  });

  it('only holders the prompt shows count (recompetes 50, awards 30, contractors 20); "Unknown" is not a holder', () => {
    const rec = Array.from({ length: 55 }, (_, i) => ({ incumbentName: i === 52 ? 'REDSTONE DEFENSE INC' : `HOLDER ${i} LLC` }));
    const holders = briefingHolders({ recompetes: rec, awards: [{ recipientName: 'Unknown' }], contractors: [{ companyName: '' }] });
    expect(holders).toHaveLength(50);
    expect(groundIncumbent('Redstone Defense', holders)).toBe(NI);
    expect(usableHolders(['Unknown', 'N/A', ' ', null, 'None', QUILLON, QUILLON])).toEqual([QUILLON]);
    // Codex review at af96ffe: a company whose name starts with a placeholder word is still a company.
    expect(usableHolders(['Greenfield', 'Multiple', 'No incumbent identified', 'Greenfield Environmental Services LLC', 'Multiple Award Solutions Inc']))
      .toEqual(['Greenfield Environmental Services LLC', 'Multiple Award Solutions Inc']);
    expect(groundIncumbent('Greenfield Environmental Services LLC', usableHolders(['Greenfield Environmental Services LLC']))).toBe('Greenfield Environmental Services LLC');
  });

  it('keeps the first `max` rows and their order; a missing array keeps none', () => {
    const out = dailyBriefingOpportunities([opp('None', 1), opp('None', 2), opp('None', 3)], [QUILLON], 2);
    expect(out.map((o) => [o.rank, o.incumbent])).toEqual([[1, NI], [2, NI]]);
    expect(dailyBriefingOpportunities(undefined, [QUILLON], 10)).toEqual([]);
  });

  it('the eval checker flags exactly what the briefing does not show as the model wrote it', () => {
    const c = caseOf('rd-heavy');
    const flags = (incumbent: unknown) => groundBriefing({ opportunities: [opp(incumbent as string)], teamingPlays: [] }, promptFor(c), agenciesOf(c), briefingHolders(c.data))
      .invented.filter((f) => f.kind === 'incumbent').map((f) => f.value);
    for (const f of [QUILLON, 'Quillon Federal Systems', 'The Quillon Federal Systems, Inc.', NI]) expect(flags(f)).toEqual([]);
    for (const f of ['None', 'No incumbent identified', 'Greenfield', 'Unknown', 'Quillon Federal', 'QFS', 'None - Acme Widgets LLC',
      'research grant opportunity', 'R&D opportunity', 'Quillon Federal Systems LLC; Fake Corp LLC', `${QUILLON} (research grant opportunity)`,
      'Greenfield; Fake Corp LLC', 'Multiple - Fake Corp LLC', 'No incumbent, Fake Corp LLC']) expect(flags(f)).toEqual([f]);
    expect(flags([QUILLON])).toEqual([]);
    expect(flags(['Fake Corp LLC'])).toEqual(['Fake Corp LLC']);
    // Every field the briefing writes passes its own checker; every other field is flagged exactly when the briefing changes it.
    const holders = briefingHolders(c.data);
    for (const f of [QUILLON, 'None', 'QFS', 'Quillon Federal', `${QUILLON}; Fake Corp LLC`, 'research grant opportunity']) {
      expect(incumbentNotShownAsWritten(groundIncumbent(f, holders), holders)).toBe(false);
    }
  });
});
