/** The weekly template job writes linked plays for confirmed agency lists only. Real route and generator, invented data. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { confirmed: [] as object[], confirmedError: null as null | { message: string }, saved: [] as Record<string, unknown>[], calls: 0 };
});
const db = vi.hoisted(() => () => ({
  from: (table: string) => {
    let source: unknown;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'order', 'limit']) q[m] = () => q;
    q.eq = (col: string, v: unknown) => { if (col === 'agencies_source') source = v; return q; };
    q.upsert = async (row: Record<string, unknown>) => { h.saved.push(row); return { error: null }; };
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve(
      table !== 'user_notification_settings' ? { data: [], error: null }
        : source === 'user_confirmed' ? { data: h.confirmedError ? null : h.confirmed, error: h.confirmedError }
          : { data: [{ user_email: 'a@example.com', naics_codes: ['541512'], keywords: [], agencies: [] }], error: null },
    ).then(ok);
    return q;
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: db }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: db }));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async () => undefined }));
vi.mock('@/lib/briefings/pipelines/sam-gov', () => ({ fetchSamOpportunityNoticeSummaryFromCache: async () => ({ complete: true, totalMatched: 0 }) }));
vi.mock('@/lib/briefings/angle-history', async (orig) => ({ ...(await orig<object>()), getRecentAngles: async () => [], persistAngles: async () => undefined }));
vi.mock('@/lib/briefings/weekly-contracts', () => ({
  fetchContractsForProfile: async () => [['ED-1', 'Department of Education'], ['VA-1', 'Department of Veterans Affairs']].map(([contractNumber, agency]) => ({
    contractNumber, contractName: `${contractNumber} systems support`, agency, incumbent: 'Example Holder LLC', value: 1_000_000, naicsCode: '541512',
    expirationDate: '2027-05-01', daysUntilExpiration: 121, setAside: '', description: '',
  })),
}));
vi.mock('@/lib/briefings/delivery/llm-router', async (orig) => ({
  ...(await orig<object>()),
  generateBriefingJson: async () => { h.calls++; return { text: JSON.stringify({ strategyName: 'A play', suggestedOpener: 'Hello' }), provider: 'fake', model: 'fake' }; },
}));
const { GET } = await import('./route');

/** Runs the job past its 1-second pause and returns the template it stored. */
async function run() {
  const res = GET(new NextRequest('https://x/api/cron/precompute-weekly-briefings'));
  await vi.runAllTimersAsync();
  expect(await (await res).json()).toMatchObject({ success: true, templatesGenerated: 1, templatesFailed: 0 });
  return h.saved[0].briefing_content as { linkedPlays?: Array<{ sourceId: string }> };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-31T20:00:00Z'));
  h.saved.length = 0; h.calls = 0; h.confirmedError = null;
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('stores a play for each opportunity a confirmed list accepts', async () => {
  h.confirmed = [{ agencies: ['Department of Education'] }, { agencies: null }];
  expect((await run()).linkedPlays?.map((p) => p.sourceId)).toEqual(['ED-1']);
  expect(h.calls).toBe(2);
});

it('with no confirmed list there is no extra model call and no new field', async () => {
  h.confirmed = [];
  expect(await run()).not.toHaveProperty('linkedPlays');
  expect(h.calls).toBe(1);
});

it('a failed read of the confirmed lists costs the linked plays, never the template', async () => {
  h.confirmedError = { message: 'column missing' };
  expect(await run()).not.toHaveProperty('linkedPlays');
});
