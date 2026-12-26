/** Linked plays are optional work: they may never delay, lose or fail a weekly template. Real job, invented data. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { events: [] as string[], templates: [] as Record<string, unknown>[], confirmed: (async () => ({ data: [], error: null })) as () => Promise<unknown>, sharedMs: 0, linked: 'ok' as 'ok' | 'hang', start: 0 };
});
const at = (e: string) => h.events.push(`${e}@${Math.round((Date.now() - h.start) / 1000)}`);
const db = vi.hoisted(() => () => ({
  from: (table: string) => {
    const where: Record<string, unknown> = {};
    let patch: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'order', 'limit', 'abortSignal']) q[m] = () => q;
    q.eq = (c: string, v: unknown) => { where[c] = v; return q; };
    q.update = (p: Record<string, unknown>) => { patch = p; return q; };
    q.upsert = async (row: Record<string, unknown>) => { h.templates.push(structuredClone(row)); at('stored'); return { error: null }; };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
      if (table === 'user_notification_settings') {
        return (where.agencies_source ? h.confirmed() : Promise.resolve({ data: [{ user_email: 'a@example.com', naics_codes: ['541512'], keywords: [], agencies: [] }], error: null })).then(ok, no);
      }
      const rows = table === 'briefing_templates' ? h.templates.filter((r) => Object.entries(where).every(([c, v]) => r[c] === v)) : [];
      if (patch) { rows.forEach((r) => Object.assign(r, patch)); at('linked'); }
      return Promise.resolve({ data: structuredClone(rows), error: null }).then(ok, no);
    };
    return q;
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: db }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: db }));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: async (_j: string, o: string) => { at(`reported ${o}`); } }));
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
  generateBriefingJson: async (_t: string, _s: string, prompt: string) => {
    const shared = prompt.includes('GROUNDED OPPORTUNITIES');
    if (shared) await new Promise((r) => setTimeout(r, h.sharedMs));
    else { at('call'); if (h.linked === 'hang') await new Promise(() => undefined); }
    return { text: JSON.stringify({ strategyName: 'A play', suggestedOpener: 'Hello' }), provider: 'fake', model: 'fake' };
  },
}));
const { GET, maxDuration } = await import('./route');

const ED = { naics_codes: ['541512'], agencies: ['Department of Education'] };
const confirmed = (...rows: object[]) => async () => ({ data: rows, error: null });
const run = async () => {
  h.start = Date.now();
  const res = GET(new NextRequest('https://x/api/cron/precompute-weekly-briefings'));
  await vi.runAllTimersAsync();
  return (await res).json();
};
const plays = () => (h.templates[0].briefing_content as { linkedPlays?: Array<{ sourceId: string }> }).linkedPlays?.map((p) => p.sourceId);

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-31T20:00:00Z'));
  h.events.length = 0; h.templates.length = 0; h.sharedMs = 0; h.linked = 'ok'; h.confirmed = confirmed(ED);
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('stores the template and reports the run before the first linked call', async () => {
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 1, waiting: 0 } });
  expect(plays()).toEqual(['ED-1']);
  expect(h.events.map((e) => e.split('@')[0])).toEqual(['stored', 'reported success', 'call', 'linked']);
});

it('late and hanging: the template is stored on time and the run ends inside the platform limit', async () => {
  h.sharedMs = 245_000; h.linked = 'hang';
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 0, waiting: 1 } });
  expect(h.events[0]).toBe('stored@245');
  expect((Date.now() - h.start) / 1000).toBeLessThanOrEqual(270);
  expect(maxDuration).toBe(300);
});

it('with too little time left it makes no linked call, and the next run finishes the job', async () => {
  h.sharedMs = 266_000;
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 0, waiting: 1 } });
  expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
  expect(await run()).toMatchObject({ message: 'All weekly templates already generated', linkedPlays: { updated: 1, waiting: 0 } });
  expect(plays()).toEqual(['ED-1']);
  h.events.length = 0;
  await run(); // already linked: nothing to do
  expect(h.events).toEqual(['reported success@0']);
});

it('a failed, thrown or empty read of the confirmed customers never touches the template or the result', async () => {
  const reads = [async () => ({ data: null, error: { message: 'column missing' } }), async () => { throw new Error('network'); }, confirmed()];
  for (const read of reads) {
    h.templates.length = 0; h.events.length = 0;
    const spy = vi.fn(read); h.confirmed = spy;
    expect(await run()).toMatchObject({ success: true, templatesGenerated: 1, templatesFailed: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(plays()).toBeUndefined();
    expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
  }
});

it('a confirmed customer in an unrelated industry causes no calls', async () => {
  h.confirmed = confirmed({ ...ED, naics_codes: ['236220'] });
  await run();
  expect(plays()).toBeUndefined();
  expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
});
