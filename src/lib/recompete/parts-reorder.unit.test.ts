import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findFollowOnAnyWinner, followOnRow } from './find-followon-any';
import type { FollowOnParentRecord } from './followon-match';
import { partsReorderReason } from './parts-reorder';

// Fixed clock: the fixture dates are real 2026 awards close to today (scripts/audit-test-clock.mjs).
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-12T00:00:00Z')); });
afterAll(() => { vi.useRealTimers(); });

// The 5 parents behind every usaspending_followon_v2 link the stored-link checker found in production (#3341, 2026-12-12).
// Public USAspending facts (award, PSC, NAICS, dates, description, recipient UEI). Each "follow-on" was the next order of
// the same part: SPE4A626P0E54, SPE7M126F4756, SPE7M126V014F, SPE7M126V018T, SPE7M526P3409.
const parent = (piid: string, psc: string, naics: string, start: string, description: string, uei: string): FollowOnParentRecord => ({
  piid, incumbent_name: null, incumbent_uei: uei, naics_code: naics, psc_code: psc, awarding_sub_agency: 'Defense Logistics Agency',
  awarding_office: null, description, place_of_performance_state: null, period_of_performance_current_end: '2026-12-07',
  period_of_performance_start: start, total_obligation: null, potential_total_value: null,
});
const DLA_3341 = [
  parent('SPE4A626PZ091', '5305', '332722', '2026-01-26', '8511881530!SCREW,CAP,SOCKET HE', 'LK9BTBWNLY96'),
  parent('SPE7M126F4536', '4330', '333999', '2026-07-13', '8512235358!FILTER ELEMENT,FLUID', 'TSCZLHCGNQ53'),
  parent('SPE7M126F3339', '4330', '333999', '2026-05-11', '8512103607!FILTER ELEMENT,FLUI', 'TSCZLHCGNQ53'),
  parent('SPE7M126P5440', '4921', '333310', '2026-04-01', '8512011896!RETREIVING CAGE ASS', 'XC2TA2E5YMR9'),
  parent('SPE7M126F3884', '5965', '334310', '2026-06-09', '8512170335!HEADSET-MICROPHONE', 'NRKPRG331FB4'),
];

describe('the 5 DLA parts re-orders from #3341 no longer produce follow-ons', () => {
  it.each(DLA_3341.map((p) => [p.piid, p] as const))('%s: unknown, no USAspending call, no row written', async (_id, p) => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; throw new Error('must not search'); }) as unknown as typeof fetch;
    const r = await findFollowOnAnyWinner(p, { fetchImpl });
    expect(r.status).toBe('ok');
    if (r.status !== 'ok') return;
    expect(r.outcome).toBe('unknown');
    expect(r.award).toBeNull();
    expect(r.reasons[0]).toMatch(/one-time parts order/);
    expect(calls).toBe(0);
    expect(followOnRow(p, r, '2026-12-12T00:00:00.000Z')).toBeNull();
  });
});

describe('parts re-order rule stays narrow', () => {
  const base = { piid: 'W91CRB20C0010', description: 'Engineering support services', period_of_performance_start: '2020-01-01', period_of_performance_current_end: '2025-01-01' };
  it('a service contract is never skipped, even with an item-number-like description', () => {
    expect(partsReorderReason({ ...base, psc_code: 'R425', description: '1234567890!SERVICES' })).toBeNull();
  });
  it('a multi-year product supply contract (type C) is still searched', () => {
    expect(partsReorderReason({ ...base, piid: 'SPE7M120C0042', psc_code: '4330', description: 'FILTER ELEMENTS, 5-YEAR SUPPLY' })).toBeNull();
  });
  it('a product purchase order longer than 12 months, without an item number, is still searched', () => {
    expect(partsReorderReason({ ...base, piid: 'SPE7M120P0042', psc_code: '4330', description: 'FILTERS', period_of_performance_start: '2020-01-01', period_of_performance_current_end: '2022-06-01' })).toBeNull();
  });
  it('a short product order (F) without an item number is a re-order', () => {
    expect(partsReorderReason({ ...base, piid: 'SPE7M125F0042', psc_code: '5965', description: 'HEADSETS', period_of_performance_start: '2025-03-01', period_of_performance_current_end: '2025-09-01' })).toMatch(/order of 12 months or less/);
  });
  it('missing PSC or dates never trigger the skip', () => {
    expect(partsReorderReason({ ...base, psc_code: null, description: '8511881530!SCREW' })).toBeNull();
    expect(partsReorderReason({ ...base, piid: 'SPE7M125F0042', psc_code: '5965', description: 'HEADSETS', period_of_performance_start: null })).toBeNull();
  });
});
