/**
 * collectFunnel — GA4 funnel levers 5–10 for the Monday scorecard.
 *
 * The GA4 / GHL modules are mocked so the test proves the lever math and the "unknown is never
 * zero" degradation, never the network. Stripe and Supabase are fakes shaped like the real
 * clients the scorecard passes in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';

const ga4 = vi.hoisted(() => ({
  pageVisitors: vi.fn(),
  visitorsFromHomepage: vi.fn(),
  trialButtonClickers: vi.fn(),
  avgEngagedSeconds: vi.fn(),
  formatDuration: (s: number | null) => (s === null ? '—' : `${Math.round(s)}s`),
}));
vi.mock('@/lib/ga4/conversions', () => ({
  pageVisitors: ga4.pageVisitors,
  visitorsFromHomepage: ga4.visitorsFromHomepage,
  trialButtonClickers: ga4.trialButtonClickers,
  avgEngagedSeconds: ga4.avgEngagedSeconds,
  formatDuration: ga4.formatDuration,
}));
const report = vi.hoisted(() => ({ runGa4Report: vi.fn() }));
vi.mock('@/lib/ga4/report', () => ({ runGa4Report: report.runGa4Report }));
const ghl = vi.hoisted(() => ({ countContactsByTag: vi.fn() }));
vi.mock('@/lib/ghl/event-registration', () => ({ countContactsByTag: ghl.countContactsByTag }));

import { collectFunnel, pct, ga4Configured } from './funnel';

const NOW = new Date('2026-12-13T12:00:00Z');

/** A fake Stripe with checkout.sessions.list and subscriptions.list async iterators. */
function fakeStripe(opts: { trialLinks?: string[]; subs?: any[] }) {
  const sessions = (opts.trialLinks ?? []).map((link, i) => ({ id: `cs_${i}`, payment_link: link, status: 'complete' }));
  const iter = (rows: any[]) => ({ async *[Symbol.asyncIterator]() { for (const r of rows) yield r; } });
  return {
    checkout: { sessions: { list: vi.fn(() => iter(sessions)) } },
    subscriptions: { list: vi.fn(() => iter(opts.subs ?? [])) },
  } as unknown as Stripe;
}

/** A fake Supabase client whose from(table).select(...).count returns a configured number. */
function fakeSupabase(counts: Record<string, number | { error: string }>) {
  return {
    from: (table: string) => {
      const c = counts[table];
      const res = c === undefined || typeof c === 'number'
        ? { count: typeof c === 'number' ? c : null, error: null }
        : { count: null, error: c.error };
      const chain = {
        select: () => chain,
        gte: () => chain,
        lt: () => chain,
        then: (resolve: (v: any) => any) => Promise.resolve(res).then(resolve),
      };
      return chain;
    },
  } as any;
}

beforeEach(() => {
  vi.stubEnv('GCP_SA_JSON', '{"type":"service_account"}');
  ga4.pageVisitors.mockReset();
  ga4.visitorsFromHomepage.mockReset();
  ga4.trialButtonClickers.mockReset();
  ga4.avgEngagedSeconds.mockReset();
  report.runGa4Report.mockReset();
  ghl.countContactsByTag.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe('pct', () => {
  it('rounds to one decimal and refuses a missing or zero base', () => {
    expect(pct(3, 10)).toBe(30);
    expect(pct(1, 3)).toBe(33.3);
    expect(pct(5, 0)).toBeNull();
    expect(pct(null, 10)).toBeNull();
    expect(pct(5, null)).toBeNull();
  });
});

describe('ga4Configured', () => {
  it('is true only when the service-account JSON env var is set', () => {
    vi.stubEnv('GCP_SA_JSON', '{"type":"service_account"}');
    expect(ga4Configured()).toBe(true);
    vi.stubEnv('GCP_SA_JSON', '');
    expect(ga4Configured()).toBe(false);
  });
});

describe('collectFunnel — happy path', () => {
  beforeEach(() => {
    ga4.pageVisitors.mockResolvedValue({ '/': 5000, '/pricing': 1000, '/lazy-contractors-blueprint': 800, '/course': 600 });
    ga4.visitorsFromHomepage.mockResolvedValue(600);
    ga4.trialButtonClickers.mockResolvedValue({ people: 200, clicks: 240 });
    ga4.avgEngagedSeconds.mockResolvedValue(72);
    report.runGa4Report.mockResolvedValue({ rows: [{ metricValues: [{ value: '42000' }] }] });
    ghl.countContactsByTag.mockResolvedValue(150);
  });

  it('computes every lever 5–9 and reports lever 10 inputs (attribution pending)', async () => {
    // 4 trial checkouts; 2 of them converted to paid app subs in the window.
    const stripe = fakeStripe({
      trialLinks: ['plink_1Uaz3tK5zyiZ50PBQslxgml9', 'plink_1Uaz3tK5zyiZ50PBxaXnC6Sx', 'plink_1Uaz3tK5zyiZ50PB59vthuYO', 'plink_1Uaz3tK5zyiZ50PBtVGngPdq'],
      subs: [
        { status: 'active', created: Math.floor(NOW.getTime() / 1000) - 10 * 86400, trial_end: Math.floor(NOW.getTime() / 1000) - 5 * 86400, canceled_at: null, items: { data: [{ price: { product: 'prod_UI5RXVGKsdywuf' } }] } },
        { status: 'active', created: Math.floor(NOW.getTime() / 1000) - 20 * 86400, trial_end: Math.floor(NOW.getTime() / 1000) - 12 * 86400, canceled_at: null, items: { data: [{ price: { product: 'prod_UI5RXVGKsdywuf' } }] } },
      ],
    });
    const sb = fakeSupabase({ user_notification_settings: 800 });
    const levers = await collectFunnel(stripe, sb, NOW);

    expect(levers['5_trial_to_paid'].value).toBe(50);       // 2 paid / 4 trials
    expect(levers['5_trial_to_paid'].note).toMatch(/4 trials, 2 paid/);
    expect(levers['6_pricing_to_trial'].value).toBe(0.4);     // 4 trials / 1000 pricing visitors = 0.4%
    expect(levers['6_pricing_to_trial'].note).toMatch(/checkout completion 2%/); // 4/200 clickers
    expect(levers['7_home_to_pricing'].value).toBe(12);       // 600 / 5000
    expect(levers['7_home_to_pricing'].note).toMatch(/avg time on \/pricing 72s/);
    expect(levers['8_monthly_visits'].value).toBe(42000);
    expect(levers['9_free_to_trial'].value).toBe(0.5);         // 4 trials / 800 new accounts
    expect(levers['9_free_to_trial'].note).toMatch(/window-level/);
    // Lever 10 is null with the raw counts; attribution is pending.
    expect(levers['10_lead_magnet_to_trial'].value).toBeNull();
    expect(levers['10_lead_magnet_to_trial'].note).toMatch(/300 lead-magnet registrations/);
    expect(levers['10_lead_magnet_to_trial'].note).toMatch(/attribution pending/);
  });
});

describe('collectFunnel — unknown is never zero', () => {
  it('returns null-with-reason for every GA4 lever when GA4 is not configured', async () => {
    vi.stubEnv('GCP_SA_JSON', '');
    const stripe = fakeStripe({ trialLinks: ['plink_1Uaz3tK5zyiZ50PBQslxgml9'] });
    const sb = fakeSupabase({ user_notification_settings: 100 });
    const levers = await collectFunnel(stripe, sb, NOW);

    expect(ga4.pageVisitors).not.toHaveBeenCalled();
    expect(levers['7_home_to_pricing'].value).toBeNull();
    expect(levers['7_home_to_pricing'].note).toMatch(/unavailable/);
    expect(levers['8_monthly_visits'].value).toBeNull();
    expect(levers['8_monthly_visits'].note).toMatch(/GA4 not configured/);
    // Stripe/Supabase levers still compute from their own sources.
    expect(levers['5_trial_to_paid'].value).toBe(0);       // 0 paid, 1 trial -> 0% (a real zero, not unknown)
    expect(levers['9_free_to_trial'].value).toBe(1);           // 1 trial / 100 accounts = 1%
  });

  it('degrades a single failing source to null without breaking the others', async () => {
    ga4.pageVisitors.mockResolvedValue({ '/': 5000, '/pricing': 1000, '/lazy-contractors-blueprint': 0, '/course': 0 });
    ga4.visitorsFromHomepage.mockRejectedValue(new Error('GA4 500'));
    ga4.trialButtonClickers.mockResolvedValue({ people: 200, clicks: 240 });
    ga4.avgEngagedSeconds.mockResolvedValue(72);
    report.runGa4Report.mockResolvedValue({ rows: [{ metricValues: [{ value: '42000' }] }] });
    ghl.countContactsByTag.mockRejectedValue(new Error('GHL down'));

    const stripe = fakeStripe({ trialLinks: ['plink_1Uaz3tK5zyiZ50PBQslxgml9', 'plink_1Uaz3tK5zyiZ50PBxaXnC6Sx'] });
    const sb = fakeSupabase({ user_notification_settings: { error: 'supabase down' } });
    const levers = await collectFunnel(stripe, sb, NOW);

    expect(levers['7_home_to_pricing'].value).toBeNull();     // fromHome failed
    expect(levers['7_home_to_pricing'].note).toMatch(/from-home unavailable/);
    expect(levers['6_pricing_to_trial'].value).toBe(0.2);      // 2 / 1000 — pricing visitors came through
    expect(levers['9_free_to_trial'].value).toBeNull();        // supabase failed
    expect(levers['9_free_to_trial'].note).toMatch(/new accounts unavailable/);
    expect(levers['10_lead_magnet_to_trial'].value).toBeNull();
    expect(levers['10_lead_magnet_to_trial'].note).toMatch(/unavailable/);
  });

  it('refuses a zero base: pricing_to_trial is null when there were no pricing visitors', async () => {
    ga4.pageVisitors.mockResolvedValue({ '/': 5000, '/pricing': 0, '/lazy-contractors-blueprint': 0, '/course': 0 });
    ga4.visitorsFromHomepage.mockResolvedValue(600);
    ga4.trialButtonClickers.mockResolvedValue({ people: 0, clicks: 0 });
    ga4.avgEngagedSeconds.mockResolvedValue(null);
    report.runGa4Report.mockResolvedValue({ rows: [{ metricValues: [{ value: '42000' }] }] });
    ghl.countContactsByTag.mockResolvedValue(0);

    const stripe = fakeStripe({ trialLinks: ['plink_1Uaz3tK5zyiZ50PBQslxgml9'] });
    const sb = fakeSupabase({ user_notification_settings: 50 });
    const levers = await collectFunnel(stripe, sb, NOW);

    expect(levers['6_pricing_to_trial'].value).toBeNull();     // 0 pricing visitors
    expect(levers['5_trial_to_paid'].value).toBe(0);           // 0 paid, 1 trial -> 0% (real zero, not unknown)
  });
});
