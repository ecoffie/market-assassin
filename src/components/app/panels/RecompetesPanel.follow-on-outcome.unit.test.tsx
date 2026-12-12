// @vitest-environment jsdom
/**
 * The Expiring Contracts panel shows the recompete outcome from follow_on_outcome (follow-on-outcome.ts) only when a verified
 * label exists. The list holds running contracts, so an unknown outcome shows nothing. Never "not recompeted".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/components/app/useDodaacNames', () => ({ useDodaacNames: () => new Map<string, string>() }));

const unknown = { status: 'unknown', winner_name: null, winner_uei: null, follow_on_piid: null, label: 'Follow-on not established yet', basis: 'no follow-on source is verified yet' };
const row = (id: string, end: string, desc: string, outcome: unknown) => ({
  contract_id: id, piid: id, incumbent_name: `${id} INCUMBENT LLC`, awarding_agency: 'Department of Veterans Affairs',
  naics_code: '541512', description: desc, total_obligation: 1_000_000, period_of_performance_start: '2022-01-01',
  period_of_performance_current_end: end, place_of_performance_state: 'MD', follow_on_outcome: outcome,
});
// Today is frozen at 2026-12-11.
const ROWS = [
  row('RUN1', '2027-06-01', 'Running unknown', unknown),
  row('LOST1', '2027-02-01', 'Verified lost', { ...unknown, status: 'lost', winner_name: 'Winner Inc', label: 'Lost to Winner Inc', basis: 'verified' }),
];

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/recompete') return Response.json({ success: true, contracts: ROWS, pagination: { total: 2, capped: false } });
  if (url.pathname === '/api/alerts/preferences') return Response.json({ success: true, data: { naicsCodes: ['541512'], targetAgencies: [], locationStates: [] } });
  if (url.pathname === '/api/app/workspace') return Response.json({ success: true, settings: {}, profile: {} });
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-11T15:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(routedFetch));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe('RecompetesPanel — follow-on outcome', () => {
  it('a verified label shows; an unknown outcome shows nothing', async () => {
    const { default: RecompetesPanel } = await import('./RecompetesPanel');
    act(() => root.render(<RecompetesPanel email="outcome@example.com" tier={'pro' as never} />));
    await flush();
    expect(host.textContent).toContain('Running unknown');
    const shown = Array.from(host.querySelectorAll('[data-testid="recompete-follow-on-outcome"]')).map((n) => n.textContent);
    expect(shown).toEqual(['Lost to Winner Inc']);
    expect(host.textContent?.toLowerCase()).not.toMatch(/not recompeted/);
  });
});
