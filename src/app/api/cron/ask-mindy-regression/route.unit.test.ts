/** /api/cron/ask-mindy-regression: auth first, a no-op until configured, then one batch per fire. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ dbCalls: 0, runBatch: vi.fn(), sent: [] as unknown[] }));
vi.mock('@/lib/supabase/server-clients', () => ({
  getWriteClient: () => {
    h.dbCalls++;
    const chain: Record<string, unknown> = {};
    for (const m of ['update', 'eq', 'lt']) chain[m] = () => chain;
    (chain as { then: unknown }).then = (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(res);
    return { from: () => chain };
  },
}));
vi.mock('@/lib/chat/eval/regression-run', async (orig) => ({ ...(await orig<typeof import('@/lib/chat/eval/regression-run')>()), runBatch: h.runBatch }));
vi.mock('@/lib/chat/eval/regression-store', () => ({ supabaseRegressionStore: () => ({}), recordRunSummary: vi.fn(async () => {}) }));
vi.mock('@/lib/ops-alert', () => ({ sendOpsAlert: vi.fn(async (m: unknown) => { h.sent.push(m); return { ok: true }; }) }));

const req = (auth?: string) => new Request('https://getmindy.ai/api/cron/ask-mindy-regression', { method: 'POST', headers: auth ? { authorization: auth } : {} }) as never;

beforeEach(() => { h.dbCalls = 0; h.sent = []; h.runBatch.mockReset(); vi.stubEnv('CRON_SECRET', 'sekret'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('ask-mindy-regression cron', () => {
  it('401 without the CRON_SECRET bearer, before any database or chat call', async () => {
    const { POST } = await import('./route');
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req('Bearer wrong'))).status).toBe(401);
    expect(h.dbCalls).toBe(0);
    expect(h.runBatch).not.toHaveBeenCalled();
  });
  it('a no-op until the test account email and token are configured', async () => {
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toEqual({ ok: true, skipped: 'not_configured' });
    expect(h.dbCalls).toBe(0);
  });
  it('configured: runs one batch with evidence required; an incomplete run reports progress, no email', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'tok');
    h.runBatch.mockResolvedValue({ run_id: 'amr-1', ran: ['competition:C1'], remaining: 42, completed: false });
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toMatchObject({ ok: true, run_id: 'amr-1', ran: 1, remaining: 42 });
    expect(h.runBatch.mock.calls[0][0]).toMatchObject({ requireEvidence: true, budgetMs: 600_000 });
    expect(h.runBatch.mock.calls[0][0].prompts.length).toBe(35 + 8);
    expect(h.sent).toEqual([]);
  });
  it('a completed run with a regression posts an ops alert (Slack), not an email', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'tok');
    const reg = { run_id: 'amr-2', set: 'competition', prompt_id: 'C1', pass: false, failed_checks: ['coverage: x'], error: null, answer_excerpt: '', engine: 'research', ms: 1 };
    h.runBatch.mockResolvedValue({ run_id: 'amr-2', ran: [], remaining: 0, completed: true, diff: { regressions: [reg], fixed: [], still_failing: [], new_failing: [], errors: [], counts: { total: 43, pass: 42, fail: 1, ungraded: 0 }, had_previous: true } });
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toMatchObject({ completed: true, regressions: 1, alerted: true });
    expect(h.sent[0]).toMatchObject({ subject: 'Ask Mindy regression: 1 prompt(s) regressed (amr-2)' });
    expect(String((h.sent[0] as { html: string }).html)).toMatch(/competition\/C1: coverage: x/);
  });
  it('a 401 stops the fire, alerts through sendOpsAlert and fails the fire (502), never a silent "not graded" run', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'tok');
    h.runBatch.mockResolvedValue({ run_id: 'amr-3', ran: [], remaining: 43, completed: false, stopped: 'auth_failed' });
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ ok: false, error: 'auth_failed', alerted: true });
    expect(h.sent[0]).toMatchObject({ subject: 'Ask Mindy regression: authentication failed (amr-3)' });
    // The route asks runBatch to stop on an auth failure.
    const stopOn = h.runBatch.mock.calls[0][0].stopOn as (a: { error: string | null }) => string | null;
    expect(stopOn({ error: 'HTTP 401' })).toBe('auth_failed');
    expect(stopOn({ error: 'HTTP 403' })).toBe('auth_failed');
    expect(stopOn({ error: 'HTTP 500' })).toBeNull();
    expect(stopOn({ error: null })).toBeNull();
  });
  it('a token with a trailing literal "\\n" (the 202-character production value) is cleaned and the run proceeds', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'eyJhIjoxfQ.c2ln\\n');
    h.runBatch.mockResolvedValue({ run_id: 'amr-4', ran: ['competition:C1'], remaining: 42, completed: false });
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(r.status).toBe(200);
    expect(h.runBatch).toHaveBeenCalledTimes(1);
  });
  it('a token that is still malformed after cleaning is not sent: an alert and a failed fire', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'not a token');
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(r.status).toBe(500);
    expect(await r.json()).toMatchObject({ ok: false, error: 'token_malformed' });
    expect(h.runBatch).not.toHaveBeenCalled();
    expect(h.sent[0]).toMatchObject({ subject: 'Ask Mindy regression: the token env var is malformed' });
  });
});
