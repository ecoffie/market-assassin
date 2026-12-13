/**
 * The DoD announcement beside an award that IS in the federal record (Eric, 2026-12-13, list item 1b): fill only empty
 * fields, label every announced value with its source and first-post date, never an amount, official value first. Plus
 * the three defects from the 11-award check: (a) a repost moved the date to the latest post, (b) two different awards
 * under one contract number were silently reduced to one, (c) the work location kept the completion clause when DoD
 * omitted a comma.
 */
import { describe, it, expect } from 'vitest';
import { announcementFields, announcementForAward, isDefenseAward, plainDescription } from './award-fill';
import { collapseReposts, toAnnouncedAward, type DodAwardDbRow, type DodAwardsSource } from './lookup';
import { cleanWorkLocation } from './parse';

const row = (p: Partial<DodAwardDbRow>): DodAwardDbRow => ({
  id: 'r', announcement_id: 'a', announcement_date: '2025-09-28', component: 'ARMY', ordinal: 1,
  raw_text: 'Acme Construction LLC, Wilmington, North Carolina, was awarded a $12,000,000 firm-fixed-price contract for dredging. Work will be performed in Wilmington, North Carolina, with an estimated completion date of April 30, 2027. U.S. Army Corps of Engineers, Wilmington, North Carolina, is the contracting activity (W912PM-26-C-A021).',
  parse_status: 'parsed', contractors: [{ name: 'Acme Construction LLC', location: 'Wilmington, North Carolina', small_business: true }],
  multiple_award: false, amount_usd: 12000000, action: 'award', contract_numbers: ['W912PM-26-C-A021'], primary_contract_number: 'W912PM-26-C-A021',
  modification_number: null, work_locations: 'Wilmington, North Carolina', completion_date: '2027-04-30',
  contracting_activity: 'U.S. Army Corps of Engineers, Wilmington, North Carolina', competed: true, offers_received: 3, obligated_at_award_usd: null,
  ...p,
});
const source = (rows: DodAwardDbRow[]): DodAwardsSource & { calls: number } => {
  const s = { calls: 0, byContractNumbers: async () => { s.calls += 1; return rows; }, search: async () => [] };
  return s;
};
const DOD = { awardingAgency: 'Department of Defense' };

describe('rule 1: only empty record fields are filled; a record value is never overwritten', () => {
  it('empty record fields are filled (filled=true, official=null)', () => {
    const f = announcementFields({ ...DOD, description: '', popCity: null, popState: null, popEnd: null, popPotentialEnd: null }, toAnnouncedAward(row({})));
    const by = Object.fromEntries(f.map((x) => [x.field, x]));
    expect(by.description).toMatchObject({ official: null, filled: true });
    expect(by.work_location).toMatchObject({ official: null, announced: 'Wilmington, North Carolina', filled: true });
    expect(by.completion_date).toMatchObject({ official: null, announced: '2027-04-30', filled: true });
  });
  it('a record value stays exactly as reported; the announcement is shown beside it, filled=false', () => {
    const award = { ...DOD, description: 'IGF::OT::IGF DREDGING', popCity: 'WILMINGTON', popState: 'NC', popPotentialEnd: '2027-05-15', competition: { offers_received: 3 } };
    const before = JSON.stringify(award);
    const f = announcementFields(award, toAnnouncedAward(row({})));
    expect(JSON.stringify(award)).toBe(before);
    for (const x of f) expect(x.filled).toBe(false);
    expect(f.find((x) => x.field === 'description')).toMatchObject({ official: 'IGF::OT::IGF DREDGING', filled: false });
    expect(f.find((x) => x.field === 'work_location')).toMatchObject({ official: 'WILMINGTON, NC', announced: 'Wilmington, North Carolina' });
    expect(f.find((x) => x.field === 'completion_date')).toMatchObject({ official: '2027-05-15', announced: '2027-04-30' });
  });
});

describe('rule 2: every announced value carries its source and date', () => {
  it('source is "from DoD announcement, <first-post date>"', () => {
    const f = announcementFields(DOD, toAnnouncedAward(row({ announcement_date: '2025-09-28' })));
    expect(f.length).toBeGreaterThan(0);
    for (const x of f) expect(x.source).toBe('from DoD announcement, 2025-09-28');
  });
});

describe('rule 3: description, work location, completion date and every firm, never amounts', () => {
  it('no field is an amount', () => {
    const fields = announcementFields(DOD, toAnnouncedAward(row({}))).map((x) => x.field);
    expect(fields).toEqual(['description', 'work_location', 'completion_date', 'offers']);
    expect(fields.join(' ')).not.toMatch(/amount|ceiling|obligat|value/i);
  });
  it('a multiple award lists every firm beside the record recipient', () => {
    const multi = row({ multiple_award: true, contractors: [{ name: 'Alpha Inc.', location: null, small_business: null }, { name: 'Beta LLC', location: null, small_business: null }, { name: 'Gamma Corp.', location: null, small_business: null }] });
    const f = announcementFields({ ...DOD, recipientName: 'ALPHA INC' }, toAnnouncedAward(multi));
    expect(f.find((x) => x.field === 'firms')).toMatchObject({ official: 'ALPHA INC', announced: 'Alpha Inc.; Beta LLC; Gamma Corp.', filled: false });
  });
});

describe('rule 4 + attachment: official first, announced beside; the paragraph is attached even when nothing is empty', () => {
  it('the full paragraph is attached as matched, with fields official-first', async () => {
    const award = { ...DOD, awardId: 'W912PM26CA021', description: 'DREDGING', popCity: 'WILMINGTON', popState: 'NC', popPotentialEnd: '2027-04-30', competition: { offers_received: 3 } };
    const b = await announcementForAward(source([row({})]), award, 'W912PM26CA021');
    expect(b.check).toBe('found');
    expect(b.matched?.description).toContain('was awarded a $12,000,000');
    expect(b.fields.every((x) => x.filled === false)).toBe(true);
    expect(Object.keys(b.fields[0]).slice(0, 2)).toEqual(['field', 'official']);
  });
  it('a non-Defense award is not looked up', async () => {
    const src = source([row({})]);
    const b = await announcementForAward(src, { awardingAgency: 'Department of Veterans Affairs', awardId: 'X' }, 'X');
    expect(b.check).toBe('not_applicable');
    expect(src.calls).toBe(0);
    expect(isDefenseAward({ awardingAgency: 'Department of Defense' })).toBe(true);
  });
});

describe('defects (a)(b)(c) through the fill path', () => {
  it('(a) the fill source shows the first post', async () => {
    const b = await announcementForAward(source([row({ announcement_date: '2025-09-29' }), row({ announcement_date: '2025-09-28' })]), DOD, 'W912PM26CA021');
    expect(b.fields[0].source).toBe('from DoD announcement, 2025-09-28');
  });
  it('(b) award in the record with a shared number: nothing is filled and both are listed', async () => {
    const mk = (d: string, amt: number, where: string) => row({ announcement_date: d, amount_usd: amt, work_locations: where, contract_numbers: ['SPE603-26-C-5016'], primary_contract_number: 'SPE603-26-C-5016' });
    const rows = [mk('2025-09-30', 11990000, 'Vandenberg Space Force Base, California'), mk('2025-09-29', 9680000, 'Patrick Space Force Base, Florida'), mk('2025-09-25', 9680000, 'Patrick Space Force Base, Florida')];
    const b = await announcementForAward(source(rows), { ...DOD, description: '' }, 'SPE60326C5016');
    expect(b.matched).toBeNull();
    expect(b.fields).toEqual([]);
    expect(b.shared).toHaveLength(2);
    expect(collapseReposts(rows.map(toAnnouncedAward))).toHaveLength(2);
  });
  it('(c) cleanWorkLocation strips the clause and keeps a plain place', () => {
    expect(cleanWorkLocation('Wilmington, North Carolina with an estimated completion date of April 30, 2027')).toBe('Wilmington, North Carolina');
    expect(cleanWorkLocation('Fort Bragg, North Carolina')).toBe('Fort Bragg, North Carolina');
  });
});

describe('rule 3: the description fill is the plain-language purpose, never a clause with an amount', () => {
  it('takes the purpose clause, not the whole paragraph', () => {
    expect(plainDescription(row({}).raw_text)).toBe('dredging');
    expect(announcementFields({ awardingAgency: 'Department of Defense' }, toAnnouncedAward(row({}))).find((f) => f.field === 'description')?.announced).toBe('dredging');
  });
  it('a purpose clause carrying a dollar figure is not used', () => {
    expect(plainDescription('Fuel Co. was awarded a contract for $5,000,000 of jet fuel. Work will be performed in Ohio.')).toBeNull();
    expect(plainDescription('Fuel Co. was awarded a contract for 1,250,000 gallons of fuel.')).toBeNull();
  });
});

describe('stated facts beside the record (coordinator acceptance run, 2026-12-13)', () => {
  const perOrder = row({
    work_locations: null, offers_received: 7,
    raw_text: 'Stantec Consulting Services Inc., Denver, Colorado, was awarded a $12,580,830 firm-fixed-price task order for fish passage design. Bids were solicited via the internet with seven received. Work locations and funding will be determined with each order, with an estimated completion date of Aug. 31, 2028. U.S. Army Corps of Engineers, Seattle, Washington, is the contracting activity (W912DW-26-F-A094).',
  });
  it('"determined with each order" is a labelled statement beside the record, never a location fill', () => {
    const f = announcementFields({ awardingAgency: 'Department of Defense', popCity: 'OLDTOWN', popState: 'ID' }, toAnnouncedAward(perOrder));
    expect(f.find((x) => x.field === 'work_location')).toBeUndefined();
    expect(f.find((x) => x.field === 'work_location_statement')).toMatchObject({ official: 'OLDTOWN, ID', announced: 'determined with each order', filled: false });
  });
  it('a record with no location is not "filled" by the statement', () => {
    const f = announcementFields({ awardingAgency: 'Department of Defense' }, toAnnouncedAward(perOrder));
    expect(f.find((x) => x.field === 'work_location_statement')).toMatchObject({ official: null, filled: false });
  });
  it('offers: the record first, the announcement beside it, a disagreement said plainly', () => {
    const f = announcementFields({ awardingAgency: 'Department of Defense', competition: { offers_received: 1 } }, toAnnouncedAward(perOrder));
    expect(f.find((x) => x.field === 'offers')).toMatchObject({ official: '1 offer', announced: '7 bids', filled: false, conflict: true, note: 'official record: 1 offer; DoD announcement: 7 bids' });
  });
  it('offers the record leaves unreported are filled and labelled; agreement carries no conflict', () => {
    const none = announcementFields({ awardingAgency: 'Department of Defense', competition: { offers_received: null } }, toAnnouncedAward(perOrder));
    expect(none.find((x) => x.field === 'offers')).toMatchObject({ official: null, announced: '7 bids', filled: true });
    const same = announcementFields({ awardingAgency: 'Department of Defense', competition: { offers_received: 7 } }, toAnnouncedAward(perOrder));
    expect(same.find((x) => x.field === 'offers')?.conflict).toBeUndefined();
  });
});
