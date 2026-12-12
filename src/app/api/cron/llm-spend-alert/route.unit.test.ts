import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sendOpsAlert = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));

// A chainable PostgREST stand-in: every filter returns the builder; awaiting it yields the table's rows.
const tables: Record<string, unknown[]> = {};
const selected: Record<string, string> = {};
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => {
      const b: Record<string, unknown> = {};
      for (const m of ['order', 'limit', 'lt', 'gte', 'or', 'range']) b[m] = () => b;
      b.select = (cols: string) => { selected[t] = cols; return b; };
      b.then = (res: (v: unknown) => unknown) => res({ data: tables[t] ?? [], error: null });
      return b;
    },
  }),
}));

const { GET } = await import('./route');

function req(path: string, auth?: string) {
  return new NextRequest(`https://getmindy.ai${path}`, { headers: { ...(auth ? { authorization: auth } : {}), 'x-cron-dispatch': '1' } });
}

beforeEach(() => {
  process.env.CRON_SECRET = 'test-cron-secret';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  sendOpsAlert.mockClear();
  tables.llm_usage_log = [];
  tables.tool_errors = [];
});

describe('GET /api/cron/llm-spend-alert', () => {
  it('401 without the cron bearer; x-cron-dispatch alone never authorizes', async () => {
    expect((await GET(req('/api/cron/llm-spend-alert'))).status).toBe(401);
    expect((await GET(req('/api/cron/llm-spend-alert', 'Bearer wrong'))).status).toBe(401);
  });

  it('a billing refusal alerts; dry_run evaluates the same and sends nothing', async () => {
    tables.tool_errors = [{
      tool_name: 'ask_mindy', ai_provider: 'anthropic', ai_model: 'claude', request_params: { kind: 'research_quota' },
      error_message: 'research_quota: anthropic:claude credit_balance_too_low', created_at: new Date(Date.now() - 60_000).toISOString(),
    }];
    const dry = await (await GET(req('/api/cron/llm-spend-alert?dry_run=1', 'Bearer test-cron-secret'))).json();
    expect(dry.dry_run).toBe(true);
    expect(dry.alert).toMatch(/billing/);
    expect(sendOpsAlert).not.toHaveBeenCalled();

    const live = await (await GET(req('/api/cron/llm-spend-alert', 'Bearer test-cron-secret'))).json();
    expect(live.sent).toEqual({ ok: true });
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
  });

  it('a quiet day sends nothing, and no reader selects user_email', async () => {
    const res = await (await GET(req('/api/cron/llm-spend-alert', 'Bearer test-cron-secret'))).json();
    expect(res.alert).toBeNull();
    expect(sendOpsAlert).not.toHaveBeenCalled();
    expect(Object.values(selected).join(',')).not.toMatch(/user_email/);
  });
});
