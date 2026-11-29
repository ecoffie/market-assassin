// @vitest-environment jsdom
/**
 * The Pipeline re-reads after an Ask Mindy pursuit card (mindy:records-changed), through the REAL PipelinePanel.
 * (Harness copied from PipelinePanel.tab-ask.unit.test.tsx.)
 *  - OFF (default): no box, and the page is byte-identical to the panel without the feature.
 *  - ON: the question narrows the pursuits the tab already loaded from /api/pipeline (no new request),
 *    the answer fills the tab's normal list with a "Mindy searched: …" line, and Clear restores it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// When `hideBox` is set the shared box renders nothing — used to prove OFF == "panel without the feature".
const boxControl = { hideBox: false };
vi.mock('@/components/app/TabAskBox', async () => {
  const real = await vi.importActual<typeof import('@/components/app/TabAskBox')>('@/components/app/TabAskBox');
  const Wrapped = (props: Parameters<typeof real.default>[0]) => (boxControl.hideBox ? null : real.default(props));
  return { default: Wrapped };
});

const EMAIL = 'pipeline-ask@example.com';
const PURSUITS = [
  { id: 'p1', title: 'Navy zero trust cybersecurity services', agency: 'DEPT OF THE NAVY', naics_code: '541512', stage: 'tracking', user_email: EMAIL, created_at: '2026-10-01T00:00:00Z' },
  { id: 'p2', title: 'VA cloud migration support', agency: 'VETERANS AFFAIRS, DEPARTMENT OF', naics_code: '541519', stage: 'pursuing', user_email: EMAIL, created_at: '2026-10-02T00:00:00Z' },
  { id: 'p3', title: 'Army janitorial services', agency: 'ARMY', naics_code: '561720', stage: 'bidding', user_email: EMAIL, created_at: '2026-10-03T00:00:00Z' },
];
const requests: string[] = [];

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === '/api/pipeline') return Response.json({ opportunities: PURSUITS, stats: {} });
  if (url.pathname === '/api/teaming') return Response.json({ partners: [] });
  if (url.pathname === '/api/app/pursuit-changes') return Response.json({ success: true, byPursuit: {} });
  if (url.pathname === '/api/app/library') return Response.json({ success: true, entries: [] });
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;
const prevFlag = process.env.NEXT_PUBLIC_TAB_ASK;
beforeEach(() => {
  requests.length = 0;
  boxControl.hideBox = false;
  vi.stubGlobal('fetch', vi.fn(routedFetch));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  if (prevFlag === undefined) delete process.env.NEXT_PUBLIC_TAB_ASK; else process.env.NEXT_PUBLIC_TAB_ASK = prevFlag;
});

const $ = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
// The DoDAAC office directory is fetched once per module (cached across renders), so it is not a
// per-render request and is left out of the OFF/ON comparison.
const perRender = (r: string[]) => r.filter((u) => !u.startsWith('/api/app/dodaac-directory')).sort();
const listText = () => host.querySelector('tbody')?.textContent || '';

async function renderPanel() {
  const { default: PipelinePanel } = await import('./PipelinePanel');
  act(() => root.render(<PipelinePanel email={EMAIL} tier={'pro' as never} />));
  await flush();
}

describe('PipelinePanel refreshes after an Ask Mindy pursuit card', () => {
  it('pursuits.* re-reads /api/pipeline; opportunities.save does not', async () => {
    await renderPanel();
    const reads = () => requests.filter((r) => r.startsWith('/api/pipeline?')).length;
    const before = reads();
    await act(async () => { window.dispatchEvent(new CustomEvent('mindy:records-changed', { detail: { name: 'opportunities.save' } })); });
    await flush();
    expect(reads()).toBe(before);
    await act(async () => { window.dispatchEvent(new CustomEvent('mindy:records-changed', { detail: { name: 'pursuits.set_stage' } })); });
    await flush();
    expect(reads()).toBe(before + 1);
  });
});
