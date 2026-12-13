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
