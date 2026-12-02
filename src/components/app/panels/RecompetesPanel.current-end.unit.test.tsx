// @vitest-environment jsdom
/**
 * The Expiring Contracts panel labels a row's end date "Current contract ends" with a one-line note that it is not
 * the re-bid date. Before: a bare "Expires <date>" (and an "Expires" detail row), which a reader took as the re-bid date.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { CURRENT_END_LABEL, CURRENT_END_NOTE } from '@/lib/recompete/current-end-label';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/components/app/useDodaacNames', () => ({ useDodaacNames: () => new Map<string, string>() }));

function inDays(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}
const ROWS = [{
  contract_id: 'CONT_P1', piid: 'P1', incumbent_name: 'P1 INCUMBENT LLC', awarding_agency: 'Department of Veterans Affairs',
  naics_code: '541512', description: 'Data center support', total_obligation: 1_000_000, period_of_performance_start: '2022-01-01',
  period_of_performance_current_end: inDays(200), place_of_performance_state: 'MD',
}];

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/recompete') return Response.json({ success: true, contracts: ROWS, pagination: { total: 1, capped: false } });
  if (url.pathname === '/api/alerts/preferences') return Response.json({ success: true, data: { naicsCodes: ['541512'], targetAgencies: [], locationStates: [] } });
  if (url.pathname === '/api/app/workspace') return Response.json({ success: true, settings: {}, profile: {} });
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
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
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe('RecompetesPanel — end date label', () => {
  it('shows "Current contract ends <date>" with the not-the-re-bid-date note, never a bare "Expires"', async () => {
    const { default: RecompetesPanel } = await import('./RecompetesPanel');
    act(() => root.render(<RecompetesPanel email="current-end@example.com" tier={'pro' as never} />));
    await flush();
    expect(host.textContent).toContain('Data center support');
    const end = host.querySelector('[data-testid="recompete-current-end"]');
    expect(end?.textContent).toMatch(new RegExp(`^${CURRENT_END_LABEL} \\S`));
    expect(host.querySelector('[data-testid="recompete-current-end-note"]')?.textContent).toBe(CURRENT_END_NOTE);
    // The expanded detail list uses the same label.
    const card = host.querySelector('[role="button"][aria-expanded="false"]') as HTMLElement;
    act(() => { card.click(); });
    await flush();
    const dts = Array.from(host.querySelectorAll('dt')).map((d) => d.textContent);
    expect(dts).toContain(CURRENT_END_LABEL);
    expect(dts).not.toContain('Expires');
    expect(host.textContent).not.toMatch(/Expires [A-Z][a-z]{2} \d/);
  });
});
