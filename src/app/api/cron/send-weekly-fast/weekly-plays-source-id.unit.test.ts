/**
 * A customer with a confirmed agency list got no teaming plays or market signals, because the generator never recorded
 * which opportunity each one is about. This runs the REAL generator, then the REAL send route on the template it made.
 * Only the model is faked, and it does what a model does: it returns a `sourceId` only when the prompt asks for one.
 * The customers and companies here are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Json = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { users: [] as Record<string, unknown>[], templates: [] as Record<string, unknown>[], sent: [] as { to: string; html: string; text: string }[], prompts: [] as string[] };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in']) q[m] = () => q;
      q.upsert = async () => ({ error: null });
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

/** The id the model would copy for each item. `undefined` = it left the id out; MADE-UP-1 is on no opportunity. */
const PLAYS: Array<[string, string | undefined]> = [
  ['Education Data Partnership', 'EDU0001'], ['VA Records Partnership', 'VA0001'],
  ['Department of Education Unlinked Partnership', undefined], ['Education Invented Partnership', 'MADE-UP-1'],
];
const SIGNALS: Array<[string, string | undefined]> = [
  ['Education modernization news', 'EDU0001'], ['VA modernization news', 'VA0001'], ['Education unlinked news', undefined], ['Education invented news', 'MADE-UP-1'],
];
vi.mock('@/lib/briefings/delivery/llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async (_job: string, _system: string, prompt: string) => {
    h.prompts.push(prompt);
    const asked = (section: string) => new RegExp(`"${section}" -.*\\bsourceId\\b`).test(prompt);
    const id = (section: string, sourceId?: string) => (sourceId && asked(section) ? { sourceId } : {});
    return {
      provider: 'fake', model: 'fake',
      text: JSON.stringify({
        opportunities: [],
        teamingPlays: PLAYS.map(([strategyName, sourceId], i) => ({ playNumber: i + 1, strategyName, targetCompany: `Prime ${i + 1}`, whyTarget: ['Fit'], whoToContact: ['BD'], suggestedOpener: 'Hello', followUpMessage: 'Again', ...id('teamingPlays', sourceId) })),
        marketSignals: SIGNALS.map(([headline, sourceId]) => ({ headline, source: 'News', implication: `About ${headline}`, actionRequired: false, ...id('marketSignals', sourceId) })),
      }),
    };
  },
}));
const { generateWeeklyDeepDiveFromContracts } = await import('@/lib/briefings/delivery/weekly-briefing-generator');
const { GET } = await import('./route');

const NAICS = ['541512'];
const contract = (contractNumber: string, agency: string) => ({
  contractNumber, contractName: `${agency} systems support`, agency, incumbent: 'Example Incumbent LLC', value: 5_000_000, naicsCode: '541512',
  expirationDate: '2026-06-30', daysUntilExpiration: 172, setAside: '', description: 'Systems support',
});
const CONTRACTS = [contract('EDU0001', 'Department of Education'), contract('VA0001', 'Department of Veterans Affairs')];
const NOTICES = { totalMatched: 12, sourcesSought: 2, preSol: 0, rfp: 1, rfq: 0, combined: 0 } as Parameters<typeof generateWeeklyDeepDiveFromContracts>[1];
const CIVILIAN = { email: 'civilian@example.com', naics_codes: NAICS, agencies: ['Department of Education', 'GSA'], agencies_source: 'user_confirmed' };
const UNCONFIRMED = { ...CIVILIAN, email: 'unconfirmed@example.com', agencies_source: null };

const generate = () => generateWeeklyDeepDiveFromContracts(CONTRACTS, NOTICES, { savedNaics: NAICS });
/** Generate Thursday's template, then run Friday's send on it. */
async function thursdayThenFriday(users: Json[]) {
  h.users = users;
  h.templates = [{ naics_profile_hash: hashNaicsProfile(NAICS), naics_profile: JSON.stringify(NAICS), briefing_content: await generate() }];
  const res = await (await GET(new NextRequest('https://x/api/cron/send-weekly-fast'))).json();
  expect(res).toMatchObject({ briefingsSent: users.length, briefingsFailed: 0 });
  return users.map((u) => h.sent.find((m) => m.to === u.email)!);
}
/** The market-wide counts the generator writes itself from NOTICES. They have no sourceId. */
const COUNTS = ['12 matched active SAM notices', '2 Sources Sought / RFI notices are open', '1 active solicitation-stage notices'];
const shown = (items: Array<[string, unknown]>, html: string) => items.map(([name]) => name).filter((name) => html.includes(name));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-09T07:00:00Z'));
  h.sent.length = 0; h.prompts.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('weekly briefing: generated plays and signals name the opportunity they are about', () => {
  it('confirmed civilian-only customer: the play for one of their opportunities is kept, the VA play is dropped', async () => {
    const [m] = await thursdayThenFriday([CIVILIAN]);
    expect(m.html).toContain('Department of Education systems support');
    expect(shown(PLAYS, m.html)).toEqual(['Education Data Partnership']);
  });

  it('confirmed civilian-only customer: the same for market signals, in the HTML and the text', async () => {
    const [m] = await thursdayThenFriday([CIVILIAN]);
    for (const body of [m.html, m.text]) expect(shown(SIGNALS, body)).toEqual(['Education modernization news']);
  });

  it('customer without a confirmed list: still gets every play and signal in the template, VA included', async () => {
    const [m] = await thursdayThenFriday([UNCONFIRMED]);
    expect(shown(PLAYS, m.html)).toEqual(expect.arrayContaining(['Education Data Partnership', 'VA Records Partnership']));
    expect(shown(SIGNALS, m.html)).toEqual(expect.arrayContaining(['Education modernization news', 'VA modernization news']));
  });

  it('SAM notice counts: a customer without a confirmed list keeps them, a confirmed customer in the same run does not', async () => {
    const [confirmed, unconfirmed] = await thursdayThenFriday([CIVILIAN, UNCONFIRMED]);
    for (const body of [unconfirmed.html, unconfirmed.text]) for (const count of COUNTS) expect(body).toContain(count);
    for (const body of [confirmed.html, confirmed.text]) for (const count of COUNTS) expect(body).not.toContain(count);
    expect(shown(SIGNALS, confirmed.html)).toEqual(['Education modernization news']);
  });
});
