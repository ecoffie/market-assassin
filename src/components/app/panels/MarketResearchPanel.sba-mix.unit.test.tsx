// @vitest-environment jsdom
/**
 * Agency detail → "Small Business Mix" headline. Production 2026-12-05 rendered
 * "of Homeland Security, Department Of's $26011096857.39B FY2023 spend": the code was
 * `(data.total || 0 / 1e9).toFixed(2)` — precedence makes that `data.total || 0`, so
 * the raw dollar figure got a "B" glued on. Must go through the shared formatter.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  usePathname: () => '/app',
}));

import { SbaMixSection } from './MarketResearchPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    success: true,
    fiscal_year: 2023,
    funding_department: 'HOMELAND SECURITY, DEPARTMENT OF',
    total: 26_011_096_857.39,
    small_business_share: 0.41,
    categories: [
      { category: 'Other Small Business', dollars: 6_500_000_000, pct: 0.25 },
      { category: 'Not a Small Business', dollars: 15_346_547_145.86, pct: 0.59 },
      { category: 'Asian American Owned Small Business', dollars: 450_000, pct: 0.00002 },
      { category: 'Native American Owned Small Business', dollars: 0, pct: 0 },
      { category: 'Other Minority Owned Small Business', dollars: null as unknown as number, pct: 0 },
    ],
  })));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('SbaMixSection money formatting', () => {
  it('formats the agency total and category dollars with the shared currency formatter', async () => {
    await act(async () => { root.render(<SbaMixSection agencyName="Department of Homeland Security" />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const text = host.textContent || '';
    expect(text).toContain("$26B FY2023 spend went to small businesses");
    expect(text).not.toMatch(/\d{6,}/); // no raw dollar figure anywhere
    expect(text).toContain('$15.3B'); // was "$15347M"
    expect(text).toContain('$450K'); // was "$0M"
    // A genuine $0 stays $0; a missing amount is never shown as zero.
    const items = Array.from(host.querySelectorAll('li')).map((li) => li.textContent || '');
    expect(items.find((t) => t.startsWith('Native American'))).toMatch(/\$0$/);
    expect(items.find((t) => t.startsWith('Other Minority'))).toMatch(/not reported$/);
  });
});
