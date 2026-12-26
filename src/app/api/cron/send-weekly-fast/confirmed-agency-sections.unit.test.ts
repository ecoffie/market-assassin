/**
 * The weekly email's teaming plays and market signals follow the customer's CONFIRMED agencies (Eric, 2026-12-26).
 * Drives the REAL send route (GET /api/cron/send-weekly-fast) with fakes only at its edges: the database tables,
 * cron auth, the audience, the email sender and the tracking token. Each test reads the email the route sent.
 *
 * A confirmed civilian-only list (Commerce + GSA) must not get VA, SSA or Education plays or signals; an
 * unconfirmed customer sees no change. Plays and signals carry no structured agency, so under a confirmed list they
 * are all left out, and the empty headings are dropped. The text email has no teaming plays, before or after.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Sent = { to: string; subject: string; html: string; text: string };
const state = vi.hoisted(() => ({
  sent: [] as Sent[],
  users: [] as Array<Record<string, unknown>>,
  template: null as Record<string, unknown> | null,
}));

const NAICS = ['541512'];
const OPP = (sourceId: string, agency: string, subAgency?: string) => ({
  rank: 1, sourceId, title: `Work for ${agency}`, contractName: `Work for ${agency}`, status: 'Active', marketMatchReason: 'NAICS 541512',
  agency, ...(subAgency ? { subAgency } : {}), incumbent: 'Incumbent Co', value: 1_000_000, window: 'Active',
  displacementAngle: '', keyDates: [], competitiveLandscape: [], recommendedApproach: '',
});
const BRIEFING = {
  weekOf: 'December 28, 2026',
  opportunities: [
    OPP('CMRC-1', 'COMMERCE, DEPARTMENT OF', 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION'),
    OPP('VA-1', 'VETERANS AFFAIRS, DEPARTMENT OF', 'VETERANS HEALTH ADMINISTRATION'),
  ],
  teamingPlays: [
    { playNumber: 1, strategyName: 'Partner on VA EHR sustainment', targetCompany: 'VA Prime One', whyTarget: ['VA incumbent'], whoToContact: ['VA capture lead'], suggestedOpener: 'We support VA programs.', followUpMessage: '' },
    { playNumber: 2, strategyName: 'Join the SSA digital services team', targetCompany: 'SSA Prime Two', whyTarget: ['SSA incumbent'], whoToContact: ['SSA BD'], suggestedOpener: 'SSA modernization fits us.', followUpMessage: '' },
    { playNumber: 3, strategyName: 'Department of Education student aid platform', targetCompany: 'Education Prime Three', whyTarget: ['Education incumbent'], whoToContact: ['ED capture'], suggestedOpener: 'Education Department work.', followUpMessage: '' },
  ],
  marketSignals: [
    { headline: '12 Sources Sought / RFI notices are open', source: 'SAM.gov', implication: 'Market research windows are open now.', actionRequired: true },
    { headline: 'VA announces EHR modernization funding', source: 'Federal News', implication: 'VA spending rises.', actionRequired: false },
    { headline: 'SSA plans digital services expansion', source: 'Federal News', implication: 'SSA buys more IT.', actionRequired: false },
    { headline: 'Department of Education student aid recompete', source: 'Federal News', implication: 'Education recompete ahead.', actionRequired: false },
  ],
  calendar: [],
};

function builder(table: string) {
  const resolve = async () => {
    if (table === 'briefing_templates') return { data: state.template ? [state.template] : [], error: null };
    if (table === 'briefing_log') return { data: [], error: null };
    return { data: null, error: null };
  };
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') return (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => resolve().then(onF, onR);
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t), rpc: async () => ({ data: null, error: null }) }) }));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/send-email', () => ({ sendEmail: vi.fn(async (m: Sent) => { state.sent.push(m); return true; }) }));
vi.mock('@/lib/engagement', async (orig) => ({
  ...(await orig<typeof import('@/lib/engagement')>()),
  createEmailTrackingToken: async () => null,
  generateTrackingPixel: () => '',
}));
vi.mock('@/lib/tool-errors', async (orig) => ({
  ...(await orig<typeof import('@/lib/tool-errors')>()),
  logToolError: async () => undefined,
  recordToolSuccess: async () => undefined,
}));
vi.mock('@/lib/briefings/delivery/rollout', async (orig) => ({
  ...(await orig<typeof import('@/lib/briefings/delivery/rollout')>()),
  resolveBriefingAudience: async () => ({ users: state.users, activeCohort: null }),
  recordBriefingProgramDelivery: async () => undefined,
}));

const { GET } = await import('./route');

// A fixed clock: a Friday, so the route's day-of-week guard passes without overrides.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-25T12:00:00Z'));
  state.sent = [];
  state.template = {
    naics_profile_hash: hashNaicsProfile(NAICS), naics_profile: NAICS.join(','), briefing_content: BRIEFING,
    template_date: 'x', briefing_type: 'weekly',
  };
});
afterEach(() => vi.useRealTimers());

async function sendTo(user: Record<string, unknown>): Promise<Sent> {
  state.users = [{ email: 'customer@example.com', naics_codes: NAICS, ...user }];
  const res = await GET(new NextRequest('https://getmindy.ai/api/cron/send-weekly-fast?catchup=true'));
  expect(res.status).toBe(200);
  expect(state.sent).toHaveLength(1);
  return state.sent[0];
}

const CIVILIAN = { agencies: ['Department of Commerce', 'General Services Administration'], agencies_source: 'user_confirmed' };
const PLAY_WORDS = ['VA EHR sustainment', 'SSA digital services', 'student aid platform'];
const SIGNAL_WORDS = ['VA announces EHR', 'SSA plans digital', 'Education student aid recompete', 'Sources Sought / RFI notices are open'];

describe('weekly email: teaming plays follow the confirmed agency list', () => {
  it('a confirmed civilian-only list gets no VA, SSA or Education plays, and no empty Teaming Plays heading', async () => {
    const mail = await sendTo(CIVILIAN);
    console.log(`[proof] confirmed civilian list, HTML teaming plays: ${JSON.stringify(PLAY_WORDS.filter((w) => mail.html.includes(w)))} | heading present: ${mail.html.includes('TEAMING PLAYS')}`);
    for (const w of PLAY_WORDS) expect(mail.html).not.toContain(w);
    expect(mail.html).not.toContain('TEAMING PLAYS');
    expect(mail.html).toContain('Work for COMMERCE');     // the kept opportunity still ships
    expect(mail.html).not.toContain('Work for VETERANS'); // (already true before: opportunities were filtered)
  });

  it('the text email has no teaming plays, before or after', async () => {
    const mail = await sendTo(CIVILIAN);
    for (const w of PLAY_WORDS) expect(mail.text).not.toContain(w);
    expect(mail.text).not.toMatch(/TEAMING/i);
  });
});

describe('weekly email: market signals follow the confirmed agency list', () => {
  it('a confirmed civilian-only list gets no VA, SSA or Education signals (nor market-wide counts), and no empty heading, in HTML or text', async () => {
    const mail = await sendTo(CIVILIAN);
    console.log(`[proof] confirmed civilian list, HTML signals: ${JSON.stringify(SIGNAL_WORDS.filter((w) => mail.html.includes(w)))} | text signals: ${JSON.stringify(SIGNAL_WORDS.filter((w) => mail.text.includes(w)))} | heading present: ${mail.html.includes('MARKET HIGHLIGHTS') || mail.text.includes('MARKET HIGHLIGHTS')}`);
    for (const w of SIGNAL_WORDS) { expect(mail.html).not.toContain(w); expect(mail.text).not.toContain(w); }
    expect(mail.html).not.toContain('MARKET HIGHLIGHTS');
    expect(mail.text).not.toContain('MARKET HIGHLIGHTS');
  });
});

describe('an unconfirmed customer sees no change', () => {
  it.each([
    ['auto_seeded', { agencies: ['Department of Commerce'], agencies_source: 'auto_seeded' }],
    ['no list', { agencies: [], agencies_source: null }],
  ])('%s: every play and signal still ships', async (_label, user) => {
    const mail = await sendTo(user);
    for (const w of PLAY_WORDS) expect(mail.html).toContain(w);
    for (const w of SIGNAL_WORDS) { expect(mail.html).toContain(w); expect(mail.text).toContain(w); }
    expect(mail.html).toContain('TEAMING PLAYS');
  });
});
