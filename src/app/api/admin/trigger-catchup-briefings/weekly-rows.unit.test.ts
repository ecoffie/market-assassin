/**
 * The daily catch-up and the weekly send share briefing_log, and the weekly send dates its rows weekOf (a Monday).
 * Drives the REAL route (GET ?mode=execute) with a fake table that applies the route's own filters.
 * (a) A weekly SKIP row today (#3684: it records why no weekly went out) does not block the customer's daily
 *     catch-up, and the catch-up never rewrites that weekly row as 'sent'.
 * (b) A weekly SENT row today still counts as processed, exactly as on main: no second email.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => {
  process.env.ADMIN_PASSWORD = 'pw'; // the route reads it once at import
  return { rows: [] as Row[], sent: [] as string[], users: [] as Array<Record<string, unknown>> };
});

function builder(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let patch: Row | null = null;
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.eq = (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; };
  q.in = (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; };
  q.update = (p: Row) => { patch = p; return q; };
  q.upsert = async (row: Row) => {
    const key = (r: Row) => `${r.user_email}|${r.briefing_date}|${r.briefing_type}`;
    state.rows = state.rows.filter((r) => key(r) !== key(row));
    state.rows.push({ ...row });
    return { error: null };
  };
  q.then = (onF: (v: unknown) => unknown) => {
    const hit = table === 'briefing_log' ? state.rows.filter((r) => filters.every((f) => f(r))) : [];
    if (patch) { for (const r of hit) Object.assign(r, patch); return Promise.resolve({ error: null }).then(onF); }
    return Promise.resolve({ data: hit, error: null }).then(onF);
  };
  return q;
}

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ from: (t: string) => builder(t) }) }));
vi.mock('@/lib/briefings/delivery/rollout', () => ({ resolveBriefingAudience: async () => ({ users: state.users, activeCohort: null }) }));
vi.mock('@/lib/briefings/pipelines/sam-gov', () => ({ fetchSamOpportunitiesFromCache: async () => ({ queryStatus: 'ok', opportunities: [{ id: 'o1' }] }) }));
vi.mock('@/lib/briefings/delivery/sam-green-email-template', () => ({
  generateDailyBriefFromSam: async () => ({ opportunities: [{ id: 'o1' }] }),
  generateSamGreenEmailHtml: () => ({ subject: 's', htmlBody: 'h', textBody: 't' }),
}));
vi.mock('@/lib/send-email', () => ({ sendEmail: async (m: { to: string }) => { state.sent.push(m.to); return true; } }));

const { GET } = await import('./route');
const MONDAY = '2020-12-28';
const weeklyRow = (email: string, status: string) => ({
  user_email: email, briefing_date: MONDAY, briefing_type: 'weekly', delivery_status: status,
  ...(status === 'skipped' ? { briefing_content: { skip_reason: 'no_template', message: 'no template' }, tools_included: ['weekly_deep_dive', 'skip_reason:no_template'] } : {}),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${MONDAY}T15:00:00Z`));
  state.sent = [];
  state.users = [{ email: 'skipped@example.com', naics_codes: ['541512'] }, { email: 'sentweekly@example.com', naics_codes: ['541512'] }];
  state.rows = [weeklyRow('skipped@example.com', 'skipped'), weeklyRow('sentweekly@example.com', 'sent')];
});
afterEach(() => { vi.useRealTimers(); });

const run = async () => {
  const res = await GET(new NextRequest('https://x.local/api/admin/trigger-catchup-briefings?password=pw&mode=execute'));
  expect(res.status).toBe(200);
};
const row = (email: string, type: string) => state.rows.find((r) => r.user_email === email && r.briefing_type === type);

describe('daily catch-up and weekly rows dated today', () => {
  it('(a) a weekly skip does not block the daily catch-up, and its row stays skipped with its reason', async () => {
    await run();
    expect(state.sent).toContain('skipped@example.com');
    expect(row('skipped@example.com', 'daily')?.delivery_status).toBe('sent');
    expect(row('skipped@example.com', 'weekly')).toMatchObject({ delivery_status: 'skipped', briefing_content: { message: 'no template' } });
  });

  it('(b) a weekly sent row still counts as processed, as on main: no daily catch-up email', async () => {
    await run();
    expect(state.sent).not.toContain('sentweekly@example.com');
    expect(row('sentweekly@example.com', 'daily')).toBeUndefined();
  });
});
