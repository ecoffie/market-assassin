import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { teamSeatPlan } from '@/lib/billing/team-seat-plans';

// Both pages said Team was $499 after /pricing moved to $249 for 2 users (Eric, 2026-12-26).
const PAGES = [
  { path: '/compare/govwin', load: () => import('./page') },
  { path: '/compare/sam-gov', load: () => import('../sam-gov/page') },
];
type Load = (typeof PAGES)[number]['load'];

async function render(load: Load, seatPricing: 'on' | ''): Promise<string> {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_TEAM_SEAT_PRICING', seatPricing);
  const { default: Page } = await load();
  return renderToStaticMarkup(<Page />);
}

/** The Team offer in the page's search data. */
function teamOffer(html: string) {
  const json = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '{}';
  const graph = JSON.parse(json)['@graph'] as Array<Record<string, unknown>>;
  const offers = graph.find((n) => n['@type'] === 'SoftwareApplication')?.offers as Array<{
    name: string;
    price: string;
    priceSpecification: { price: string };
  }>;
  return offers.find((o) => /^Team/.test(o.name));
}

describe.each(PAGES)('$path Team price', ({ load }) => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('shows the 2-user seat price with the seat picker on, as in production', async () => {
    const html = await render(load, 'on');
    const usd = teamSeatPlan(2)!.monthlyUsd;
    expect(html).toContain(`Team from $${usd}/mo for 2 users`);
    expect(html).not.toContain('499');
    expect(teamOffer(html)?.price).toBe(String(usd));
    expect(teamOffer(html)?.priceSpecification.price).toBe(String(usd));
  });

  it('falls back to $499 with the seat picker off, like /pricing', async () => {
    const html = await render(load, '');
    expect(html).toContain('Team $499/mo');
    expect(teamOffer(html)?.price).toBe('499');
  });
});
