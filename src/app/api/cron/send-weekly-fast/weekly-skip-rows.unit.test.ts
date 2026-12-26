/**
 * A paying customer could miss the weekly briefing with nothing written down (2026-12-26): no NAICS on the profile, no
 * template, or a template with nothing left in it. This runs the REAL send route against a small in-memory
 * briefing_log, so the row, the dedup read and a later run in the same week are all real. Every customer is invented.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake';
  return { users: [] as Row[], templates: [] as Row[], log: new Map<string, Row>(), emails: [] as string[], retries: [] as Row[], toolErrors: [] as Row[], writeFails: '' as '' | 'error' | 'throw' };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    rpc: async (fn: string, args: Row) => { h.retries.push({ fn, ...args }); return { error: null }; },
    from: (table: string) => {
      const keep: ((r: Row) => boolean)[] = [];
      const q: Row = { select: () => q };
      q.eq = (c: string, v: unknown) => { keep.push((r) => r[c] === v); return q; };
      q.in = (c: string, v: unknown[]) => { keep.push((r) => v.includes(r[c])); return q; };
      q.upsert = async (row: Row) => {
        if (h.writeFails && row.delivery_status !== 'sent') { if (h.writeFails === 'throw') throw new Error('socket closed'); return { error: { message: 'write refused' } }; }
        const key = [row.user_email, row.briefing_date, row.briefing_type].join('|');
        h.log.set(key, { ...h.log.get(key), ...row });
        return { error: null };
      };
      q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === 'briefing_templates' ? h.templates : [...h.log.values()].filter((r) => keep.every((k) => k(r))), error: null }).then(ok);
      return q;
    },
  }),
}));
vi.mock('@/lib/cron/cron-request-auth', () => ({ authorizeCronRequest: async () => ({ ok: true }) }));
vi.mock('@/lib/briefings/delivery/rollout', () => ({
  resolveBriefingAudience: async () => ({ users: h.users, activeCohort: null }), recordBriefingProgramDelivery: async () => undefined,
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: async (m: { to: string }) => { h.emails.push(m.to); } }));
vi.mock('@/lib/engagement', () => ({ createEmailTrackingToken: async () => null, generateTrackingPixel: () => '' }));
vi.mock('@/lib/tool-errors', async (orig) => ({ ...(await orig<object>()), logToolError: async (e: Row) => { h.toolErrors.push(e); }, recordToolSuccess: async () => undefined }));
const { GET } = await import('./route');

const WEEK = '2026-01-12'; // the Monday this Friday's run is filed under
const NAICS = ['541512'], EMPTY = ['236220'], NO_CONTENT = ['561720'], UNMATCHED = ['111110'];
const opp = { rank: 1, sourceId: 'ed-1', title: 'Education support', contractName: 'Education support', status: 'Expiring', marketMatchReason: 'NAICS 541512', agency: 'Department of Education', incumbent: 'Example Incumbent LLC', value: 5_000_000, window: '2026-06', displacementAngle: '', keyDates: [], competitiveLandscape: [], recommendedApproach: '' };
const template = (naics: string[], content: unknown) => ({ template_date: WEEK, briefing_type: 'weekly', naics_profile_hash: hashNaicsProfile(naics), naics_profile: JSON.stringify(naics), briefing_content: content });
const content = (opportunities: unknown[]) => ({ weekOf: WEEK, opportunities, teamingPlays: [], marketSignals: [], calendar: [] });
const user = (name: string, naics_codes: string[], extra: Row = {}) => ({ email: `${name}@example.com`, naics_codes, agencies: [], agencies_source: null, ...extra });

const run = async (query = '') => (await GET(new NextRequest(`https://x/api/cron/send-weekly-fast${query}`))).json();
const rowOf = (name: string) => h.log.get(`${name}@example.com|${WEEK}|weekly`);
const skipped = (reason: string) => ({ delivery_status: 'skipped', error_message: reason, email_sent_at: null, items_count: 0 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-09T07:00:00Z'));
  h.log.clear(); h.emails.length = 0; h.retries.length = 0; h.toolErrors.length = 0; h.writeFails = '';
  h.templates = [template(NAICS, content([opp])), template(EMPTY, content([])), template(NO_CONTENT, null)];
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('weekly briefing: a customer who gets none leaves a row that says why', () => {
  it('no NAICS on the profile', async () => {
    h.users = [user('nonaics', [])];
    const res = await run();
    expect(rowOf('nonaics')).toMatchObject(skipped('no NAICS'));
    expect(res).toMatchObject({ briefingsSent: 0, noNaicsCount: 1 });
  });

  it('no matching template: the row is written and the retry is still queued', async () => {
    h.users = [user('unmatched', UNMATCHED)];
    const res = await run();
    expect(rowOf('unmatched')).toMatchObject(skipped('no template'));
    expect(h.retries).toEqual([expect.objectContaining({ fn: 'queue_briefing_retry', p_user_email: 'unmatched@example.com', p_briefing_date: WEEK })]);
    expect(res).toMatchObject({ briefingsSent: 0, noTemplateCount: 1 });
  });

  it('a matching template with no briefing in it', async () => {
    h.users = [user('nocontent', NO_CONTENT)];
    await run();
    expect(rowOf('nocontent')).toMatchObject(skipped('no template'));
  });

  it('no opportunities in the template', async () => {
    h.users = [user('empty', EMPTY)];
    const res = await run();
    expect(rowOf('empty')).toMatchObject(skipped('no opportunities'));
    expect(res).toMatchObject({ briefingsSent: 0, briefingsSkipped: 1 });
  });

  it('no opportunities left after the customer\'s confirmed agency list', async () => {
    h.users = [user('confirmed', NAICS, { agencies: ['Department of Veterans Affairs'], agencies_source: 'user_confirmed' })];
    await run();
    expect(rowOf('confirmed')).toMatchObject(skipped('no opportunities'));
  });
});

describe('weekly briefing: a skipped row is not a send', () => {
  it('only the customer who was sent one is emailed, counted and stamped', async () => {
    h.users = [user('nonaics', []), user('unmatched', UNMATCHED), user('empty', EMPTY), user('ok', NAICS)];
    const res = await run();
    expect(h.emails).toEqual(['ok@example.com']);
    expect(res).toMatchObject({ briefingsSent: 1, briefingsFailed: 0 });
    const rows = [...h.log.values()];
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.delivery_status === 'sent').map((r) => r.user_email)).toEqual(['ok@example.com']);
    expect(rows.filter((r) => r.email_sent_at).map((r) => r.user_email)).toEqual(['ok@example.com']);
  });

  it('the queued retry can still send later that week, and the reason goes away', async () => {
    h.users = [user('late', UNMATCHED)];
    await run();
    expect(rowOf('late')).toMatchObject(skipped('no template'));
    h.templates.push(template(UNMATCHED, content([opp])));
    expect(await run('?test=true&email=late@example.com&force=true')).toMatchObject({ success: true, briefingsSent: 1 });
    expect(rowOf('late')).toMatchObject({ delivery_status: 'sent', error_message: null });
  });

  it('a customer already sent this week is never sent again or marked skipped', async () => {
    h.users = [user('ok', NAICS)];
    await run();
    h.users = [user('ok', [])];
    await run();
    h.users = [user('ok', NAICS)];
    await run();
    expect(h.emails).toEqual(['ok@example.com']);
    expect(rowOf('ok')).toMatchObject({ delivery_status: 'sent' });
  });

  it('internal test accounts still leave no row', async () => {
    vi.stubEnv('INTERNAL_TEST_EMAILS', 'canary@example.com');
    h.users = [user('canary', [])];
    await run();
    expect(h.log.size).toBe(0);
  });

  it.each(['error', 'throw'] as const)('a row that cannot be written (%s) is reported, and the next customer is still sent', async (how) => {
    h.writeFails = how;
    h.users = [user('nonaics', []), user('ok', NAICS)];
    expect(await run()).toMatchObject({ briefingsSent: 1 });
    expect(h.toolErrors).toEqual([expect.objectContaining({ userEmail: 'nonaics@example.com', errorMessage: expect.stringContaining('no NAICS') })]);
  });
});
