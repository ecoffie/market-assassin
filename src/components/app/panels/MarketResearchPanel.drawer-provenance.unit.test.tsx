// @vitest-environment jsdom
/**
 * Agency drawer "+ Add" records the provenance of the result set the row came FROM.
 * Race (Codex round 3): the user opens a row's drawer, the agency search refreshes (the
 * loading branch hides the drawer but keeps selectedRow), the new result set has a
 * different effective_scope, the drawer reappears with the OLD row — and the save used
 * the NEW scope. The scope is now captured with the row when the drawer opens.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  usePathname: () => '/app',
}));

import { AgencyTable } from './MarketResearchPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROW = {
  id: 'r1', name: 'FEMA REGION 2', contractingOffice: 'FEMA REGION 2',
  subAgency: 'Federal Emergency Management Agency', parentAgency: 'Department of Homeland Security',
  officeId: '70FA20', location: 'PR', setAsideSpending: 120000, totalSpending: 401000, contractCount: 7,
  satSpending: 0, satContractCount: 0, metric_top_spending: 120000, metric_top_total: 401000,
  metric_contracts: 7, metric_easy_entry: 0, metric_budget_growth: 0, painPointCount: 0,
  openOppCount: 0, upcomingEventCount: 0, satRatio: 0, isSubAgency: false,
};

let tmrScope: { naics: string | null; psc: string | null } = { naics: null, psc: null };
const saves: Array<Record<string, unknown>> = [];

async function routedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/app/target-market-research') {
    return Response.json({ success: true, agencies: [ROW], effective_scope: tmrScope });
  }
  if (url.pathname === '/api/app/target-list' && init?.method === 'POST') {
    saves.push(JSON.parse(String(init.body)));
    return Response.json({ success: true, target: { id: 't1' } });
  }
  if (url.pathname === '/api/app/target-list') return Response.json({ success: true, targets: [] });
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  saves.length = 0;
  vi.stubGlobal('fetch', vi.fn(routedFetch));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });

function renderTable(naicsCode: string) {
  act(() => {
    root.render(
      <AgencyTable
        email="user@example.com"
        naicsCode={naicsCode}
        pscCode=""
        businessType=""
        veteranStatus=""
        zipCode=""
        excludeDOD={false}
      />,
    );
  });
}

describe('AgencyTable drawer save provenance', () => {
  it('a refresh while the drawer is open does not change the saved row\'s provenance', async () => {
    tmrScope = { naics: '541512', psc: null };
    renderTable('541512');
    await flush();

    const row = Array.from(host.querySelectorAll('tr')).find((tr) => tr.textContent?.includes('FEMA REGION 2'));
    expect(row).toBeTruthy();
    act(() => { row!.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

    // The search changes and refreshes; the new result set is a keyword-style scope.
    tmrScope = { naics: null, psc: null };
    renderTable('541512, 561720');
    await flush();

    const add = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === '+ Add');
    expect(add).toBeTruthy(); // the drawer reappeared with the old row
    await act(async () => { add!.click(); });
    await flush();

    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ office_name: 'FEMA REGION 2', source_naics: '541512', source_psc: null });
  });
});
