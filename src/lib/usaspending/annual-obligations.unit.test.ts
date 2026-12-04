import { describe, it, expect } from 'vitest';
import { classifyObligationAmount } from './annual-obligations';

describe('annual obligations — unavailable is not $0', () => {
  it('a degraded USASpending call reports UNAVAILABLE with a null total', () => {
    const r = classifyObligationAmount({ degraded: true, resolved: true, total: 0 });
    expect(r.amount_status).toBe('unavailable');
    expect(r.total).toBeNull();
  });

  it('a resolved recipient with no prime dollars is a measured ZERO, not missing data', () => {
    const r = classifyObligationAmount({ degraded: false, resolved: true, total: 0 });
    expect(r.amount_status).toBe('zero');
    expect(r.total).toBe(0);
  });

  it('an unmatched name is unresolved — not $0 federal awards', () => {
    const r = classifyObligationAmount({ degraded: false, resolved: false, total: 0 });
    expect(r.amount_status).toBe('unresolved');
    expect(r.total).toBeNull();
  });

  it('positive dollars stay positive', () => {
    const r = classifyObligationAmount({ degraded: false, resolved: true, total: 20_200_000 });
    expect(r.amount_status).toBe('positive');
    expect(r.total).toBe(20_200_000);
  });
});

// ── Parent-level undercount fix (2026-11-29, tasks/usaspending-live-vs-warehouse-audit-2026-11-29.md §2a) ──
import { vi } from 'vitest';
import { getRecipientAnnualObligations, warehouseAnnualSql, type AnnualObligationsDeps } from './annual-obligations';

const COLE = { name: 'COLE ENGINEERING SERVICES, INC.', uei: 'KPTFNV8G23L1', recipient_level: 'P', id: '236ac8d6-bc81-9510-0225-1d6f38cf4b71-P' };
const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body }) as unknown as Response;

function deps(o: { bqFamily?: string[]; bqYears?: Array<{ fiscal_year: number; obligated: number }>; bqFails?: boolean; liveByBatch?: Record<string, number> } = {}) {
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  const d: AnnualObligationsDeps = {
    fetch: vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url: u, body });
      if (u.endsWith('/recipient/')) return json({ results: [COLE] });
      if (u.includes('/recipient/children/')) return json([{ uei: 'KPTFNV8G23L1' }]);
      if (u.endsWith('/spending_over_time/')) {
        const ueis = (body?.filters as { recipient_search_text?: string[] })?.recipient_search_text ?? [];
        const amt = ueis.reduce((s, x) => s + (o.liveByBatch?.[x] ?? 0), 0);
        return json({ results: [{ time_period: { fiscal_year: '2024' }, aggregated_amount: amt }] });
      }
      throw new Error(`unexpected ${u}`);
    }) as unknown as typeof fetch,
    bq: vi.fn(async (q: { query: string }) => {
      if (o.bqFails) throw new Error('BigQuery unavailable');
      if (q.query.includes('parent_uei = @p')) return (o.bqFamily ?? ['KPTFNV8G23L1']).map((uei) => ({ uei }));
      return o.bqYears ?? [{ fiscal_year: 2024, obligated: 107598563.25 }];
    }) as unknown as AnnualObligationsDeps['bq'],
  };
  return { d, calls };
}

describe('annual obligations — never the parent-level (-P) id (Cole FY2024: 52 txns $107,598,563.25 vs -P 31 txns $89,406,657.66)', () => {
  it('warehouse first: sums the family by UEI → $107,598,563.25, source warehouse', async () => {
    const { d, calls } = deps();
    const r = await getRecipientAnnualObligations({ recipient: 'Cole Engineering Services', fromFy: 2024, toFy: 2024 }, d);
    expect(r).toMatchObject({ source: 'warehouse', ueis_counted: ['KPTFNV8G23L1'], total: 107598563.25, amount_status: 'positive', degraded: false });
    expect(calls.some((c) => c.url.endsWith('/spending_over_time/'))).toBe(false);
  });

  it('live fallback (warehouse down): sums by UEI via recipient_search_text and NEVER sends the -P recipient_id', async () => {
    const { d, calls } = deps({ bqFails: true, liveByBatch: { KPTFNV8G23L1: 107598563.25 } });
    const r = await getRecipientAnnualObligations({ recipient: 'Cole Engineering Services', fromFy: 2024, toFy: 2024 }, d);
    expect(r).toMatchObject({ source: 'usaspending_live', total: 107598563.25 });
    expect(r.source_note).toMatch(/warehouse was unavailable/);
    const sot = calls.filter((c) => c.url.endsWith('/spending_over_time/'));
    expect(sot).toHaveLength(1);
    expect((sot[0].body!.filters as Record<string, unknown>).recipient_id).toBeUndefined();
    expect((sot[0].body!.filters as Record<string, unknown>).recipient_search_text).toEqual(['KPTFNV8G23L1']);
    // the family came from USASpending's children list when BigQuery was down
    expect(calls.some((c) => c.url.includes('/recipient/children/KPTFNV8G23L1/'))).toBe(true);
  });

  it('an agency filter goes live (USASpending agency names) and still sums by UEI; batches of 25 UEIs are added', async () => {
    const family = Array.from({ length: 30 }, (_, i) => `UEI${String(i).padStart(9, '0')}`);
    const live = Object.fromEntries(family.map((u) => [u, 1000]));
    const { d, calls } = deps({ bqFamily: family, liveByBatch: live });
    const r = await getRecipientAnnualObligations({ recipient: 'Cole', fromFy: 2024, toFy: 2024, agency: 'Department of Defense' }, d);
    expect(r).toMatchObject({ source: 'usaspending_live', total: 30_000 });
    expect(r.source_note).toMatch(/agency filter/);
    expect(calls.filter((c) => c.url.endsWith('/spending_over_time/')).map((c) => ((c.body!.filters as { recipient_search_text: string[] }).recipient_search_text).length)).toEqual([25, 6]); // 30 children + the parent's own UEI
  });

  it('a failed live batch makes the series unavailable (never a partial sum reported as complete)', async () => {
    const { d } = deps({ bqFails: true });
    (d.fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (String(url).endsWith('/recipient/')) return json({ results: [COLE] });
      if (String(url).includes('/children/')) return json([{ uei: 'KPTFNV8G23L1' }]);
      return json({}, false, 503);
    });
    const r = await getRecipientAnnualObligations({ recipient: 'Cole', fromFy: 2024, toFy: 2024 }, d);
    expect(r).toMatchObject({ amount_status: 'unavailable', total: null, source: null, degraded: true });
  });

  it('the warehouse query: by UEI list, FY range, IDV vehicles excluded, txn-deduplicated', () => {
    const q = warehouseAnnualSql();
    expect(q).toMatch(/recipient_uei IN UNNEST\(@ueis\)/);
    expect(q).toMatch(/award_or_idv_flag IS NULL OR award_or_idv_flag != 'IDV'/);
    expect(q).toMatch(/NOT STARTS_WITH\(award_id, 'CONT_IDV_'\)/);
    expect(q).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY txn_id\) = 1/);
    expect(q).not.toMatch(/recipient_id/);
  });
});

describe('annual obligations — freshness honesty (Defense publication lag)', () => {
  const NOW = () => new Date('2026-11-29T12:00:00Z');
  it('warehouse answers FY2026 with Defense dollars → FY2026 partial (defense_publication_lag) + lag_note; FY2025 stays complete', async () => {
    const { d } = deps({ bqYears: [
      { fiscal_year: 2025, obligated: 122892801.49, dod_obligated: 122892801.49 } as never,
      { fiscal_year: 2026, obligated: 94093298.45, dod_obligated: 94093298.45 } as never,
    ] });
    d.now = NOW;
    const r = await getRecipientAnnualObligations({ recipient: 'Cole', fromFy: 2025, toFy: 2026 }, d);
    expect(r.source).toBe('warehouse');
    const fy = Object.fromEntries(r.years.map((y) => [y.fiscal_year, y]));
    expect(fy[2026]).toMatchObject({ partial: true, partial_reason: 'defense_publication_lag', dod_obligated: 94093298.45 });
    expect(fy[2025]).toMatchObject({ partial: false });
    expect(fy[2025].partial_reason).toBeUndefined();
    expect(r.lag_note).toMatch(/Defense \(DoD, including Navy, Army and Air Force\) contract actions are published with a ~90-day delay/);
  });
  it('no Defense dollars in the family → no lag note and no lag-partial (the caveat needs evidence)', async () => {
    const { d } = deps({ bqYears: [{ fiscal_year: 2026, obligated: 5000, dod_obligated: 0 } as never] });
    d.now = NOW;
    const r = await getRecipientAnnualObligations({ recipient: 'Cole', fromFy: 2026, toFy: 2026 }, d);
    expect(r.lag_note).toBeNull();
    expect(r.years[0]).toMatchObject({ partial: false });
  });
  it('the live fallback states the same lag for a window touching the cutoff (unless a civilian-only agency was asked)', async () => {
    const { d } = deps({ bqFails: true, liveByBatch: { KPTFNV8G23L1: 94093298.45 } });
    d.now = NOW;
    const r = await getRecipientAnnualObligations({ recipient: 'Cole', fromFy: 2026, toFy: 2026 }, d);
    expect(r.source).toBe('usaspending_live');
    expect(r.years[0]).toMatchObject({ fiscal_year: 2024 }); // the stub answers FY2024; partial only past the cutoff
    expect(r.lag_note).toMatch(/~90-day delay/);
  });
  it('the warehouse query reports Defense dollars per FY', () => {
    expect(warehouseAnnualSql()).toMatch(/SUM\(IF\(awarding_agency_code = '097', obligation_amount, 0\)\), 2\) AS dod_obligated/);
  });
});
