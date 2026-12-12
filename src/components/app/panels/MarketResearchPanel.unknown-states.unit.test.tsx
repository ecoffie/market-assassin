// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

/**
 * Failure states in the Market Research panel, rendered for real in jsdom:
 *  - a failed FPDS leaderboard card has its own Retry that re-fetches (the page's
 *    Refresh does not re-run the leaderboard effect when the inputs are unchanged);
 *  - the agency table's SETTLED outcome survives it unmounting (Map → Reports), and
 *    an in-flight fetch that is abandoned is reported as 'interrupted', never left
 *    for the parent to wait on forever.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  usePathname: () => '/app',
}));

import { FpdsLeaderboards, AgencyTable } from './MarketResearchPanel';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
};

describe('FpdsLeaderboards — a failed card can be retried', () => {
  it('shows the failure (not "No data"), and Retry re-fetches and fills the card', async () => {
    let calls = 0;
    const rows = [{ name: 'Department of Agriculture', amount: 5e7, rank: 1 }];
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      return calls === 1
        ? json({ success: true, top_departments: [], top_contracting: [], top_vendors: rows, failed_categories: ['awarding_agency', 'awarding_subagency'] })
        : json({ success: true, top_departments: rows, top_contracting: rows, top_vendors: rows, failed_categories: [] });
    }));

    await act(async () => {
      root.render(<FpdsLeaderboards naicsCode="484230" excludeDOD={false} email={null} />);
    });
    await flush();
    expect(container.textContent).toContain("Couldn't load this list from USAspending");
    expect(container.textContent).not.toContain('No data for this NAICS');

    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Retry');
    expect(retry).toBeTruthy();
    await act(async () => { retry!.click(); });
    await flush();

    expect(calls).toBe(2);
    expect(container.textContent).not.toContain("Couldn't load this list");
  });
});

describe('AgencyTable — the settled outcome outlives the table', () => {
  const props = {
    email: 'u@example.com',
    naicsCode: '484230',
    pscCode: '',
    businessType: '',
    veteranStatus: 'Not Applicable',
    zipCode: '',
    excludeDOD: false,
    keyword: 'trucking',
    searchKey: 'search-A',
  };

  it('a failed fetch reports error, and unmounting does NOT reset it to idle', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('target-market-research')
        ? json({ success: false, error: 'Upstream failed' })
        : json({ success: true, targets: [] })));
    const onStatusChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onStatusChange={onStatusChange} />); });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('error', 'search-A');
    const callsBeforeUnmount = onStatusChange.mock.calls.length;

    await act(async () => { root.render(<div />); }); // Map → Reports
    // Nothing reported on unmount: the parent keeps 'error' for this search.
    expect(onStatusChange.mock.calls.length).toBe(callsBeforeUnmount);
  });

  it('an unconfirmed empty (upstream outage) settles as error, not as a zero, and offers Retry', async () => {
    let tmrCalls = 0;
    const row = {
      id: 'r1', name: 'USDA', contractingOffice: 'USDA', subAgency: 'USDA', parentAgency: 'Department of Agriculture',
      officeId: 'r1', location: '', setAsideSpending: 1, totalSpending: 1, contractCount: 1, satSpending: 0,
      satContractCount: 0, metric_top_spending: 1, metric_top_total: 1, metric_contracts: 1, metric_easy_entry: 0,
      metric_budget_growth: 0, painPointCount: 0, openOppCount: 0, upcomingEventCount: 0, satRatio: 0, isSubAgency: false,
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('target-market-research')) {
        tmrCalls += 1;
        return tmrCalls === 1
          ? json({ success: false, error: 'upstream_error', message: "USAspending didn't answer every request for this market", empty_confirmed: false, agencies: [], total_count: null })
          : json({ success: true, agencies: [row], total_count: 1 });
      }
      return json({ success: true, targets: [], matches: {} });
    }));
    const onStatusChange = vi.fn();
    const onRowsChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onStatusChange={onStatusChange} onRowsChange={onRowsChange} />); });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('error', 'search-A');
    expect(container.textContent).toContain("USAspending didn't answer");
    expect(onRowsChange).toHaveBeenLastCalledWith([], 'search-A', { setAsideFullCoverage: false });

    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Retry');
    expect(retry).toBeTruthy();
    await act(async () => { retry!.click(); });
    await flush();
    expect(tmrCalls).toBe(2);
    expect(onStatusChange).toHaveBeenLastCalledWith('ok', 'search-A');
  });

  it('a confirmed "no matching agencies" settles as ok (a real zero)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('target-market-research')
        ? json({ success: false, error: 'No matching agencies found for this NAICS.', empty_confirmed: true, agencies: [], total_count: 0 })
        : json({ success: true, targets: [] })));
    const onStatusChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onStatusChange={onStatusChange} />); });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('ok', 'search-A');
    expect(container.textContent).toContain('No agencies matched these exact filters');
  });

  it('the empty view comes from the OUTCOME, not the copy: an outage that mentions "no matching agencies" is still a failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('target-market-research')
        ? json({ success: false, error: 'upstream_error', message: "Couldn't confirm there are no matching agencies", agencies: [], total_count: null })
        : json({ success: true, targets: [] })));
    const onStatusChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onStatusChange={onStatusChange} />); });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('error', 'search-A');
    expect(container.textContent).toContain("Couldn't confirm");
    expect(container.textContent).not.toContain('No agencies matched these exact filters');
  });

  it('a search change while already loading is reported with the NEW search key', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) =>
      String(url).includes('target-market-research')
        ? new Promise<Response>(() => {}) // never settles
        : Promise.resolve(json({ success: true, targets: [] }))));
    const onStatusChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onStatusChange={onStatusChange} />); });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('loading', 'search-A');
    await act(async () => {
      root.render(<AgencyTable {...props} keyword="hauling" searchKey="search-B" onStatusChange={onStatusChange} />);
    });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('loading', 'search-B');
  });

  it('rows are reported with the search that produced them', async () => {
    const row = {
      id: 'r1', name: 'USDA', contractingOffice: 'USDA', subAgency: 'USDA', parentAgency: 'Department of Agriculture',
      officeId: 'r1', location: '', setAsideSpending: 1, totalSpending: 1, contractCount: 1, satSpending: 0,
      satContractCount: 0, metric_top_spending: 1, metric_top_total: 1, metric_contracts: 1, metric_easy_entry: 0,
      metric_budget_growth: 0, painPointCount: 0, openOppCount: 0, upcomingEventCount: 0, satRatio: 0, isSubAgency: false,
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('target-market-research')
        ? json({ success: true, agencies: [row], total_count: 1 })
        : json({ success: true, targets: [], matches: {} })));
    const onRowsChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onRowsChange={onRowsChange} />); });
    await flush();
    expect(onRowsChange).toHaveBeenLastCalledWith([row], 'search-A', { setAsideFullCoverage: false });
  });

  it('rows carry their own set_aside_complete coverage flag (true only when complete and not free-tier limited)', async () => {
    const row = {
      id: 'r1', name: 'USDA', contractingOffice: 'USDA', subAgency: 'USDA', parentAgency: 'Department of Agriculture',
      officeId: 'r1', location: '', setAsideSpending: 1, totalSpending: 1, contractCount: 1, satSpending: 0,
      satContractCount: 0, metric_top_spending: 1, metric_top_total: 1, metric_contracts: 1, metric_easy_entry: 0,
      metric_budget_growth: 0, painPointCount: 0, openOppCount: 0, upcomingEventCount: 0, satRatio: 0, isSubAgency: false,
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      String(url).includes('target-market-research')
        ? json({ success: true, agencies: [row], total_count: 1, set_aside_complete: true, free_tier_limited: false })
        : json({ success: true, targets: [], matches: {} })));
    const onRowsChange = vi.fn();
    await act(async () => { root.render(<AgencyTable {...props} onRowsChange={onRowsChange} />); });
    await flush();
    expect(onRowsChange).toHaveBeenLastCalledWith([row], 'search-A', { setAsideFullCoverage: true });
  });

  it('unmounting mid-fetch reports interrupted (the fetch will never finish)', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) =>
      String(url).includes('target-market-research')
        ? new Promise<Response>(() => {}) // never settles
        : Promise.resolve(json({ success: true, targets: [] }))));
    const onStatusChange = vi.fn();
    const onLoadingChange = vi.fn();
    await act(async () => {
      root.render(<AgencyTable {...props} onStatusChange={onStatusChange} onLoadingChange={onLoadingChange} />);
    });
    await flush();
    expect(onStatusChange).toHaveBeenLastCalledWith('loading', 'search-A');

    await act(async () => { root.render(<div />); });
    expect(onStatusChange).toHaveBeenLastCalledWith('interrupted', 'search-A');
    expect(onLoadingChange).toHaveBeenLastCalledWith(false);
  });
});
