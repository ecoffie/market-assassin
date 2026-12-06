import { describe, expect, it } from 'vitest';
import { carryKnownAmounts } from './preserve-enrichment';
import { diffContracts } from './change-log';

const incoming = (total: number | null, potential: number | null) =>
  ({ contract_id: 'C1', total_obligation: total, potential_total_value: potential });

describe('carryKnownAmounts', () => {
  it('an unknown incoming amount keeps the stored known amount', () => {
    expect(carryKnownAmounts(incoming(null, null), { total_obligation: 1_000, potential_total_value: 5_000 }))
      .toMatchObject({ total_obligation: 1_000, potential_total_value: 5_000 });
  });
  it('a real incoming number, including 0, always wins', () => {
    expect(carryKnownAmounts(incoming(0, 7_000), { total_obligation: 1_000, potential_total_value: 5_000 }))
      .toMatchObject({ total_obligation: 0, potential_total_value: 7_000 });
  });
  it('no stored row: unknown stays unknown', () => {
    expect(carryKnownAmounts(incoming(null, null), undefined)).toMatchObject({ total_obligation: null, potential_total_value: null });
  });
});

describe('route order: carry BEFORE diff (no phantom change event)', () => {
  it('an omitted amount produces no potential_total_value change against the stored row', () => {
    const existing = [{ contract_id: 'C1', period_of_performance_current_end: '2027-01-15', potential_total_value: 5_000, incumbent_uei: 'U1' }];
    const raw = { contract_id: 'C1', period_of_performance_current_end: '2027-01-15', potential_total_value: null, total_obligation: null, incumbent_uei: 'U1' };
    const carried = carryKnownAmounts(raw, existing[0] as never);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const changes = diffContracts(existing as any, [carried] as any, '2026-11-29T00:00:00Z');
    expect(changes.filter((c: { field: string }) => c.field === 'potential_total_value')).toEqual([]);
  });
});
