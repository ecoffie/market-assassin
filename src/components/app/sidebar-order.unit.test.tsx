// @vitest-environment jsdom
/**
 * /app navigation restructure (Eric's sign-off, 2026-12-03), pinned on the RENDERED sidebar and tab bar:
 *   - sidebar rows: Ask Mindy, Opportunities, Pipeline, Proposals, Market Research, then Map LAST;
 *   - Opportunities tabs: SAM Dashboard, Upcoming buys, Expiring contracts, Intel, Grants;
 *   - SAM Dashboard is a panel switch inside the shell (never a link away to /app/market-intel);
 *   - a signed-in user lands on SAM Dashboard (HOME_PANEL), and an explicit ?panel= still wins.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { readFileSync } from 'node:fs';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: unknown }) => <a href={href} {...(rest as object)}>{children as never}</a> }));
vi.mock('./authHeaders', () => ({ authedFetch: vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })) }));
vi.mock('./track', () => ({ useAppTracker: () => vi.fn() }));
vi.mock('./UpgradeModal', () => ({ UpgradeModal: () => null }));
vi.mock('./WorkspaceSwitcher', () => ({ default: () => null }));

import UnifiedSidebar from './UnifiedSidebar';
import AppNavTabs from './AppNavTabs';
import type { AppPanel, AppTier } from './UnifiedSidebar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function render(node: React.ReactNode) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => { root.render(node); });
  return el;
}

/** The main nav rows, in order, by visible label (the "Saved" section below them is separate). */
function mainRows(el: HTMLElement): string[] {
  const list = el.querySelector('nav > div')!;
  return Array.from(list.children)
    .filter((c) => c.tagName === 'BUTTON')
    .map((b) => (b.querySelector('span.text-sm')?.textContent ?? '').trim());
}

beforeEach(() => { document.body.innerHTML = ''; push.mockReset(); });

describe('/app sidebar order', () => {
  it.each(['free', 'pro'] as AppTier[])('is Ask Mindy, Opportunities, Pipeline, Proposals, Market Research, Map (%s)', async (tier) => {
    const el = await render(<UnifiedSidebar activePanel="market-intel" onPanelChange={vi.fn()} userTier={tier} userEmail="pat@example.com" />);
    expect(mainRows(el)).toEqual(['Ask Mindy', 'Opportunities', 'Pipeline', 'Proposals', 'Market Research', 'Map']);
  });

  it('Map is last even for prototype accounts ("For government" sits above it); Account stays hidden', async () => {
    const el = await render(<UnifiedSidebar activePanel="market-intel" onPanelChange={vi.fn()} userTier="pro" canSeePrototypes userEmail="pat@example.com" />);
    const rows = mainRows(el);
    expect(rows).toEqual(['Ask Mindy', 'Opportunities', 'Pipeline', 'Proposals', 'Market Research', 'For government', 'Map']);
    expect(rows).not.toContain('Account');
  });

  it('clicking Opportunities opens SAM Dashboard as a panel (no route navigation)', async () => {
    const onPanelChange = vi.fn();
    const el = await render(<UnifiedSidebar activePanel="chat" onPanelChange={onPanelChange} userTier="free" userEmail="pat@example.com" />);
    const opps = el.querySelector('[data-tour="nav-group-opportunities"]') as HTMLButtonElement;
    await act(async () => { opps.click(); });
    expect(onPanelChange).toHaveBeenCalledWith('market-intel');
    expect(push).not.toHaveBeenCalled();
  });
});

describe('Opportunities tab bar', () => {
  it('shows SAM Dashboard, Upcoming buys, Expiring contracts, Intel, Grants — all buttons, no route links', async () => {
    const el = await render(<AppNavTabs activePanel="market-intel" onPanelChange={vi.fn()} userTier="pro" userEmail="pat@example.com" />);
    const tabs = Array.from(el.querySelectorAll('[role="tab"]'));
    // The first span is the tab label (a badge such as Intel's "AI" follows it).
    expect(tabs.map((t) => t.querySelector('span')?.textContent)).toEqual(['SAM Dashboard', 'Upcoming buys', 'Expiring contracts', 'Intel', 'Grants']);
    expect(tabs.every((t) => t.tagName === 'BUTTON')).toBe(true);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    // The tab bar scrolls sideways on a phone instead of widening the page.
    expect(el.querySelector('[role="tablist"]')!.className).toContain('overflow-x-auto');
  });

  it('a deep link to a tab-less page (All matches / Vehicle watch) still shows the Opportunities tabs', async () => {
    for (const panel of ['alerts', 'disa-watch'] as AppPanel[]) {
      document.body.innerHTML = '';
      const el = await render(<AppNavTabs activePanel={panel} onPanelChange={vi.fn()} userTier="pro" canSeePrototypes userEmail="pat@example.com" />);
      expect(el.querySelector('nav')?.getAttribute('aria-label')).toBe('Opportunities sections');
      expect(el.querySelector('[aria-selected="true"]')).toBeNull();
    }
  });
});

describe('landing after sign-in', () => {
  const page = readFileSync('src/app/app/page.tsx', 'utf8');
  it('/app lands on SAM Dashboard; ?panel= deep links still win', () => {
    expect(page).toContain("const HOME_PANEL: AppPanel = 'market-intel';");
    expect(page).toContain('useState<AppPanel>(HOME_PANEL)');
    expect(page).toMatch(/if \(panelParam && \(KNOWN_PANELS\.has\(panelParam as AppPanel\)/);
  });
  it('the panel router renders SAM Dashboard in the shell', () => {
    const panels = readFileSync('src/components/app/panels/index.tsx', 'utf8');
    expect(panels).toMatch(/case 'market-intel':\s*return <MarketIntelPanel /);
    const route = readFileSync('src/app/app/market-intel/page.tsx', 'utf8');
    expect(route).toContain('<MarketIntelDashboard variant="page" />');
  });
});
