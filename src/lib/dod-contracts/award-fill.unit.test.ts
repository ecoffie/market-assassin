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

describe('a reused order number fills only from the announcement that IS this award (Codex P2 on #3364)', () => {
  // Order N00024-26-F-7001 exists under two vehicles: Alpha's under D4312 is announced, Beta's under D9999 is the record.
  const alpha = row({
    id: 'alpha', action: 'order', contract_numbers: ['N00024-26-F-7001', 'N00024-21-D-4312'], primary_contract_number: 'N00024-26-F-7001',
    contractors: [{ name: 'Alpha Marine LLC', location: 'Norfolk, Virginia', small_business: false }],
    raw_text: 'Alpha Marine LLC, Norfolk, Virginia, was awarded a $4,000,000 order (N00024-26-F-7001) against contract N00024-21-D-4312 for ship repair. Work will be performed in Norfolk, Virginia, and is expected to be completed by June 2027.',
    work_locations: 'Norfolk, Virginia', completion_date: '2027-06-30',
  });
  const beta = { ...DOD, awardId: 'N0002426F7001', recipientName: 'BETA SHIPWORKS INC', parentIdvPiid: 'N0002421D9999', description: '', popCity: null, popState: null, popPotentialEnd: null };

  it('a different parent vehicle: disclosed with the reason, nothing filled', async () => {
    const b = await announcementForAward(source([alpha]), beta, 'N0002426F7001');
    expect(b.check).toBe('found');
    expect(b.matched).toBeNull();
    expect(b.fields).toEqual([]);
    expect(b.note).toMatch(/different parent contract \(N00024-21-D-4312\).*N0002421D9999/);
    expect(b.related.map((a) => a.contractors[0]?.name)).toEqual(['Alpha Marine LLC']);
  });

  it('a different recipient (parent unknown): disclosed, nothing filled', async () => {
    const b = await announcementForAward(source([alpha]), { ...beta, parentIdvPiid: null }, 'N0002426F7001');
    expect(b.matched).toBeNull();
    expect(b.fields).toEqual([]);
    expect(b.note).toMatch(/names Alpha Marine LLC, not this award's recipient \(BETA SHIPWORKS INC\)/);
  });

  it('the same firm under the same vehicle still fills (name suffixes and case differ)', async () => {
    const b = await announcementForAward(source([alpha]), { ...beta, recipientName: 'ALPHA MARINE, L.L.C.', parentIdvPiid: 'N0002421D4312' }, 'N0002426F7001');
    expect(b.matched?.contractors[0]?.name).toBe('Alpha Marine LLC');
    expect(b.note).toBeUndefined();
    expect(b.fields.find((f) => f.field === 'work_location')).toMatchObject({ official: null, announced: 'Norfolk, Virginia', filled: true });
  });

  it('a masked recipient is not contradicted by the firm name: the parent check alone decides', async () => {
    const b = await announcementForAward(source([alpha]), { ...beta, recipientName: 'MULTIPLE RECIPIENTS', recipientMasked: true, parentIdvPiid: 'N0002421D4312' }, 'N0002426F7001');
    expect(b.matched).not.toBeNull();
  });
});

describe('orders reusing one PIID under different vehicles stay distinct (Codex P2 on #3364)', () => {
  const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
  const order = (id: string, date: string, parent: string, desc: string) => row({
    id, announcement_date: date, action: 'order', contractors: firm, amount_usd: 4000000,
    contract_numbers: ['N00024-26-F-7001', parent], primary_contract_number: 'N00024-26-F-7001',
    work_locations: 'Norfolk, Virginia', completion_date: null,
    raw_text: `Acme Ship Repair Inc., Norfolk, Virginia, was awarded a $4,000,000 order (N00024-26-F-7001) against contract ${parent} for ${desc}. Work will be performed in Norfolk, Virginia.`,
  });
  const underA = order('a', '2025-10-01', 'N00024-21-D-4312', 'hull repair');
  const underB = order('b', '2025-11-01', 'N00024-21-D-9999', 'pump overhaul');
  const record = (parent: string) => ({ ...DOD, awardId: 'N0002426F7001', recipientName: 'ACME SHIP REPAIR INC', parentIdvPiid: parent, description: '', popCity: null, popState: null, popPotentialEnd: null });

  it('they are never merged as reposts: each keeps its own date', () => {
    const merged = collapseReposts([underB, underA].map(toAnnouncedAward));
    expect(merged.map((a) => a.announcement_date).sort()).toEqual(['2025-10-01', '2025-11-01']);
    expect(merged.every((a) => !a.also_announced_on)).toBe(true);
  });

  it('each record fills from the announcement under ITS OWN vehicle; the other is related', async () => {
    const a = await announcementForAward(source([underB, underA]), record('N0002421D4312'), 'N0002426F7001');
    expect(a.matched?.announcement_date).toBe('2025-10-01');
    expect(a.fields.find((f) => f.field === 'description')?.announced).toMatch(/hull repair/);
    expect(a.related.map((r) => r.announcement_date)).toEqual(['2025-11-01']);
    const b = await announcementForAward(source([underB, underA]), record('N0002421D9999'), 'N0002426F7001');
    expect(b.matched?.announcement_date).toBe('2025-11-01');
  });

  it('no parent on the record: both are shown, none picked', async () => {
    const r = await announcementForAward(source([underB, underA]), record(''), 'N0002426F7001');
    expect(r.matched).toBeNull();
    expect(r.shared).toHaveLength(2);
  });
});

describe('an order\'s own corrected number is never read as its parent (Codex P2 on #3364)', () => {
  it('F7001 corrected to F7002, no parent named: the record under its vehicle still fills', async () => {
    const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
    const order = row({ id: 'o', announcement_date: '2025-10-14', action: 'order', contractors: firm, amount_usd: 4000000,
      contract_numbers: ['N00024-26-F-7001'], primary_contract_number: 'N00024-26-F-7001', work_locations: 'Norfolk, Virginia', completion_date: null,
      raw_text: 'Acme Ship Repair Inc., Norfolk, Virginia, was awarded a $4,000,000 order (N00024-26-F-7001) for hull repair. Work will be performed in Norfolk, Virginia.' });
    const fix = row({ id: 'f', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The $4,000,000 order (N00024-26-F-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.' });
    const src: DodAwardsSource = { byContractNumbers: async () => [order], byText: async () => [fix], search: async () => [] };
    const b = await announcementForAward(src, { ...DOD, awardId: 'N0002426F7001', recipientName: 'ACME SHIP REPAIR INC', parentIdvPiid: 'N0002421D4312', description: '', popCity: null, popState: null, popPotentialEnd: null }, 'N0002426F7001');
    expect(b.note).toBeUndefined();
    expect(b.matched?.contract_numbers).toContain('N00024-26-F-7002');
    expect(b.fields.find((f) => f.field === 'work_location')).toMatchObject({ announced: 'Norfolk, Virginia', filled: true });
  });
});
