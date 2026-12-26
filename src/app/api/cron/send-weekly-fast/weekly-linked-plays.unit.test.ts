/**
 * A confirmed customer gets a teaming play only when it records an opportunity that passed their agency list. The REAL
 * generator writes the template and the REAL send route emails it; the model, database and sender are fakes. All
 * customers, companies and contracts here are invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Json = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { users: [] as Record<string, unknown>[], templates: [] as Record<string, unknown>[], sent: [] as { to: string; html: string; text: string }[], logged: [] as Record<string, unknown>[], prompts: [] as string[], failFor: '' };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async () => ({ error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'in', 'order', 'limit']) q[m] = () => q;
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
vi.mock('@/lib/briefings/angle-history', async (orig) => ({ ...(await orig<object>()), getRecentAngles: async () => [], persistAngles: async () => undefined }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<object>()), logToolError: async () => undefined, recordToolSuccess: async () => undefined }));

const AGENCIES = ['Department of Education', 'Department of Veterans Affairs', 'Social Security Administration'];
const HOLDERS = ['Example Learning LLC', 'Example Records LLC', 'Example Benefits LLC'];
const play = (strategyName: string, over: Json = {}) => ({ playNumber: 1, strategyName, targetCompany: 'Made Up Prime Inc', whyTarget: ['Holds the work'], whoToContact: ['BD Director'], suggestedOpener: `Opener for ${strategyName}`, followUpMessage: '', ...over });
/** One record in the prompt = that record's play. More than one = the shared plays, which name no opportunity. */
vi.mock('@/lib/briefings/delivery/llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async (_t: string, _s: string, prompt: string) => {
    h.prompts.push(prompt);
    const about = AGENCIES.filter((a) => prompt.includes(`"${a}"`));
    if (about.length > 1) return { text: JSON.stringify({ opportunities: [], teamingPlays: AGENCIES.map((a) => play(`Shared play, ${a}`)), marketSignals: [{ headline: 'Shared market news', source: 'x', implication: 'y', actionRequired: false }] }), provider: 'fake', model: 'fake' };
    if (about[0] === h.failFor) throw new Error('model down');
    // The model claims the wrong opportunity and company. Neither claim may be used.
    return { text: JSON.stringify(play(`Linked play, ${about[0]}`, { sourceId: 'ED-1' })), provider: 'fake', model: 'fake' };
  },
}));
const { generateWeeklyDeepDiveFromContracts } = await import('@/lib/briefings/delivery/weekly-briefing-generator');
const { wantedByConfirmedList } = await import('@/lib/briefings/delivery/linked-plays').catch(() => ({ wantedByConfirmedList: () => () => true }));
const { GET } = await import('./route');

const NAICS = ['541512'];
const contracts = ['ED-1', 'VA-1', 'SSA-1'].map((contractNumber, i) => ({
  contractNumber, contractName: `${contractNumber} systems support`, agency: AGENCIES[i], incumbent: HOLDERS[i], value: 5_000_000, naicsCode: '541512',
  expirationDate: '2027-05-01', daysUntilExpiration: 121, setAside: '', description: 'Systems support',
}));
const CONFIRMED = { email: 'confirmed@example.com', naics_codes: NAICS, agencies: ['Department of Education', 'Social Security Administration'], agencies_source: 'user_confirmed' };
const UNCONFIRMED = { ...CONFIRMED, email: 'unconfirmed@example.com', agencies_source: null };

const generate = (rows = contracts, lists: string[][] | null = [CONFIRMED.agencies]) =>
  generateWeeklyDeepDiveFromContracts(rows, undefined, { savedNaics: NAICS, naicsProfileHash: hashNaicsProfile(NAICS), ...(lists ? { wantsLinkedPlay: wantedByConfirmedList(lists) } : {}) });
async function send(users: Json[], content: unknown) {
  h.users = users; h.sent.length = 0; h.logged.length = 0;
  h.templates = [{ naics_profile_hash: hashNaicsProfile(NAICS), naics_profile: JSON.stringify(NAICS), briefing_content: content }];
  const res = await (await GET(new NextRequest('https://x/api/cron/send-weekly-fast'))).json();
  expect(res).toMatchObject({ briefingsSent: users.length, briefingsFailed: 0 });
  return users.map((u) => ({ ...h.sent.find((m) => m.to === u.email)!, log: h.logged.find((r) => r.user_email === u.email)!.briefing_content as { teamingPlays: Json[] } & Json }));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2027-01-01T07:00:00Z'));
  h.prompts.length = 0; h.failFor = '';
  vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('weekly briefing: a play that records its opportunity reaches a confirmed customer', () => {
  it('keeps the plays linked to opportunities on their list, in the email and the log, and no others', async () => {
    const [c] = await send([CONFIRMED], await generate());
    expect(c.html).toContain('TEAMING PLAYS');
    expect(c.html).toContain('Linked play, Department of Education');
    expect(c.html).toContain('Linked play, Social Security Administration');
    expect(c.html).not.toMatch(/Veterans|Shared play/);
    expect(c.log.teamingPlays.map((p) => [p.playNumber, p.sourceId, p.targetCompany])).toEqual([[1, 'ED-1', 'Example Learning LLC'], [2, 'SSA-1', 'Example Benefits LLC']]);
  });

  it('the id comes from the record the play was written from, not from the model', async () => {
    const t = await generate(contracts, [['Department of Veterans Affairs']]);
    expect(t.linkedPlays).toMatchObject([{ sourceId: 'VA-1', targetCompany: 'Example Records LLC' }]);
    const [c] = await send([CONFIRMED], t);
    expect(c.html).not.toMatch(/TEAMING PLAYS|Linked play/);
  });

  it('each linked play is written from one record, and only for opportunities a confirmed list accepts', async () => {
    await generate();
    expect(h.prompts).toHaveLength(3); // one shared, then Education and SSA
    expect(h.prompts.slice(1).every((p) => AGENCIES.filter((a) => p.includes(a)).length === 1)).toBe(true);
    expect(h.prompts.slice(1).join()).not.toContain('Veterans');
  });

  it('an unconfirmed customer gets the same email and log with or without linked plays', async () => {
    const plain = await generate(contracts, null);
    const shared = h.prompts[0];
    const withLinked = await generate();
    expect(withLinked.linkedPlays).toHaveLength(2);
    expect(h.prompts[1]).toBe(shared);
    const [a] = await send([UNCONFIRMED], plain);
    const [b] = await send([UNCONFIRMED], withLinked);
    expect(b).toEqual(a);
    expect(b.html).toContain('Shared play, Department of Veterans Affairs');
  });

  it('a failed model call, or a contract with no named holder, leaves out that play only', async () => {
    h.failFor = 'Department of Education';
    expect((await generate()).linkedPlays).toMatchObject([{ sourceId: 'SSA-1' }]);
    h.failFor = '';
    const masked = contracts.map((c, i) => (i === 0 ? { ...c, incumbent: 'MISCELLANEOUS FOREIGN AWARDEES' } : c));
    expect((await generate(masked)).linkedPlays).toMatchObject([{ sourceId: 'SSA-1' }]);
  });

  it('shows at most three plays', async () => {
    const many = [1, 2, 3, 4].map((n) => ({ ...contracts[0], contractNumber: `ED-${n}`, contractName: `ED-${n} systems support` }));
    const [c] = await send([CONFIRMED], await generate(many));
    expect(c.log.teamingPlays.map((p) => p.playNumber)).toEqual([1, 2, 3]);
  });
});
