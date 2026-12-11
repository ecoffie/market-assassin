// @vitest-environment jsdom
/**
 * The Expiring Contracts panel shows "Follow-on likely" from the end date and today (recompete-timing.ts, T6
 * benchmark on 82 hand-confirmed recompetes): the end date inside 90 days, a window beyond it, with the note and sample.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('@/components/app/useDodaacNames', () => ({ useDodaacNames: () => new Map<string, string>() }));

const row = (id: string, end: string, desc: string) => ({
  contract_id: id, piid: id, incumbent_name: `${id} INCUMBENT LLC`, awarding_agency: 'Department of Veterans Affairs',
  naics_code: '541512', description: desc, total_obligation: 1_000_000, period_of_performance_start: '2022-01-01',
  period_of_performance_current_end: end, place_of_performance_state: 'MD',
});
// Today is frozen at 2026-12-11 (below): 52, 172 and 400 days out.
const ROWS = [row('NEAR1', '2027-02-01', 'Near support'), row('MID1', '2027-06-01', 'Mid support'), row('FAR1', '2028-01-15', 'Far support')];

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/recompete') return Response.json({ success: true, contracts: ROWS, pagination: { total: 3, capped: false } });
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

describe('RecompetesPanel — follow-on timing', () => {
  it('times near contracts on the end date and shows a window further out, with the sample stated', async () => {
    const { default: RecompetesPanel } = await import('./RecompetesPanel');
    act(() => root.render(<RecompetesPanel email="timing@example.com" tier={'pro' as never} />));
    await flush();
    const shown = Array.from(host.querySelectorAll('[data-testid="recompete-follow-on-timing"]')).map((n) => n.textContent || '');
    expect(shown).toHaveLength(3);
    const text = shown.join('\n');
    expect(text).toContain('Follow-on likely: Around Feb 2027');
    expect(text).toContain('Follow-on likely: Mar 2027 – Aug 2027');
    expect(text).toContain('Follow-on likely: Oct 2027 or later');
    for (const s of shown) expect(s).toContain('82 hand-confirmed recompetes');
    expect(text.toLowerCase()).not.toMatch(/solicit|re-?bid date/);
  });
});
