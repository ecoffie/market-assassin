/**
 * get_award_detail with an award that IS in USAspending (W912DW26FA094-shaped): the DoD announcement is attached beside
 * the record as dod_announcement. Every official value is unchanged; only empty fields are filled, labelled with source
 * and first-post date; no amount comes from the announcement. A shared contract number with no award record lists every
 * announced award and picks none.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const resolve = vi.fn();
const fetchDetail = vi.fn();
vi.mock('@/lib/usaspending/award-detail', () => ({
  resolvePiidToIdChecked: (...a: unknown[]) => resolve(...a),
  fetchAwardDetailChecked: (...a: unknown[]) => fetchDetail(...a),
}));
const flags = vi.hoisted(() => ({ aiHint: false }));
vi.mock('@/lib/mcp/flags', () => ({ mcpFlags: flags }));

import { getAwardDetail } from './award-detail';
import type { DodAwardDbRow, DodAwardsSource } from '@/lib/dod-contracts/lookup';

const NOW = new Date('2025-06-01T12:00:00Z');
const ROW: DodAwardDbRow = {
  id: 'r1', announcement_id: 'a1', announcement_date: '2026-09-28', component: 'ARMY', ordinal: 3,
  raw_text: 'Acme Federal LLC, Tacoma, Washington, was awarded a $4,250,000 firm-fixed-price order for barracks renovation. Work will be performed at Joint Base Lewis-McChord, Washington, with an estimated completion date of Sept. 30, 2027. U.S. Army Corps of Engineers, Seattle, Washington, is the contracting activity (W912DW-26-F-A094).',
  parse_status: 'parsed', contractors: [{ name: 'Acme Federal LLC', location: 'Tacoma, Washington', small_business: true }],
  multiple_award: false, amount_usd: 4250000, action: 'order', contract_numbers: ['W912DW-26-F-A094'], primary_contract_number: 'W912DW-26-F-A094',
  modification_number: null, work_locations: 'Joint Base Lewis-McChord, Washington', completion_date: '2027-09-30',
  contracting_activity: 'U.S. Army Corps of Engineers, Seattle, Washington', competed: true, offers_received: 4, obligated_at_award_usd: null,
};
const RECORD = {
  awardId: 'W912DW26FA094', generatedId: 'CONT_AWD_W912DW26FA094', description: '', recipientName: 'ACME FEDERAL LLC',
  awardingAgency: 'Department of Defense', obligated: 4250000, ceiling: 4250000, popStart: '2026-09-29', popEnd: null, popPotentialEnd: null,
  popCity: null, popState: null, popCountry: null,
};
const sourceWith = (rows: DodAwardDbRow[]): DodAwardsSource & { calls: number } => {
  const s = { calls: 0, byContractNumbers: async () => { s.calls += 1; return rows; }, search: async () => [] };
  return s;
};

beforeEach(() => {
  flags.aiHint = false;
  resolve.mockReset().mockResolvedValue({ state: 'found', value: 'CONT_AWD_W912DW26FA094' });
  fetchDetail.mockReset().mockResolvedValue({ state: 'found', value: { ...RECORD } });
});

describe('get_award_detail: DoD announcement beside an award in the record', () => {
  it('fills only the empty fields, labelled, and leaves every official value unchanged', async () => {
    const r = await getAwardDetail({ piid: 'W912DW26FA094' }, { now: NOW, announcedSource: sourceWith([ROW]) });
    expect(r.award).toEqual(RECORD);
    expect(r.announced_award).toBeUndefined();
    const b = r.dod_announcement!;
    expect(b.check).toBe('found');
    expect(b.matched?.description).toContain('barracks renovation');
    const by = Object.fromEntries(b.fields.map((f) => [f.field, f]));
    expect(by.description).toMatchObject({ official: null, filled: true, source: 'from DoD announcement, 2026-09-28' });
    expect(by.work_location).toMatchObject({ official: null, announced: 'Joint Base Lewis-McChord, Washington', filled: true });
    expect(by.completion_date).toMatchObject({ official: null, announced: '2027-09-30', filled: true });
    expect(JSON.stringify(b.fields)).not.toMatch(/4,?250,?000/);
  });

  it('a record value wins: shown first, the announcement beside it, nothing filled', async () => {
    fetchDetail.mockResolvedValue({ state: 'found', value: { ...RECORD, description: 'BARRACKS RENOVATION JBLM', popCity: 'JBLM', popState: 'WA', popPotentialEnd: '2027-10-15', competition: { offers_received: 4 } } });
    const r = await getAwardDetail({ piid: 'W912DW26FA094' }, { now: NOW, announcedSource: sourceWith([ROW]) });
    expect(r.award?.description).toBe('BARRACKS RENOVATION JBLM');
    expect(r.award?.popPotentialEnd).toBe('2027-10-15');
    expect(r.dod_announcement!.fields.every((f) => !f.filled && f.official)).toBe(true);
  });

  it('a non-Defense award is not looked up and carries no block', async () => {
    fetchDetail.mockResolvedValue({ state: 'found', value: { ...RECORD, awardingAgency: 'Department of Veterans Affairs' } });
    const src = sourceWith([ROW]);
    const r = await getAwardDetail({ piid: 'W912DW26FA094' }, { now: NOW, announcedSource: src });
    expect(r.dod_announcement).toBeUndefined();
    expect(src.calls).toBe(0);
  });

  it('an unreachable announcement table reports unavailable, never an empty match', async () => {
    const src: DodAwardsSource = { byContractNumbers: async () => { throw new Error('42P01 relation does not exist'); }, search: async () => [] };
    const r = await getAwardDetail({ piid: 'W912DW26FA094' }, { now: NOW, announcedSource: src });
    expect(r.dod_announcement?.check).toBe('unavailable');
    expect(r.dod_announcement?.fields).toEqual([]);
  });

  it('the host hint tells the host to show both values and never replace the record', async () => {
    flags.aiHint = true;
    const r = await getAwardDetail({ piid: 'W912DW26FA094' }, { now: NOW, announcedSource: sourceWith([ROW]) });
    expect(r._ai_hint?.how_to_use).toMatch(/record's value first/);
    expect(r._ai_hint?.how_to_use).toMatch(/Never replace a record value or take an amount/);
  });
});

describe('get_award_detail: no award record and a shared contract number', () => {
  it('lists both announced awards and presents none as the award', async () => {
    resolve.mockResolvedValue({ state: 'not_found' });
    const mk = (d: string, amt: number, where: string): DodAwardDbRow => ({ ...ROW, action: 'award', announcement_date: d, amount_usd: amt, work_locations: where, contract_numbers: ['SPE603-26-C-5016'], primary_contract_number: 'SPE603-26-C-5016' });
    const rows = [mk('2026-09-30', 11990000, 'Vandenberg Space Force Base, California'), mk('2026-09-29', 9680000, 'Patrick Space Force Base, Florida'), mk('2026-09-25', 9680000, 'Patrick Space Force Base, Florida')];
    const r = await getAwardDetail({ piid: 'SPE60326C5016' }, { now: NOW, announcedSource: sourceWith(rows) });
    expect(r.announced_award).toBeUndefined();
    expect(r.announced_awards_sharing_number).toHaveLength(2);
    expect(r._meta.result_state).toBe('partial');
  });
});
