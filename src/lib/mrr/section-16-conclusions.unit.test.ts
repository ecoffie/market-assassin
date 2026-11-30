/**
 * MRR-06: §16 Conclusions and Recommendations. Three cited recommendations (vehicles first, strategy, risks); the five
 * KO-owned items are never generated; nothing invents a value.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls = vi.hoisted(() => ({ impl: null as null | ((t: string, a: Record<string, unknown>) => unknown) }));
vi.mock('./mindy-client', async (orig) => {
  const actual = await (orig() as Promise<Record<string, unknown>>);
  return {
    ...actual,
    callTool: vi.fn(async (tool: string, args: Record<string, unknown>) => {
      const result = calls.impl ? calls.impl(tool, args) : undefined;
      const evidence = { source: `Mindy MCP ${tool}`, retrievedAt: '2026-11-30T00:00:00.000Z', query: args };
      if (result instanceof Error) return { tool, args, evidence, error: result.message, ok: false };
      return { tool, args, evidence, result, ok: true };
    }),
  };
});

import { buildSection16, KO_OWNED_ITEMS, vehicleRowsFrom } from './section-16-conclusions';
import { evidence, unknown, value } from './grounding';

const ev = evidence('fixture', {});
const NOW = new Date('2026-11-30T00:00:00.000Z');
const REQ = { title: 'x', naics: '541512', agency: 'Department of Defense', keyword: 'x', description: 'x' } as never;
const vehicle = (id: string, end: string, amount: number | null, holder = 'Holder') => ({
  awardId: id, recipientName: holder, awardAmount: amount, endDate: end, agency: 'Department of Defense',
  subAgency: 'Department of the Army', usaSpendingUrl: `https://www.usaspending.gov/award/${id}`,
});
const S9 = (over: Record<string, unknown> = {}) => ({ awards: [], predecessorStatus: 'unknown', predecessor: unknown('n/a'), ...over }) as never;
const S12 = (over: Record<string, unknown> = {}) => ({
  recommendation: value('Rationale.', ev), capableFamilyCount: value(3, ev),
  assessment: value('The market research supports a small-business set-aside: 3 capable small-business parent companies were identified. More.', ev),
  ...over,
}) as never;
const S15 = { supplierConcentration: value('Largest NAICS share 60%', ev) } as never;

beforeEach(() => { calls.impl = null; });

describe('§16 vehicles (built first)', () => {
  it('lists active base vehicles with id, holder, agency, end date and value; drops ended ones; caveats ordering eligibility', async () => {
    calls.impl = () => ({ contracts: [vehicle('V1', '2029-01-01', 5e8), vehicle('V2', '2024-01-01', 1e7), vehicle('V3', '2027-06-30', null)], _meta: { grounded: true, degraded: false, total: 9 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(s.vehicleRows.map((v) => v.awardId)).toEqual(['V1', 'V3']);
    const t = (s.vehicles as { value: string }).value;
    expect(t).toMatch(/^2 active base contract vehicles \(IDIQ\/GWAC\/BPA\) under NAICS 541512 awarded by Department of Defense \(of about 9 matching/);
    expect(t).toMatch(/V1 held by Holder \(Department of the Army \/ Department of Defense\), ordering period ends 2029-01-01, reported value \$500,000,000/);
    expect(t).toMatch(/V3 .* value not reported/); // null is not $0
    expect(t).toMatch(/not established here; confirm it in the vehicle's ordering guide/);
    expect(s.calls[0].args).toMatchObject({ naics: '541512', agency: 'Department of Defense', search_type: 'idv' });
  });

  it('a grounded empty search is a measured zero; a failed one is Unknown (never "none")', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    expect((await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW })).vehicles.state).toBe('true_zero');
    calls.impl = () => new Error('boom');
    const f = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(f.vehicles.state).toBe('unknown');
    expect(JSON.stringify(f.vehicles)).toMatch(/not a finding that none exist/);
  });

  it('no NAICS → not searched, Unknown, no tool call', async () => {
    const s = await buildSection16({ ...(REQ as object), naics: undefined } as never, undefined, S9(), S12(), S15, { now: NOW });
    expect(s.vehicles.state).toBe('unknown');
    expect(s.calls).toHaveLength(0);
  });

  it('vehicleRowsFrom ignores rows without an id and caps the list', () => {
    expect(vehicleRowsFrom({ contracts: [{ recipientName: 'x' }] }, '2026-01-01')).toEqual([]);
    expect(vehicleRowsFrom({ contracts: Array.from({ length: 30 }, (_, i) => vehicle(`V${i}`, '2030-01-01', 1)) }, '2026-01-01')).toHaveLength(10);
  });
});

describe('§16 strategy and risks', () => {
  it('strategy restates §12 and the vehicles, never a new determination', async () => {
    calls.impl = () => ({ contracts: [vehicle('V1', '2029-01-01', 5e8)], _meta: { grounded: true, degraded: false, total: 1 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    const t = (s.acquisitionStrategy as { value: string }).value;
    expect(t).toMatch(/^Small-business set-aside \(from §12\): The market research supports a small-business set-aside: 3 capable small-business parent companies were identified\. Existing vehicles/);
    expect(s.limitations.join(' ')).toMatch(/not a strategy decision/);
  });

  it('risks: incumbent, concentration among §9 awards, thin competition, single-offer awards — only what the evidence shows', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const award = (holder: string, offers: number | null) => ({
      recipient: value(holder, ev),
      offerors: offers === null ? unknown('not reported') : offers === 0 ? { state: 'true_zero', value: 0, label: 'x', evidence: ev } : value(offers, ev),
    });
    const s = await buildSection16(REQ, '541512',
      S9({ predecessorStatus: 'established', predecessor: value('Likely predecessor: X Corp (contract Y). More.', ev), awards: [award('A Co', 1), award('A Co', 3), award('B Co', null), award('A Co', null)] }),
      S12({ capableFamilyCount: value(1, ev) }), S15, { now: NOW });
    const t = (s.sourceSelectionRisks as { value: string }).value;
    expect(t).toMatch(/Incumbent: Likely predecessor: X Corp \(contract Y\)\./);
    expect(t).toMatch(/Concentration: A Co holds 3 of the 4 §9 buyer-history awards listed\./);
    expect(t).toMatch(/Thin competition: only 1 capable small-business parent company was counted in §12\./);
    expect(t).toMatch(/1 of the 2 §9 awards with a reported offer count received one offer or none\./);
    expect(t).not.toMatch(/NAICS share/); // §15's market composition is not supplier concentration
  });

  it('no risk evidence → Unknown, "not a finding that there are no risks"', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(s.sourceSelectionRisks.state).toBe('unknown');
    expect(JSON.stringify(s.sourceSelectionRisks)).toMatch(/not a finding that there are no risks/);
  });

  it('the five KO-owned items are listed and never generated', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(s.koOwned).toEqual([...KO_OWNED_ITEMS]);
    expect(KO_OWNED_ITEMS).toHaveLength(5);
  });
});
