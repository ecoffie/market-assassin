/**
 * Prospect demo 2026-12-02: a prospect who targets state and local work could not tell from
 * getmindy.ai whether Mindy covers state/local contracts. /pricing (and /mcp/pricing) must answer it
 * plainly, and the answer must match what Mindy actually reads: federal sources only
 * (docs/DATA-SOURCES-REGISTRY.md has no state, county or city bid source).
 */
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import PricingPage from '@/app/pricing/page';
import McpPricingPage from '@/app/mcp/pricing/page';
import { TEAM_SEAT_CREDITS_PER_USER, TEAM_SEAT_PLANS } from '@/lib/billing/team-seat-plans';
import { appPricingFaqs, COVERAGE_FAQ, mcpPricingFaqs } from './faqs';

const Q = 'Does Mindy cover state and local contracts?';

describe('pricing FAQ: state and local scope', () => {
  it('the answer is a plain no, names the federal sources, and says state/county/city bids are not included', () => {
    expect(COVERAGE_FAQ.q).toBe(Q);
    expect(COVERAGE_FAQ.a.startsWith('Not today.')).toBe(true);
    for (const src of ['SAM.gov', 'agency forecasts', 'USASpending', 'Grants.gov']) expect(COVERAGE_FAQ.a).toContain(src);
    expect(COVERAGE_FAQ.a).toMatch(/states, counties and cities are not included/);
    expect(COVERAGE_FAQ.a).not.toMatch(/\b(best|only tool|leading|#1)\b/i);
  });

  it('is in the /pricing FAQ list and the /mcp/pricing FAQ list', () => {
    expect(appPricingFaqs({ proCredits: 1500, teamCredits: 1000 }).map((f) => f.q)).toContain(Q);
    expect(mcpPricingFaqs({ signupCredits: 50, proCredits: 1500 }).map((f) => f.q)).toContain(Q);
  });

  it('call site: the rendered /pricing page shows it in the FAQ and in the FAQPage JSON-LD', () => {
    const html = renderToStaticMarkup(<PricingPage />);
    expect(html).toContain(`<summary>${Q}</summary>`);
    const ld = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
    const graph = JSON.parse(ld)['@graph'] as { '@type': string; mainEntity?: { name: string }[] }[];
    const faqPage = graph.find((n) => n['@type'] === 'FAQPage');
    expect(faqPage?.mainEntity?.map((q) => q.name)).toContain(Q);
  });

  it('call site: the rendered /mcp/pricing page shows it', () => {
    const html = renderToStaticMarkup(<McpPricingPage />);
    expect(html).toContain(Q);
  });
});

describe('/mcp/pricing FAQ: Team credits', () => {
  it('call site: the rendered page states credits per user and the 2-user and 5-user totals, not one flat figure', () => {
    const html = renderToStaticMarkup(<McpPricingPage />);
    const n = (x: number) => x.toLocaleString('en-US');
    const total = (seats: number) => n(TEAM_SEAT_PLANS.find((p) => p.seats === seats)!.credits);
    expect(html).toContain(`Team includes ${n(TEAM_SEAT_CREDITS_PER_USER)} a month per user, shared by the team: ${total(2)} for 2 users up to ${total(5)} for 5.`);
    expect(html).not.toMatch(/Team includes [\d,]+\./);
  });
});
