import { describe, expect, it } from 'vitest';
import { loadCases, promptFor, agenciesOf, type DailyCase } from '../../../../scripts/eval-briefing-daily';
import { groundBriefing } from '../eval/daily-grounding';
import { briefingHolders, dailyBriefingOpportunities, type AIBriefingOpportunity } from './ai-briefing-generator';
import { INCUMBENT_NOT_IDENTIFIED, groundIncumbent, usableHolders, wordsNamingNoHolder } from './incumbent-grounding';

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

  it('text around a real holder never reaches the customer: the data spelling is shown', () => {
    for (const f of [`${QUILLON} (research grant opportunity)`, `${QUILLON} (and Fake Corp LLC)`, `${QUILLON}; research grant opportunity`,
      'Quillon Federal Systems, Inc.', 'quillon federal systems', 'Quillon Federal', QUILLON]) {
      expect(shown('rd-heavy', f)).toBe(QUILLON);
    }
  });

  it('a different wording of a holder, or a non-leading part of it, reads not identified', () => {
    expect(shown('rd-heavy', 'Quillon Systems')).toBe(NI);
    expect(shown('rd-heavy', 'Federal Systems')).toBe(NI);
    expect(shown('rd-heavy', 'Quillon')).toBe(NI); // one word is too little to name a holder with a longer name
  });

  // Gemini 4 Neon at eab5b12: real holder spellings from the repo, written the way a model writes them.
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
    ['ADAMS AND ASSOCIATES INC', 'Adams and Associates; research grant opportunity'],
    ['TRAINING, REHABILITATION, & DEVELOPMENT INSTITUTE, INC.', 'TRAINING, REHABILITATION, & DEVELOPMENT INSTITUTE, INC.; research grant opportunity'],
    ['M/A-COM TECHNOLOGY SOLUTIONS INC', 'M/A-COM Technology Solutions; research grant opportunity'],
    ['THE BOEING COMPANY', 'Boeing'],
  ])('holder "%s" written as "%s" is shown as the data writes it', (holder, field) => {
    expect(groundIncumbent(field, [holder, QUILLON])).toBe(holder);
  });

  // Codex review at c8794a3: holders sharing their first words must not add a second incumbent.
  const GDIT = 'GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.';
  const GDMS = 'GENERAL DYNAMICS MISSION SYSTEMS, INC.';
  it('an exact name is one holder even when another holder starts with the same words', () => {
    expect(groundIncumbent(GDIT, [GDIT, GDMS])).toBe(GDIT);
    expect(groundIncumbent('General Dynamics Mission Systems', [GDIT, GDMS])).toBe(GDMS);
  });
  it('a shortened name two holders share names neither', () => {
    expect(groundIncumbent('General Dynamics', [GDIT, GDMS])).toBe(NI);
    expect(groundIncumbent('General Dynamics', [GDIT])).toBe(GDIT); // unique in the list: still found
  });
  it('a holder found only inside a longer holder name is not a second incumbent', () => {
    expect(groundIncumbent('General Dynamics Information Technology', [GDIT, 'GENERAL DYNAMICS CORP'])).toBe(GDIT);
  });
  it('a holder named on its own later in the field is kept even when it also appears inside a longer name', () => {
    const GD = 'GENERAL DYNAMICS CORP';
    expect(groundIncumbent('General Dynamics Information Technology; General Dynamics Corp', [GDIT, GD])).toBe(`${GDIT}; ${GD}`);
    expect(groundIncumbent('General Dynamics Corp; General Dynamics Information Technology', [GDIT, GD])).toBe(`${GDIT}; ${GD}`);
    expect(wordsNamingNoHolder('General Dynamics Information Technology; General Dynamics Corp', [GDIT, GD])).toEqual([]);
  });
  it('the words that name no holder are the ones the briefing drops', () => {
    expect(wordsNamingNoHolder(`${QUILLON}; Fake Corp LLC`, [QUILLON])).toEqual(['fake']);
    expect(wordsNamingNoHolder('Quillon Federal Systems and AT & T Enterprises', [QUILLON, 'AT&T ENTERPRISES, LLC'])).toEqual([]);
    expect(wordsNamingNoHolder('SAIC', ['SCIENCE APPLICATIONS INTERNATIONAL CORPORATION'])).toEqual([]);
    expect(wordsNamingNoHolder(GDIT, [GDIT, GDMS])).toEqual([]);
  });

  it('two holders named in one field are both shown, each as the data writes it', () => {
    expect(groundIncumbent('Quillon Federal Systems and AT & T Enterprises', [QUILLON, 'AT&T ENTERPRISES, LLC'])).toBe(`${QUILLON}; AT&T ENTERPRISES, LLC`);
  });

  // Initials name a holder only when unambiguous (Eric/Neon at eab5b12: "SAIC" was hidden).
  it.each([
    ['SCIENCE APPLICATIONS INTERNATIONAL CORPORATION', 'SAIC'],
    ['COMPUTER SCIENCES CORPORATION', 'CSC'],
    ['NORTHROP GRUMMAN CORPORATION', 'NGC'],
    ['L & M TECHNOLOGIES INC', 'LMT'],
    ['QUILLON FEDERAL SYSTEMS LLC', 'QFS'],
  ])('holder "%s": "%s" is shown as the data writes it', (holder, field) => {
    expect(groundIncumbent(field, [holder, 'AT&T ENTERPRISES, LLC'])).toBe(holder);
  });

  it.each([
    ['BOOZ ALLEN ASSOCIATES LLC', 'BAA'], // an acquisition term, never initials
    ['NATIONAL INSTITUTE HOLDINGS LLC', 'NIH'], // an agency
    ['REDSTONE DEFENSE INC', 'R&D'], // two letters
    ['REDSTONE DEFENSE INC', 'RD'],
    ['SCIENCE APPLICATIONS INTERNATIONAL CORPORATION', 'SAIC research grant'], // not the whole field
  ])('holder "%s": "%s" reads not identified', (holder, field) => {
    expect(groundIncumbent(field, [holder])).toBe(NI);
  });

  it('initials two holders share read not identified', () => {
    expect(groundIncumbent('CSC', ['COMPUTER SCIENCES CORPORATION', 'CENTRAL SECURITY CORP'])).toBe(NI);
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

  it('the eval checker agrees with the briefing when given the holder list', () => {
    const c = caseOf('rd-heavy');
    const flags = (incumbent: string) => groundBriefing({ opportunities: [opp(incumbent)], teamingPlays: [] }, promptFor(c), agenciesOf(c), briefingHolders(c.data))
      .invented.filter((f) => f.kind === 'incumbent').map((f) => f.value);
    expect(flags(QUILLON)).toEqual([]);
    expect(flags('Quillon Federal Systems')).toEqual([]);
    expect(flags(NI)).toEqual([]);
    expect(flags('None')).toEqual([]);
    expect(flags('None - Acme Widgets LLC')).toEqual(['None - Acme Widgets LLC']);
    expect(flags('research grant opportunity')).toEqual(['research grant opportunity']);
    expect(flags('R&D opportunity')).toEqual(['R&D opportunity']);
    // Codex review at c8794a3: a listed holder next to an unlisted company is flagged, not passed.
    expect(flags(`Quillon Federal Systems LLC; Fake Corp LLC`)).toEqual(['Quillon Federal Systems LLC; Fake Corp LLC']);
    expect(flags(`${QUILLON} (research grant opportunity)`)).toEqual([`${QUILLON} (research grant opportunity)`]);
    // Codex review at 07d7603: a placeholder word followed by an invented company is checked, not exempt.
    for (const f of ['Greenfield; Fake Corp LLC', 'Multiple - Fake Corp LLC', 'No incumbent, Fake Corp LLC']) expect(flags(f)).toEqual([f]);
    for (const f of ['Greenfield', 'No incumbent identified', 'Unknown']) expect(flags(f)).toEqual([]);
  });
});
