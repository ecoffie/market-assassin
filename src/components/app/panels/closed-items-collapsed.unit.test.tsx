// @vitest-environment jsdom
/**
 * Closed / past-due rows move into a collapsed "Closed or past due (N)" list (owner, 2026-12-03).
 * The shared ClosedSection, then two REAL panels in jsdom (network stubbed, clock pinned):
 *  - the main list shows only rows still ahead (incl. rows with NO date — unknown is never past);
 *  - past-due rows render only after the disclosure is opened; nothing is dropped.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import ClosedSection from '../ClosedSection';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
  usePathname: () => '/app',
}));

// Pinned clock: 3 Dec 2026, 10:30 local. Only Date is faked so setTimeout-based flushing still runs.
const NOW = new Date(2026, 11, 3, 10, 30, 0, 0);

let root: Root;
let host: HTMLDivElement;
let routes: (url: URL) => unknown = () => ({});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => Response.json(routes(new URL(String(input), 'http://localhost')))));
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

const flush = async (ms = 0) => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
const section = () => host.querySelector('[data-testid="closed-section"]') as HTMLElement | null;
const toggle = () => section()?.querySelector('button') as HTMLButtonElement;
/** Text OUTSIDE the closed section = the main list. */
const mainText = () => {
  const clone = host.cloneNode(true) as HTMLElement;
  clone.querySelector('[data-testid="closed-section"]')?.remove();
  return clone.textContent || '';
};

describe('ClosedSection', () => {
  it('renders nothing when the count is 0', () => {
    expect(renderToStaticMarkup(<ClosedSection count={0}><p>x</p></ClosedSection>)).toBe('');
  });

  it('is collapsed by default: label with count, aria-expanded=false, children not rendered', () => {
    const html = renderToStaticMarkup(<ClosedSection count={3}><p>hidden row</p></ClosedSection>);
    expect(html).toContain('Closed or past due (3)');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('hidden row');
  });

  it('a click expands it and a second click collapses it', () => {
    act(() => root.render(<ClosedSection count={2} scopeNote="on this page"><p>row one</p><p>row two</p></ClosedSection>));
    expect(toggle().textContent).toBe('Closed or past due (2) on this page');
    expect(host.textContent).not.toContain('row one');
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-testid="closed-section-body"]')?.id).toBe(toggle().getAttribute('aria-controls'));
    expect(host.textContent).toContain('row one');
    expect(host.textContent).toContain('row two');
    act(() => toggle().click());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(host.textContent).not.toContain('row one');
  });
});

describe('GrantsPanel — closed or past-due grants are collapsed', () => {
  const grant = (id: string, title: string, closeDate?: string, status = 'posted') => ({
    id, oppNumber: id.toUpperCase(), title, agency: 'EPA', agencyCode: 'EPA', status, closeDate, url: `https://www.grants.gov/x/${id}`,
  });
  const ROWS = [
    grant('g1', 'Water systems grant (closed yesterday)', '12/02/2026'),
    grant('g2', 'Rural broadband grant (closes today)', '12/03/2026'),
    grant('g3', 'Research grant (closes in January)', '01/15/2027'),
    grant('g4', 'Rolling grant (no close date)'),
    grant('g5', 'Archived grant (future date, closed status)', '02/01/2027', 'closed'),
  ];

  it('main list = still open (incl. due today and no date); past-due + closed-status in the collapsed list', async () => {
    routes = (url) => (url.pathname === '/api/grants' && url.search
      ? { success: true, grants: ROWS, total: ROWS.length, hasMore: false }
      : { agencies: [], categories: [] });
    const { default: GrantsPanel } = await import('./GrantsPanel');
    act(() => root.render(<GrantsPanel email="grants-closed@example.com" tier={'pro' as never} />));
    await flush();

    expect(mainText()).toContain('Rural broadband grant (closes today)');
    expect(mainText()).toContain('Research grant (closes in January)');
    expect(mainText()).toContain('Rolling grant (no close date)');
    expect(mainText()).not.toContain('Water systems grant');
    expect(mainText()).not.toContain('Archived grant');

    expect(toggle().textContent).toBe('Closed or past due (2)');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(host.textContent).not.toContain('Water systems grant');

    act(() => toggle().click());
    expect(section()!.textContent).toContain('Water systems grant (closed yesterday)');
    expect(section()!.textContent).toContain('Archived grant (future date, closed status)');
  });

  it('no closed section when every grant is still open', async () => {
    routes = (url) => (url.pathname === '/api/grants' && url.search
      ? { success: true, grants: [ROWS[1], ROWS[3]], total: 2, hasMore: false }
      : { agencies: [], categories: [] });
    const { default: GrantsPanel } = await import('./GrantsPanel');
    act(() => root.render(<GrantsPanel email="grants-closed@example.com" tier={'pro' as never} />));
    await flush();
    expect(host.textContent).toContain('Rural broadband grant');
    expect(section()).toBeNull();
  });
});

describe('AlertsPanel — past-due matches are collapsed; header keeps the total', () => {
  const opp = (id: string, title: string, responseDeadline?: string) => ({
    id, title, department: 'Test Department', noticeType: 'Solicitation', popState: 'VA',
    postedDate: '2026-10-01T12:00:00Z', responseDeadline, url: `https://sam.gov/opp/${id}/view`,
  });
  const OPPS = [
    opp('a1', 'Janitorial services (deadline passed this morning)', new Date(2026, 11, 3, 9, 0).toISOString()),
    opp('a2', 'Grounds maintenance (due this afternoon)', new Date(2026, 11, 3, 16, 0).toISOString()),
    opp('a3', 'IT help desk (due next month)', '2027-01-10T21:00:00Z'),
    opp('a4', 'Security guards (no deadline listed)'),
    opp('a5', 'Fleet repair (closed last week)', '2026-11-25'),
  ];

  it('splits by the exact deadline instant and keeps "Showing N of N"', async () => {
    routes = (url) => (url.pathname === '/api/app/opportunities' ? { success: true, opportunities: OPPS, count: OPPS.length } : {});
    const { ToastHost } = await import('@/components/app/Toast');
    const { default: AlertsPanel } = await import('./AlertsPanel');
    await act(async () => { root.render(<ToastHost><AlertsPanel email="alerts-closed@example.com" tier="pro" /></ToastHost>); });
    // The panel debounces its first load by 350 ms.
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); });
    await flush(10);

    expect(mainText()).toContain('Grounds maintenance (due this afternoon)');
    expect(mainText()).toContain('IT help desk (due next month)');
    expect(mainText()).toContain('Security guards (no deadline listed)');
    expect(mainText()).not.toContain('Janitorial services');
    expect(mainText()).not.toContain('Fleet repair');
    // The count line still reports every loaded match — nothing silently dropped.
    expect(/Showing\s*5\s*of\s*5/.test(host.textContent || '')).toBe(true);

    expect(toggle().textContent).toBe('Closed or past due (2)');
    act(() => toggle().click());
    expect(section()!.textContent).toContain('Janitorial services (deadline passed this morning)');
    expect(section()!.textContent).toContain('Fleet repair (closed last week)');
  });
});
