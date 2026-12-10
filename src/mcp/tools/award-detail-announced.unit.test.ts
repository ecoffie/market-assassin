/**
 * get_award_detail: a contract number with no USAspending award (Defense awards publish ~90 days late) returns the
 * announced award's data. `award` stays null; no record field is invented; customer text uses only the plain DoD qualifier.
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

const NOW = new Date('2026-12-10T15:00:00Z');
const SAP: DodAwardDbRow = {
  id: 'a'.repeat(32), announcement_id: 'b'.repeat(32), announcement_date: '2026-09-30', component: 'DEFENSE LOGISTICS AGENCY', ordinal: 52,
  raw_text: 'SAP National Security Services, Newtown Square, Pennsylvania, has been awarded a maximum $903,000,000 indefinite-delivery/indefinite-quantity contract for cloud services. (SP4701-26-D-0035)',
  parse_status: 'parsed', contractors: [{ name: 'SAP National Security Services', small_business: false, location: 'Newtown Square, Pennsylvania' }],
  multiple_award: false, amount_usd: 903000000, action: 'award', contract_numbers: ['SP4701-26-D-0035'], primary_contract_number: 'SP4701-26-D-0035',
  modification_number: null, work_locations: null, completion_date: '2027-09-29', contracting_activity: 'Defense Logistics Agency Information Operations',
  competed: false, offers_received: null, obligated_at_award_usd: null,
};
const sourceWith = (rows: DodAwardDbRow[] | Error): DodAwardsSource & { calls: string[][] } => {
  const calls: string[][] = [];
  return {
    calls,
    byContractNumbers: async (c) => { calls.push(c); if (rows instanceof Error) throw rows; return rows; },
    search: async () => [],
  };
};

beforeEach(() => {
  flags.aiHint = false;
  resolve.mockReset().mockResolvedValue({ state: 'not_found' });
  fetchDetail.mockReset();
});

describe('get_award_detail announced fallback', () => {
  it('SP470126D0035: none_found on USAspending returns the announced award block', async () => {
    const src = sourceWith([SAP]);
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: src });
    expect(r.award).toBeNull();
    expect(r._meta.grounded).toBe(false);
    expect(r.status).toBe('unknown');
    expect(r.announced_award).toMatchObject({
      contract_number: 'SP4701-26-D-0035',
      contractors: [{ name: 'SAP National Security Services' }],
      announced_amount_usd: 903000000,
      announcement_date: '2026-09-30',
      component: 'DEFENSE LOGISTICS AGENCY',
      contracting_activity: 'Defense Logistics Agency Information Operations',
      action: 'award',
      completion_date: '2027-09-29',
    });
    expect(r.announced_award?.description).toContain('cloud services');
    expect(r._meta.announced_award_check).toBe('found');
    expect(r._meta.announced_award_source).toBe('dod_contract_announcements');
    expect(src.calls[0]).toEqual(expect.arrayContaining(['SP4701-26-D-0035']));
  });

  it('the hint presents the data as the award with the DoD qualifier and no internal pipeline wording', async () => {
    flags.aiHint = true;
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: sourceWith([SAP]) });
    expect(r._ai_hint?.summary).toContain('SAP National Security Services');
    expect(r._ai_hint?.summary).toContain('$903,000,000');
    expect(r._ai_hint?.summary).toContain('2026-09-30');
    expect(r._ai_hint?.summary).toContain('announced by DoD; not yet in the federal award record');
    expect(r._ai_hint?.how_to_use).toContain('announced by DoD; not yet in the federal award record');
    const text = `${r._ai_hint?.summary} ${r._ai_hint?.how_to_use} ${r._ai_hint?.key_caveats.join(' ')}`;
    expect(text).not.toMatch(/email|war\.gov|press release|pipeline|ingest|scrap/i);
  });

  it('a multiple award reports one shared ceiling for all listed firms', async () => {
    const multi: DodAwardDbRow = { ...SAP, contractors: [{ name: 'Alpha', small_business: false, location: null }, { name: 'Beta', small_business: true, location: null }], multiple_award: true, amount_usd: 250000000 };
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: sourceWith([multi]) });
    expect(r.announced_award?.announced_amount_usd).toBeNull();
    expect(r.announced_award?.shared_ceiling_usd).toBe(250000000);
    expect(r.announced_award?.contractors.map((c) => c.name)).toEqual(['Alpha', 'Beta']);
  });

  it('a USAspending award wins: no announced lookup at all', async () => {
    resolve.mockResolvedValue({ state: 'found', value: 'G' });
    fetchDetail.mockResolvedValue({ state: 'found', value: { awardId: 'SP470126D0035', recipientName: 'SAP', popEnd: '2033-09-29', popPotentialEnd: '2033-09-29' } });
    const src = sourceWith([SAP]);
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: src });
    expect(r.award).not.toBeNull();
    expect(r.announced_award).toBeUndefined();
    expect(r._meta.announced_award_check).toBeUndefined();
    expect(src.calls).toHaveLength(0);
  });

  it('USAspending unreachable: the response stays degraded and no announcement is checked', async () => {
    resolve.mockResolvedValue({ state: 'unavailable', reason: 'resolve HTTP 503' });
    const src = sourceWith([SAP]);
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: src });
    expect(r._meta.degraded).toBe(true);
    expect(r.announced_award).toBeUndefined();
    expect(r._meta.announced_award_check).toBe('not_checked');
    expect(src.calls).toHaveLength(0);
  });

  it('only a modification on file: listed as a related action, never shown as the award', async () => {
    const mod: DodAwardDbRow = { ...SAP, action: 'modification', modification_number: 'P00004', amount_usd: 12500000 };
    flags.aiHint = true;
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: sourceWith([mod]) });
    expect(r.announced_award).toBeUndefined();
    expect(r.related_announced_actions).toHaveLength(1);
    expect(r.related_announced_actions?.[0]).toMatchObject({ action: 'modification', announced_amount_usd: 12500000 });
    expect(r._meta.announced_award_check).toBe('found');
    expect(r._ai_hint?.summary).toContain("not the award's");
  });

  it('not announced either: no block, check says none_found; an unreachable table says unavailable', async () => {
    const none = await getAwardDetail({ piid: 'FA861526C9999' }, { now: NOW, announcedSource: sourceWith([]) });
    expect(none.announced_award).toBeUndefined();
    expect(none._meta.announced_award_check).toBe('none_found');
    const down = await getAwardDetail({ piid: 'FA861526C9999' }, { now: NOW, announcedSource: sourceWith(new Error('relation "public.dod_contract_awards" does not exist')) });
    expect(down.announced_award).toBeUndefined();
    expect(down._meta.announced_award_check).toBe('unavailable');
  });

  it('an order referencing a parent contract stays in related_announced_actions, never as announced_award', async () => {
    const orderRow: DodAwardDbRow = {
      ...SAP,
      component: 'NAVY',
      raw_text: 'Lockheed Martin Corp., Moorestown, New Jersey, is awarded a $14,600,000 delivery order (N00024-26-F-6263) under previously awarded contract (N00024-25-D-6211).',
      contractors: [{ name: 'Lockheed Martin Corp.', small_business: false, location: 'Moorestown, New Jersey' }],
      amount_usd: 14600000,
      action: 'order',
      contract_numbers: ['N00024-25-D-6211', 'N00024-26-F-6263'],
      primary_contract_number: 'N00024-26-F-6263',
    };
    flags.aiHint = true;
    const r = await getAwardDetail({ piid: 'N0002425D6211' }, { now: NOW, announcedSource: sourceWith([orderRow]) });
    expect(r.announced_award).toBeUndefined();
    expect(r.related_announced_actions).toHaveLength(1);
    expect(r.related_announced_actions?.[0]).toMatchObject({
      contract_number: 'N00024-26-F-6263',
      action: 'order',
      announced_amount_usd: 14600000,
    });
    expect(r._meta.announced_award_check).toBe('found');
    expect(r._ai_hint?.summary).toContain('referencing this contract');
    expect(r._ai_hint?.summary).toContain("not the award's");
    expect(r._ai_hint?.how_to_use).toContain('never as the award itself');
    expect(r._ai_hint?.how_to_use).toContain('parent contract');
  });

  it('a partially parsed row preserves parse_status and flags unstated fields in _ai_hint', async () => {
    const partial: DodAwardDbRow = { ...SAP, parse_status: 'partial', amount_usd: null, contractors: [] };
    flags.aiHint = true;
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: sourceWith([partial]) });
    expect(r.announced_award?.parse_status).toBe('partial');
    expect(r._ai_hint?.summary).toMatch(/partial/i);
    expect(r._ai_hint?.summary).toContain('contractor');
    expect(r._ai_hint?.summary).toContain('amount');
    expect(r._ai_hint?.how_to_use).toContain('contractor');
    expect(r._ai_hint?.how_to_use).toContain('amount');
    expect(r._ai_hint?.key_caveats.join(' ')).toContain('contractor');
    expect(r._ai_hint?.key_caveats.join(' ')).toContain('amount');
  });

  it('an unparsed row is excluded from lookup results', async () => {
    const unparsed: DodAwardDbRow = { ...SAP, parse_status: 'unparsed' };
    const r = await getAwardDetail({ piid: 'SP470126D0035' }, { now: NOW, announcedSource: sourceWith([unparsed]) });
    expect(r.announced_award).toBeUndefined();
    expect(r.related_announced_actions).toBeUndefined();
    expect(r._meta.announced_award_check).toBe('none_found');
  });
});
