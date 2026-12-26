/**
 * A confirmed customer gets a teaming play only when our code recorded an opportunity that passed their agency list.
 * The REAL template job builds and stores the template and the REAL send route emails it. The model, database and sender
 * are fakes. All customers, companies and contracts here are invented.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Json = Record<string, unknown>;
type Sent = { to: string; subject: string; html: string; text: string };
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return {
    users: [] as Record<string, unknown>[], templates: [] as Record<string, unknown>[], sent: [] as Sent[], logged: [] as Record<string, unknown>[],
    contracts: [] as object[], prompts: [] as string[], failFor: '',
  };
});
const at = vi.hoisted(() => (r: Record<string, unknown>, c: string): unknown => {
  const v = c.split(/->>?/).reduce<unknown>((o, k) => (o as Record<string, unknown> | null | undefined)?.[k], r);
  return c.includes('->>') && v != null ? String(v) : v ?? null;
});
/** A small stateful table store: filters, upserts and updates really apply. */
const db = vi.hoisted(() => () => ({
  rpc: async () => ({ error: null }),
  from: (table: string) => {
    const where: Array<[string, unknown]> = [];
    let patch: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'order', 'limit', 'range', 'abortSignal']) q[m] = () => q;
    q.eq = (c: string, v: unknown) => { where.push([c, v]); return q; };
    q.filter = (c: string, op: string, v: string) => { where.push([c, op === 'is' ? null : v]); return q; };
    q.update = (p: Record<string, unknown>) => { patch = p; return q; };
    q.upsert = async (row: Record<string, unknown>) => { (table === 'briefing_log' ? h.logged : h.templates).push(structuredClone(row)); return { error: null }; };
    q.then = (ok: (v: unknown) => unknown) => {
      const rows = (table === 'briefing_templates' ? h.templates : table === 'user_notification_settings' ? h.users : []).filter((r) => where.every(([c, v]) => at(r, c) === (v ?? null)));
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return Promise.resolve({ data: structuredClone(rows), count: rows.length, error: null }).then(ok);
    };
    return q;
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: db }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: db }));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async () => undefined }));
vi.mock('@/lib/briefings/pipelines/sam-gov', () => ({ fetchSamOpportunityNoticeSummaryFromCache: async () => ({ complete: true, totalMatched: 0 }) }));
vi.mock('@/lib/briefings/weekly-contracts', () => ({ fetchContractsForProfile: async () => h.contracts }));
vi.mock('@/lib/briefings/angle-history', async (orig) => ({ ...(await orig<object>()), getRecentAngles: async () => [], persistAngles: async () => undefined }));
/** The job and the send read the same audience. `extra_naics` stands for codes that exist only in it, not in saved settings. */
const audience = vi.hoisted(() => () => h.users.map((u) => ({ ...u, email: u.user_email, naics_codes: [...(u.naics_codes as string[]), ...((u.extra_naics as string[]) ?? [])] })));
vi.mock('@/lib/briefings/delivery/rollout', () => ({
  fetchBriefingAudienceCandidates: async () => audience(),
  resolveBriefingAudience: async () => ({ users: audience(), activeCohort: null }), recordBriefingProgramDelivery: async () => undefined,
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: async (m: Sent) => { h.sent.push(m); } }));
vi.mock('@/lib/engagement', () => ({ createEmailTrackingToken: async () => null, generateTrackingPixel: () => '' }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<object>()), logToolError: async () => undefined, recordToolSuccess: async () => undefined }));

const AGENCIES = ['Department of Education', 'Department of Veterans Affairs', 'Social Security Administration'];
const HOLDERS = ['Example Learning LLC', 'Example Records LLC', 'Example Benefits LLC'];
const play = (strategyName: string) => ({ playNumber: 1, strategyName, targetCompany: 'Made Up Prime Inc', whyTarget: ['Holds the work'], whoToContact: ['BD Director'], suggestedOpener: `Opener for ${strategyName}`, followUpMessage: '' });
/** One record in the prompt = that record's play. More than one = the shared plays. */
vi.mock('@/lib/briefings/delivery/llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async (_t: string, _s: string, prompt: string) => {
    h.prompts.push(prompt);
    const reply = (v: unknown) => ({ text: JSON.stringify(v), provider: 'fake', model: 'fake' });
    if (prompt.includes('GROUNDED OPPORTUNITIES')) return reply({ opportunities: [], teamingPlays: AGENCIES.map((a) => play(`Shared play, ${a}`)), marketSignals: [{ headline: 'Shared market news', source: 'x', implication: 'y', actionRequired: false }] });
    const about = AGENCIES.find((a) => prompt.includes(`"${a}"`))!;
    if (about === h.failFor) throw new Error('model down');
    // The model claims the wrong opportunity and company. Neither claim may be used.
    return reply({ ...play(`Linked play, ${about}`), sourceId: 'ED-1' });
  },
}));
const job = (await import('@/app/api/cron/precompute-weekly-briefings/route')).GET;
const sendRoute = (await import('./route')).GET;

const contract = (contractNumber: string, i: number) => ({
  contractNumber, contractName: `${contractNumber} systems support`, agency: AGENCIES[i], incumbent: HOLDERS[i], value: 5_000_000, naicsCode: '541512',
  expirationDate: '2027-05-01', daysUntilExpiration: 121, setAside: '', description: 'Systems support',
});
const user = (user_email: string, over: Json = {}) => ({ user_email, naics_codes: ['541512'], keywords: [], agencies: ['Department of Education', 'Social Security Administration'], agencies_source: 'user_confirmed', is_active: true, briefings_enabled: true, ...over });
const CONFIRMED = user('confirmed@example.com');
const UNCONFIRMED = user('unconfirmed@example.com', { agencies_source: null });

/** Thursday's job, then Friday's send. */
async function week(users: Json[]) {
  h.users = users; h.templates.length = 0; h.sent.length = 0; h.logged.length = 0; h.prompts.length = 0;
  vi.setSystemTime(new Date('2026-12-31T20:00:00Z'));
  const built = job(new NextRequest('https://x/api/cron/precompute-weekly-briefings'));
  await vi.runAllTimersAsync();
  const result = await (await built).json();
  expect(result).toMatchObject({ success: true, templatesFailed: 0 });
  vi.setSystemTime(new Date('2027-01-01T07:00:00Z'));
  expect(await (await sendRoute(new NextRequest('https://x/api/cron/send-weekly-fast'))).json()).toMatchObject({ briefingsSent: users.length, briefingsFailed: 0 });
  return { result, mail: users.map((u) => ({ ...h.sent.find((m) => m.to === u.user_email)!, log: h.logged.find((r) => r.user_email === u.user_email)!.briefing_content as { teamingPlays: Json[] } & Json })) };
}

beforeEach(() => {
  vi.useFakeTimers(); h.failFor = ''; h.contracts = ['ED-1', 'VA-1', 'SSA-1'].map(contract);
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('a confirmed customer gets the plays linked to opportunities on their list, in the email and the log, and no others', async () => {
  const { mail: [c] } = await week([CONFIRMED]);
  expect(c.html).toContain('TEAMING PLAYS');
  expect(c.html).toContain('Linked play, Department of Education');
  expect(c.html).toContain('Linked play, Social Security Administration');
  expect(c.html).not.toMatch(/Veterans|Shared|Made Up Prime/);
  // The model said every play was about ED-1. The id and company come from the record each was written from.
  expect(c.log.teamingPlays.map((p) => [p.playNumber, p.sourceId, p.targetCompany])).toEqual([[1, 'ED-1', 'Example Learning LLC'], [2, 'SSA-1', 'Example Benefits LLC']]);
  expect(h.templates[0].briefing_content).toHaveProperty('templateId');
  for (const k of ['linkedPlays', 'templateId']) expect(c.log).not.toHaveProperty(k);
});

it('each linked play is written from one record, and only for opportunities a confirmed list accepts', async () => {
  await week([CONFIRMED]);
  expect(h.prompts).toHaveLength(3); // one shared, then Education and SSA
  expect(h.prompts.slice(1).every((p) => AGENCIES.filter((a) => p.includes(a)).length === 1)).toBe(true);
  expect(h.prompts.slice(1).join()).not.toContain('Veterans');
});

it('an unconfirmed customer gets the same email and log whether or not the template has linked plays', async () => {
  const { mail: [alone] } = await week([UNCONFIRMED]);
  expect(h.templates[0].briefing_content).not.toHaveProperty('linkedPlays');
  const { mail: [, together] } = await week([CONFIRMED, UNCONFIRMED]);
  expect(h.templates[0].briefing_content).toHaveProperty('linkedPlays');
  expect(together).toEqual(alone);
  for (const k of ['linkedPlays', 'templateId']) expect(together.log).not.toHaveProperty(k);
  expect(together.html).toContain('Shared play, Department of Veterans Affairs');
});

it('a failed model call, or a contract with no real holder, leaves out that play only', async () => {
  h.failFor = 'Department of Education';
  expect((await week([CONFIRMED])).mail[0].log.teamingPlays.map((p) => p.sourceId)).toEqual(['SSA-1']);
  h.failFor = '';
  for (const incumbent of ['MISCELLANEOUS FOREIGN AWARDEES', 'Unknown']) {
    h.contracts = [{ ...contract('ED-1', 0), incumbent }, contract('SSA-1', 2)];
    expect((await week([CONFIRMED])).mail[0].log.teamingPlays.map((p) => p.sourceId)).toEqual(['SSA-1']);
  }
});

it('shows at most three plays', async () => {
  h.contracts = [1, 2, 3, 4].map((n) => contract(`ED-${n}`, 0));
  expect((await week([CONFIRMED])).mail[0].log.teamingPlays.map((p) => p.playNumber)).toEqual([1, 2, 3]);
});

it('a customer matched through codes only the send\'s audience knows still gets their plays', async () => {
  // Nothing in their saved codes; the audience adds 541511, which reaches the 541512 template by prefix.
  const c = user('confirmed@example.com', { naics_codes: [], extra_naics: ['541511'] });
  const { mail } = await week([UNCONFIRMED, c]);
  expect(mail[1].log.teamingPlays.map((p) => p.sourceId)).toEqual(['ED-1', 'SSA-1']);
});
