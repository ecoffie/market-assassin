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
    expect(groundIncumbent('Quillon Federal Systems; AT & T Enterprises', [QUILLON, ATT])).toBe(`${QUILLON}; ${ATT}`);
    expect(groundIncumbent(`${QUILLON}; THE BUILDING PEOPLE LLC`, [QUILLON, 'THE BUILDING PEOPLE LLC'])).toBe(`${QUILLON}; THE BUILDING PEOPLE LLC`);
    const GDIT = 'GENERAL DYNAMICS INFORMATION TECHNOLOGY, INC.';
    const GD = 'GENERAL DYNAMICS CORP';
    expect(groundIncumbent('General Dynamics Information Technology; General Dynamics Corp', [GDIT, GD])).toBe(`${GDIT}; ${GD}`);
    expect(groundIncumbent(GDIT, [GDIT, GD, 'GENERAL DYNAMICS MISSION SYSTEMS, INC.'])).toBe(GDIT);
    expect(groundIncumbent([QUILLON, ATT], [QUILLON, ATT])).toBe(`${QUILLON}; ${ATT}`); // a list from the model
    const KC = 'KEARNEY & COMPANY, P.C.';
    expect(groundIncumbent(`Kearney & Company, P.C.; ${QUILLON}`, [KC, QUILLON])).toBe(`${KC}; ${QUILLON}`);
    // Neon at 0c14a12: names are never split on "and" or ",", so two names joined that way name nobody ...
    expect(groundIncumbent('Quillon Federal Systems and AT & T Enterprises', [QUILLON, ATT])).toBe(NI);
    expect(groundIncumbent(`Kearney & Company, P.C., and ${QUILLON}`, [KC, QUILLON])).toBe(NI);
    expect(incumbentNotShownAsWritten(`Kearney & Company, P.C., and ${QUILLON}`, [KC, QUILLON])).toBe(true);
    // ... and one holder's name is never split into two others, or two names glued into one.
    const split: Array<[string, string[]]> = [
      ['GENERAL DYNAMICS INFORMATION TECHNOLOGY INC', ['GENERAL DYNAMICS CORPORATION', 'INFORMATION TECHNOLOGY INC']],
      ['SUMMIT CONSULTING LLC', ['SUMMIT INC', 'CONSULTING LLC']],
      ['CHENEGA RELIABLE SERVICES LLC', ['CHENEGA LLC', 'RELIABLE SERVICES LLC']],
      ['NORTHROP GRUMMAN SYSTEMS CORPORATION', ['NORTHROP GRUMMAN CORPORATION', 'SYSTEMS CORPORATION']],
      ['DELOITTE CONSULTING LLP', ['DELOITTE LLP', 'CONSULTING LLP']],
      ['KEARNEY & SONS INC', ['KEARNEY INC', 'SONS INC']],
    ];
    for (const [written, others] of split) {
      expect(groundIncumbent(written, others)).toBe(NI);
      expect(groundIncumbent(written, [...others, written])).toBe(written);
    }
    expect(groundIncumbent('Alpha Inc, Beta Inc', ['ALPHA BETA INC', 'ALPHA INC', 'BETA INC'])).toBe(NI);
    expect(groundIncumbent('Alpha Inc; Beta Inc', ['ALPHA BETA INC', 'ALPHA INC', 'BETA INC'])).toBe('ALPHA INC; BETA INC');
  });

  // Gemini 4 Neon at 553d1f9 (per-user-snapshot): one company in ALL CAPS and Title Case is one holder.
  // Neon at 0c14a12: legal words count unless they END the name; text in parentheses counts.
  it.each([
    ['PA & ASSOCIATES LLC', 'Associates LLC'],
    ['PA CONSULTING GROUP', 'Consulting Group LLC'],
    ['CO-OP SOLUTIONS', 'Op Solutions'],
    ['PC CONNECTION INC', 'Connection Inc'],
    ['LP SERVICES INC', 'Services Inc'],
    ['COMPANY X INC', 'X Inc'],
    ['LIMITED BRANDS INC', 'Brands Inc'],
    ['CACI, INC. - FEDERAL', 'CACI Federal'],
    ['QUILLON FEDERAL SYSTEMS LLC', 'Quillon Federal Systems (the company)'],
    ['QUILLON FEDERAL SYSTEMS LLC', 'Company: Quillon Federal Systems'],
    ['QUILLON FEDERAL SYSTEMS LLC', 'Quillon Federal Systems (PA)'],
    ['QUILLON FEDERAL SYSTEMS LLC', 'Quillon Federal Systems (CO)'],
  ])('holder "%s" is not named by "%s"', (holder, field) => {
    expect(groundIncumbent(field, [holder])).toBe(NI);
    expect(incumbentNotShownAsWritten(field, [holder])).toBe(true);
  });

  it.each([
    ['PA & ASSOCIATES LLC', 'PA & Associates'],
    ['PA CONSULTING GROUP', 'PA Consulting Group'],
    ['CO-OP SOLUTIONS', 'Co-op Solutions'],
    ['CO-OP SOLUTIONS', 'Coop Solutions'],
    ['DELOITTE & TOUCHE LLP', 'Deloitte & Touche Limited Liability Partnership'],
    ['SMITH & JONES PLLC', 'Smith & Jones Professional Limited Liability Company'],
    ['KEARNEY & COMPANY, P.C.', 'Kearney & Company Professional Corporation'],
    ['ALPHA BETA JV LLC', 'Alpha Beta Joint Venture'],
    ['ALPHA BETA JOINT VENTURE', 'Alpha Beta JV'],
    ['JOSÉ GARCÍA CONSTRUCTION LLC', 'Jose Garcia Construction'],
    ['JOSE GARCIA CONSTRUCTION LLC', 'José García Construction'],
    ['B & P RESEARCH INSTITUTE', 'B & P Research Institute'],
  ])('holder "%s" is named exactly by "%s"', (holder, field) => {
    expect(groundIncumbent(field, [holder, QUILLON])).toBe(holder);
    expect(incumbentNotShownAsWritten(field, [holder, QUILLON])).toBe(false);
  });

  it('placeholder recipients in the data are not holders', () => {
    const placeholders = ['MULTIPLE RECIPIENTS', 'MISCELLANEOUS FOREIGN AWARDEES', 'FOREIGN AWARDEES (UNDISCLOSED)', 'NOT APPLICABLE',
      'MULTIPLE AWARD', 'MULTIPLE INCUMBENTS', 'TO BE DETERMINED', 'UNIDENTIFIED', 'REDACTED DUE TO PII', 'Various Vendors'];
    expect(usableHolders([...placeholders, QUILLON])).toEqual([QUILLON]);
    for (const p of placeholders) expect(groundIncumbent(p, [p])).toBe(NI);
  });

  it('the checker flags a field the briefing changes: a trailing "and", a holder written twice, a non-text list entry', () => {
    for (const f of [`${QUILLON} and`, `${QUILLON} &`, `${QUILLON}; ${QUILLON}`, `${QUILLON}; Quillon Federal Systems`, `${QUILLON};`]) {
      expect(incumbentNotShownAsWritten(f, [QUILLON]), f).toBe(true);
    }
    expect(incumbentNotShownAsWritten([QUILLON, 42], [QUILLON])).toBe(true);
    expect(incumbentNotShownAsWritten([QUILLON, QUILLON], [QUILLON])).toBe(true);
    expect(incumbentNotShownAsWritten([QUILLON], [QUILLON])).toBe(false);
    expect(incumbentNotShownAsWritten(42, [QUILLON])).toBe(true);
  });

  // Codex (bdb8174, bbc3a13) and Neon (3400a94, 72f3bab) each found a new wrong holder in ";"-name matching. A ";" in
  // a name cannot be told from the separator between holders, and no holder name in the repo's data has one.
  it('a name with ";" in it is never a holder; parts are never joined into a holder', () => {
    for (const h of ['ACME; WIDGETS LLC', 'ACME;;WIDGETS LLC', 'THE; ACME LLC', 'ACME; THE WIDGETS LLC']) {
      expect(usableHolders([h]), h).toEqual([]);
      expect(groundIncumbent(h, [h]), h).toBe(NI);
    }
    expect(groundIncumbent('ACME; WIDGETS LLP', ['ACME; WIDGETS INC.', 'ACME; WIDGETS LLP'])).toBe(NI);
    expect(groundIncumbent(`ACME; WIDGETS LLC; ${QUILLON}`, ['ACME; WIDGETS LLC', QUILLON])).toBe(QUILLON);
    expect(incumbentNotShownAsWritten(`ACME; WIDGETS LLC; ${QUILLON}`, ['ACME; WIDGETS LLC', QUILLON])).toBe(true);
    const SC = ['SUMMIT INC', 'CONSULTING LLC', 'SUMMIT CONSULTING LLC'];
    expect(groundIncumbent('Summit; Consulting LLC', SC)).toBe('SUMMIT INC; CONSULTING LLC');
    expect(incumbentNotShownAsWritten('Summit; Consulting LLC', SC)).toBe(false);
    expect(groundIncumbent('Summit; Consulting LLC', ['SUMMIT CONSULTING LLC'])).toBe(NI);
    const AB = ['ACME INC', 'BETA LLC'];
    expect(groundIncumbent('ACME INC; BETA LLC', AB)).toBe('ACME INC; BETA LLC');
    expect(groundIncumbent('ACME LLC; BETA; GAMMA LLC', ['ACME LLC', 'GAMMA INC'])).toBe('ACME LLC; GAMMA INC');
    expect(incumbentNotShownAsWritten('ACME LLC; BETA; GAMMA LLC', ['ACME LLC', 'GAMMA INC'])).toBe(true);
  });

  // Neon at 72f3bab.
  it('"&" and "and" never join letters into another word', () => {
    const cases: Array<[string, string]> = [
      ['THE RAND CORPORATION', 'R &'], ['THE RAND CORPORATION', 'R and'], ['THE RAND CORPORATION', 'R & Co.'],
      ['SANDS CONSTRUCTION LLC', 'S & S Construction'], ["LAND O'LAKES  INC.", "L & O'Lakes Inc."],
      ['ROCKY BRANDS  INC.', 'Rocky Br & s Inc.'], ['CHAND LLC', 'CH & CO.'],
    ];
    for (const [holder, f] of cases) {
      expect(groundIncumbent(f, [holder]), f).toBe(NI);
      expect(incumbentNotShownAsWritten(f, [holder]), f).toBe(true);
    }
    expect(groundIncumbent('S&S Construction', ['S & S CONSTRUCTION LLC'])).toBe('S & S CONSTRUCTION LLC');
    expect(groundIncumbent('Land O Lakes', ["LAND O'LAKES  INC."])).toBe("LAND O'LAKES  INC.");
  });

  it('a spelling without a legal form is the same holder as the one with it', () => {
    const pairs: Array<[string, string]> = [['LEIDOS INC', 'Leidos'], ['PERATON INC.', 'Peraton'], ['KPMG L.L.P.', 'KPMG'],
      ['GENERAL DYNAMICS INFORMATION TECHNOLOGY  INC.', 'General Dynamics Information Technology'], [QUILLON, 'Quillon Federal Systems']];
    for (const [suffixed, bare] of pairs) {
      for (const order of [[suffixed, bare], [bare, suffixed]]) {
        expect(usableHolders(order), bare).toEqual([suffixed]);
        expect(groundIncumbent(`${bare} LLC`, order), bare).toBe(suffixed);
        expect(groundIncumbent(`${bare} Corp`, order), bare).toBe(suffixed);
        expect(groundIncumbent(`${suffixed}; ${bare}`, order), bare).toBe(suffixed);
        expect(incumbentNotShownAsWritten(`${suffixed}; ${bare}`, order), bare).toBe(true);
      }
    }
    const d = { recompetes: [{ incumbentName: 'LEIDOS INC' }], awards: [], contractors: [{ companyName: 'Leidos' }] };
    expect(briefingHolders(d)).toEqual(['LEIDOS INC']);
    // Two legal forms in the data: a bare spelling cannot say which, so it is dropped.
    expect(usableHolders(['Guidehouse', 'GUIDEHOUSE INC.', 'GUIDEHOUSE LLP'])).toEqual(['GUIDEHOUSE INC.', 'GUIDEHOUSE LLP']);
  });

  it('the checker flags the not-identified text written twice', () => {
    expect(incumbentNotShownAsWritten([NI, NI], [QUILLON])).toBe(true);
    expect(incumbentNotShownAsWritten(`${NI}; ${NI}`, [QUILLON])).toBe(true);
  });

  it('"The" is dropped from one end only; L.C. and foreign legal forms are legal forms', () => {
    expect(groundIncumbent('The Quillon Federal Systems the', [QUILLON])).toBe(NI);
    expect(groundIncumbent('Gryphon Technologies', ['GRYPHON TECHNOLOGIES  L.C.'])).toBe('GRYPHON TECHNOLOGIES  L.C.');
    expect(groundIncumbent('Siemens', ['SIEMENS AG'])).toBe('SIEMENS AG');
    expect(groundIncumbent('Arcadis', ['ARCADIS N.V.'])).toBe('ARCADIS N.V.');
    expect(groundIncumbent('CBE Group, Inc.', ['CBE GROUP  INC. THE'])).toBe('CBE GROUP  INC. THE');
  });

  // Neon at 3400a94.
  it('a placeholder in any ";" part names nobody, even when a holder of that name is listed', () => {
    const GI = 'GREENFIELD INC';
    for (const [f, holders, shown] of [
      [`${QUILLON}; Greenfield`, [QUILLON, GI], QUILLON],
      ['Greenfield; research grant opportunity', [GI], NI],
      ['Greenfield;', [GI], NI],
      [`${QUILLON}; None`, [QUILLON, 'NONE INC'], QUILLON],
      ['MULTIPLE RECIPIENTS; Fake Corp', ['MULTIPLE RECIPIENTS'], NI],
    ] as Array<[string, string[], string]>) {
      expect(groundIncumbent(f, holders), f).toBe(shown);
      expect(incumbentNotShownAsWritten(f, holders), f).toBe(true);
    }
  });

  it('USASpending recipient placeholders (isMaskedRecipient) are not holders', () => {
    for (const p of ['DOMESTIC AWARDEES (UNDISCLOSED)', 'GPC FOREIGN CONTRACTOR CONSOLIDATED REPORTING', 'PRIVATE INDIVIDUAL',
      'INDIVIDUAL RECIPIENT', 'UNKNOWN RECIPIENT', 'CONSOLIDATED REPORTING', 'GPC CONSOLIDATED', 'GPC PURCHASES']) {
      expect(usableHolders([p]), p).toEqual([]);
      expect(groundIncumbent(p, [p]), p).toBe(NI);
      expect(incumbentNotShownAsWritten(p, [p]), p).toBe(true);
    }
  });

  it('a legal-sounding word inside the name counts; only a whole legal form at the end is dropped', () => {
    const cases: Array<[string, string, boolean]> = [
      ['COAST PROFESSIONAL  INC.', 'Coast', false],
      ['COAST PROFESSIONAL  INC.', 'Coast Professional', true],
      ['ASSOCIATED PARTNERSHIP LTD.', 'Associated', false],
      ['ASSOCIATED PARTNERSHIP LTD.', 'Associated Partnership', true],
      ['FOUR RIVERS NUCLEAR PARTNERSHIP  LLC', 'Four Rivers Nuclear', false],
      ['FOUR RIVERS NUCLEAR PARTNERSHIP  LLC', 'Four Rivers Nuclear Partnership, LLC', true],
    ];
    for (const [holder, f, named] of cases) expect(groundIncumbent(f, [holder]), f).toBe(named ? holder : NI);
    expect(usableHolders(['COAST PROFESSIONAL  INC.', 'COAST INC'])).toEqual(['COAST PROFESSIONAL  INC.', 'COAST INC']);
    expect(groundIncumbent('Coast Inc', ['COAST PROFESSIONAL  INC.', 'COAST INC'])).toBe('COAST INC');
  });

  it('"& Co." and "& Company" are part of the name: a dangling "and" names nobody, and no two names collide', () => {
    const named: Array<[string, string]> = [
      ['MERCK & CO.  INC.', 'Merck & Co.'], ['MERCK & CO.  INC.', 'Merck and Company, Inc.'], ['DEERE & COMPANY', 'Deere & Co'],
      ['BECTON, DICKINSON AND COMPANY', 'Becton Dickinson & Co.'], ['KEARNEY & COMPANY, P.C.', 'Kearney and Co.'],
    ];
    for (const [holder, f] of named) expect(groundIncumbent(f, [holder]), f).toBe(holder);
    const notNamed: Array<[string, string]> = [
      ['KEARNEY & COMPANY, P.C.', 'Kearney and'], ['KEARNEY & COMPANY, P.C.', 'Kearney &'], ['MERCK & CO.  INC.', 'Merck &'],
      ['MERCK & CO.  INC.', 'Merck and'], ['DEERE & COMPANY', 'Deere &'], ['BECTON, DICKINSON AND COMPANY', 'Becton, Dickinson and'],
      ['CHAND LLC', 'CH & CO.'], ['THE RAND CORPORATION', 'R & CO.'], ['KEARNEY & COMPANY, P.C.', 'Kearney'],
    ];
    for (const [holder, f] of notNamed) {
      expect(groundIncumbent(f, [holder]), f).toBe(NI);
      expect(incumbentNotShownAsWritten(f, [holder]), f).toBe(true);
    }
  });

  it('one company in two legal forms is two holders: the form decides, and without it the part names nobody', () => {
    const GH = ['GUIDEHOUSE INC.', 'GUIDEHOUSE LLP'];
    expect(usableHolders(GH)).toEqual(GH);
    expect(groundIncumbent('Guidehouse Inc', GH)).toBe('GUIDEHOUSE INC.');
    expect(groundIncumbent('Guidehouse, L.L.P.', GH)).toBe('GUIDEHOUSE LLP');
    expect(groundIncumbent('Guidehouse', GH)).toBe(NI);
    expect(incumbentNotShownAsWritten('Guidehouse', GH)).toBe(true);
    expect(groundIncumbent('BAE Systems, Inc.', ['BAE SYSTEMS PLC', 'BAE SYSTEMS, INC.'])).toBe('BAE SYSTEMS, INC.');
    expect(groundIncumbent('Guidehouse', ['GUIDEHOUSE INC.'])).toBe('GUIDEHOUSE INC.'); // one form listed: it is the holder
    // Inc = Incorporated, Corp = Corporation: one legal entity, kept once.
    expect(usableHolders(['LOCKHEED MARTIN CORPORATION', 'LOCKHEED MARTIN CORP'])).toEqual(['LOCKHEED MARTIN CORPORATION']);
    expect(groundIncumbent('Lockheed Martin', ['LOCKHEED MARTIN CORPORATION', 'LOCKHEED MARTIN CORP'])).toBe('LOCKHEED MARTIN CORPORATION');
  });

  it('FPDS writes the article last ("BOEING COMPANY  THE"); either order names the holder', () => {
    expect(groundIncumbent('The Boeing Company', ['BOEING COMPANY  THE'])).toBe('BOEING COMPANY  THE');
    expect(groundIncumbent('Geo Group, Inc.', ['GEO GROUP  INC.  THE'])).toBe('GEO GROUP  INC.  THE');
  });

  it('the not-identified text as a one-item list is not flagged, like the plain text', () => {
    expect(incumbentNotShownAsWritten([NI], [QUILLON])).toBe(false);
    expect(incumbentNotShownAsWritten(NI, [QUILLON])).toBe(false);
    expect(incumbentNotShownAsWritten([NI, QUILLON], [QUILLON])).toBe(true);
  });

  it('enriched-intel incumbents count as holders the model saw, beyond the first 50 recompetes', () => {
    const d = { recompetes: Array.from({ length: 60 }, (_, i) => ({ incumbentName: `HOLDER ${i} LLC` })), awards: [], contractors: [] };
    expect(briefingHolders(d)).not.toContain('HOLDER 55 LLC');
    expect(briefingHolders(d, ['HOLDER 55 LLC', null])).toContain('HOLDER 55 LLC');
  });

  it('the eval checker does not read a holder name in the incumbent field as an agency or an invented company', () => {
    for (const holder of ['L3HARRIS RESEARCH CENTER', 'B & P RESEARCH INSTITUTE']) {
      const r = groundBriefing({ opportunities: [{ incumbent: holder }] }, holder, [], [holder]);
      expect(r.invented, holder).toEqual([]);
    }
    const r = groundBriefing({ opportunities: [{ agency: 'Department of Defense', incumbent: 'NATIONAL OPINION RESEARCH CENTER' }] },
      'Department of Defense NATIONAL OPINION RESEARCH CENTER', ['Department of Defense'], ['NATIONAL OPINION RESEARCH CENTER']);
    expect(r.invented).toEqual([]);
  });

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
