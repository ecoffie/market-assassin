import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const sendOpsAlert = vi.fn(async () => ({ ok: true }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert }));
// The OpenRouter judge's HTTP body is asserted: data collection must be denied.
const judgeBodies: Array<Record<string, unknown>> = [];
// Plan resolution at sample time (the app's resolvers); a paid customer must never be selected.
const plan = vi.hoisted(() => ({ byEmail: {} as Record<string, 'free' | 'paid'> }));
vi.mock('@/lib/access/resolve-access', () => ({ resolveAccessTriState: async (e: string) => (plan.byEmail[e] === 'free' ? { level: 'free', source: 'free', trialEndsAt: null } : { level: 'pro', source: 'stripe', trialEndsAt: null }) }));
vi.mock('@/lib/access/current-plan', () => ({ resolvePlan: async () => 'free' }));
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: async () => {} }));

// A PostgREST stand-in that records every filter, so the queries sent to the database are asserted exactly.
const filters: Record<string, Array<[string, unknown[]]>> = {};
const tables: Record<string, unknown[]> = {};
// Rows the route upserts, and an optional write error (the DB write path).
const writes: Array<{ table: string; rows: unknown; opts: unknown }> = [];
const db = vi.hoisted(() => ({ writeError: null as string | null }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => {
      const calls: Array<[string, unknown[]]> = [];
      (filters[t] ??= []).push(...calls);
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'gte', 'eq', 'not', 'order', 'limit', 'in']) b[m] = (...a: unknown[]) => { filters[t].push([m, a]); return b; };
      b.upsert = (rows: unknown, opts: unknown) => {
        writes.push({ table: t, rows, opts });
        return { then: (res: (v: unknown) => unknown) => res({ data: null, error: db.writeError ? { message: db.writeError } : null }) };
      };
      b.then = (res: (v: unknown) => unknown) => {
        const role = filters[t].filter(([m, a]) => m === 'eq' && a[0] === 'role').at(-1)?.[1][1];
        const rows = (tables[t] ?? []).filter((r) => !role || (r as { role?: string }).role === role);
        return res({ data: rows, error: null });
      };
      return b;
    },
  }),
}));

const { GET } = await import('./route');
const { modelFamily, judgeFor } = await import('@/lib/chat/eval/quality-sample-judge');
const req = (q = '', auth = 'Bearer s') => new NextRequest(`https://getmindy.ai/api/cron/ask-mindy-quality-sample${q}`, { headers: { authorization: auth, 'x-cron-dispatch': '1' } });
const EV = { evidence: ['find_opportunities: {"items":[{"title":"Navy IT"}]}'], evidence_basis: 'free_plan', tool_executions: [{ tool: 'find_opportunities' }], answer: { model: 'claude-opus-5-5', finish_reason: 'stop' } };

beforeEach(() => {
  process.env.CRON_SECRET = 's';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://db.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'k';
  process.env.OPENROUTER_API_KEY = 'or';
  delete process.env.QUALITY_SAMPLE_TEST_ACCOUNTS;
  delete process.env.ASK_MINDY_QUALITY_JUDGE_MODEL;
  for (const k of Object.keys(filters)) delete filters[k];
  sendOpsAlert.mockClear();
  writes.length = 0;
  db.writeError = null;
  judgeBodies.length = 0;
  plan.byEmail = { 'free@customer.invalid': 'free', 'paid@customer.invalid': 'paid' };
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: { body: string }) => {
    judgeBodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ checks: [], invented_entities: [] }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, cost: 0.0001 } }), { status: 200 });
  }));
  tables.mindy_chat_sessions = [{ id: 's1', user_email: 'free@customer.invalid' }, { id: 's2', user_email: 'paid@customer.invalid' }];
  tables.mindy_chat_messages = [
    { id: 'q1', session_id: 's1', role: 'user', content: 'Navy IT?', created_at: new Date(Date.now() - 7200_000).toISOString(), trace: null },
    { id: 'm1', session_id: 's1', role: 'assistant', content: 'Navy IT is open.', created_at: new Date(Date.now() - 3600_000).toISOString(), trace: EV },
    { id: 'm2', session_id: 's2', role: 'assistant', content: 'PAID CUSTOMER ANSWER', created_at: new Date(Date.now() - 3600_000).toISOString(), trace: EV },
  ];
});

describe('GET /api/cron/ask-mindy-quality-sample', () => {
  it('401 without the cron bearer (x-cron-dispatch alone never authorizes)', async () => {
    expect((await GET(req('', ''))).status).toBe(401);
    expect((await GET(req('', 'Bearer wrong'))).status).toBe(401);
  });

  it('reads only evidence-bearing assistant rows; a paid customer is excluded at sample time and never scored or judged', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'google/gemini-x';
    const body = await (await GET(req('?dry_run=1'))).json();
    const answerQuery = filters.mindy_chat_messages;
    expect(answerQuery).toEqual(expect.arrayContaining([['not', ['trace->evidence', 'is', null]], ['eq', ['role', 'assistant']]]));
    expect(body.report).toMatchObject({ complete: true, sampled: 1, excluded: { paid_plan: 1 } });
    expect(JSON.stringify([body, judgeBodies])).not.toContain('PAID CUSTOMER ANSWER');
    expect(JSON.stringify(body)).not.toMatch(/@/);
  });

  it('the judge is called through OpenRouter with data collection DENIED', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'google/gemini-x';
    const body = await (await GET(req('?dry_run=1'))).json();
    expect(judgeBodies.length).toBeGreaterThan(0);
    for (const b of judgeBodies) expect(b.provider).toEqual({ data_collection: 'deny' });
    expect(body.report).toMatchObject({ unknown: 0 });
  });

  it('a judge that is not an OpenRouter model (data collection cannot be denied) is never called: ungraded', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'gpt-6.1-terra';
    const body = await (await GET(req('?dry_run=1'))).json();
    expect(judgeBodies).toEqual([]);
    expect(body.report.scores[0].unknown_reason).toMatch(/not an OpenRouter model/);
  });

  it('a same-family judge is refused (unknown)', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'anthropic/claude-sonnet-5-5';
    const body = await (await GET(req('?dry_run=1'))).json();
    expect(body.report.scores[0].unknown_reason).toMatch(/same family as the answering model/);
    expect(judgeBodies).toEqual([]);
  });

  it('dry run sends nothing; a live run with an unknown sends the alert; no address in either', async () => {
    const dry = await (await GET(req('?dry_run=1'))).json();
    expect(sendOpsAlert).not.toHaveBeenCalled();
    const live = await (await GET(req())).json();
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([dry, live, sendOpsAlert.mock.calls])).not.toMatch(/@/);
  });

  it('dry run writes nothing; a live run upserts one verdict row per sampled message by message_id, with no text or address', async () => {
    await GET(req('?dry_run=1'));
    expect(writes).toEqual([]);
    const live = await GET(req());
    expect(live.status).toBe(200);
    const body = await live.json();
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({ table: 'ask_mindy_quality_sample_results', opts: { onConflict: 'message_id' } });
    const rows = writes[0].rows as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.message_id)).toEqual(['m1']);
    expect(rows[0]).toMatchObject({ account_label: 'account_1', evidence_basis: 'free_plan', evidence_truncated: false, evidence_result_count: 1 });
    expect(JSON.stringify(rows)).not.toMatch(/@|Navy IT|PAID CUSTOMER/);
    expect(body.report).toMatchObject({ complete: true, persisted: 1, write_error: null });
  });

  it('a DB write error makes the report incomplete, the alert says the verdicts were not stored, and the run is a 500', async () => {
    process.env.ASK_MINDY_QUALITY_JUDGE_MODEL = 'google/gemini-x';
    db.writeError = 'relation "ask_mindy_quality_sample_results" does not exist';
    const res = await GET(req());
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.report).toMatchObject({ complete: false, persisted: 0, write_error: expect.stringContaining('does not exist') });
    expect(sendOpsAlert).toHaveBeenCalledTimes(1);
    const sentAlert = (sendOpsAlert.mock.calls[0] as unknown as [{ subject: string; html: string }])[0];
    expect(sentAlert.subject).toBe('Ask Mindy quality sample incomplete: verdicts not stored');
    expect(sentAlert.html).toContain('verdicts NOT stored');
  });

  it('model families', () => {
    expect([modelFamily('claude-opus-5-5'), modelFamily('anthropic/claude-x'), modelFamily('gpt-6.1-terra'), modelFamily('google/gemini-x')]).toEqual(['anthropic', 'anthropic', 'openai', 'google']);
    expect(judgeFor(undefined)).toBeNull();
  });
});
