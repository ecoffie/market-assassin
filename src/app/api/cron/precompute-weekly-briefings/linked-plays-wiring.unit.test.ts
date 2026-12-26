/** Linked plays are optional work: they may never delay, lose or fail a weekly template. Real job, invented data. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { events: [] as string[], templates: [] as Record<string, unknown>[], audience: (async () => []) as () => Promise<unknown[]>, readMs: 0, saveMs: 0, beforeSave: null as null | (() => void), sharedMs: 0, linked: 'ok' as 'ok' | 'hang', down: '', start: 0 };
});
const field = vi.hoisted(() => (r: Record<string, unknown>, c: string): unknown => {
  const v = c.split(/->>?/).reduce<unknown>((o, k) => (o as Record<string, unknown> | null | undefined)?.[k], r);
  return c.includes('->>') && v != null ? String(v) : v ?? null;
});
const at = (e: string) => h.events.push(`${e}@${Math.round((Date.now() - h.start) / 1000)}`);
const db = vi.hoisted(() => () => ({
  from: (table: string) => {
    const where: Record<string, unknown> = {};
    let patch: Record<string, unknown> | null = null;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'in', 'order', 'limit', 'abortSignal']) q[m] = () => q;
    let linkedRead = false;
    const pause = (ms: number) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
    q.select = (cols: string) => { linkedRead = cols.includes('generated_at'); return q; };
    q.eq = (c: string, v: unknown) => { where[c] = v; return q; };
    q.filter = (c: string, op: string, v: string) => { where[c] = op === 'is' ? null : v; return q; };
    q.update = (p: Record<string, unknown>) => { patch = p; return q; };
    q.upsert = async (row: Record<string, unknown>, opts?: { ignoreDuplicates?: boolean }) => {
      const i = h.templates.findIndex((r) => r.naics_profile_hash === row.naics_profile_hash && r.template_date === row.template_date);
      if (i >= 0 && opts?.ignoreDuplicates) { at('kept'); return { error: null }; }
      if (i >= 0) h.templates[i] = structuredClone(row); else h.templates.push(structuredClone(row));
      at('stored');
      return { error: null };
    };
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
      const run = async () => {
        if (table === 'user_notification_settings') return { data: [{ user_email: 'a@example.com', naics_codes: ['541512'], keywords: [], agencies: [] }], error: null };
        if (table !== 'briefing_templates') return { data: [], error: null };
        const match = () => h.templates.filter((r) => Object.entries(where).every(([c, v]) => field(r, c) === v));
        if (!patch) { await pause(linkedRead ? h.readMs : 0); return { data: structuredClone(match()), error: null }; }
        h.beforeSave?.();
        await pause(h.saveMs);
        const rows = match();
        rows.forEach((r) => Object.assign(r, structuredClone(patch)));
        if (rows.length) at('linked');
        return { data: null, count: rows.length, error: null };
      };
      return run().then(ok, no);
    };
    return q;
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: db }));
vi.mock('@/lib/supabase/server-clients', () => ({ getReadClient: db }));
vi.mock('@/lib/briefings/delivery/rollout', () => ({ fetchBriefingAudienceCandidates: () => h.audience() }));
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
    else { at('call'); if (h.linked === 'hang') await new Promise(() => undefined); if (h.down && prompt.includes(h.down)) throw new Error('down'); }
    return { text: JSON.stringify({ strategyName: 'A play', suggestedOpener: 'Hello' }), provider: 'fake', model: 'fake' };
  },
}));
const { GET, maxDuration } = await import('./route');
const { addLinkedPlays } = await import('@/lib/briefings/delivery/linked-plays');

const ED = { naics_codes: ['541512'], agencies: ['Department of Education'], agencies_source: 'user_confirmed', email: 'a@example.com' };
const people = (...rows: object[]) => async () => rows;
let ended = 0;
const run = async () => {
  h.start = Date.now();
  const res = GET(new NextRequest('https://x/api/cron/precompute-weekly-briefings')).then((r) => { ended = (Date.now() - h.start) / 1000; return r; });
  await vi.runAllTimersAsync();
  return (await res).json();
};
const plays = () => (h.templates[0].briefing_content as { linkedPlays?: { plays: Array<{ sourceId: string }> } }).linkedPlays?.plays.map((p) => p.sourceId);
const WEEK = '2027-01-04';
/** A stored template with no linked plays yet. */
const runWithoutPlays = async () => {
  h.templates.length = 0; h.beforeSave = null; h.audience = people();
  await run();
  expect(h.templates[0].template_date).toBe(WEEK);
  h.events.length = 0; h.audience = people(ED);
};

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-31T20:00:00Z'));
  h.events.length = 0; h.templates.length = 0; h.sharedMs = 0; h.readMs = 0; h.saveMs = 0; h.beforeSave = null; h.linked = 'ok'; h.down = ''; h.audience = people(ED);
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('stores the template and reports the run before the first linked call', async () => {
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 1, waiting: 0 } });
  expect(plays()).toEqual(['ED-1']);
  expect(h.events.map((e) => e.split('@')[0])).toEqual(['stored', 'reported success', 'call', 'linked']);
});

it('late and hanging: the template is stored on time and the run ends inside the platform limit', async () => {
  h.sharedMs = 245_000; h.linked = 'hang';
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 0, waiting: 1 } });
  expect(h.events[0]).toBe('stored@245');
  expect(ended).toBeLessThanOrEqual(270);
  expect(maxDuration).toBe(300);
});

it('with too little time left it makes no linked call, and the next run finishes the job', async () => {
  h.sharedMs = 266_000;
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 0, waiting: null } });
  expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
  expect(await run()).toMatchObject({ message: 'All weekly templates already generated', linkedPlays: { updated: 1, waiting: 0 } });
  expect(plays()).toEqual(['ED-1']);
  h.events.length = 0;
  await run(); // already linked: nothing to do
  expect(h.events).toEqual(['reported success@0']);
});

it('slow database work is bounded too: the run never passes 270 seconds because of linked plays', async () => {
  h.sharedMs = 250_000; h.readMs = 9_000; h.audience = async () => { await new Promise((r) => setTimeout(r, 9_000)); return [ED]; };
  await run();
  expect(ended).toBeLessThanOrEqual(270);
  // A save that hangs is abandoned at the deadline.
  h.templates.length = 0; h.sharedMs = 200_000; h.readMs = 0; h.audience = people(ED); h.saveMs = 100_000;
  expect(await run()).toMatchObject({ templatesGenerated: 1, linkedPlays: { updated: 0 } });
  expect(ended).toBeLessThanOrEqual(270);
});

it('past the deadline it does not even read', async () => {
  h.sharedMs = 289_000; h.audience = vi.fn(people(ED));
  await run();
  expect(h.audience).not.toHaveBeenCalled();
  expect(ended).toBeLessThan(291); // the template itself took 289, and the job pauses 1 second after it
});

it('two overlapping runs: the first to save wins, and the other reports no update', async () => {
  await runWithoutPlays();
  h.saveMs = 10;
  const both = Promise.all([addLinkedPlays(db() as never, WEEK, Date.now() + 200_000), addLinkedPlays(db() as never, WEEK, Date.now() + 200_000)]);
  await vi.runAllTimersAsync();
  expect((await both).map((r) => r.updated).sort()).toEqual([0, 1]);
  expect(h.events.filter((e) => e.startsWith('linked'))).toHaveLength(1);
});

it('a play that failed is written by the next run, and the ones already saved are kept', async () => {
  h.audience = people({ ...ED, agencies: ['Department of Education', 'Department of Veterans Affairs'] });
  h.down = 'Veterans';
  expect(await run()).toMatchObject({ linkedPlays: { updated: 1, waiting: 1 } });
  expect(plays()).toEqual(['ED-1']);
  h.down = '';
  h.events.length = 0;
  expect(await run()).toMatchObject({ linkedPlays: { updated: 1, waiting: 0 } });
  expect(plays()).toEqual(['ED-1', 'VA-1']);
  expect(h.events.filter((e) => e.startsWith('call'))).toHaveLength(1); // only the missing one
});

it('two overlapping runs filling in a missing play: the first wins, nothing is lost', async () => {
  h.audience = people({ ...ED, agencies: ['Department of Education', 'Department of Veterans Affairs'] });
  h.down = 'Veterans';
  await run();
  h.down = ''; h.saveMs = 10; h.events.length = 0;
  const both = Promise.all([addLinkedPlays(db() as never, WEEK, Date.now() + 200_000), addLinkedPlays(db() as never, WEEK, Date.now() + 200_000)]);
  await vi.runAllTimersAsync();
  expect((await both).map((r) => r.updated).sort()).toEqual([0, 1]);
  expect(plays()).toEqual(['ED-1', 'VA-1']);
});

it('a template rewritten after it was read is never replaced, even with the same time and duration', async () => {
  for (const change of [{ generated_at: 'later' }, {}]) {
    await runWithoutPlays();
    h.beforeSave = () => Object.assign(h.templates[0], change, { briefing_content: { ...(h.templates[0].briefing_content as object), templateId: 'another', rewritten: true } });
    const done = addLinkedPlays(db() as never, WEEK, Date.now() + 200_000);
    await vi.runAllTimersAsync();
    expect(await done).toMatchObject({ updated: 0 });
    expect(h.templates[0].briefing_content).toMatchObject({ rewritten: true });
    expect(plays()).toBeUndefined();
  }
});

it('two overlapping jobs: the late one keeps the stored template and its linked plays', async () => {
  h.start = Date.now(); h.sharedMs = 1_000;
  const first = GET(new NextRequest('https://x/api/cron/precompute-weekly-briefings'));
  await vi.advanceTimersByTimeAsync(10);
  h.sharedMs = 265_000; // the second has read "no template yet" and is still writing its own
  const second = GET(new NextRequest('https://x/api/cron/precompute-weekly-briefings'));
  await vi.runAllTimersAsync();
  await Promise.all([first, second]);
  expect(h.events.map((e) => e.split('@')[0])).toContain('kept');
  expect(h.templates).toHaveLength(1);
  expect(plays()).toEqual(['ED-1']);
});

it('an internal test account causes no calls', async () => {
  vi.stubEnv('INTERNAL_TEST_EMAILS', 'qa@example.com');
  h.audience = people({ ...ED, email: 'qa@example.com' });
  await run();
  expect(plays()).toBeUndefined();
  expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
});

it('a failed, hanging or empty audience read never touches the template or the result', async () => {
  const reads = [async () => { throw new Error('network'); }, () => new Promise<never>(() => undefined), people(), people({ ...ED, agencies_source: null })];
  for (const read of reads) {
    h.templates.length = 0; h.events.length = 0;
    const spy = vi.fn(read); h.audience = spy;
    expect(await run()).toMatchObject({ success: true, templatesGenerated: 1, templatesFailed: 0 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(plays()).toBeUndefined();
    expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
  }
});

it('a confirmed customer in an unrelated industry causes no calls', async () => {
  h.audience = people({ ...ED, naics_codes: ['236220'] });
  await run();
  expect(plays()).toBeUndefined();
  expect(h.events.some((e) => e.startsWith('call'))).toBe(false);
});
