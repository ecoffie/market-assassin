/**
 * An entitled customer who gets no weekly briefing leaves a briefing_log row saying why: 'no NAICS', 'no template'
 * or 'no opportunities' (Eric, 2026-12-26). On main the send dropped them with no row at all.
 * Drives the REAL send route (GET /api/cron/send-weekly-fast); fakes only the tables, cron auth, the audience, the
 * sender and the tracking token. Reads the rows the route upserts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  sent: [] as string[],
  users: [] as Array<Record<string, unknown>>,
  templates: [] as Row[],
  log: [] as Row[],
  retries: [] as unknown[],
  toolErrors: [] as Row[],
  skipWriteFails: '' as '' | 'error' | 'throw',
}));

const OPP = { rank: 1, sourceId: 'CMRC-1', title: 'Work for Commerce', contractName: 'Work for Commerce', status: 'Active', marketMatchReason: 'NAICS 541512', agency: 'COMMERCE, DEPARTMENT OF', subAgency: 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION', incumbent: 'Incumbent Co', value: 1_000_000, window: 'Active', displacementAngle: '', keyDates: [], competitiveLandscape: [], recommendedApproach: '' };
const template = (naics: string[], content: unknown) => ({ naics_profile_hash: hashNaicsProfile(naics), naics_profile: naics.join(','), briefing_content: content, template_date: 'x', briefing_type: 'weekly' });

function builder(table: string) {
  const q: Record<string, unknown> = {};
  const chain = () => q;
  for (const m of ['select', 'eq', 'in', 'gte', 'lte', 'order', 'limit', 'range', 'not', 'is', 'neq', 'filter']) q[m] = chain;
  q.upsert = async (row: Row | Row[]) => {
    if (state.skipWriteFails && table === 'briefing_log' && !Array.isArray(row) && row.delivery_status === 'skipped') {
      if (state.skipWriteFails === 'throw') throw new Error('socket closed');
      return { data: null, error: { message: 'write refused' } };
    }
    if (table === 'briefing_log') {
      for (const r of Array.isArray(row) ? row : [row]) {
        state.log = state.log.filter((x) => !(x.user_email === r.user_email && x.briefing_date === r.briefing_date && x.briefing_type === r.briefing_type));
        state.log.push(r);
      }
    }
    return { data: null, error: null };
  };
  q.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
    const data = table === 'briefing_templates' ? state.templates : table === 'briefing_log' ? state.log : [];
    return Promise.resolve({ data, error: null }).then(onF, onR);
  };
  return q;
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ from: (t: string) => builder(t), rpc: async (_n: string, args: unknown) => { state.retries.push(args); return { data: null, error: null }; } }),
}));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async (m: { to: string }) => { state.sent.push(m.to); return true; }) }));
vi.mock('@/lib/engagement', async (orig) => ({ ...(await orig<typeof import('@/lib/engagement')>()), createEmailTrackingToken: async () => null, generateTrackingPixel: () => '' }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<typeof import('@/lib/tool-errors')>()), logToolError: async (e: Row) => { state.toolErrors.push(e); }, recordToolSuccess: async () => undefined }));
vi.mock('@/lib/briefings/delivery/rollout', async (orig) => ({
  ...(await orig<typeof import('@/lib/briefings/delivery/rollout')>()),
  resolveBriefingAudience: async () => ({ users: state.users, activeCohort: null }),
  recordBriefingProgramDelivery: async () => undefined,
}));

const { GET } = await import('./route');

const run = async () => {
  const res = await GET(new NextRequest('https://getmindy.ai/api/cron/send-weekly-fast?catchup=true'));
  expect(res.status).toBe(200);
  return res.json();
};
const rowFor = (email: string) => state.log.find((r) => r.user_email === email);
const reasonOf = (email: string) => (rowFor(email)?.briefing_content as { message?: string } | undefined)?.message;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T12:00:00Z')); // a Friday
  state.sent = []; state.log = []; state.retries = []; state.toolErrors = []; state.skipWriteFails = '';
  state.templates = [
    template(['541512'], { weekOf: 'December 28, 2026', opportunities: [OPP], teamingPlays: [], marketSignals: [], calendar: [] }),
  ];
  state.users = [
    { email: 'sent@example.com', naics_codes: ['541512'], agencies: [], agencies_source: null },
    { email: 'nonaics@example.com', naics_codes: [], agencies: [], agencies_source: null },
    { email: 'notemplate@example.com', naics_codes: ['111110'], agencies: [], agencies_source: null },
    { email: 'noopps@example.com', naics_codes: ['541512'], agencies: ['Department of Veterans Affairs'], agencies_source: 'user_confirmed' },
  ];
});
afterEach(() => vi.useRealTimers());

describe('weekly send: an entitled customer who gets nothing has a logged reason', () => {
  it('writes no NAICS, no template and no opportunities; the customer who matched is sent', async () => {
    const out = await run();
    const reasons = Object.fromEntries(['sent@example.com', 'nonaics@example.com', 'notemplate@example.com', 'noopps@example.com'].map((e) => [e, rowFor(e) ? `${rowFor(e)!.delivery_status}${reasonOf(e) ? `: ${reasonOf(e)}` : ''}` : '(no row)']));
    console.log(`[proof] briefing_log after one run: ${JSON.stringify(reasons)} | emailed: ${JSON.stringify(state.sent)}`);
    expect(state.sent).toEqual(['sent@example.com']);
    expect(rowFor('sent@example.com')?.delivery_status).toBe('sent');
    expect(reasonOf('nonaics@example.com')).toBe('no NAICS');
    expect(reasonOf('notemplate@example.com')).toBe('no template');
    expect(reasonOf('noopps@example.com')).toBe('no opportunities');
    for (const e of ['nonaics@example.com', 'notemplate@example.com', 'noopps@example.com']) expect(rowFor(e)?.delivery_status).toBe('skipped');
    expect(out.skipReasons).toEqual({ no_naics: 1, no_template: 1, no_opportunities: 1 });
    expect(state.retries).toHaveLength(1); // no template is still queued for retry, as before
  });

  it('every skip is tried again on the next run once the customer can match; a sent briefing is not re-sent', async () => {
    await run();
    // Before the next run: the no-NAICS customer adds codes, the missing template lands, and the VA-only customer
    // switches their confirmed agencies to Commerce (/api/alerts/save-profile).
    state.users[1].naics_codes = ['541512'];
    state.templates.push(template(['111110'], { weekOf: 'December 28, 2026', opportunities: [OPP], teamingPlays: [], marketSignals: [], calendar: [] }));
    state.users[3].agencies = ['Department of Commerce'];
    state.sent = [];
    await run();
    expect(state.sent.sort()).toEqual(['nonaics@example.com', 'noopps@example.com', 'notemplate@example.com']);
  });

  it('never writes a skip row over a delivered briefing', async () => {
    state.log.push({ user_email: 'nonaics@example.com', briefing_date: 'December 28, 2026', briefing_type: 'weekly', delivery_status: 'sent', tools_included: ['weekly_deep_dive'] });
    await run();
    expect(rowFor('nonaics@example.com')?.delivery_status).toBe('sent');
  });

  // From #3686: one customer with no NAICS must never stop the weekly email for everyone after them.
  it.each(['error', 'throw'] as const)('a skip reason that cannot be saved (%s) is logged, and the rest of the send continues', async (how) => {
    state.skipWriteFails = how;
    // The customer who matches is last, behind one customer at each kind of skip.
    state.users = [...state.users.slice(1), state.users[0]];
    const res = await GET(new NextRequest('https://getmindy.ai/api/cron/send-weekly-fast?catchup=true'));
    expect(await res.json()).toMatchObject({ success: true, briefingsSent: 1, briefingsFailed: 0 });
    expect(state.sent).toEqual(['sent@example.com']);
    expect(state.retries).toHaveLength(1); // the no-template retry is still queued, once
    expect(state.toolErrors).toEqual(([['nonaics', 'no NAICS'], ['notemplate', 'no template'], ['noopps', 'no opportunities']]).map(([name, reason]) =>
      expect.objectContaining({ userEmail: `${name}@example.com`, errorMessage: expect.stringContaining(reason) })));
  });
});
