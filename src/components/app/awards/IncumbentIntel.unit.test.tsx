// @vitest-environment jsdom
/**
 * The likely incumbent's expiry is a calendar date (YYYY-MM-DD). Read as UTC midnight and printed in US local time, a
 * contract expiring 2025-10-01 showed "Sep 2025": a month early (review of #3660 at 62299b8).
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('@/components/app/authHeaders', () => ({ authedFetch }));

import IncumbentIntel from './IncumbentIntel';

const INCUMBENT = {
  name: 'ACME', state: 'RI', obligated: 1_000_000, ceiling: 1_300_000, expires: '2025-10-01', vehicle: null,
  fundingAccount: null, confidence: 'high', usaSpendingUrl: 'https://www.usaspending.gov/award/X',
};
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubEnv('TZ', 'America/New_York');
  authedFetch.mockResolvedValue({ json: async () => ({ success: true, found: true, incumbent: INCUMBENT }) });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); authedFetch.mockReset(); vi.unstubAllEnvs(); });

describe('IncumbentIntel', () => {
  it('shows the expiry month as recorded', async () => {
    expect(new Date('2025-10-01').getMonth()).toBe(8); // guard: this test runs west of UTC (Oct 1 UTC is Sep 30 here)
    act(() => root.render(<IncumbentIntel email="u@example.com" naics="561210" />));
    await act(async () => { host.querySelector('button')!.click(); });
    for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.textContent).toContain('ACME');
    expect(host.textContent).toContain('Expires: Oct 2025');
    expect(host.textContent).not.toContain('Sep 2025');
  });
});
