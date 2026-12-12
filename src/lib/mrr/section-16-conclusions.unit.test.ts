/**
 * MRR-06: §16 Conclusions and Recommendations. Three cited recommendations (vehicles first, strategy, risks); the five
 * KO-owned items are never generated; nothing invents a value.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

import { buildSection16, firstSentence, KO_OWNED_ITEMS, vehicleRowsFrom } from './section-16-conclusions';
import { evidence, measuredZero, unknown, value } from './grounding';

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

describe('§16 vehicles from the live USASpending IDV shape', () => {
  // spending_by_award for a base IDV: End Date null (mapped to ''), Award Amount 0, ordering end in Last Date to Order.
  const liveIdv = (id: string, lastDateToOrder: string) => ({
    awardId: id, recipientName: `Holder ${id}`, awardAmount: 0, endDate: '', lastDateToOrder,
    agency: 'Department of Defense', subAgency: 'Department of the Army', usaSpendingUrl: `https://www.usaspending.gov/award/${id}`,
  });
  const REQ_PSC = { title: 'x', naics: '541330', psc: 'R425', agency: 'Department of the Army', keyword: 'x', description: 'x' } as never;

  it('reads the ordering end from Last Date to Order, drops a vehicle whose ordering ended, and never reports $0', async () => {
    calls.impl = () => ({ contracts: [liveIdv('L1', '2031-07-31'), liveIdv('L2', '2026-11-14'), liveIdv('L3', '2030-06-29')], has_next_page: true, _meta: { grounded: true, degraded: false, total: null } });
    const s = await buildSection16(REQ_PSC, '541330', S9(), S12(), S15, { now: NOW });
    expect(s.vehicleRows.map((v) => v.awardId)).toEqual(['L1', 'L3']);
    const t = (s.vehicles as { value: string }).value;
    expect(t).toMatch(/^2 active base contract vehicles \(IDIQ\/GWAC\/BPA\) under NAICS 541330 and PSC R425 awarded by Department of the Army/);
    expect(t).toMatch(/L1 held by Holder L1 \(Department of the Army \/ Department of Defense\), ordering period ends 2031-07-31, value not reported/);
    expect(t).not.toMatch(/L2/);
    expect(t).not.toMatch(/end date not reported/);
    expect(t).not.toMatch(/\$0/);
  });

  it('passes the requirement PSC to the vehicle search', async () => {
    calls.impl = () => ({ contracts: [liveIdv('L1', '2031-07-31')], _meta: { grounded: true, degraded: false, total: null } });
    const s = await buildSection16(REQ_PSC, '541330', S9(), S12(), S15, { now: NOW });
    expect(s.calls[0].args).toEqual({ naics: '541330', psc: 'R425', agency: 'Department of the Army', search_type: 'idv', limit: 10 });
  });

  it('does not call a vehicle with no reported ordering end active', async () => {
    calls.impl = () => ({ contracts: [{ ...liveIdv('U1', ''), lastDateToOrder: '' }, liveIdv('L1', '2031-07-31')], has_next_page: false, _meta: { grounded: true, degraded: false, total: null } });
    const mixed = await buildSection16(REQ_PSC, '541330', S9(), S12(), S15, { now: NOW });
    const t = (mixed.vehicles as { value: string }).value;
    expect(t).toMatch(/^2 base contract vehicles \(IDIQ\/GWAC\/BPA\) under NAICS 541330 and PSC R425 awarded by Department of the Army not shown as ended \(1 with no reported ordering end date, so whether it is still open is not established\)/);
    expect(t).toMatch(/U1 held by Holder U1 .*ordering end date not reported/);
    expect((mixed.acquisitionStrategy as { value: string }).value).toMatch(/Existing vehicles \(above\): 1 active base vehicle may allow an order/);

    calls.impl = () => ({ contracts: [{ ...liveIdv('U1', ''), lastDateToOrder: '' }], has_next_page: false, _meta: { grounded: true, degraded: false, total: null } });
    const undated = await buildSection16(REQ_PSC, '541330', S9(), S12(), S15, { now: NOW });
    expect((undated.vehicles as { value: string }).value).not.toMatch(/active/);
    const strategy = (undated.acquisitionStrategy as { value: string }).value;
    expect(strategy).toMatch(/1 base vehicle with no reported ordering end date may allow an order only if still open/);
    expect(strategy).not.toMatch(/active/);
  });
});

describe('§16 vehicles (built first)', () => {
  it('lists active base vehicles with id, holder, agency, end date and value; drops ended ones; caveats ordering eligibility', async () => {
    calls.impl = () => ({ contracts: [vehicle('V1', '2029-01-01', 5e8), vehicle('V2', '2024-01-01', 1e7), vehicle('V3', '2027-06-30', null)], _meta: { grounded: true, degraded: false, total: 9 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(s.vehicleRows.map((v) => v.awardId)).toEqual(['V1', 'V3']);
    const t = (s.vehicles as { value: string }).value;
    expect(t).toMatch(/^2 active base contract vehicles \(IDIQ\/GWAC\/BPA\) under NAICS 541512 awarded by Department of Defense \(more vehicles may exist beyond this page\) could be considered/);
    expect(t).not.toMatch(/about/);
    expect(t).toMatch(/V1 held by Holder \(Department of the Army \/ Department of Defense\), ordering period ends 2029-01-01, reported value \$500,000,000/);
    expect(t).toMatch(/V3 .* value not reported/); // null is not $0
    expect(t).toMatch(/not established here; confirm it in the vehicle's ordering guide/);
    expect(s.calls[0].args).toMatchObject({ naics: '541512', agency: 'Department of Defense', search_type: 'idv' });
  });

  it('measured zero only from a GROUNDED, exhaustive page; grounded:false or a full page of ended vehicles is Unknown (Reviewer B, #2872)', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    expect((await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW })).vehicles.state).toBe('unknown');
    // a grounded empty page is a measured zero, not "none exist" inferred from an unconfirmed search
    calls.impl = () => ({ contracts: [], _meta: { grounded: true, degraded: false, total: 0 } });
    const empty = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(empty.vehicles.state).toBe('true_zero');
    expect(JSON.stringify(empty.vehicles)).toMatch(/No base contract vehicles/);
    const emptyLabel = 'No base contract vehicles (IDIQ/GWAC/BPA) were found for NAICS 541512 awarded by Department of Defense in USASpending. Category Management schedules not recorded there (e.g. GSA MAS orders) were not searched.';
    expect(empty.vehicles).toEqual(measuredZero<string>(emptyLabel, empty.calls[0].evidence));
    expect(empty.vehicles).toEqual({ state: 'true_zero', value: 0, label: emptyLabel, evidence: empty.calls[0].evidence });
    // a full page (10) of ended vehicles with more matching → not established
    calls.impl = () => ({ contracts: Array.from({ length: 10 }, (_, i) => vehicle(`E${i}`, '2020-01-01', 1)), _meta: { grounded: true, degraded: false, total: 40 } });
    const full = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(full.vehicles.state).toBe('unknown');
    expect(JSON.stringify(full.vehicles)).toMatch(/did not report whether more vehicles exist/);
    expect(JSON.stringify(full.vehicles)).not.toMatch(/and more exist/);
    // an explicit "no next page" where all have ended → measured zero of ACTIVE vehicles
    calls.impl = () => ({ contracts: [vehicle('E1', '2020-01-01', 1), vehicle('E2', '2021-01-01', 1), vehicle('E3', '2022-01-01', 1)], has_next_page: false, _meta: { grounded: true, degraded: false, total: 3 } });
    const ex = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(ex.vehicles.state).toBe('true_zero');
    expect(JSON.stringify(ex.vehicles)).toMatch(/all 3 returned have ended/);
    const endedLabel = 'No active base contract vehicles (IDIQ/GWAC/BPA) were found for NAICS 541512 awarded by Department of Defense in USASpending: all 3 returned have ended. Category Management schedules not recorded there (e.g. GSA MAS orders) were not searched.';
    expect(ex.vehicles).toEqual(measuredZero<string>(endedLabel, ex.calls[0].evidence));
    expect(ex.vehicles).toEqual({ state: 'true_zero', value: 0, label: endedLabel, evidence: ex.calls[0].evidence });
    // a full page whose _meta.total is just the page length, with another page, is not "all of them ended"
    calls.impl = () => ({
      contracts: Array.from({ length: 10 }, (_, i) => vehicle(`P${i}`, '2020-01-01', 1)),
      has_next_page: true,
      _meta: { grounded: true, degraded: false, count: 10, total: 10 },
    });
    const pageLie = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(pageLie.vehicles.state).not.toBe('true_zero');
    expect(JSON.stringify(pageLie.vehicles)).toMatch(/more exist/);
    expect(JSON.stringify(pageLie.vehicles)).not.toMatch(/all 10 returned have ended|about/);
    calls.impl = () => new Error('boom');
    const f = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(f.vehicles.state).toBe('unknown');
    expect(JSON.stringify(f.vehicles)).toMatch(/not a finding that none exist/);
  });

  // The live tool publishes an omitted hasNext as null. "and more exist" is only for an explicit true.
  it('a full page of ended vehicles whose USASpending response omitted hasNext is not a measured zero', async () => {
    const { idvContracts } = await import('@/mcp/tools/idv-contracts');
    const rows = Array.from({ length: 10 }, (_, i) => ({
      'Award ID': `E${i}`,
      'Recipient Name': 'Holder',
      'Award Amount': 1000,
      'End Date': '2020-01-01',
      'Awarding Agency': 'Department of Defense',
      'Awarding Sub Agency': 'Department of the Army',
      generated_internal_id: `CONT_IDV_E${i}_9700`,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: rows, page_metadata: {} }),
    })));
    try {
      const tool = await idvContracts({ naics: '541512', agency: 'Department of Defense', search_type: 'idv', limit: 10 });
      expect(tool.has_next_page).toBeNull();
      calls.impl = () => tool;
      const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
      expect(s.vehicles.state).not.toBe('true_zero');
      const text = JSON.stringify(s.vehicles);
      expect(text).toMatch(/did not report whether more vehicles exist/);
      expect(text).not.toMatch(/and more exist/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('hasNext true and a page of ended vehicles says more exist', async () => {
    const { idvContracts } = await import('@/mcp/tools/idv-contracts');
    const rows = Array.from({ length: 10 }, (_, i) => ({
      'Award ID': `T${i}`,
      'Recipient Name': 'Holder',
      'Award Amount': 1000,
      'End Date': '2020-01-01',
      'Awarding Agency': 'Department of Defense',
      'Awarding Sub Agency': 'Department of the Army',
      generated_internal_id: `CONT_IDV_T${i}_9700`,
    }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: rows, page_metadata: { hasNext: true } }),
    })));
    try {
      const tool = await idvContracts({ naics: '541512', agency: 'Department of Defense', search_type: 'idv', limit: 10 });
      expect(tool.has_next_page).toBe(true);
      calls.impl = () => tool;
      const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
      const text = JSON.stringify(s.vehicles);
      expect(text).toMatch(/and more exist/);
      expect(text).not.toMatch(/did not report whether more vehicles exist/);
      expect(s.vehicles.state).not.toBe('true_zero');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a page that omits hasNext and still has an active vehicle says more may exist', async () => {
    const { idvContracts } = await import('@/mcp/tools/idv-contracts');
    const rows = [
      {
        'Award ID': 'A1',
        'Recipient Name': 'Holder',
        'Award Amount': 1000,
        'End Date': '2029-01-01',
        'Awarding Agency': 'Department of Defense',
        'Awarding Sub Agency': 'Department of the Army',
        generated_internal_id: 'CONT_IDV_A1_9700',
      },
      {
        'Award ID': 'E1',
        'Recipient Name': 'Holder',
        'Award Amount': 1000,
        'End Date': '2020-01-01',
        'Awarding Agency': 'Department of Defense',
        'Awarding Sub Agency': 'Department of the Army',
        generated_internal_id: 'CONT_IDV_E1_9700',
      },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ results: rows, page_metadata: {} }),
    })));
    try {
      const tool = await idvContracts({ naics: '541512', agency: 'Department of Defense', search_type: 'idv', limit: 10 });
      expect(tool.has_next_page).toBeNull();
      calls.impl = () => tool;
      const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
      expect(s.vehicles.state).toBe('value');
      const text = (s.vehicles as { value: string }).value;
      expect(text).toMatch(/more vehicles may exist beyond this page/);
      expect(text).not.toMatch(/and more exist/);
    } finally {
      vi.unstubAllGlobals();
    }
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
      procurementMethod: value('Full and open competition', ev),
      offerors: offers === null ? unknown('not reported') : offers === 0 ? { state: 'true_zero', value: 0, label: 'x', evidence: ev } : value(offers, ev),
    });
    const s = await buildSection16(REQ, '541512',
      S9({ predecessorStatus: 'established', predecessor: value('Likely predecessor: X Corp (contract Y). More.', ev), awards: [award('A Co', 1), award('A Co', 3), award('B Co', null), award('A Co', null), { ...award('C Co', 1), procurementMethod: value('Not competed', ev) }] }),
      S12({ capableFamilyCount: value(1, ev), scopeLabel: 'Florida small-business capacity for NAICS 541512' }), S15, { now: NOW });
    const t = (s.sourceSelectionRisks as { value: string }).value;
    expect(t).toMatch(/Incumbent: Likely predecessor: X Corp \(contract Y\)\./);
    expect(t).toMatch(/Concentration: A Co holds 3 of the 5 §9 buyer-history awards listed\./);
    expect(t).toMatch(/Thin competition: only 1 capable small-business parent company was counted in §12\./);
    // not-competed is reported separately, never as a competed single bid
    expect(t).toMatch(/1 of the 2 competed §9 awards with a reported offer count received one offer or none\./);
    expect(t).toMatch(/1 of the 3 §9 awards with a reported offer count was awarded without competition\./);
    expect(t).toMatch(/a factor the contracting officer may weigh in source selection/);
    expect(t).not.toMatch(/consider it when setting evaluation factors/);
    expect(t).not.toMatch(/Largest NAICS share|from §15/);
    expect((s.measuredConcentration as { value: string }).value).toBe('Largest NAICS share 60%');
  });

  it('a §15 share is stated as a fact, not a risk, and INC. does not end the sentence', () => {
    expect(firstSentence('The largest recipient, ACME INC., received 28.2% of coded-market obligations. The four largest received 61.3%.'))
      .toBe('The largest recipient, ACME INC., received 28.2% of coded-market obligations.');
  });

  it('uses §15 measured concentration as a fact when present, and does not call it absent when it is unknown', async () => {
    calls.impl = () => ({ contracts: [], has_next_page: false, _meta: { grounded: true, degraded: false, count: 0, total: null } });
    const share = 'The largest recipient, ACME INC., received 28.2% of coded-market obligations.';
    const measured = await buildSection16(REQ, '541512', S9(), S12({ capableFamilyCount: value(5, ev) }), { supplierConcentration: value(share, ev) } as never, { now: NOW });
    expect((measured.measuredConcentration as { value: string }).value).toBe(share);
    // "28.2%" (the share), not bare "28.2": a timestamp like "15:59:28.208Z" in the evidence matched that (verify flake on #3276).
    expect(JSON.stringify(measured.sourceSelectionRisks)).not.toMatch(/ACME|28\.2%|from §15/);
    const missing = await buildSection16(REQ, '541512', S9(), S12({ capableFamilyCount: value(5, ev) }), { supplierConcentration: unknown('not measured') } as never, { now: NOW });
    expect(missing.sourceSelectionRisks.state).toBe('unknown');
    expect(JSON.stringify(missing.sourceSelectionRisks)).not.toMatch(/no measured concentration/);
    expect(missing.measuredConcentration.state).toBe('unknown');
  });

  it('no risk evidence → Unknown, "not a finding that there are no risks"', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), { supplierConcentration: unknown('not measured') } as never, { now: NOW });
    expect(s.sourceSelectionRisks.state).toBe('unknown');
    expect(JSON.stringify(s.sourceSelectionRisks)).toMatch(/not a finding that there are no risks/);
  });

  it('the 333318 vehicle fixture matches the tool: zero contracts are not grounded', () => {
    const tools = JSON.parse(readFileSync(join(__dirname, '__fixtures__/regression/333318-6910-FL/tools.json'), 'utf8')) as { tools: { search_idv_contracts: { contracts: unknown[]; _meta: { grounded: boolean } } } };
    const idv = tools.tools.search_idv_contracts;
    expect(idv.contracts).toEqual([]);
    expect(idv._meta.grounded).toBe(false);
  });

  it('the five KO-owned items are listed and never generated', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const s = await buildSection16(REQ, '541512', S9(), S12(), S15, { now: NOW });
    expect(s.koOwned).toEqual([...KO_OWNED_ITEMS]);
    expect(KO_OWNED_ITEMS).toHaveLength(5);
  });

  it('thin competition carries the scope inline when the supplier search was state-scoped (MRR-01 scope guard)', async () => {
    calls.impl = () => ({ contracts: [], _meta: { grounded: false, degraded: false, total: 0 } });
    const s = await buildSection16({ ...(REQ as object), place_of_performance_state: 'FL' } as never, '541512', S9(),
      S12({ capableFamilyCount: value(1, ev), scopeLabel: 'Florida small-business capacity for NAICS 541512' }), S15, { now: NOW });
    expect((s.sourceSelectionRisks as { value: string }).value).toMatch(/counted in §12 \(scope: Florida small-business capacity for NAICS 541512; not market-wide\)\./);
  });
});
