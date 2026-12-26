/**
 * Both contractor tools link the contractor's public Mindy page next to the total, using the page's own slug, and leave
 * the link out whenever that slug is not known. The real tools run; only the warehouse reads are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const UEI = 'LWJUFMFKRZD3';
const PAGE = 'https://getmindy.ai/contractors/2lyons-aerospace-llc';
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ rollups: {} as Record<string, Record<string, unknown>>, recipient: null as null | Record<string, unknown>, hits: [] as Record<string, unknown>[], searchFails: false, history: {} as Record<string, unknown>, live: [] as string[] }));

vi.mock('@/lib/bigquery/recipients', async (orig) => ({
  ...(await orig<object>()),
  resolveCanonicalSlug: async () => null,
  getRollupBySlug: async (s: string) => h.rollups[s] ?? null,
  getRollupOrSingleBySlug: async (s: string, live = false) => { if (live) h.live.push(s); return h.rollups[s] ?? null; },
  getRecipientByUei: async () => h.recipient,
  searchRecipients: async () => { if (h.searchFails) throw new Error('down'); return { rows: h.hits, total: h.hits.length, status: 'ok' }; },
  getRecentAwardsForRecipient: async () => [], getTopAgenciesForRecipient: async () => [], getYearlyTotalsForRecipient: async () => [],
  getSetAsideHistoryForRecipient: async () => [], getExecutivesForRecipient: async () => [],
}));
vi.mock('@/lib/bigquery/cold-budget', () => ({ allowColdBqLookup: async () => true }));
vi.mock('@/lib/awards-ingest/read-warehouse-coverage', () => ({ loadAwardsWarehouseCoverage: async () => null }));
vi.mock('@/lib/contractor/history-by-uei', () => ({ getContractorHistoryByUei: async () => h.history }));
vi.mock('@/lib/contractor-sales-history', async (orig) => ({ ...(await orig<object>()), getContractorSalesHistory: async () => null }));
vi.mock('@/lib/contractor/award-history-existence', () => ({ establishAwardHistory: async () => ({ hasFederalAwardHistory: false, degraded: false, sources: [], uei: null, recipientName: null, rows: [] }) }));

import { makeTier2Tools } from '@/lib/chat/tier2-tools';
import { contractorAwardHistory } from '@/mcp/tools/contractor-award-history';
import { projectChatgptResult } from '@/lib/mcp/chatgpt-profile';

const rollup = (over: Row = {}): Row => ({
  rollup_uei: UEI, rollup_name: '2LYONS AEROSPACE LLC', canonical_slug: '2lyons-aerospace-llc', child_ueis: [UEI], child_count: 1, city: null, state: null,
  total_obligated: 52_000_000, award_count: 1884, distinct_agency_count: 3, first_action_date: '2015-01-01', last_action_date: '2026-06-01', ...over,
});
const USA = 'https://www.usaspending.gov/award/CONT_AWD_1/';
const history = (over: Row = {}): Row => ({
  uei: UEI, resolution: 'found', name: '2LYONS AEROSPACE LLC', source: 'bigquery_normalized', asOf: '2026-06-01', aggregates_cover: 'bq_ingest', degraded: false, cache: 'warm',
  history: { contractor: { company: '2LYONS AEROSPACE LLC' }, summary: { awardCount: 1880, totalObligations: 51_000_000 }, series: [], recentAwards: [{ id: 'CONT_AWD_1', url: USA, startDate: null, endDate: null }] },
  ...over,
});
type Company = { total_obligated: number; profile_url?: string; profile_url_note?: string };
const profile = async (company_name: string) => (await makeTier2Tools('t@example.com').execute('get_contractor_profile', { company_name })) as { company?: Company; resolution: string; candidates?: Row[] };
const awards = (i: { company?: string; uei?: string }) => contractorAwardHistory({ ...i, actor: 't@example.com' });
const hit = (recipient_name: string, recipient_uei: string): Row => ({ recipient_name, recipient_uei, total_obligated: 1, award_count: 1 });

beforeEach(() => {
  h.rollups = { '2lyons-aerospace-llc': rollup() }; h.recipient = null; h.hits = []; h.searchFails = false; h.history = history(); h.live = [];
  for (const m of ['warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});

describe('profile_url: the resolved contractor has a page slug', () => {
  it('get_contractor_profile returns exactly the public page, next to the total', async () => {
    const { company } = await profile('2Lyons Aerospace');
    console.log('[proof] get_contractor_profile, canonical_slug set   ->', JSON.stringify({ total_obligated: company!.total_obligated, profile_url: company!.profile_url }));
    expect(company).toMatchObject({ total_obligated: 52_000_000, profile_url: PAGE });
  });

  it.each([['name', { company: '2Lyons Aerospace' }], ['UEI', { uei: UEI }]])('get_contractor_award_history by %s returns it and keeps the usaspending.gov link', async (label, input) => {
    const r = await awards(input);
    console.log(`[proof] get_contractor_award_history by ${label}, slug set ->`, JSON.stringify({ totalObligations: r.history!.summary.totalObligations, profile_url: r.history!.summary.profile_url }));
    expect(r.history!.summary).toMatchObject({ totalObligations: 51_000_000, profile_url: PAGE });
    expect((r.history!.recentAwards[0] as unknown as Row).url).toBe(USA);
  });

  it('says the page and the result are different snapshots, and survives the ChatGPT projection', async () => {
    const p = projectChatgptResult('get_contractor_profile', (await profile('2Lyons Aerospace')) as Row) as { company: Company };
    const a = projectChatgptResult('get_contractor_award_history', (await awards({ uei: UEI })) as unknown as Row) as { history: { summary: Company } };
    for (const x of [p.company, a.history.summary]) {
      expect(x.profile_url).toBe(PAGE);
      expect(x.profile_url_note).toMatch(/different snapshot/);
    }
  });

  it('confirming a page by UEI never makes a live warehouse lookup', async () => {
    await awards({ uei: UEI });
    expect(h.live).toEqual([]);
  });
});

describe('profile_url is left out', () => {
  const none = (x: unknown) => expect(JSON.stringify(x)).not.toContain('profile_url');

  it('when the record has no canonical_slug', async () => {
    h.rollups = { '2lyons-aerospace-llc': rollup({ canonical_slug: undefined }) };
    const p = await profile('2Lyons Aerospace');
    const a = await awards({ company: '2Lyons Aerospace' });
    console.log('[proof] get_contractor_profile, no canonical_slug       ->', JSON.stringify({ total_obligated: p.company!.total_obligated, profile_url: p.company!.profile_url ?? '(omitted)' }));
    console.log('[proof] get_contractor_award_history, no canonical_slug ->', JSON.stringify({ totalObligations: a.history!.summary.totalObligations, profile_url: a.history!.summary.profile_url ?? '(omitted)' }));
    expect(p.company!.total_obligated).toBe(52_000_000);
    none(p); none(a); none(await awards({ uei: UEI }));
  });

  it('when the page for that name belongs to a different company', async () => {
    h.rollups = { '2lyons-aerospace-llc': rollup({ rollup_uei: 'OTHERUEI0001', child_ueis: ['OTHERUEI0001'] }) };
    none(await awards({ uei: UEI }));
  });

  it('when one UEI row matched but its page is unknown, or belongs to someone else', async () => {
    h.rollups = {}; h.hits = [hit('2LYONS AEROSPACE LLC', UEI)];
    h.recipient = { recipient_uei: UEI, recipient_name: '2LYONS AEROSPACE LLC', total_obligated: 1, award_count: 1 };
    const p = await profile('Lyons');
    expect(p.company).toBeDefined();
    none(p);
    h.recipient = null;
    none(await profile('Lyons'));
  });

  it('on no match, a failed lookup, and a UEI with no award history', async () => {
    h.rollups = {};
    none(await profile('Nobody Here'));
    none(await awards({ company: 'Nobody Here' }));
    h.searchFails = true;
    none(await profile('Nobody Here'));
    none(await awards({ company: 'Nobody Here' }));
    h.rollups = { '2lyons-aerospace-llc': rollup() };
    h.history = history({ resolution: 'unavailable', history: null });
    none(await awards({ uei: UEI }));
    h.history = history({ resolution: 'registered_zero' });
    none(await awards({ uei: UEI }));
  });

  it('on ambiguous candidates, which carry no page slug today', async () => {
    h.rollups = {}; h.hits = [hit('LYONS ONE LLC', 'AAAAAAAAAAA1'), hit('LYONS TWO LLC', 'AAAAAAAAAAA2')];
    const p = await profile('Lyons'); const a = await awards({ company: 'Lyons' });
    expect(p).toMatchObject({ resolution: 'ambiguous' });
    expect(p.candidates).toHaveLength(2); expect(a.candidates).toHaveLength(2);
    none(p); none(a);
  });
});
