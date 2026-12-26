/**
 * A customer who confirmed their agencies got weekly teaming plays about agencies they left out (2026-12-25). Only
 * opportunities and dates were filtered. This runs the REAL send route: the email that goes out and the copy that is
 * logged are read back from the fakes. The customers and companies here are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Json = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { users: [] as Record<string, unknown>[], templates: [] as Record<string, unknown>[], sent: [] as { to: string; html: string; text: string }[], logged: [] as Record<string, unknown>[] };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in']) q[m] = () => q;
      q.upsert = async (row: Record<string, unknown>) => { if (table === 'briefing_log') h.logged.push(row); return { error: null }; };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'briefing_templates' ? h.templates : [], error: null }).then(ok);
      return q;
    },
  }),
}));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/briefings/delivery/rollout', () => ({
  resolveBriefingAudience: async () => ({ users: h.users, activeCohort: null }), recordBriefingProgramDelivery: async () => undefined,
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: async (m: { to: string; html: string; text: string }) => { h.sent.push(m); } }));
vi.mock('@/lib/engagement', () => ({ createEmailTrackingToken: async () => null, generateTrackingPixel: () => '' }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<object>()), logToolError: async () => undefined, recordToolSuccess: async () => undefined }));
const { GET } = await import('./route');

const NAICS = ['541512'];
const opp = (sourceId: string, agency: string) => ({
  rank: 1, sourceId, title: `${agency} support`, contractName: `${agency} support`, status: 'Expiring', marketMatchReason: 'NAICS 541512',
  agency, incumbent: 'Example Incumbent LLC', value: 5_000_000, window: '2026-06', displacementAngle: '', keyDates: [], competitiveLandscape: [], recommendedApproach: '',
});
const play = (playNumber: number, strategyName: string, sourceId?: string) => ({
  playNumber, strategyName, targetCompany: `Prime ${playNumber}`, whyTarget: [], whoToContact: [], suggestedOpener: `Opener ${playNumber}`, followUpMessage: '', ...(sourceId ? { sourceId } : {}),
});
const signal = (headline: string, sourceId?: string) => ({ headline, source: 'SAM.gov', implication: `About ${headline}`, actionRequired: false, ...(sourceId ? { sourceId } : {}) });
const OPPS = [opp('ed-1', 'Department of Education'), opp('va-1', 'Department of Veterans Affairs'), opp('ssa-1', 'Social Security Administration')];
/** As the templates are written today: no play or signal says which opportunity it is about. */
const PLAYS = [play(1, 'VA Records Partnership'), play(2, 'SSA Systems Partnership'), play(3, 'Education Data Partnership')];
const SIGNALS = [signal('VA modernization news'), signal('SSA modernization news'), signal('Education modernization news')];
const linked = <T extends object>(items: T[]) => items.map((i, n) => ({ ...i, sourceId: ['va-1', 'ssa-1', 'ed-1'][n] }));

const template = (over: Json = {}) => ({
  naics_profile_hash: hashNaicsProfile(NAICS), naics_profile: JSON.stringify(NAICS),
  briefing_content: { weekOf: '2026-01-12', opportunities: OPPS, teamingPlays: PLAYS, marketSignals: SIGNALS, calendar: [], ...over },
});
const CONFIRMED = { email: 'confirmed@example.com', naics_codes: NAICS, agencies: ['Department of Education', 'GSA'], agencies_source: 'user_confirmed' };
const UNCONFIRMED = { ...CONFIRMED, email: 'unconfirmed@example.com', agencies_source: null };

/** One Friday run. Returns what each customer was sent and what was logged for them. */
async function send(users: Json[], over?: Json) {
  h.users = users; h.templates = [template(over)];
  const res = await (await GET(new NextRequest('https://x/api/cron/send-weekly-fast'))).json();
  expect(res).toMatchObject({ briefingsSent: users.length, briefingsFailed: 0 });
  return users.map((u) => ({
    ...h.sent.find((m) => m.to === u.email)!,
    log: h.logged.find((r) => r.user_email === u.email)!.briefing_content as { opportunities: Json[]; teamingPlays: Json[]; marketSignals: Json[] },
  }));
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-09T07:00:00Z')); h.sent.length = 0; h.logged.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('weekly briefing: a confirmed agency list bounds plays and signals too', () => {
  it('teaming plays: only the one linked to a kept opportunity is emailed and logged', async () => {
    const [c] = await send([CONFIRMED], { linkedPlays: { rev: 1, plays: linked(PLAYS) } });
    expect(c.log.opportunities.map((o) => o.sourceId)).toEqual(['ed-1']);
    expect(c.html).toContain('Education Data Partnership');
    for (const out of ['VA Records Partnership', 'SSA Systems Partnership']) expect(c.html).not.toContain(out);
    expect(c.log.teamingPlays.map((p) => p.strategyName)).toEqual(['Education Data Partnership']);
  });

  it('an accepted id on a SHARED play or signal is only the model\'s claim: neither is emailed or logged', async () => {
    const claim = <T extends object>(items: T[]) => items.map((i) => ({ ...i, sourceId: 'ed-1' }));
    const [c] = await send([CONFIRMED], { teamingPlays: claim(PLAYS), marketSignals: claim(SIGNALS) });
    for (const body of [c.html, c.text]) expect(body).not.toMatch(/TEAMING PLAYS|Partnership|MARKET HIGHLIGHTS|modernization news/);
    expect(c.log).toMatchObject({ teamingPlays: [], marketSignals: [] });
  });

  it('malformed shared or linked plays never stop a confirmed customer\'s email', async () => {
    for (const bad of [{}, 'x', null, { plays: {} }]) {
      const [c] = await send([CONFIRMED], { teamingPlays: bad, linkedPlays: bad });
      expect(c.log.teamingPlays).toEqual([]);
      h.sent.length = 0; h.logged.length = 0;
    }
  });

  it('teaming plays with no link are left out, even one whose wording names a chosen agency, and the heading goes too', async () => {
    const [c] = await send([CONFIRMED]);
    expect(c.html).not.toMatch(/TEAMING PLAYS|Partnership/);
    expect(c.log.teamingPlays).toEqual([]);
    expect(c.html).toContain('Department of Education support');
  });

  it('market signals with no link are left out of the HTML, the text and the log, and the heading goes too', async () => {
    const [c] = await send([CONFIRMED]);
    for (const body of [c.html, c.text]) expect(body).not.toMatch(/MARKET HIGHLIGHTS|modernization news/);
    expect(c.log.marketSignals).toEqual([]);
  });

  it('a customer without a confirmed list still gets every play and signal, in the same run', async () => {
    const before = JSON.stringify(template());
    const [, u] = await send([CONFIRMED, UNCONFIRMED]);
    for (const p of PLAYS) expect(u.html).toContain(p.strategyName);
    for (const s of SIGNALS) { expect(u.html).toContain(s.headline); expect(u.text).toContain(s.headline); }
    expect(u.log).toMatchObject({ teamingPlays: PLAYS, marketSignals: SIGNALS });
    expect(u.log.opportunities).toHaveLength(3);
    // The template is shared by every customer in the run.
    expect(JSON.stringify(h.templates[0])).toBe(before);
  });

  it('the text email still has no teaming plays, for anyone', async () => {
    for (const m of await send([CONFIRMED, UNCONFIRMED], { linkedPlays: { rev: 1, plays: linked(PLAYS) } })) expect(m.text).not.toMatch(/teaming|Partnership/i);
  });

  it('without a confirmed list, an empty plays section looks as it did before', async () => {
    const [c, u] = await send([CONFIRMED, UNCONFIRMED], { teamingPlays: [] });
    expect(u.html).toContain('TEAMING PLAYS');
    expect(c.html).not.toContain('TEAMING PLAYS');
  });
});
