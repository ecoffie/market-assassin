/**
 * Account menu header plan line (customer call, 2026-12-11): a signed-in prospect could not tell
 * whether they were on Free, the 14-day trial, or Pro. The menu header (name + email) now carries a
 * read-only line from data the app already serves: /api/app/me (plan, per-user trialEndsAt) and, on
 * first open for Pro/Team, /api/app/billing/subscriptions (the Stripe trial_end #3163 shows in
 * Settings > Billing). No menu item is added; credits stay out of the menu (owner, 2026-12-03).
 */
import { describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { ACCOUNT_MENU_HTML, ACCOUNT_MENU_ITEMS, ACCOUNT_MENU_JS } from './account-menu';

const FIRST_SCRIPT = ACCOUNT_MENU_JS.replace(/^<script>/, '').replace(/<\/script>[\s\S]*$/, '');
const token = (p: Record<string, unknown>) => Buffer.from(JSON.stringify(p)).toString('base64url') + '.sig';
const FAR_FUTURE = Date.UTC(2031, 0, 1);

async function mount(me: Record<string, unknown>, subs?: Record<string, unknown>) {
  const dom = new JSDOM(`<!doctype html><html><body><header>${ACCOUNT_MENU_HTML}</header></body></html>`, {
    url: 'https://getmindy.ai/opportunity-map',
    runScripts: 'outside-only',
  });
  const w = dom.window as unknown as Window & typeof globalThis & { eval: (s: string) => unknown };
  w.localStorage.setItem('mi_beta_auth_token', token({ email: 'user@example.com', exp: FAR_FUTURE }));
  const fetchMock = vi.fn((url: string) => {
    const u = String(url);
    if (u.startsWith('/api/app/me')) {
      return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({ email: 'user@example.com', name: 'Test User', picture: null, ...me }) });
    }
    if (u.startsWith('/api/app/billing/subscriptions')) {
      return Promise.resolve({ status: 200, ok: !!subs, json: () => Promise.resolve(subs || {}) });
    }
    return Promise.resolve({ status: 200, ok: true, json: () => Promise.resolve({}) });
  });
  (w as unknown as { fetch: unknown }).fetch = fetchMock;
  w.eval(FIRST_SCRIPT);
  const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };
  await settle();
  const d = w.document;
  const line = () => d.getElementById('mindyAcctPlanLine');
  const open = async () => { (d.getElementById('mindyAcctBtn') as HTMLButtonElement).click(); await settle(); };
  const subsCalls = () => fetchMock.mock.calls.filter((c) => String(c[0]).startsWith('/api/app/billing/subscriptions')).length;
  const menuLinks = () => d.querySelectorAll('#mindyAcctMenu a[role="menuitem"]:not(#mindyAcctOut)').length;
  return { line, open, subsCalls, menuLinks };
}

describe('account menu header shows the plan', () => {
  it('free: "Free plan", and never asks Stripe', async () => {
    const r = await mount({ plan: 'free', proFeatures: false });
    expect(r.line()?.textContent).toBe('Free plan');
    await r.open();
    expect(r.line()?.textContent).toBe('Free plan');
    expect(r.subsCalls()).toBe(0);
  });

  it('active Pro: "Pro plan" after open when no subscription is trialing', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'active', planName: 'Mindy Ai', appTier: 'pro', trialEnd: null, currentPeriodEnd: '2031-02-01T00:00:00Z' }],
    });
    expect(r.line()?.textContent).toBe('Pro plan');
    await r.open();
    expect(r.subsCalls()).toBe(1);
    expect(r.line()?.textContent).toBe('Pro plan');
  });

  it('Stripe trial: "Pro trial · ends <date>" from trial_end, fetched once on first open', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'pro', trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z' }],
    });
    await r.open();
    expect(r.line()?.textContent).toBe('Pro trial · ends Mar 20, 2031');
    await r.open();
    await r.open();
    expect(r.subsCalls()).toBe(1);
  });

  it('per-user trial from /api/app/me: "Pro trial · ends <date>" without a Stripe call', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true, trialEndsAt: '2031-12-20T15:00:00Z' });
    expect(r.line()?.textContent).toBe('Pro trial · ends Dec 20, 2031');
    await r.open();
    expect(r.subsCalls()).toBe(0);
  });

  it('Team: "Team plan"; an unreadable subscription list keeps the plan line', async () => {
    const r = await mount({ plan: 'team', proFeatures: true });
    await r.open();
    expect(r.line()?.textContent).toBe('Team plan');
  });

  it('Team seat member with a personal Pro trial: "Team plan", never "Team trial"', async () => {
    const r = await mount({ plan: 'team', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'pro', trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z' }],
    });
    await r.open();
    expect(r.subsCalls()).toBe(1);
    expect(r.line()?.textContent).toBe('Team plan');
  });

  it('Team owner on a Team trial: "Team trial · ends <date>" from the Team subscription', async () => {
    const r = await mount({ plan: 'team', proFeatures: true }, {
      success: true,
      subscriptions: [
        { kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'pro', trialEnd: '2031-01-10T15:00:00Z', currentPeriodEnd: '2031-01-10T15:00:00Z' },
        { kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'team', trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z' },
      ],
    });
    await r.open();
    expect(r.line()?.textContent).toBe('Team trial · ends Mar 20, 2031');
  });

  it('Enterprise with a personal Pro trial: "Enterprise plan", never asks Stripe', async () => {
    const r = await mount({ plan: 'enterprise', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'pro', trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z' }],
    });
    await r.open();
    expect(r.subsCalls()).toBe(0);
    expect(r.line()?.textContent).toBe('Enterprise plan');
  });

  it('Pro with only a Team-tier trialing subscription: stays "Pro plan"', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'trialing', planName: 'Mindy Ai', appTier: 'team', trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z' }],
    });
    await r.open();
    expect(r.line()?.textContent).toBe('Pro plan');
  });

  it('unknown plan (null): no line, never a guessed plan', async () => {
    const r = await mount({ plan: null, proFeatures: null });
    expect(r.line()?.textContent || '').toBe('');
    expect((r.line() as HTMLElement | null)?.style.display).toBe('none');
  });

  it('adds no menu item', async () => {
    const r = await mount({ plan: 'free', proFeatures: false });
    expect(r.menuLinks()).toBe(ACCOUNT_MENU_ITEMS.length);
  });

  const trialing = (appTier: 'pro' | 'team' | null, planName = 'Mindy Ai') => ({
    kind: 'app', status: 'trialing', planName, appTier, trialEnd: '2031-03-20T15:00:00Z', currentPeriodEnd: '2031-03-20T15:00:00Z',
  });

  it('Team trial on the shared "Mindy Ai" product (appTier team): "Team trial"', async () => {
    const r = await mount({ plan: 'team', proFeatures: true }, { success: true, subscriptions: [trialing('team')] });
    await r.open();
    expect(r.line()?.textContent).toBe('Team trial · ends Mar 20, 2031');
  });

  it('Pro with a non-Mindy trial (appTier null, e.g. FHC): stays "Pro plan"', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      subscriptions: [trialing(null, 'Pro Member Group (Free Trial) - Monthly'), trialing(null, 'Mindy subscription')],
    });
    await r.open();
    expect(r.subsCalls()).toBe(1);
    expect(r.line()?.textContent).toBe('Pro plan');
  });

  it('a row with no appTier at all (older payload) never reads as a trial', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      subscriptions: [{ kind: 'app', status: 'trialing', trialEnd: '2031-03-20T15:00:00Z' }],
    });
    await r.open();
    expect(r.line()?.textContent).toBe('Pro plan');
  });

  it('Team with only a null-tier trial: stays "Team plan"', async () => {
    const r = await mount({ plan: 'team', proFeatures: true }, { success: true, subscriptions: [trialing(null)] });
    await r.open();
    expect(r.line()?.textContent).toBe('Team plan');
  });

  it('pooled Team seat (teamPool) never shows a personal Pro trial', async () => {
    const r = await mount({ plan: 'pro', proFeatures: true }, {
      success: true,
      teamPool: { seats: 3, balance: 100 },
      subscriptions: [trialing('pro')],
    });
    await r.open();
    expect(r.subsCalls()).toBe(1);
    expect(r.line()?.textContent).toBe('Pro plan');
  });

  it('an active subscription of the same tier suppresses a trialing one', async () => {
    const active = { kind: 'app', status: 'active', planName: 'Mindy Ai', appTier: 'pro', trialEnd: null, currentPeriodEnd: '2031-02-01T00:00:00Z' };
    const r = await mount({ plan: 'pro', proFeatures: true }, { success: true, subscriptions: [trialing('pro'), active] });
    await r.open();
    expect(r.line()?.textContent).toBe('Pro plan');
    const t = await mount({ plan: 'team', proFeatures: true }, {
      success: true,
      subscriptions: [trialing('team'), { ...active, appTier: 'team' }],
    });
    await t.open();
    expect(t.line()?.textContent).toBe('Team plan');
  });

  it('an active Pro subscription does not suppress a Team trial', async () => {
    const active = { kind: 'app', status: 'active', planName: 'Mindy Ai', appTier: 'pro', trialEnd: null, currentPeriodEnd: '2031-02-01T00:00:00Z' };
    const r = await mount({ plan: 'team', proFeatures: true }, { success: true, subscriptions: [active, trialing('team')] });
    await r.open();
    expect(r.line()?.textContent).toBe('Team trial · ends Mar 20, 2031');
  });
});
