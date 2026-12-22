/**
 * Defects from the 2026-12-13 11-award check of the DoD announcement lookup, using only the lookup and parser APIs, so
 * each case is red on the pre-fix code: (a) a reposted award showed its LATEST date (W912CH26DA086), (b) two different
 * awards under one contract number were reduced to the later one (SPE60326C5016), (c) the work location kept the
 * completion clause when DoD omitted the comma (W912PM26CA021).
 */
import { describe, it, expect } from 'vitest';
import { lookupAnnouncedByContractNumber, resolveAnnouncedForContract, toAnnouncedAward, type DodAwardDbRow, type DodAwardsSource } from './lookup';
import { parseParagraph } from './parse';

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
describe('defect (a): a reposted award keeps its FIRST announcement date (W912CH26DA086)', () => {
  it('newest-first rows 09-29 and 09-28 of the same award collapse to one dated 09-28', async () => {
    const r = await lookupAnnouncedByContractNumber(source([row({ id: '2', announcement_date: '2025-09-29' }), row({ id: '1', announcement_date: '2025-09-28' })]), 'W912PM26CA021');
    expect(r.state).toBe('found');
    if (r.state !== 'found') return;
    expect(r.awards).toHaveLength(1);
    expect(r.awards[0].announcement_date).toBe('2025-09-28');
    expect(r.awards[0].also_announced_on).toEqual(['2025-09-29']);
  });
});

describe('defect (b): two different awards under one contract number are both shown, none picked (SPE60326C5016)', () => {
  const patrick = (d: string) => row({ announcement_date: d, amount_usd: 9680000, work_locations: 'Patrick Space Force Base, Florida', contract_numbers: ['SPE603-26-C-5016'], primary_contract_number: 'SPE603-26-C-5016', raw_text: 'Fuel Co., was awarded a $9,680,000 contract for fuel at Patrick Space Force Base, Florida (SPE603-26-C-5016).' });
  const vandenberg = row({ announcement_date: '2025-09-30', amount_usd: 11990000, work_locations: 'Vandenberg Space Force Base, California', contract_numbers: ['SPE603-26-C-5016'], primary_contract_number: 'SPE603-26-C-5016', raw_text: 'Fuel Co., was awarded a $11,990,000 contract for fuel at Vandenberg Space Force Base, California (SPE603-26-C-5016).' });
  const rows = [vandenberg, patrick('2025-09-29'), patrick('2025-09-28'), patrick('2025-09-25')];
  it('no award record: announced is null, both are in shared, Patrick dated 09-25', async () => {
    const r = await resolveAnnouncedForContract(source(rows), 'SPE60326C5016');
    expect(r.announced).toBeNull();
    expect(r.shared).toHaveLength(2);
    expect(r.shared!.map((a) => a.announcement_date).sort()).toEqual(['2025-09-25', '2025-09-30']);
    expect(r.result_state).toBe('partial');
    expect(r.incomplete_reason).toMatch(/More than one DoD announcement/);
  });
});

describe('defect (c): the work location never keeps the completion clause (W912PM26CA021)', () => {
  const bad = 'Wilmington, North Carolina with an estimated completion date of April 30, 2027';
  it('a stored value is cleaned at read time', () => {
    expect(toAnnouncedAward(row({ work_locations: bad })).work_locations).toBe('Wilmington, North Carolina');
    expect(toAnnouncedAward(row({ work_locations: 'Fort Bragg, North Carolina' })).work_locations).toBe('Fort Bragg, North Carolina');
  });
  it('the parser stops at the completion clause when DoD omits the comma', () => {
    const p = parseParagraph('Acme Construction LLC, Wilmington, North Carolina, was awarded a $12,000,000 firm-fixed-price contract for dredging. Work will be performed in Wilmington, North Carolina with an estimated completion date of April 30, 2027. U.S. Army Corps of Engineers, Wilmington, North Carolina, is the contracting activity (W912PM-26-C-A021).', 'ARMY', 1);
    expect(p.work_locations).toBe('Wilmington, North Carolina');
    expect(p.completion_date).toBe('2027-04-30');
  });
});

/** A source that can also search paragraph text (any parse status) and search by day + firm, like production. */
const textSource = (byNumber: DodAwardDbRow[], byText: DodAwardDbRow[], byDay: DodAwardDbRow[] = []): DodAwardsSource => ({
  byContractNumbers: async () => byNumber,
  byText: async () => byText,
  search: async () => byDay,
});

describe('defect (d): a DoD CORRECTION is applied (2025-shaped copies of the 2026-10-27 Shift5 and 2026-10-29 Vitol corrections)', () => {
  const shift5 = row({
    id: 's5', announcement_date: '2025-10-14', component: 'ARMY', contractors: [{ name: 'Shift5 Inc.', location: 'Arlington, Virginia', small_business: true }],
    amount_usd: 99000000, contract_numbers: ['W9128Z-26-D-A020'], primary_contract_number: 'W9128Z-26-D-A020', work_locations: null,
    raw_text: 'Shift5 Inc.,* Arlington, Virginia, was awarded a $99,000,000 firm-fixed-price, indefinite-delivery/indefinite-quantity contract for commercial offerings. Army Contracting Command, Aberdeen Proving Ground, Maryland, is the contracting activity (W9128Z-26-D-A020).',
  });
  const correction = row({
    id: 'c1', announcement_date: '2025-10-27', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
    raw_text: 'CORRECTION: The $99,000,000 firm-fixed-price, indefinite-delivery/indefinite-quantity contract announced on Oct. 14, 2025, to Shift5 Inc.,* Arlington, Virginia, was announced with the incorrect contract number. The correct contract number is (W9128Z-27-D-A001).',
  });
  it('the corrected number finds the original award, under the correct number, with the correction attached', async () => {
    const r = await resolveAnnouncedForContract(textSource([], [correction], [shift5]), 'W9128Z27DA001');
    expect(r.announced).toMatchObject({ contract_number: 'W9128Z-27-D-A001', announced_amount_usd: 99000000, announcement_date: '2025-10-14' });
    expect(r.announced?.contractors[0].name).toBe('Shift5 Inc.');
    expect(r.announced?.corrections?.[0]).toMatchObject({ announced_on: '2025-10-27', correct_contract_number: 'W9128Z-27-D-A001' });
    expect(r.announced?.corrections?.[0].text).toMatch(/^CORRECTION:/);
  });
  it('the original award is still recovered when a later modification already uses the corrected number (Codex P2)', async () => {
    const mod = row({ id: 's5m', announcement_date: '2025-12-01', component: 'ARMY', contractors: [{ name: 'Shift5 Inc.', location: 'Arlington, Virginia', small_business: true }],
      amount_usd: 2000000, action: 'modification', modification_number: 'P00001', contract_numbers: ['W9128Z-27-D-A001'], primary_contract_number: 'W9128Z-27-D-A001', work_locations: null });
    const r = await resolveAnnouncedForContract(textSource([mod], [correction], [shift5]), 'W9128Z27DA001');
    expect(r.announced).toMatchObject({ contract_number: 'W9128Z-27-D-A001', announced_amount_usd: 99000000, announcement_date: '2025-10-14' });
    expect(r.announced?.corrections?.[0].correct_contract_number).toBe('W9128Z-27-D-A001');
    expect(r.related.map((a) => a.action)).toEqual(['modification']);
    expect(r.unmatched_corrections).toBeUndefined();
  });
  it('a correction with NO award or action on file is kept, as a partial result (Codex P2)', async () => {
    const fix = row({ id: 'vc3', announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (SPE602-27-D-0456), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.' });
    const found = await lookupAnnouncedByContractNumber(textSource([], [fix]), 'SPE60227D0456');
    expect(found).toMatchObject({ state: 'found', awards: [] });
    const r = await resolveAnnouncedForContract(textSource([], [fix]), 'SPE60227D0456');
    expect(r).toMatchObject({ check: 'found', announced: null, result_state: 'partial' });
    expect(r.unmatched_corrections?.[0].announced_on).toBe('2025-10-29');
  });
  it('a correction about an award already found is attached as a note', async () => {
    const vitol = row({ id: 'v', announcement_date: '2025-10-23', component: 'DEFENSE LOGISTICS AGENCY', contractors: [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }], amount_usd: 50000000, contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const fix = row({ id: 'vc', announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (SPE602-27-D-0456), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.' });
    const r = await resolveAnnouncedForContract(textSource([vitol], [fix]), 'SPE60227D0456');
    expect(r.announced?.contract_number).toBe('SPE602-27-D-0456');
    expect(r.announced?.corrections).toHaveLength(1);
    expect(r.announced?.corrections?.[0].announced_on).toBe('2025-10-29');
  });
  it('a correction stating the NEW amount is scoped to the action it corrects, never to a separate modification (Codex P2)', async () => {
    const base = row({ id: 'b', announcement_date: '2025-10-23', contractors: [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }], amount_usd: 55000000, action: 'award', contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const mod = row({ id: 'm', announcement_date: '2025-11-05', contractors: [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }], amount_usd: 1000000, action: 'modification', modification_number: 'P00001', contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const fix = row({ id: 'vc', announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (SPE602-27-D-0456), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.' });
    const r = await lookupAnnouncedByContractNumber(textSource([base, mod], [fix]), 'SPE60227D0456');
    expect(r.state).toBe('found');
    if (r.state !== 'found') return;
    const byDate = Object.fromEntries(r.awards.map((a) => [a.announcement_date, a.corrections?.length ?? 0]));
    expect(byDate).toEqual({ '2025-10-23': 1, '2025-11-05': 0 });
    expect(r.unmatched_corrections).toBeUndefined();
  });
  it('a correction that matches no returned action is disclosed as unmatched, not attached to all of them', async () => {
    const mod = row({ id: 'm2', announcement_date: '2025-11-05', contractors: [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }], amount_usd: 1000000, action: 'modification', contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const fix = row({ id: 'vc2', announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (SPE602-27-D-0456), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.' });
    const r = await lookupAnnouncedByContractNumber(textSource([mod], [fix]), 'SPE60227D0456');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards[0].corrections ?? []).toHaveLength(0);
    expect(r.unmatched_corrections?.[0].announced_on).toBe('2025-10-29');
    // …and it reaches the shared resolution every surface uses (MCP get_award_detail, the app route), not dropped.
    const res = await resolveAnnouncedForContract(textSource([mod], [fix]), 'SPE60227D0456');
    expect(res.unmatched_corrections?.[0].announced_on).toBe('2025-10-29');
  });
});

describe('defect (e): an award whose stored contract_numbers missed the number is found (FA8806-27-C-B003, 2026-11-20)', () => {
  const text = 'Parsons Government Services Inc., Centreville, Virginia, has been awarded a $41,000,000 cost-plus-fixed-fee contract for engineering support. Work will be performed at Kirtland Air Force Base, New Mexico, and is expected to be completed by Oct. 27, 2030. The Air Force Research Laboratory, Kirtland Air Force Base, New Mexico, is the contracting activity (FA8806-27-C-B003). (Awarded on Oct. 28, 2025)';
  it('the parser reads the closing number before a trailing "(Awarded on ...)" note', () => {
    expect(parseParagraph(text, 'AIR FORCE', 1).primary_contract_number).toBe('FA8806-27-C-B003');
  });
  it('a stored row the old parser left without numbers is re-read and found', async () => {
    const stored = row({ id: 'p', announcement_date: '2025-11-20', component: 'AIR FORCE', raw_text: text, parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null, work_locations: null, completion_date: null, contracting_activity: null });
    const r = await resolveAnnouncedForContract(textSource([], [stored]), 'FA880627CB003');
    expect(r.announced).toMatchObject({ contract_number: 'FA8806-27-C-B003', announced_amount_usd: 41000000, action: 'award' });
    expect(r.announced?.contractors[0].name).toMatch(/^Parsons Government Services/);
  });
});

describe('paragraph search reaches every contract-number spelling (Codex P2)', () => {
  /** Like both production byText implementations: a literal, case-insensitive substring match on the paragraph. */
  const literalSource = (byNumber: DodAwardDbRow[], paragraphs: DodAwardDbRow[]): DodAwardsSource => ({
    byContractNumbers: async () => byNumber,
    byText: async (patterns) => paragraphs.filter((p) => patterns.some((s) => p.raw_text.toUpperCase().includes(s.toUpperCase()))),
    search: async () => [],
  });
  const vitol = row({ id: 'v', announcement_date: '2025-10-23', contractors: [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }], amount_usd: 50000000, contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
  const correction = (id: string, number: string) => row({ id, announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
    raw_text: `CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (${number}), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.` });

  it('a correction that prints the number without hyphens is found and attached', async () => {
    const r = await lookupAnnouncedByContractNumber(literalSource([vitol], [correction('c1', 'SPE60227D0456')]), 'SPE602-27-D-0456');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards[0].corrections?.map((c) => c.announced_on)).toEqual(['2025-10-29']);
  });

  it('a longer number that merely contains this one does not bring in its correction', async () => {
    const r = await lookupAnnouncedByContractNumber(literalSource([vitol], [correction('c2', 'SPE60227D04561')]), 'SPE60227D0456');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards[0].corrections ?? []).toHaveLength(0);
    expect(r.unmatched_corrections).toBeUndefined();
  });
});

describe('a re-parsed paragraph keeps its modification number (Codex P2)', () => {
  const modText = (mod: string) => `Acme Construction LLC, Wilmington, North Carolina, was awarded a $1,000,000 modification (${mod}) to contract W912PM-26-C-A021 for dredging. Work will be performed in Wilmington, North Carolina, with an estimated completion date of April 30, 2027. U.S. Army Corps of Engineers, Wilmington, North Carolina, is the contracting activity.`;
  const stored = (id: string, date: string, mod: string) => row({ id, announcement_date: date, raw_text: modText(mod), parse_status: 'unparsed', contractors: [], amount_usd: null, action: null,
    contract_numbers: [], primary_contract_number: null, modification_number: null, work_locations: null, completion_date: null, contracting_activity: null });
  it('two recovered modifications with the same firm, amount and place stay two actions', async () => {
    expect(parseParagraph(modText('P00001'), 'ARMY', 1).modification_number).toBe('P00001');
    const src: DodAwardsSource = { byContractNumbers: async () => [], byText: async () => [stored('m1', '2025-10-01', 'P00001'), stored('m2', '2025-11-01', 'P00002')], search: async () => [] };
    const r = await lookupAnnouncedByContractNumber(src, 'W912PM26CA021');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards.map((a) => a.announcement_date).sort()).toEqual(['2025-10-01', '2025-11-01']);
    expect(r.awards.every((a) => !a.also_announced_on)).toBe(true);
  });
});

describe('an amount match must also be the action the correction names (Codex P2)', () => {
  it('a later $50M modification does not take the correction of the Oct 23 award to $50M', async () => {
    const firm = [{ name: 'Vitol Aviation Co.', location: 'Houston, Texas', small_business: false }];
    const base = row({ id: 'b', announcement_date: '2025-10-23', contractors: firm, amount_usd: 55000000, action: 'award', contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const mod = row({ id: 'm', announcement_date: '2025-11-05', contractors: firm, amount_usd: 50000000, action: 'modification', modification_number: 'P00001', contract_numbers: ['SPE602-27-D-0456'], primary_contract_number: 'SPE602-27-D-0456' });
    const fix = row({ id: 'vc', announcement_date: '2025-10-29', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co., Houston, Texas (SPE602-27-D-0456), for jet fuel was announced with an incorrect amount. The correct amount is $50,000,000.' });
    const r = await lookupAnnouncedByContractNumber(textSource([base, mod], [fix]), 'SPE60227D0456');
    if (r.state !== 'found') throw new Error(r.state);
    const byDate = Object.fromEntries(r.awards.map((a) => [a.announcement_date, a.corrections?.length ?? 0]));
    expect(byDate).toEqual({ '2025-10-23': 1, '2025-11-05': 0 });
    expect(r.unmatched_corrections).toBeUndefined();
  });
});

describe('a contract-number correction renames the award it names, whichever number was looked up (Codex P2 on #3364)', () => {
  const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
  const original = row({ id: 'o', announcement_date: '2025-10-14', contractors: firm, amount_usd: 9000000, action: 'award',
    contract_numbers: ['N00024-26-C-7001'], primary_contract_number: 'N00024-26-C-7001' });
  const fix = row({ id: 'f', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
    raw_text: 'CORRECTION: The $9,000,000 firm-fixed-price contract (N00024-26-C-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-C-7002.' });
  const src = (): DodAwardsSource => ({ byContractNumbers: async () => [original], byText: async () => [fix], search: async () => [] });

  it('a lookup by the OLD number returns the award under the corrected number, the old one kept as superseded', async () => {
    const r = await lookupAnnouncedByContractNumber(src(), 'N0002426C7001');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards).toHaveLength(1);
    expect(r.awards[0].contract_number).toBe('N00024-26-C-7002');
    expect(r.awards[0].contract_numbers).not.toContain('N00024-26-C-7001');
    expect(r.awards[0].superseded_contract_numbers).toEqual(['N00024-26-C-7001']);
    expect(r.awards[0].corrections?.[0].correct_contract_number).toBe('N00024-26-C-7002');
  });

  it('the shared resolution still finds the award by its old number and presents the corrected one', async () => {
    const res = await resolveAnnouncedForContract(src(), 'N0002426C7001');
    expect(res.announced?.contract_number).toBe('N00024-26-C-7002');
    expect(res.result_state).toBe('results');
  });
});

describe('a corrected ORDER is found by its old order number, never by its parent vehicle (Codex P2 on #3364)', () => {
  const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
  const order = row({ id: 'ord', announcement_date: '2025-10-14', contractors: firm, amount_usd: 4000000, action: 'order',
    contract_numbers: ['N00024-26-F-7001', 'N00024-21-D-4312'], primary_contract_number: 'N00024-26-F-7001' });
  const fix = row({ id: 'fx', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
    raw_text: 'CORRECTION: The $4,000,000 order (N00024-26-F-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.' });
  const src = (): DodAwardsSource => ({ byContractNumbers: async () => [order], byText: async () => [fix], search: async () => [] });

  it('the old order number resolves to the order under its corrected number (results, not partial)', async () => {
    const res = await resolveAnnouncedForContract(src(), 'N0002426F7001');
    expect(res.announced?.contract_numbers).toContain('N00024-26-F-7002');
    expect(res.announced?.superseded_contract_numbers).toEqual(['N00024-26-F-7001']);
    expect(res.result_state).toBe('results');
  });

  it('the parent vehicle number does not make the order the award', async () => {
    const res = await resolveAnnouncedForContract(src(), 'N0002421D4312');
    expect(res.announced).toBeNull();
  });
});

describe('a correction naming the old number recovers the original by that number, even with no amount (Codex P2 on #3364)', () => {
  const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
  const original = row({ id: 'orig', announcement_date: '2025-10-14', action: 'order', contractors: firm, amount_usd: 4000000,
    contract_numbers: ['N00024-26-F-7001'], primary_contract_number: 'N00024-26-F-7001' });
  const sameDaySameValue = row({ id: 'other', announcement_date: '2025-10-14', action: 'order', contractors: firm, amount_usd: 4000000,
    contract_numbers: ['N00024-26-F-7055'], primary_contract_number: 'N00024-26-F-7055' });
  const fix = row({ id: 'fx', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
    raw_text: 'CORRECTION: The order (N00024-26-F-7001) announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.' });
  // The original is recovered by the number the notice replaces (a number lookup), never by a full-day scan.
  const src = (): DodAwardsSource => ({
    byContractNumbers: async (c) => (c.some((n) => n.replace(/-/g, '') === 'N0002426F7001') ? [original] : []),
    byText: async () => [fix], search: async () => [sameDaySameValue, original],
  });

  it('a lookup by the NEW number returns the original order under it, not an unmatched notice', async () => {
    const res = await resolveAnnouncedForContract(src(), 'N0002426F7002');
    expect(res.announced?.contract_numbers).toContain('N00024-26-F-7002');
    expect(res.announced?.superseded_contract_numbers).toEqual(['N00024-26-F-7001']);
    expect(res.announced?.corrections).toHaveLength(1);
    expect(res.unmatched_corrections).toBeUndefined();
  });
});

describe('a correction naming one old order number never attaches to a same-value sibling order (Codex P2 on #3364)', () => {
  it('F7001 and F7055 under D4312, both $9M the same day: only F7001 takes the F7001 -> F7002 correction', async () => {
    const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
    const ord = (id: string, own: string) => row({ id, announcement_date: '2025-10-14', action: 'order', contractors: firm, amount_usd: 9000000,
      contract_numbers: [own, 'N00024-21-D-4312'], primary_contract_number: own, work_locations: `Norfolk, Virginia ${own}` });
    const fix = row({ id: 'fx', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The $9,000,000 order (N00024-26-F-7001) against contract N00024-21-D-4312 announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.' });
    const src: DodAwardsSource = { byContractNumbers: async () => [ord('a', 'N00024-26-F-7001'), ord('b', 'N00024-26-F-7055')], byText: async () => [fix], search: async () => [] };
    const r = await lookupAnnouncedByContractNumber(src, 'N0002421D4312');
    if (r.state !== 'found') throw new Error(r.state);
    const byOwn = Object.fromEntries(r.awards.map((a) => [a.superseded_contract_numbers?.[0] ?? a.contract_numbers[0], a.corrections?.length ?? 0]));
    expect(byOwn).toEqual({ 'N00024-26-F-7001': 1, 'N00024-26-F-7055': 0 });
  });
});

describe('a correction naming an old number that is not on file is disclosed, never given to a sibling (Codex P2 on #3364)', () => {
  it('only F7055 on file under D4312; the F7001 -> F7002 correction stays unmatched', async () => {
    const firm = [{ name: 'Acme Ship Repair Inc.', location: 'Norfolk, Virginia', small_business: false }];
    const sibling = row({ id: 'b', announcement_date: '2025-10-14', action: 'order', contractors: firm, amount_usd: 9000000,
      contract_numbers: ['N00024-26-F-7055', 'N00024-21-D-4312'], primary_contract_number: 'N00024-26-F-7055' });
    const fix = row({ id: 'fx', announcement_date: '2025-10-20', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null,
      raw_text: 'CORRECTION: The $9,000,000 order (N00024-26-F-7001) against contract N00024-21-D-4312 announced on Oct. 14, 2025, to Acme Ship Repair Inc., Norfolk, Virginia, was announced with the incorrect contract number. The correct contract number is N00024-26-F-7002.' });
    const src: DodAwardsSource = { byContractNumbers: async () => [sibling], byText: async () => [fix], search: async () => [] };
    const r = await lookupAnnouncedByContractNumber(src, 'N0002421D4312');
    if (r.state !== 'found') throw new Error(r.state);
    expect(r.awards[0].corrections ?? []).toHaveLength(0);
    expect(r.unmatched_corrections?.map((c) => c.replaced_contract_number)).toEqual(['N00024-26-F-7001']);
  });
});

describe('a corrected MODIFICATION is recovered as a related action (Codex P2 on #3364, real 2026-04-21/23 Lockheed notices)', () => {
  // Verbatim from docs/benchmarks/runs/2026-12-07/dod-lag/pages/2026-04-21.txt and 2026-04-23.txt.
  const MOD = 'Lockheed Martin Corp., Lockheed Martin Aeronautics Co., Fort Worth, Texas, is awarded a $70,107,750 modification (P00001) to a cost-plus-fixed-fee, firm-fixed-price contract (N0001925C0080). This modification adds scope to provide for ongoing integration efforts for the government of Romania as F-35 Foreign Military Sales (FMS) customer to include program management, logistics and sustainment, and systems engineering. Work will be performed in various undisclosed locations within and outside the continental U.S. and is expected to be completed in November 2028. FMS customer funds in the amount of $70,107,750 will be obligated at the time of award, none of which will expire at the end of the current fiscal year. This contract was not competed. Naval Air Systems Command, Patuxent River, Maryland, is the contracting activity.';
  const FIX = 'CORRECTION: The contract announced on April 21, 2026, for Lockheed Martin Corp., Lockheed Martin Aeronautics Co., Fort Worth, Texas (N0001925C0080), for a $70,107,750 modification (P00001), was announced with an incorrect contract number. The correct contract number is N0001926C0115. The contracting activity is Naval Air Systems Command, Patuxent River, Maryland.';
  const p = parseParagraph(MOD, 'NAVY', 13);
  const mod = row({ ...p, id: 'm', announcement_id: 'a21', announcement_date: '2026-04-21' } as Partial<DodAwardDbRow>);
  const fix = row({ id: 'fx', announcement_date: '2026-04-23', parse_status: 'unparsed', contractors: [], amount_usd: null, action: null, contract_numbers: [], primary_contract_number: null, raw_text: FIX });
  // The modification is recovered by the number the notice replaces (a number lookup), never by a full-day scan.
  const src = (): DodAwardsSource => ({
    byContractNumbers: async (c) => (c.some((n) => n.replace(/-/g, '') === 'N0001925C0080') ? [mod] : []),
    byText: async () => [fix], search: async () => [],
  });

  it('the parser reads the real paragraph as the P00001 modification on N0001925C0080', () => {
    expect(p).toMatchObject({ action: 'modification', modification_number: 'P00001', amount_usd: 70107750 });
  });

  it('a lookup by the corrected number lists the modification as related, never as the award', async () => {
    const res = await resolveAnnouncedForContract(src(), 'N0001926C0115');
    expect(res.announced).toBeNull();
    expect(res.related).toHaveLength(1);
    expect(res.related[0]).toMatchObject({ action: 'modification', modification_number: 'P00001', announced_amount_usd: 70107750 });
    expect(res.related[0].contract_numbers).toContain('N00019-26-C-0115');
    expect(res.related[0].corrections).toHaveLength(1);
    expect(res.unmatched_corrections).toBeUndefined();
  });
});
