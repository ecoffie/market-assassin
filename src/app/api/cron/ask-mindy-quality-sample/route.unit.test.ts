import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sendOpsAlert = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));
const judged = vi.hoisted(() => ({ calls: 0 }));
vi.mock('@/lib/chat/eval/benchmark-judge', () => ({ judgeBenchmark: async () => { judged.calls++; return { invented_entities: [], model: 'google/gemini-x' }; } }));

// A PostgREST stand-in that records every filter, so the owner filter sent to the database is asserted exactly.
const filters: Record<string, Array<[string, unknown[]]>> = {};
const tables: Record<string, unknown[]> = {};
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => {
      filters[t] = [];
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'gte', 'or', 'order', 'limit', 'in']) b[m] = (...a: unknown[]) => { filters[t].push([m, a]); return b; };
      b.then = (res: (v: unknown) => unknown) => res({ data: tables[t] ?? [], error: null });
      return b;
    },
  }),
}));

const { GET } = await import('./route');
const { modelFamily, judgeFor } = await import('@/lib/chat/eval/quality-sample-judge');
const req = (q = '', auth = 'Bearer s') => new NextRequest(`https://getmindy.ai/api/cron/ask-mindy-quality-sample${q}`, { headers: { authorization: auth, 'x-cron-dispatch': '1' } });

beforeEach(() => {
  process.env.CRON_SECRET = 's';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  delete process.env.QUALITY_SAMPLE_TEST_ACCOUNTS;
  delete process.env.ASK_MINDY_QUALITY_JUDGE_MODEL;
  sendOpsAlert.mockClear();
  judged.calls = 0;
  tables.mindy_chat_sessions = [{ id: 's1', user_email: 'analyst@govcongiants.com' }];
  tables.mindy_chat_messages = [
    { id: 'm1', session_id: 's1', role: 'user', content: 'q', created_at: new Date(Date.now() - 7200_000).toISOString(), trace: null },
    { id: 'm2', session_id: 's1', role: 'assistant', content: 'Answer.', created_at: new Date(Date.now() - 3600_000).toISOString(), trace: { answer: { model: 'claude-opus-5-5', finish_reason: 'stop' }, evidence: ['e'] } },
  ];
});

describe('GET /api/cron/ask-mindy-quality-sample', () => {
  it('401 without the cron bearer (x-cron-dispatch alone never authorizes)', async () => {
    expect((await GET(req('', ''))).status).toBe(401);
    expect((await GET(req('', 'Bearer wrong'))).status).toBe(401);
  });

  it('the session query filters owners to the internal domain and the exact listed test accounts', async () => {
    process.env.QUALITY_SAMPLE_TEST_ACCOUNTS = 'support-test@getmindy.invalid';
    await GET(req('?dry_run=1'));
    expect(filters.mindy_chat_sessions.find(([m]) => m === 'or')?.[1]).toEqual(['user_email.ilike.*@govcongiants.com,user_email.eq."support-test@getmindy.invalid"']);
    expect(filters.mindy_chat_sessions.find(([m]) => m === 'select')?.[1]).toEqual(['id, user_email']);
  });

  it('a customer row the database returns anyway is refused in code: nothing scored, the run reports incomplete', async () => {
    tables.mindy_chat_sessions = [{ id: 's1', user_email: 'analyst@govcongiants.com' }, { id: 's2', user_email: 'buyer@customer.invalid' }];
    const body = await (await GET(req('?dry_run=1'))).json();
    expect(body.report).toMatchObject({ complete: false, refused: 1, sampled: 0 });
    expect(JSON.stringify(body)).not.toContain('customer.invalid');
  });

  it('dry run: scores and returns the report, sends nothing; a live run sends the alert; no address in either', async () => {
    const dry = await (await GET(req('?dry_run=1'))).json();
    expect(dry.report).toMatchObject({ complete: true, sampled: 1, unknown: 1 }); // no judge configured → unknown
    expect(sendOpsAlert).not.toHaveBeenCalled();
    const live = await (await GET(req())).json();
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([dry, live, sendOpsAlert.mock.calls])).not.toMatch(/@/);
  });

  it('a cross-family judge grades a Claude answer; a same-family judge is refused (unknown)', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'google/gemini-x';
    const ok = await (await GET(req('?dry_run=1'))).json();
    expect(ok.report).toMatchObject({ sampled: 1, unknown: 0, failed: 0 });
    expect(judged.calls).toBe(1);
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'claude-sonnet-5-5';
    const same = await (await GET(req('?dry_run=1'))).json();
    expect(same.report.scores[0].unknown_reason).toMatch(/answering model's family/);
    expect(judged.calls).toBe(1);
  });

  it('model families', () => {
    expect([modelFamily('claude-opus-5-5'), modelFamily('anthropic/claude-x'), modelFamily('gpt-6.1-terra'), modelFamily('google/gemini-x')]).toEqual(['anthropic', 'anthropic', 'openai', 'google']);
    expect(judgeFor(undefined)).toBeNull();
  });
});
