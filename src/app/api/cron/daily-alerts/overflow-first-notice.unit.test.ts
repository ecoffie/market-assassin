import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

/**
 * The daily alert's overflow link ("N more matches aren't shown here") opens the FIRST notice already in the email,
 * not the whole Map (Eric, 2026-12-26). With no notice id in the email it keeps today's Map link.
 *
 * Harness copied from truncation-disclosure.unit.test.ts. THE REAL CRON HANDLER, the mail sender intercepted.
 *
 * POST /api/cron/daily-alerts (CRON_SECRET, testEmail, skipTimezoneCheck, forceResend) runs
 * the real runDailyAlertJob → real fetchSamOpportunitiesFromCache → real ranking → real
 * sendDailyAlertEmail. Only the EDGES are replaced:
 *   - Supabase (both the route's client and the SAM read client) → one in-memory fake
 *     whose sam_opportunities market is larger than MAX_PREFER_SCAN_ROWS;
 *   - sendEmail → captures the outgoing message (no email is sent);
 *   - grants.gov, Today's Lens, Coming Back, retries, telemetry → inert stubs.
 *
 * The market's ONLY keyword match sits past the 4,000-row scan bound. The captured email
 * must disclose incomplete coverage and must NOT claim there were no keyword matches.
 */

const USER = 'overflow-test@example.com';

type Row = Record<string, unknown>;
const future = (d: number) => new Date(Date.now() + d * 864e5).toISOString();
function baseRow(i: number): Row {
  return {
    notice_id: `n${String(i).padStart(5, '0')}`,
    title: `Routine IT support ${i}`,
    description: '',
    solicitation_number: `SOL-${i}`,
    naics_code: '541511',
    psc_code: 'DA01',
    department: 'GENERAL SERVICES ADMINISTRATION',
    sub_tier: 'FEDERAL ACQUISITION SERVICE',
    office: '',
    posted_date: future(-3),
    response_deadline: future(2 + i / 100), // ascending: row order == deadline order
    archive_date: null,
    set_aside_code: null,
    set_aside_description: null,
    notice_type: 'Solicitation',
    active: true,
    ui_link: null,
    last_modified: future(-3),
  };
}
/** A market of `size` rows; `titleAt` get a title keyword hit, `bodyAt` a description hit. */
function buildMarket(size: number, titleAt: number[] = [], bodyAt: (i: number) => boolean = () => false): Row[] {
  return Array.from({ length: size }, (_, i) => ({
    ...baseRow(i),
    ...(titleAt.includes(i) ? { title: 'Enterprise Artificial Intelligence Support Services' } : {}),
    ...(bodyAt(i) ? { description: 'Tasks include artificial intelligence pilots for field offices.' } : {}),
  }));
}
let MARKET: Row[] = buildMarket(12);
// The first row is a known solicitation (invented id, real shape).
const KNOWN = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const withKnownFirst = (rows: Row[]) => rows.map((r, i) => (i === 0 ? { ...r, notice_id: KNOWN, title: 'Network Operations Support Services' } : r));
const flags = vi.hoisted(() => ({ blankNoticeIds: false }));

const USER_ROW: Row = {
  id: 'u1', user_email: USER, naics_codes: ['541511'], keywords: ['artificial intelligence'], agencies: [],
  business_type: null, alerts_enabled: true, alert_frequency: 'daily', is_active: true, timezone: 'America/New_York',
  aggregated_profile: {}, naics_source: 'user_confirmed', psc_codes: [], location_states: [], set_aside_preferences: [],
  total_alerts_sent: 0,
};

const WRITES: Array<{ table: string; op: string }> = [];
const ALERT_LOG: Row[] = []; // the route re-reads its own alert_log write to verify it

function fakeClient() {
  return {
    from(table: string) {
      let from = 0;
      let to = Number.POSITIVE_INFINITY;
      let head = false;
      let write: string | null = null;
      let payload: unknown = null;
      const data = () => {
        if (table === 'sam_opportunities') return MARKET.slice(from, to + 1);
        if (table === 'user_notification_settings') return from === 0 ? [USER_ROW] : [];
        if (table === 'alert_log') return ALERT_LOG;
        return [];
      };
      const result = () => {
        if (write) {
          WRITES.push({ table, op: write });
          const rows = (Array.isArray(payload) ? payload : [payload]) as Row[];
          if (table === 'alert_log' && write !== 'delete') ALERT_LOG.push(...rows.filter(Boolean));
          return { data: rows, error: null, count: rows.length };
        }
        const d = data();
        return { data: head ? null : d, error: null, count: table === 'sam_opportunities' ? MARKET.length : d.length };
      };
      const b: Record<string, unknown> = {};
      const self = () => b;
      for (const m of ['eq', 'neq', 'or', 'gte', 'lte', 'gt', 'lt', 'in', 'is', 'not', 'like', 'ilike', 'order', 'contains', 'overlaps', 'filter', 'match', 'textSearch']) b[m] = self;
      b.select = (_c?: string, opts?: { head?: boolean }) => { if (opts?.head) head = true; return b; };
      b.limit = (n: number) => { to = Math.min(to, from + n - 1); return b; };
      b.range = (a: number, z: number) => { from = a; to = z; return b; };
      for (const op of ['insert', 'update', 'upsert', 'delete']) b[op] = (p?: unknown) => { write = op; payload = p ?? null; return b; };
      b.maybeSingle = async () => { const r = result(); return { ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }; };
      b.single = b.maybeSingle;
      b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

const SENT: Array<{ to: string; subject: string; html: string }> = [];

vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient() }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: () => fakeClient() }));
vi.mock('@/lib/send-email', () => ({
  sendEmail: async (m: { to: string; subject: string; html: string }) => { SENT.push(m); return true; },
}));
vi.mock('@/lib/intelligence', () => {
  const noop = () => new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : async () => undefined) });
  class IntelligenceMetrics { constructor() { return new Proxy(this, { get: (_t, p) => (p === 'getSnapshot' ? () => ({}) : () => undefined) }); } }
  class GuardrailMonitor { constructor() { return new Proxy(this, { get: (_t, p) => (p === 'check' ? () => ({ continue: true }) : p === 'getStats' ? () => ({}) : async () => undefined) }); } }
  class CircuitBreaker { async isOpen() { return false; } async record() { return undefined; } }
  return { IntelligenceMetrics, GuardrailMonitor, CircuitBreaker, logIntelligenceDelivery: async () => undefined, postSendValidation: async () => ({ ok: true }), noop };
});
vi.mock('@/lib/briefings/pipelines/grants-gov', async (orig) => ({
  ...(await orig<typeof import('@/lib/briefings/pipelines/grants-gov')>()),
  searchGrantsByNAICS: async () => ({ grants: [], totalRecords: 0 }),
}));
vi.mock('@/lib/dashboard/todays-lens', () => ({ computeTodaysLens: async () => null }));
vi.mock('@/lib/alerts/coming-back-to-market', async (orig) => ({
  ...(await orig<typeof import('@/lib/alerts/coming-back-to-market')>()),
  loadComingBackSection: async () => ({ kind: 'omit', reason: 'none_qualify' }),
}));
// The retry LOOP is covered by retry-failed-daily.unit.test.ts. Here, when a test queues a
// stored failed alert, the stub hands it to the ROUTE's own `send` mapping — the code under test.
const RETRY_QUEUE: Array<{ alert: Row; user: Row }> = [];
vi.mock('@/lib/alerts/retry-failed-daily', () => ({
  retryFailedDailyAlerts: async (deps: { send: (alert: Row, user: Row) => Promise<unknown> }) => {
    let succeeded = 0;
    for (const { alert, user } of RETRY_QUEUE.splice(0)) { if (await deps.send(alert, user)) succeeded++; }
    return { retried: succeeded, succeeded, skipped: 0, skipReasons: {} };
  },
}));
vi.mock('@/lib/briefings/pipelines/sam-gov', async (orig) => {
  const real = await orig<typeof import('@/lib/briefings/pipelines/sam-gov')>();
  return {
    ...real,
    // The real cache read runs; for the no-notice case its result simply carries no notice ids.
    fetchSamOpportunitiesFromCache: async (...args: Parameters<typeof real.fetchSamOpportunitiesFromCache>) => {
      const r = await real.fetchSamOpportunitiesFromCache(...args);
      return flags.blankNoticeIds ? { ...r, opportunities: r.opportunities.map((o) => ({ ...o, noticeId: '' })) } : r;
    },
  };
});
vi.mock('@/lib/market/vault-eligibility', () => ({ loadVaultEligibility: async () => new Map() }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<typeof import('@/lib/tool-errors')>()), logToolError: async () => undefined }));
vi.mock('@/lib/engagement', async (orig) => ({
  ...(await orig<typeof import('@/lib/engagement')>()),
  createEmailTrackingToken: async () => null, // no click-tracker wrap: links are their real address
}));

let POST: typeof import('./route').POST;

beforeAll(async () => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://fake.local';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  process.env.CRON_SECRET = 'cron-secret';
  process.env.ADMIN_PASSWORD = 'admin-test-password'; // read at module load by the route's fixture path
  process.env.EMAIL_ACTION_SECRET = 'test-email-action-secret'; // real link signer runs; value is test-only
  delete process.env.ENABLE_HIDDEN_MATCH;
  delete process.env.ENABLE_DAILY_ALERT_AI_TIPS;
  delete process.env.ENABLE_MINDY_INSIGHTS;
  ({ POST } = await import('./route'));
});

beforeEach(() => { SENT.length = 0; WRITES.length = 0; ALERT_LOG.length = 0; RETRY_QUEUE.length = 0; MARKET = withKnownFirst(buildMarket(12)); flags.blankNoticeIds = false; });


async function sendOne(): Promise<string> {
  const res = await POST(new NextRequest('http://x/api/cron/daily-alerts', {
    method: 'POST',
    headers: { authorization: 'Bearer cron-secret', 'content-type': 'application/json' },
    body: JSON.stringify({ testEmail: USER, skipTimezoneCheck: true, forceResend: true }),
  }));
  expect(res.status).toBe(200);
  expect(SENT.filter((m) => m.to === USER)).toHaveLength(1);
  return SENT[SENT.length - 1].html;
}
/** The overflow link: the anchor right after "N more matches aren't shown here." */
function overflow(html: string): { href: string; label: string } {
  const at = html.search(/more match(es aren't| isn't) shown here\./);
  expect(at, 'the email shows an overflow line').toBeGreaterThan(-1);
  const m = html.slice(at).match(/<a href="([^"]+)"[^>]*>([^<]+?) &rarr;<\/a>/);
  expect(m).not.toBeNull();
  return { href: m![1].replace(/&amp;/g, '&'), label: m![2].trim() };
}
const destination = (href: string) => { const u = new URL(href); for (const k of [...u.searchParams.keys()]) if (k.startsWith('utm_')) u.searchParams.delete(k); return `${u.pathname}${u.search}`; };
/** The "View opportunity" link of the first row in the email. */
const firstRowLink = (html: string) => destination((html.match(/<a href="([^"]+)"[^>]*>View opportunity &rarr;<\/a>/)![1]).replace(/&amp;/g, '&'));

describe('daily alert overflow link', () => {
  it('opens the first notice already in the email, and nothing else', async () => {
    const html = await sendOne();
    const link = overflow(html);
    console.log(`[proof] first notice ${KNOWN}: first row links to ${firstRowLink(html)} | overflow "${link.label}" links to ${destination(link.href)}`);
    expect(destination(link.href)).toBe(`/opportunity-map?opp=${KNOWN}`);
    expect(destination(link.href)).toBe(firstRowLink(html)); // the same address as its own "View opportunity"
    expect(link.href).not.toMatch(/[?&](naics|horizon|agency|subAgency|state)=/);
  });

  it('an email with no notice id keeps today\'s Map link', async () => {
    flags.blankNoticeIds = true;
    const html = await sendOne();
    const link = overflow(html);
    console.log(`[proof] no notice id: overflow "${link.label}" links to ${destination(link.href)}`);
    expect(destination(link.href)).toBe('/opportunity-map?naics=541511&horizon=open');
    expect(link.label).toBe('See open contracts in your NAICS codes on the Map');
  });
});
