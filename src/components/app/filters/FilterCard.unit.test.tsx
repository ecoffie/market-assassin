// @vitest-environment jsdom
/**
 * The three Opportunities tabs (SAM Dashboard, Upcoming buys, Expiring contracts) filter different
 * data but must look like ONE product (Eric, 2026-12-03). They do that by rendering the SAME shared
 * building blocks from ./FilterCard — this test renders the REAL panels in jsdom (fetch routed by
 * URL) and proves each one renders the shared card, title style, labelled grid, orange Search
 * button and action row, and that the saved-profile chips use the shared component.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  FILTER_CARD_CLASS,
  FILTER_INPUT_CLASS,
  FILTER_PRIMARY_BUTTON_CLASS,
  FILTER_TITLE_CLASS,
} from './FilterCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: () => {}, replace: () => {}, prefetch: () => {} }),
  usePathname: () => '/app',
}));
vi.mock('@/components/app/useDodaacNames', () => ({ useDodaacNames: () => new Map<string, string>() }));
// The targeting card is its own feature with its own fetches; it is not part of the filter area.
vi.mock('@/components/app/panels/TargetingCard', () => ({ default: () => null }));

const EMAIL = 'filters@example.com';

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/forecasts') {
    if (!url.search) {
      return Response.json({ success: true, summary: { totalForecasts: 1234, activeSources: 11, estimatedSpendCoverage: '41.0%' }, byAgency: [{ agency: 'DOE', count: 10 }], topNaics: [] });
    }
    return Response.json({ success: true, pagination: { total: 0, limit: 200, offset: 0, hasMore: false }, forecasts: [] });
  }
  if (url.pathname === '/api/recompete') {
    return Response.json({ success: true, contracts: [], pagination: { total: 0, capped: false } });
  }
  if (url.pathname === '/api/alerts/preferences') {
    return Response.json({ success: true, data: { naicsCodes: ['541512', '541519'], targetAgencies: ['DOE', 'VA'], locationStates: ['FL', 'GA'] } });
  }
  if (url.pathname === '/api/app/workspace') return Response.json({ success: true, settings: {}, profile: {} });
  if (url.pathname.startsWith('/api/mi-dashboard') || url.pathname.startsWith('/api/market-intel')) {
    return Response.json({
      success: true,
      stats: { totalActive: 10, urgentCount: 1, byNoticeType: [], topAgencies: [], bySetAside: [] },
      opportunities: [],
      pagination: { page: 1, limit: 25, total: 0, totalPages: 0 },
    });
  }
  return Response.json({ success: true });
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

const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

async function render(name: 'sam' | 'forecasts' | 'recompetes') {
  if (name === 'sam') {
    const { default: Panel } = await import('../panels/MarketIntelPanel');
    act(() => root.render(<Panel email={EMAIL} />));
  } else if (name === 'forecasts') {
    const { default: Panel } = await import('../panels/ForecastsPanel');
    act(() => root.render(<Panel email={EMAIL} tier={'pro' as never} />));
  } else {
    const { default: Panel } = await import('../panels/RecompetesPanel');
    act(() => root.render(<Panel email={EMAIL} tier={'pro' as never} />));
  }
  await flush();
}

const classes = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
const hasAll = (el: Element | null | undefined, cls: string) => cls.split(' ').every((c) => classes(el).includes(c));

const CASES = [
  { name: 'sam', title: 'Explore SAM Opportunities', link: 'View All Opportunities' },
  { name: 'forecasts', title: 'Explore Upcoming Buys', link: 'View All Forecasts' },
  { name: 'recompetes', title: 'Explore Expiring Contracts', link: 'View All Expiring Contracts' },
] as const;

describe('Opportunities tabs share ONE filter card', () => {
  for (const c of CASES) {
    it(`${c.name}: renders the shared FilterCard with the shared title, fields, Search and actions`, async () => {
      await render(c.name);
      const cards = host.querySelectorAll('[data-testid="filter-card"]');
      expect(cards.length).toBe(1);
      const card = cards[0];
      expect(card.getAttribute('data-filter-card')).toBe(c.name);
      expect(hasAll(card, FILTER_CARD_CLASS)).toBe(true);

      const title = card.querySelector('h3');
      expect(title?.textContent).toBe(c.title);
      expect(hasAll(title, FILTER_TITLE_CLASS)).toBe(true);

      // Every field is a labelled control in the shared input style.
      const labels = [...card.querySelectorAll('label.block')].map((l) => l.textContent);
      expect(labels.length).toBeGreaterThanOrEqual(2);
      const controls = [...card.querySelectorAll('.grid input[type="text"], .grid select')];
      expect(controls.length).toBeGreaterThanOrEqual(2);
      for (const ctl of controls) {
        const base = ctl.tagName === 'SELECT' ? FILTER_INPUT_CLASS.replace(' placeholder-faint', '') : FILTER_INPUT_CLASS;
        expect(hasAll(ctl, base)).toBe(true);
      }

      // The ONE orange primary button.
      const search = [...card.querySelectorAll('button')].find((b) => b.textContent === 'Search');
      expect(hasAll(search, FILTER_PRIMARY_BUTTON_CLASS)).toBe(true);

      // The text-action row with the orange "View All …" link (SAM shows it once a filter applies —
      // the panel opens on the saved profile, which is one).
      const actions = card.querySelector('[data-testid="filter-actions"]');
      expect(actions).not.toBeNull();
      expect(actions?.textContent).toContain(c.link);

      // The saved-profile chips are the shared component.
      expect(host.querySelector('[data-testid="profile-chips"]')).not.toBeNull();

      // No leftover bespoke palette inside the card (the SAM card used purple / gray-800 controls).
      expect(card.innerHTML).not.toMatch(/bg-purple-600|bg-gray-800|focus:border-purple-500/);
    });
  }

  it('forecasts + recompetes show the green "Use Saved Profile" button and profile chips', async () => {
    for (const name of ['forecasts', 'recompetes'] as const) {
      await render(name);
      const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use Saved Profile');
      expect(btn, name).toBeDefined();
      expect(classes(btn)).toContain('bg-emerald-500/15');
      const chips = host.querySelector('[data-testid="profile-chips"]');
      expect(chips?.textContent).toContain('NAICS 541512, 541519');
      expect(chips?.textContent).toContain('2 target agencies');
      expect(chips?.textContent).toContain('FL, GA');
      act(() => root.render(<></>));
    }
  });

  it('SAM Dashboard folds "Your Profile / All SAM" into the shared segmented control', async () => {
    await render('sam');
    const scope = host.querySelector('[aria-label="SAM Dashboard scope"]');
    expect(scope).not.toBeNull();
    const [profile, all] = [...(scope?.querySelectorAll('button') ?? [])];
    expect(profile.textContent).toBe('Your Profile');
    expect(all.textContent).toBe('All SAM');
    expect(profile.getAttribute('aria-pressed')).toBe('true');
    expect(classes(profile)).toContain('bg-emerald-500/15');
    expect(host.querySelector('[data-testid="profile-chips"]')?.textContent).toContain('Using saved profile');

    await act(async () => { all.click(); });
    await flush();
    expect(all.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-testid="profile-chips"]')?.textContent).toContain('All SAM opportunities');
  });
});
