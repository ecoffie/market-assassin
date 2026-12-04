import { describe, expect, it } from 'vitest';
import { naicsReference, pscDisplayTitle, pscReference } from './code-titles';
import { naicsBasisWithAwardEvidence } from './section-5-taxonomy';
import { competitionAuthority } from './section-9-history';
import { evidence, unknown, value } from './grounding';

describe('MRR-03 reference titles', () => {
  it('PSC R425 renders "Support Professional: Engineering/Technical" from the GSA PSC Manual', () => {
    const r = pscReference('R425')!;
    expect(r.officialTitle).toBe('SUPPORT- PROFESSIONAL: ENGINEERING/TECHNICAL');
    expect(r.title).toBe('Support Professional: Engineering/Technical');
    expect(r.category).toBe('service');
    expect(r.group).toMatch(/^R4 /);
  });
  it('NAICS 541330 has its Census 2022 title and sector', () => {
    expect(naicsReference('541330')).toEqual({ code: '541330', title: 'Engineering Services', sector: 'Professional, Scientific, and Technical Services' });
    expect(naicsReference('336411')?.sector).toBe('Manufacturing'); // a ranged sector (31-33)
  });
  it('a code missing from a table stays unknown: null, never a generated title', () => {
    expect(pscReference('ZZZ9')).toBeNull();
    expect(naicsReference('999999')).toBeNull();
    expect(naicsReference('')).toBeNull();
    expect(pscReference(undefined)).toBeNull();
  });
  it('the PSC display title only changes case and the "WORD- " dash', () => {
    expect(pscDisplayTitle('IT AND TELECOM- BUSINESS APPLICATION SOFTWARE (PERPETUAL LICENSE SOFTWARE)')).toBe('IT and Telecom Business Application Software (Perpetual License Software)');
    expect(pscDisplayTitle('R&D- DEFENSE OTHER: BASIC RESEARCH')).toBe('R&D Defense Other: Basic Research');
    expect(pscDisplayTitle('GUNS, THROUGH 30MM')).toBe('Guns, Through 30mm');
  });
});

describe('MRR-03 basis for NAICS selection uses §9 award evidence, never prior use alone', () => {
  const ev = evidence('test', {});
  const s5 = (o: Partial<Parameters<typeof naicsBasisWithAwardEvidence>[0]> = {}) => ({
    primaryNaics: value('541330', ev), naicsTitle: value('Engineering Services', ev),
    naicsBasis: value('Measured against federal obligations matching the exact phrase "x": $1.0M across 3 NAICS code(s).', ev), ...o,
  });
  const award = (code: string) => ({ naics: value(code, ev) });
  it('adds the definition and the §9 count to the measured basis', () => {
    const b = naicsBasisWithAwardEvidence(s5(), [award('541330'), award('541330'), award('541611'), { naics: unknown<string>('n/a') }]);
    expect(b.state).toBe('value');
    const t = (b as { value: string }).value;
    expect(t).toMatch(/^NAICS 541330 is defined as "Engineering Services" \(Census NAICS 2022\)\./);
    expect(t).toMatch(/Of the 3 awards listed in §9 that report a NAICS code, 2 were coded 541330\./);
    expect(t).toMatch(/Prior use is supporting evidence only, not the basis on its own\./);
  });
  it('a retired 2017 code names the 2022 code it merged into, never claims the new title for itself', () => {
    const b = naicsBasisWithAwardEvidence(s5({ primaryNaics: value('333318', ev), naicsTitle: value('Commercial and Service Industry Machinery Manufacturing', ev) }), []);
    expect((b as { value: string }).value).toMatch(/^NAICS 333318 was merged into 333310 in NAICS 2022, which is defined as "Commercial and Service Industry Machinery Manufacturing"/);
    const withAwards = naicsBasisWithAwardEvidence(s5({ primaryNaics: value('333318', ev), naicsTitle: value('Commercial and Service Industry Machinery Manufacturing', ev) }), [award('333318'), award('333310')]);
    expect((withAwards as { value: string }).value).toMatch(/2 were coded 333318 or its NAICS 2022 successor 333310\./);
  });
  it('with no measured market, the definition carries the basis; prior use is only supporting', () => {
    const b = naicsBasisWithAwardEvidence(s5({ naicsBasis: unknown('no coverage') }), [award('541330')]);
    expect((b as { value: string }).value).toMatch(/rests on the code definition/);
  });
  it('prior use alone NEVER becomes a basis (no definition, no measured market → unchanged unknown)', () => {
    const b = naicsBasisWithAwardEvidence(s5({ naicsTitle: unknown('no title'), naicsBasis: unknown('no coverage') }), [award('541330')]);
    expect(b.state).toBe('unknown');
  });
});

describe('MRR-04 procurement authority from the award record', () => {
  it('reads the FAR citation from the record text, verbatim', () => {
    expect(competitionAuthority('ONLY ONE SOURCE-OTHER (FAR 6.302-1 OTHER)')).toBe('FAR 6.302-1 OTHER (only one source-other)');
    expect(competitionAuthority('URGENCY (FAR 6.302-2)')).toBe('FAR 6.302-2 (urgency)');
    expect(competitionAuthority('SAP NON-COMPETITION (FAR 13)')).toBe('FAR 13 (sap non-competition)');
  });
  it('keeps a NESTED FAR citation verbatim (6.302-5 / 6.302-1 subparagraph forms)', () => {
    expect(competitionAuthority('AUTHORIZED BY STATUTE (FAR 6.302-5(A)(2)(I))')).toBe('FAR 6.302-5(A)(2)(I) (authorized by statute)');
    expect(competitionAuthority('UNIQUE SOURCE (FAR 6.302-1(B)(1))')).toBe('FAR 6.302-1(B)(1) (unique source)');
    expect(competitionAuthority('FOLLOW-ON CONTRACT (FAR 6.302-1(A)(2)(II/III))')).toBe('FAR 6.302-1(A)(2)(II/III) (follow-on contract)');
  });
  it('no reason → null (never guessed); a reason without a citation is shown exactly as stated, never re-cased', () => {
    expect(competitionAuthority(null)).toBeNull();
    expect(competitionAuthority(undefined)).toBeNull();
    expect(competitionAuthority('')).toBeNull();
    expect(competitionAuthority('RESALE')).toBe('RESALE');
    expect(competitionAuthority('BRAND NAME DESCRIPTION (SEE J&A 12(B))')).toBe('BRAND NAME DESCRIPTION (SEE J&A 12(B))');
  });
});
