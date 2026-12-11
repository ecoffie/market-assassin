// @vitest-environment jsdom
/**
 * Issue #3173 (Q3b) regression tests — Market Research pop-ups (AgencyDrawer + StartTrackingModal):
 *   1. An unverified total must NEVER be presented as a sample figure ("Sampled from awards..."):
 *      label it as unverified, or show unknown ("—").
 *   2. Set-aside spend can NEVER exceed its parent total. When the data says otherwise, show the
 *      inconsistency as unknown ("—") and log it — never display both numbers.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  usePathname: () => '/app',
}));

const authedFetch = vi.fn();
vi.mock('../authHeaders', () => ({
  authedFetch: (...args: unknown[]) => authedFetch(...args),
}));

import { AgencyTable, totalSpendingHint } from './MarketResearchPanel';
import StartTrackingModal, { type TriageAgencyCard } from './triage/StartTrackingModal';
import { classifyTotalSpending, reconcilePopupSpend } from '@/lib/market/tmr-set-aside';

const jsonRes = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let container: HTMLDivElement;
let root: Root;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  authedFetch.mockReset();
  authedFetch.mockImplementation(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/sba-goaling')) return jsonRes({ success: true, categories: [], agencies: {}, matches: {} });
    return jsonRes({ success: true, targets: [], dismissed: [], matches: {} });
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); });
};

function stubTableFetch(rows: Array<Record<string, unknown>>) {
  const handler = async (url: string) => {
    const u = String(url);
    if (u.includes('/api/app/target-market-research')) {
      return jsonRes({ success: true, agencies: rows, total_count: rows.length });
    }
    if (u.includes('/api/sba-goaling')) {
      return jsonRes({ success: true, categories: [], agencies: {}, matches: {} });
    }
    return jsonRes({ success: true, targets: [], dismissed: [], matches: {} });
  };
  authedFetch.mockImplementation((url: string) => handler(url));
  vi.stubGlobal('fetch', vi.fn(handler));
}

async function openDrawerForRow(row: Record<string, unknown>) {
  stubTableFetch([row]);
  await act(async () => {
    root.render(
      <AgencyTable
        email="pro@example.com"
        naicsCode="484230"
        pscCode=""
        businessType="Small Business"
        veteranStatus="Not Applicable"
        zipCode=""
        excludeDOD={false}
        keyword=""
        searchKey="q3b-test"
      />,
    );
  });
  await flush();
  const tr = container.querySelector('tbody tr') as HTMLTableRowElement | null;
  expect(tr).toBeTruthy();
  // Closed StartTrackingModal mounted inside AgencyTable must NOT log inconsistency warnings on table render.
  expect(warnSpy).not.toHaveBeenCalled();
  await act(async () => { tr!.click(); });
  await flush();
  const drawer = container.querySelector('[aria-label="Close drawer"]')?.closest('.max-w-4xl') as HTMLElement | null;
  expect(drawer).toBeTruthy();
  return drawer!;
}

const BASE_ROW = {
  id: 'energy-sub',
  name: 'Energy',
  contractingOffice: 'Energy',
  subAgency: 'Energy',
  parentAgency: 'Department of Energy',
  officeId: 'EN',
  location: 'DC',
  setAsideSpending: null as number | null,
  totalSpending: 900_000_000 as number | null,
  savedTotalSpending: null as number | null,
  sampledTotalSpending: null as number | null,
  totalSpendingBasis: undefined as 'office_sampled' | 'agency_category' | 'agency_sampled' | null | undefined,
  spend_scope_label: 'NAICS 484230',
  snapshot_has_total: false,
  contractCount: 12,
  satSpending: 0,
  satContractCount: 0,
  metric_top_spending: null as number | null,
  metric_top_total: 900_000_000,
  metric_contracts: 12,
  metric_easy_entry: 0,
  metric_budget_growth: 0,
  painPointCount: 1,
  openOppCount: 2,
  upcomingEventCount: 0,
  satRatio: 0,
  isSubAgency: true,
};

describe('Issue #3173 (1): unverified total is NEVER labeled as a sample', () => {
  it('totalSpendingHint does NOT label a row with missing/null basis as "Sampled from awards"', () => {
    const hintUndef = totalSpendingHint({
      totalSpending: 900_000_000,
      savedTotalSpending: null,
      totalSpendingBasis: undefined,
      spend_scope_label: 'NAICS 484230',
    });
    expect(hintUndef).not.toMatch(/Sampled from awards/i);
    expect(hintUndef).toMatch(/Unverified|Not established/i);

    const hintNull = totalSpendingHint({
      totalSpending: 900_000_000,
      savedTotalSpending: null,
      totalSpendingBasis: null,
      spend_scope_label: 'NAICS 484230',
    });
    expect(hintNull).not.toMatch(/Sampled from awards/i);
    expect(hintNull).toMatch(/Unverified|Not established/i);
  });

  it('totalSpendingHint does NOT label an agency_sampled row without a positive award sample as "Sampled from awards"', () => {
    const hint = totalSpendingHint({
      totalSpending: 50_000_000,
      savedTotalSpending: null,
      sampledTotalSpending: undefined,
      totalSpendingBasis: 'agency_sampled',
      spend_scope_label: 'NAICS 484230',
    });
    expect(hint).not.toMatch(/Sampled from awards/i);
    expect(hint).toMatch(/Not established|Unverified/i);
  });

  it('AgencyDrawer pop-up does NOT label an unverified total (missing basis) as sampled', async () => {
    const drawer = await openDrawerForRow({
      ...BASE_ROW,
      totalSpending: 900_000_000,
      savedTotalSpending: null,
      totalSpendingBasis: null,
    });
    expect(drawer.textContent).not.toMatch(/Sampled from awards/i);
    expect(drawer.textContent).toMatch(/Unverified|Not established/i);
  });

  it('StartTrackingModal pop-up does NOT label an unverified total (missing basis) as sampled', () => {
    const card: TriageAgencyCard = {
      id: 'legacy-fema',
      name: 'Federal Emergency Management Agency',
      contractingOffice: 'Federal Emergency Management Agency',
      subAgency: 'Federal Emergency Management Agency',
      parentAgency: 'Department of Homeland Security',
      totalSpending: 900_000_000,
      savedTotalSpending: null,
      setAsideSpending: 120_000_000,
      spend_scope_label: 'NAICS 484230',
    };
    act(() => {
      root.render(
        <StartTrackingModal open onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[card]} />,
      );
    });
    const label = container.querySelector('[data-testid="triage-total-spend-label"]')?.textContent || '';
    expect(label).not.toMatch(/Sampled from awards/i);
    expect(label).toMatch(/Unverified|Not established/i);
  });

  it('formula-estimated DoD command (isEstimated: true) is labeled unverified in BOTH pop-ups, never sampled', async () => {
    const estimatedRow = {
      ...BASE_ROW,
      id: 'navy-NAVFAC',
      name: 'Naval Facilities Engineering Systems Command',
      contractingOffice: 'Naval Facilities Engineering Systems Command',
      subAgency: 'Department of the Navy',
      parentAgency: 'Department of Defense',
      totalSpending: 4_000_000,
      savedTotalSpending: null,
      sampledTotalSpending: 4_000_000,
      totalSpendingBasis: 'office_sampled' as const,
      isEstimated: true,
    };
    const drawer = await openDrawerForRow(estimatedRow);
    expect(drawer.textContent).not.toMatch(/Sampled from awards/i);
    expect(drawer.textContent).toMatch(/Unverified total in NAICS 484230/i);

    act(() => {
      root.render(
        <StartTrackingModal open onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[estimatedRow]} />,
      );
    });
    const label = container.querySelector('[data-testid="triage-total-spend-label"]')?.textContent || '';
    expect(label).not.toMatch(/Sampled from awards/i);
    expect(label).toBe('Unverified total in NAICS 484230');
  });

  it('agency_category with explicitly null savedTotalSpending shows unknown ("—"), never All contracts or Sampled', async () => {
    const drawer = await openDrawerForRow({
      ...BASE_ROW,
      totalSpending: 50_000_000,
      savedTotalSpending: null,
      totalSpendingBasis: 'agency_category',
    });
    expect(drawer.textContent).not.toMatch(/All contracts|Sampled from awards/i);
    expect(drawer.textContent).toMatch(/Not established/i);
  });

  it('missing/null totalSpendingBasis with no positive amount classifies as unknown (never unverified)', () => {
    expect(classifyTotalSpending({ totalSpending: undefined, savedTotalSpending: null }))
      .toEqual({ amount: null, status: 'unknown' });
    expect(classifyTotalSpending({ totalSpending: -500, totalSpendingBasis: null }))
      .toEqual({ amount: null, status: 'unknown' });
    expect(classifyTotalSpending({})).toEqual({ amount: null, status: 'unknown' });
    expect(totalSpendingHint({ totalSpending: undefined, savedTotalSpending: null, spend_scope_label: 'NAICS 484230' }))
      .toBe('Not established for this buyer in NAICS 484230');
  });
});

describe('Issue #3173 (2): set-aside spend can NEVER exceed its parent total in pop-ups', () => {
  it('verified savedTotalSpending: 0 enforces the $0 parent bound against positive setAsideSpending', () => {
    const res = reconcilePopupSpend({
      id: 'energy-zero',
      name: 'Energy',
      totalSpendingBasis: 'agency_category',
      savedTotalSpending: 0,
      totalSpending: 50_000_000,
      setAsideSpending: 5_000_000,
    });
    expect(res).toEqual({
      totalSpending: 0,
      totalStatus: 'verified',
      setAsideSpending: null,
      setAsideInconsistent: true,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('closed StartTrackingModal does not run reconcilePopupSpend or emit warnings; opening it logs once', () => {
    const card: TriageAgencyCard = {
      id: 'energy-sub',
      name: 'Energy',
      contractingOffice: 'Energy',
      subAgency: 'Energy',
      parentAgency: 'Department of Energy',
      totalSpending: 50_000_000,
      savedTotalSpending: null,
      sampledTotalSpending: 1_500_000,
      totalSpendingBasis: 'agency_sampled',
      setAsideSpending: 5_000_000,
      spend_scope_label: 'NAICS 484230',
    };
    act(() => {
      root.render(
        <StartTrackingModal open={false} onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[card]} />,
      );
    });
    expect(warnSpy).not.toHaveBeenCalled();

    act(() => {
      root.render(
        <StartTrackingModal open onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[card]} />,
      );
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="triage-set-aside-spend"]')?.textContent).toBe('—');
  });

  it('StartTrackingModal renders established $0 as "$0" (aligned with formatRowCurrency), not "—"', () => {
    const card: TriageAgencyCard = {
      id: 'cat:USCG',
      name: 'U.S. Coast Guard',
      contractingOffice: 'U.S. Coast Guard',
      totalSpending: 2_000_000,
      savedTotalSpending: 2_000_000,
      totalSpendingBasis: 'agency_category',
      setAsideSpending: 0,
      spend_scope_label: 'NAICS 484230',
    };
    act(() => {
      root.render(
        <StartTrackingModal open onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[card]} />,
      );
    });
    expect(container.querySelector('[data-testid="triage-set-aside-spend"]')?.textContent).toBe('$0');
    expect(warnSpy).not.toHaveBeenCalled();
  });
  it('AgencyDrawer hides inconsistent set-aside (> displayed sampled total) as unknown ("—") and logs it', async () => {
    // Real-shaped fixture from Q3b: rejected tier check falls back to $1.5M award sample,
    // while category set-aside reported $5.0M. Pop-up must NEVER display both $1.5M and $5.0M.
    const drawer = await openDrawerForRow({
      ...BASE_ROW,
      totalSpending: 50_000_000,
      savedTotalSpending: null,
      sampledTotalSpending: 1_500_000,
      totalSpendingBasis: 'agency_sampled',
      setAsideSpending: 5_000_000,
      metric_top_spending: 5_000_000,
    });
    const text = drawer.textContent || '';
    expect(text).toContain('$1.5M');
    expect(text).not.toContain('$5.0M');
    expect(text).toMatch(/exceeds the displayed total/i);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('StartTrackingModal hides inconsistent set-aside (> displayed total) as unknown ("—"), logs it, and tracks null', async () => {
    const card: TriageAgencyCard = {
      id: 'energy-sub',
      name: 'Energy',
      contractingOffice: 'Energy',
      subAgency: 'Energy',
      parentAgency: 'Department of Energy',
      totalSpending: 50_000_000,
      savedTotalSpending: null,
      sampledTotalSpending: 1_500_000,
      totalSpendingBasis: 'agency_sampled',
      setAsideSpending: 5_000_000,
      spend_scope_label: 'NAICS 484230',
    };
    authedFetch.mockResolvedValueOnce(jsonRes({ success: true, action: 'track' }));
    act(() => {
      root.render(
        <StartTrackingModal open onClose={() => undefined} email="pro@example.com" naicsCode="484230" agencies={[card]} />,
      );
    });
    const text = container.textContent || '';
    expect(container.querySelector('[data-testid="triage-total-spend"]')?.textContent).toBe('$1.5M');
    expect(container.querySelector('[data-testid="triage-set-aside-spend"]')?.textContent).toBe('—');
    expect(text).not.toContain('$5.0M');
    expect(warnSpy).toHaveBeenCalled();

    const trackBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Track'))!;
    await act(async () => { trackBtn.click(); });
    const body = JSON.parse(authedFetch.mock.calls[0][2].body);
    expect(body.track_payload.set_aside_spending).toBeNull();
  });

  it('consistent verified row (set-aside <= parent total) displays both numbers accurately without warning', async () => {
    const drawer = await openDrawerForRow({
      ...BASE_ROW,
      id: 'cat:U S COAST GUARD',
      name: 'U.S. Coast Guard',
      contractingOffice: 'U.S. Coast Guard',
      subAgency: 'U.S. Coast Guard',
      parentAgency: 'Department of Homeland Security',
      totalSpending: 145_388.43,
      savedTotalSpending: 145_388.43,
      totalSpendingBasis: 'agency_category',
      setAsideSpending: 128_880.82,
    });
    const text = drawer.textContent || '';
    expect(text).toContain('$145K');
    expect(text).toContain('$129K');
    expect(text).toContain('All contracts in NAICS 484230');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
