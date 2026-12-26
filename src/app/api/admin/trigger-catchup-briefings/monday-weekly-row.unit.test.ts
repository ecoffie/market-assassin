/**
 * Weekly rows are filed under a Monday. On that Monday this daily tool marked rows sent by customer and date only, so it
 * could turn a skipped weekly row into a sent one. Real route, in-memory log. The customer is invented.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fake.supabase.co'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fake'; process.env.ADMIN_PASSWORD = 'test-admin';
  return { log: [] as Row[], emails: [] as string[] };
});
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: () => {
      const keep: ((r: Row) => boolean)[] = []; let patch: Row | null = null;
      const q: Row = { select: () => q, update: (p: Row) => { patch = p; return q; } };
      q.eq = (c: string, v: unknown) => { keep.push((r) => r[c] === v); return q; };
      q.in = (c: string, v: unknown[]) => { keep.push((r) => v.includes(r[c])); return q; };
      q.or = (f: string) => { expect(f).toBe('delivery_status.eq.sent,briefing_type.eq.daily'); keep.push((r) => r.delivery_status === 'sent' || r.briefing_type === 'daily'); return q; };
      q.upsert = async (row: Row) => {
        const old = h.log.find((r) => ['user_email', 'briefing_date', 'briefing_type'].every((k) => r[k] === row[k]));
        if (old) Object.assign(old, row); else h.log.push({ ...row });
        return { error: null };
      };
      q.then = (ok: (v: unknown) => unknown) => {
        const hit = h.log.filter((r) => keep.every((k) => k(r)));
        if (patch) hit.forEach((r) => Object.assign(r, patch));
        return Promise.resolve({ data: hit, error: null }).then(ok);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/briefings/delivery/rollout', () => ({ resolveBriefingAudience: async () => ({ users: [{ email: 'payer@example.com', naics_codes: ['541512'], keywords: [], psc_codes: [], agencies: [], location_states: [] }] }) }));
vi.mock('@/lib/send-email', () => ({ sendEmail: async (m: { to: string }) => { h.emails.push(m.to); } }));
vi.mock('@/lib/briefings/pipelines/sam-gov', async (orig) => ({ ...(await orig<object>()), fetchSamOpportunitiesFromCache: async () => ({ queryStatus: 'ok', opportunities: [{ noticeId: 'n1', title: 'Support' }] }) }));
vi.mock('@/lib/briefings/delivery/sam-green-email-template', () => ({ generateDailyBriefFromSam: async () => ({ opportunities: [{ id: 'n1' }] }), generateSamGreenEmailHtml: () => ({ subject: 's', htmlBody: 'h', textBody: 't' }) }));
const { GET } = await import('./route');

const MONDAY = '2026-01-12';
const weekly = (delivery_status: string): Row => ({ user_email: 'payer@example.com', briefing_date: MONDAY, briefing_type: 'weekly', delivery_status, email_sent_at: null, error_message: 'no NAICS' });
const run = async () => (await GET(new NextRequest('https://x/api/admin/trigger-catchup-briefings?password=test-admin&mode=execute'))).json();

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${MONDAY}T15:00:00Z`)); h.log.length = 0; h.emails.length = 0; vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('a skipped weekly row stays skipped, and does not cost the customer their daily briefing', async () => {
  h.log.push(weekly('skipped'));
  await run();
  expect(h.emails).toEqual(['payer@example.com']);
  expect(h.log.map((r) => [r.briefing_type, r.delivery_status, Boolean(r.email_sent_at)])).toEqual([['weekly', 'skipped', false], ['daily', 'sent', true]]);
});

it('a customer whose weekly was sent is still passed over, as before', async () => {
  h.log.push(weekly('sent'));
  await run();
  expect(h.emails).toEqual([]);
});
