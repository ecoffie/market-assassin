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

/** A fake Stripe with checkout.sessions.list, subscriptions.list and invoices.list async iterators.
 *  `sessions` are extra completed checkout sessions (e.g. app-created trials with no payment link). */
function fakeStripe(opts: { trialLinks?: string[]; sessions?: any[]; subs?: any[]; invoices?: any[] }) {
  const sessions = [
    ...(opts.trialLinks ?? []).map((link, i) => ({ id: `cs_${i}`, mode: 'subscription', payment_link: link, status: 'complete', subscription: null })),
    ...(opts.sessions ?? []),
  ];
  const iter = (rows: any[]) => ({ async *[Symbol.asyncIterator]() { for (const r of rows) yield r; } });
  return {
    checkout: { sessions: { list: vi.fn(() => iter(sessions)) } },
    subscriptions: { list: vi.fn(() => iter(opts.subs ?? [])) },
    invoices: { list: vi.fn(() => iter(opts.invoices ?? [])) },
  } as unknown as Stripe;
}

const NOW_SEC = Math.floor(NOW.getTime() / 1000);
const DAY = 86_400;
const APP_ITEMS = { data: [{ price: { product: 'prod_UI5RXVGKsdywuf' } }] };
/** A Mindy app subscription created `createdDaysAgo` with a 14-day trial. */
const appSub = (id: string, status: string, createdDaysAgo: number, extra: Record<string, unknown> = {}) => ({
  id, status, created: NOW_SEC - createdDaysAgo * DAY, trial_start: NOW_SEC - createdDaysAgo * DAY,
  trial_end: NOW_SEC - (createdDaysAgo - 14) * DAY, canceled_at: null, items: APP_ITEMS, ...extra,
});
/** A paid invoice for `subId`, paid `paidDaysAgo` (new-API `parent.subscription_details` shape). */
const paidInvoice = (subId: string, paidDaysAgo: number, amountPaid = 14900) => ({
  id: `in_${subId}_${paidDaysAgo}`, status: 'paid', amount_paid: amountPaid,
  created: NOW_SEC - paidDaysAgo * DAY, status_transitions: { paid_at: NOW_SEC - paidDaysAgo * DAY },
  parent: { subscription_details: { subscription: subId } },
});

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

describe('TRIAL_LINK_IDS', () => {
  it('matches the production conversions report link for link, so no trial link is silently missed', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { TRIAL_LINK_IDS } = await import('./funnel');
    const route = readFileSync(join(process.cwd(), 'src/app/api/admin/conversions/route.ts'), 'utf8');
    const block = route.match(/const TRIAL_LINK_IDS = new Set\(\[([\s\S]*?)\]\)/);
    expect(block).not.toBeNull();
    const routeIds = [...(block![1].matchAll(/'(plink_[A-Za-z0-9]+)'/g))].map((m) => m[1]).sort();
    expect(routeIds).toHaveLength(4);
    expect([...TRIAL_LINK_IDS].sort()).toEqual(routeIds);
  });
});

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

  it('computes levers 5–8 and reports 9 and 10 as unavailable, never as a misleading rate', async () => {
    // 4 trial checkouts; 2 of them converted to paid app subs in the window.
    const stripe = fakeStripe({
      trialLinks: ['plink_1Uaz3tK5zyiZ50PBQslxgml9', 'plink_1Uaz3tK5zyiZ50PBxaXnC6Sx', 'plink_1Uaz3uK5zyiZ50PB59vthuYO', 'plink_1Uaz3uK5zyiZ50PBtVGngPdq'],
      subs: [appSub('sub_a', 'active', 19), appSub('sub_b', 'active', 26)],
      invoices: [paidInvoice('sub_a', 5), paidInvoice('sub_b', 12)],
    });
    const sb = fakeSupabase({ user_notification_settings: 800 });
    const fromSpy = vi.spyOn(sb, 'from');
    const levers = await collectFunnel(stripe, sb, NOW);

    expect(levers['5_trial_to_paid'].value).toBe(50);       // 2 paid / 4 trials
    expect(levers['5_trial_to_paid'].note).toMatch(/4 trials, 2 paid/);
    expect(levers['6_pricing_to_trial'].value).toBe(0.4);     // 4 trials / 1000 pricing visitors = 0.4%
    expect(levers['6_pricing_to_trial'].note).toMatch(/checkout completion 2%/); // 4/200 clickers
    expect(levers['7_home_to_pricing'].value).toBe(12);       // 600 / 5000
    expect(levers['7_home_to_pricing'].note).toMatch(/avg time on \/pricing 72s/);
    expect(levers['8_monthly_visits'].value).toBe(42000);
    // Settings rows are not account creation and GHL dates contacts, not registrations: no rate is shown,
    // and neither source is even read, so a wrong count can never leak into the note.
    expect(levers['9_free_to_trial'].value).toBeNull();
    expect(levers['9_free_to_trial'].note).toMatch(/unavailable until free_account_created/);
    expect(levers['9_free_to_trial'].note).toMatch(/trials 4/);
    expect(levers['10_lead_magnet_to_trial'].value).toBeNull();
    expect(levers['10_lead_magnet_to_trial'].note).toMatch(/unavailable until timestamped registration events/);
    expect(levers['10_lead_magnet_to_trial'].note).not.toMatch(/300/);
    expect(fromSpy).not.toHaveBeenCalled();
    expect(ghl.countContactsByTag).not.toHaveBeenCalled();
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
    // Stripe levers still compute from their own source.
    expect(levers['5_trial_to_paid'].value).toBe(0);       // 0 paid, 1 trial -> 0% (a real zero, not unknown)
    expect(levers['9_free_to_trial'].note).toMatch(/trials 1/);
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
    expect(levers['9_free_to_trial'].value).toBeNull();        // unavailable by design
    expect(levers['9_free_to_trial'].note).toMatch(/trials 2/);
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

describe('trial starts include app-created trial checkouts (no payment link)', () => {
  beforeEach(() => {
    ga4.pageVisitors.mockResolvedValue({ '/': 5000, '/pricing': 1000, '/lazy-contractors-blueprint': 0, '/course': 0 });
    ga4.visitorsFromHomepage.mockResolvedValue(600);
    ga4.trialButtonClickers.mockResolvedValue({ people: 200, clicks: 240 });
    ga4.avgEngagedSeconds.mockResolvedValue(72);
    report.runGa4Report.mockResolvedValue({ rows: [{ metricValues: [{ value: '42000' }] }] });
    ghl.countContactsByTag.mockResolvedValue(0);
  });

  it('counts a /api/checkout/pro-credits trial (checkout.sessions.create, no payment_link) as a trial start', async () => {
    const stripe = fakeStripe({
      sessions: [
        // pro-credits: Pro + add-on, 14-day trial, metadata.source pricing_pro_card, no payment link
        { id: 'cs_pc', mode: 'subscription', status: 'complete', payment_link: null, metadata: { tier: 'pro_monthly', source: 'pricing_pro_card' },
          subscription: appSub('sub_pc', 'trialing', 3, { metadata: { tier: 'pro_monthly', source: 'pricing_pro_card' } }) },
        // team-seats monthly: same shape
        { id: 'cs_ts', mode: 'subscription', status: 'complete', payment_link: null, metadata: { tier: 'team_monthly', source: 'pricing_team_seats' },
          subscription: appSub('sub_ts', 'trialing', 2) },
        // NOT trials: team-seats annual (charged today, no trial), another product's trial, a one-off payment
        { id: 'cs_ann', mode: 'subscription', status: 'complete', payment_link: null,
          subscription: { ...appSub('sub_ann', 'active', 1), trial_start: null, trial_end: null } },
        { id: 'cs_other', mode: 'subscription', status: 'complete', payment_link: null,
          subscription: { ...appSub('sub_other', 'trialing', 1), items: { data: [{ price: { product: 'prod_other' } }] } } },
        { id: 'cs_pay', mode: 'payment', status: 'complete', payment_link: null, subscription: null },
      ],
    });
    const levers = await collectFunnel(stripe, fakeSupabase({ user_notification_settings: 100 }), NOW);
    expect(levers['9_free_to_trial'].note).toMatch(/trials 2/); // 2 trial starts counted
    expect(levers['5_trial_to_paid'].note).toMatch(/2 trials, 0 paid/);
    // the subscription is expanded so its trial fields can be read
    expect((stripe.checkout.sessions.list as any).mock.calls[0][0].expand).toEqual(['data.subscription']);
  });

  it('a subscription that could not be expanded makes trials unknown, never a silent miss', async () => {
    const stripe = fakeStripe({ sessions: [{ id: 'cs_x', mode: 'subscription', status: 'complete', payment_link: null, subscription: 'sub_x' }] });
    const levers = await collectFunnel(stripe, fakeSupabase({ user_notification_settings: 100 }), NOW);
    expect(levers['9_free_to_trial'].value).toBeNull();
    expect(levers['9_free_to_trial'].note).toMatch(/trials unavailable/);
  });
});

describe('paid sign-ups need a successful non-zero charge, dated by the invoice', () => {
  const trials = ['plink_1Uaz3tK5zyiZ50PBQslxgml9', 'plink_1Uaz3tK5zyiZ50PBxaXnC6Sx', 'plink_1Uaz3uK5zyiZ50PB59vthuYO', 'plink_1Uaz3uK5zyiZ50PBtVGngPdq'];
  const run = async (subs: any[], invoices: any[]) =>
    (await collectFunnel(fakeStripe({ trialLinks: trials, subs, invoices }), fakeSupabase({ user_notification_settings: 100 }), NOW))['5_trial_to_paid'];

  it('past_due, unpaid and canceled trials whose first charge never succeeded are not conversions', async () => {
    const lever = await run(
      [appSub('sub_pd', 'past_due', 20), appSub('sub_up', 'unpaid', 25), appSub('sub_cx', 'canceled', 28, { canceled_at: NOW_SEC - 2 * DAY })],
      [],
    );
    expect(lever.value).toBe(0);
    expect(lever.note).toMatch(/4 trials, 0 paid/);
  });

  it('a $0 paid invoice (the trial itself) is not a conversion', async () => {
    const lever = await run([appSub('sub_z', 'trialing', 5)], [paidInvoice('sub_z', 5, 0)]);
    expect(lever.note).toMatch(/0 paid/);
  });

  it('a late successful retry counts in the window it was paid, not at trial end', async () => {
    // Trial ended 33 days ago (before the window); the retry paid 3 days ago (inside it).
    const lateIn = await run([appSub('sub_late', 'active', 47)], [paidInvoice('sub_late', 3)]);
    expect(lateIn.note).toMatch(/1 paid/);
    // Trial ended 5 days ago (inside the window) but the charge has not succeeded yet: not counted.
    const notYet = await run([appSub('sub_wait', 'past_due', 19)], []);
    expect(notYet.note).toMatch(/0 paid/);
  });

  it('only the FIRST paid invoice counts: a renewal of an older subscription is not a new sign-up', async () => {
    const lever = await run(
      [appSub('sub_old', 'active', 55)],
      [paidInvoice('sub_old', 41), paidInvoice('sub_old', 11)], // first paid before the window, renewal inside it
    );
    expect(lever.note).toMatch(/0 paid/);
  });

  it('a subscription bought with no trial (annual Team seats) is not a trial conversion', async () => {
    const noTrial = appSub('sub_team_annual', 'active', 6, { trial_start: null, trial_end: null });
    const lever = await run([noTrial, appSub('sub_conv', 'active', 20)], [paidInvoice('sub_team_annual', 6), paidInvoice('sub_conv', 6)]);
    expect(lever.note).toMatch(/1 paid/); // only the trial that converted
  });

  it('another product\'s paid invoice is not a Mindy sign-up', async () => {
    const lever = await run([{ ...appSub('sub_o', 'active', 20), items: { data: [{ price: { product: 'prod_other' } }] } }], [paidInvoice('sub_o', 6)]);
    expect(lever.note).toMatch(/0 paid/);
  });
});
