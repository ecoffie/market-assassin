import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * GRANT-AUDIENCE POLICY PIN (GOS Decision #019, 2026-07-20).
 *
 * Recurring MCP credits require a recurring payment (or a named comp/sponsor/prepaid
 * entitlement). App ACCESS alone — the KV `briefings:` gate a beta-preview or legacy
 * grant sets — never puts an account in the monthly audience.
 *
 * Why this is pinned: on 2026-07-15 the audience WAS the KV gate, and ~713 accounts got
 * 1,000 credits they had no entitlement to. On 2026-11-09 one of them (Pro via a bare
 * beta-preview flag) reported his "monthly" credits had stopped. They never were monthly.
 * The tempting fix is to put KV-access holders back in this audience; this test fails
 * if anyone does.
 */

const ACTIVE_PRO_SUB = 'paying.pro@example.com';
const BETA_PREVIEW_PRO = 'beta.preview@example.com'; // KV briefings:true, nothing else

const kvGet = vi.fn(async (key: string) => (key === `briefings:${BETA_PREVIEW_PRO}` ? true : null));
const kvScan = vi.fn(async () => ['0', [`briefings:${BETA_PREVIEW_PRO}`]]);
vi.mock('@vercel/kv', () => ({ kv: { get: kvGet, scan: kvScan } }));

vi.mock('stripe', () => {
  const subs = [
    { id: 'sub_pro', items: { data: [{ price: { unit_amount: 14900 } }] }, customer: { email: ACTIVE_PRO_SUB, deleted: false } },
    // $99 Pro Member plan: grandfathered to full Pro (owner 2026-12-04), matched by product id.
    { id: 'sub_member', created: Date.parse('2026-03-15T10:00:00Z') / 1000, items: { data: [{ price: { unit_amount: 9900, product: 'prod_TaiXlKb350EIQs' } }] }, customer: { email: 'paying.member@example.com', deleted: false } },
    // Started on/after the grandfather cutoff (2026-12-04T00:00:00Z): not grandfathered, earns nothing.
    { id: 'sub_new_member', created: Date.parse('2026-12-04T00:00:00Z') / 1000, items: { data: [{ price: { unit_amount: 9900, product: 'prod_TMUmxKTtooTx6C' } }] }, customer: { email: 'new.member@example.com', deleted: false } },
    // No readable created date: unknown is never a yes.
    { id: 'sub_member_nodate', items: { data: [{ price: { unit_amount: 9900, product: 'prod_TaiXlKb350EIQs' } }] }, customer: { email: 'nodate.member@example.com', deleted: false } },
    // A $99 price on any OTHER product (e.g. an MCP credit plan) is not a Pro source.
    { id: 'sub_mcp99', items: { data: [{ price: { unit_amount: 9900, product: 'prod_some_mcp_plan' } }] }, customer: { email: 'mcp.plan@example.com', deleted: false } },
    // Pro + credit add-on (two items, add-on listed first): still finds Pro and grants Pro allowance.
    {
      id: 'sub_pro_addon',
      items: { data: [{ price: { id: 'price_1TuxApK5zyiZ50PBPV40eCvG', unit_amount: 24900 } }, { price: { id: 'price_pro', unit_amount: 14900 } }] },
      customer: { email: 'pro.addon@example.com', deleted: false },
    },
    // Missing/unknown unit_amount: must skip (never coerce unknown to $0).
    {
      id: 'sub_unknown_price',
      items: { data: [{ price: { id: 'price_missing_amount', unit_amount: null } }] },
      customer: { email: 'unknown.amount@example.com', deleted: false },
    },
  ];
  class StripeMock {
    subscriptions = {
      list: () => ({
        async *[Symbol.asyncIterator]() { for (const s of subs) yield s; },
      }),
    };
  }
  return { default: StripeMock };
});

const advocateAccountsOrNull = vi.fn<() => Array<{ email: string; name?: string }> | null>(() => []);
vi.mock('@/lib/api-auth', () => ({ INTERNAL_TEAM_EMAILS: [] }));
vi.mock('@/lib/mindy/advocate-accounts', () => ({ advocateAccounts: () => [], advocateAccountsOrNull: () => advocateAccountsOrNull() }));
vi.mock('@/lib/mcp/sponsor-entitlements', () => ({
  activeSponsorEntitlements: () => activeSponsorEntitlements(),
  topUpToCeiling: vi.fn(),
}));
vi.mock('@/lib/mcp/prepaid-entitlements', () => ({
  listActivePrepaidEntitlements: vi.fn(async () => ({ entitlements: [], error: null })),
  catchUpPrepaidMonths: vi.fn(async () => ({ granted: [], alreadyClaimed: [], forfeited: [], errors: [] })),
  dueMonths: vi.fn(() => []),
  monthlyGrantKey: (email: string, month: string) => `pro:${email}:${month}`,
  accessDate: () => '2026-11-09',
  accessIsLive: () => true,
}));
vi.mock('@/lib/mcp/team-pools', () => ({
  listPooledOrgsBySubscription: vi.fn(async () => new Map()),
  replenishPool: vi.fn(),
  routeSubscriptionGrants: (c: unknown[]) => ({ personal: c, pools: [] }),
  isPoolSchemaMissing: () => false,
}));
vi.mock('@/lib/mcp/pro-allowance', () => ({ proAllowanceDecision: vi.fn(async () => ({ grant: true })) }));
const applyCreditOnce = vi.fn(async () => ({ applied: true, newBalance: 0 }));
vi.mock('@/lib/mcp/credits', () => ({ applyCreditOnce }));
vi.mock('@/lib/mcp/credit-health', () => ({ collectCreditHealth: vi.fn(async () => ({})), claimAlertOnce: vi.fn(async () => false) }));
// Dedupe state behaves like ops_alert_state: the gate reads it, and sendOpsAlert commits it only for a delivered post
// that carries `dedupe`. A route that forgets to pass `dedupe` therefore re-sends on every run, exactly as in prod.
const dedupeState = new Set<string>();
type OpsAlertArgs = { subject: string; html: string; dedupe?: { key: string; fingerprint: string } };
const sendOpsAlert = vi.fn(async (args: OpsAlertArgs) => {
  if (args.dedupe) dedupeState.add(`${args.dedupe.key}|${args.dedupe.fingerprint}`);
  return { ok: true };
});
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));
vi.mock('@/lib/ops-alert-dedup', () => ({
  shouldSendAlert: vi.fn(async (_sb: unknown, key: string, print: string) => ({ send: !dedupeState.has(`${key}|${print}`), reason: 'new' })),
}));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({}) }));
const activeSponsorEntitlements = vi.fn(async () => ({ entitlements: [] as unknown[], error: null as string | null }));

// Only Date is frozen (the grandfather rule reads each subscription's created date, never today; the monthly key
// does read today). Timers stay real so the route's awaits are unaffected.
afterEach(() => { vi.useRealTimers(); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  process.env.STRIPE_SECRET_KEY = 'sk_test_x';
  process.env.ADMIN_PASSWORD = 'pw';
  kvGet.mockClear();
  kvScan.mockClear();
  applyCreditOnce.mockClear();
  advocateAccountsOrNull.mockReset();
  advocateAccountsOrNull.mockReturnValue([]);
  sendOpsAlert.mockClear();
  dedupeState.clear();
  activeSponsorEntitlements.mockReset();
  activeSponsorEntitlements.mockResolvedValue({ entitlements: [], error: null });
});

const alertSubjects = () => sendOpsAlert.mock.calls.map((c) => c[0].subject).filter((x) => !/self-healed/.test(x));

async function preview() {
  const { GET } = await import('./route');
  const res = await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?preview=1&password=pw'));
  expect(res.status).toBe(200);
  return (await res.json()) as { targets: Array<{ email: string; group: string; amount: number }> };
}

describe('grant-mcp-pro-credits audience', () => {
  it('an active $149 Pro subscriber is in the monthly audience', async () => {
    const { targets } = await preview();
    expect(targets.find((t) => t.email === ACTIVE_PRO_SUB)).toMatchObject({ group: 'pro-sub' });
  });

  it('a beta-preview Pro account (KV access only) is NOT in the monthly audience', async () => {
    const { targets } = await preview();
    expect(targets.map((t) => t.email)).not.toContain(BETA_PREVIEW_PRO);
    // The route always adds two hard-coded staff accounts (group 'internal'); every
    // other target must come from a paid or named entitlement.
    expect(targets.filter((t) => t.group !== 'internal').map((t) => t.email).sort()).toEqual([
      ACTIVE_PRO_SUB,
      'paying.member@example.com',
      'pro.addon@example.com',
    ].sort());
  });

  it('grants Pro allowance on a two-item Pro + add-on sub (even when add-on is item 0) and skips missing unit_amount', async () => {
    const { PRO_MONTHLY_CREDITS } = await import('@/lib/mcp/packages');
    const { targets } = await preview();
    expect(targets.find((t) => t.email === 'pro.addon@example.com')).toMatchObject({ group: 'pro-sub', amount: PRO_MONTHLY_CREDITS });
    expect(targets.map((t) => t.email)).not.toContain('unknown.amount@example.com');
  });

  it('an active GRANDFATHERED $99 Pro Member gets the same Pro allowance as a $149 subscriber; a $99 price on another product does not', async () => {
    const { PRO_MONTHLY_CREDITS } = await import('@/lib/mcp/packages');
    const { targets } = await preview();
    expect(targets.find((t) => t.email === 'paying.member@example.com')).toMatchObject({ group: 'pro-sub', amount: PRO_MONTHLY_CREDITS });
    expect(targets.find((t) => t.email === ACTIVE_PRO_SUB)).toMatchObject({ amount: PRO_MONTHLY_CREDITS });
    expect(targets.map((t) => t.email)).not.toContain('mcp.plan@example.com');
    // Owner correction 2026-12-04: only memberships created before the cutoff.
    expect(targets.map((t) => t.email)).not.toContain('new.member@example.com');
    expect(targets.map((t) => t.email)).not.toContain('nodate.member@example.com');
  });

  it('the audience is never derived from the KV access gate', async () => {
    await preview();
    expect(kvGet).not.toHaveBeenCalled();
    expect(kvScan).not.toHaveBeenCalled();
  });

  it('preview grants nothing', async () => {
    await preview();
    expect(applyCreditOnce).not.toHaveBeenCalled();
  });

  it('when the advocate registry is unavailable, other healthy segments still receive grants while the run stays incomplete (500, no completion) and exposes advocateError + partial preview', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('./route');

    advocateAccountsOrNull.mockReturnValueOnce(null);
    const prevRes = await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?preview=1&password=pw'));
    expect(prevRes.status).toBe(200);
    const prevBody = await prevRes.json();
    expect(prevBody.advocateError).toMatch(/advocate segment skipped/i);
    expect(prevBody).toMatchObject({ partial: true, partialReason: 'advocate_registry_unavailable' });
    expect(prevBody.targets.map((t: { email: string }) => t.email)).toContain(ACTIVE_PRO_SUB);

    advocateAccountsOrNull.mockReturnValueOnce(null);
    const runRes = await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    expect(runRes.status).toBe(500);
    const runBody = await runRes.json();
    expect(runBody).toMatchObject({
      success: false,
      partial: true,
      partialReason: 'advocate_registry_unavailable',
      registryAlertDelivered: true,
      advocateError: expect.stringMatching(/advocate segment skipped/i),
    });
    const grantedEmails = applyCreditOnce.mock.calls.map((c) => (c as unknown[])[1]);
    expect(grantedEmails).toContain(ACTIVE_PRO_SUB);
    expect(grantedEmails).toContain('paying.member@example.com');
  });

  it('two same-day runs with ONLY the registry unavailable send exactly one registry alert and no generic ANOMALY alert, and both stay 500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('./route');
    const run = async () => {
      advocateAccountsOrNull.mockReturnValueOnce(null);
      return GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    };

    const first = await run();
    vi.setSystemTime(new Date('2026-12-04T18:30:00Z'));
    const second = await run();

    expect(first.status).toBe(500);
    expect(second.status).toBe(500);
    expect((await first.json()).registryAlertDelivered).toBe(true);
    expect((await second.json()).registryAlertDelivered).toBeNull();

    // The self-heal notice is a separate signal (Dec 4 is not the 1st); this test is about the registry condition.
    const subjects = alertSubjects();
    expect(subjects.filter((x) => /private account registry unavailable/i.test(x))).toHaveLength(1);
    expect(subjects.filter((x) => /ANOMALY/.test(x))).toHaveLength(0);
    expect(subjects).toHaveLength(1);
    const html = sendOpsAlert.mock.calls.find((c) => /registry unavailable/i.test(c[0].subject))![0].html;
    expect(html).not.toMatch(/paying subscribers/i);
    expect(html).toMatch(/MINDY_PRIVATE_ACCOUNT_REGISTRIES/);
  });

  it('the registry alert fires again the next day (the gate dedupes per day, it does not silence the outage)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { GET } = await import('./route');
    for (const at of ['2026-12-04T12:00:00Z', '2026-12-05T12:00:00Z']) {
      vi.setSystemTime(new Date(at));
      advocateAccountsOrNull.mockReturnValueOnce(null);
      await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    }
    expect(sendOpsAlert.mock.calls.filter((c) => /registry unavailable/i.test(c[0].subject))).toHaveLength(2);
  });

  it('a genuine anomaly (sponsor read failed, registry healthy) still sends the generic ANOMALY alert with no registry alert', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    activeSponsorEntitlements.mockResolvedValue({ entitlements: [], error: 'sponsor read failed' });
    const { GET } = await import('./route');
    const res = await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ success: false, anomaly: true, sponsorError: 'sponsor read failed' });
    expect(body.partialReason).toBeUndefined();
    expect(alertSubjects()).toEqual([expect.stringMatching(/ANOMALY/)]);
  });

  it('a genuine anomaly is never deduped away: it alerts on every run, and when the registry is also down both alerts fire', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    activeSponsorEntitlements.mockResolvedValue({ entitlements: [], error: 'sponsor read failed' });
    const { GET } = await import('./route');
    await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    advocateAccountsOrNull.mockReturnValueOnce(null);
    await GET(new NextRequest('http://localhost/api/cron/grant-mcp-pro-credits?password=pw'));
    const subjects = alertSubjects();
    expect(subjects.filter((x) => /ANOMALY/.test(x))).toHaveLength(2);
    expect(subjects.filter((x) => /registry unavailable/i.test(x))).toHaveLength(1);
  });
});
