/** /api/cron/ask-mindy-regression: auth first, a no-op until configured, then one batch per fire. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ dbCalls: 0, runBatch: vi.fn(), sent: [] as unknown[], gate: { send: true, reason: 'new' } as { send: boolean; reason: string }, gateKeys: [] as string[] }));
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
vi.mock('@/lib/ops-alert-dedup', async (orig) => ({
  ...(await orig<typeof import('@/lib/ops-alert-dedup')>()),
  shouldSendAlert: vi.fn(async (_sb: unknown, key: string) => { h.gateKeys.push(key); return h.gate; }),
}));

const req = (auth?: string) => new Request('https://getmindy.ai/api/cron/ask-mindy-regression', { method: 'POST', headers: auth ? { authorization: auth } : {} }) as never;

beforeEach(() => { h.dbCalls = 0; h.sent = []; h.gateKeys = []; h.gate = { send: true, reason: 'new' }; h.runBatch.mockReset(); vi.stubEnv('CRON_SECRET', 'sekret'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('ask-mindy-regression cron', () => {
  it('401 without the CRON_SECRET bearer, before any database or chat call', async () => {
    const { POST } = await import('./route');
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req('Bearer wrong'))).status).toBe(401);
    expect(h.dbCalls).toBe(0);
    expect(h.runBatch).not.toHaveBeenCalled();
  });
  it('not configured: runs nothing, but alerts once (a skipped regression is never silent)', async () => {
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toEqual({ ok: true, skipped: 'not_configured', alerted: true });
    expect(h.runBatch).not.toHaveBeenCalled();
    expect(h.gateKeys).toEqual(['ask-mindy-regression-skipped']);
    expect(h.sent).toEqual([expect.objectContaining({ subject: 'Ask Mindy regression skipped: not_configured', dedupe: expect.objectContaining({ key: 'ask-mindy-regression-skipped' }) })]);
  });
  it('a skip already alerted today stays quiet (one alert per UTC day per reason)', async () => {
    h.gate = { send: false, reason: 'suppressed' };
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toEqual({ ok: true, skipped: 'not_configured', alerted: false });
    expect(h.sent).toEqual([]);
  });
  it('the skip fingerprint carries the reason and the UTC date, so the gate re-opens daily and per reason', async () => {
    const { fingerprint } = await import('@/lib/ops-alert-dedup');
    const today = new Date().toISOString().slice(0, 10);
    const { POST } = await import('./route');
    await POST(req('Bearer sekret'));
    const fp = (h.sent[0] as { dedupe: { fingerprint: string } }).dedupe.fingerprint;
    expect(fp).toBe(fingerprint(['not_configured', today]));
    expect(fp).not.toBe(fingerprint(['token_malformed', today]));
    expect(fp).not.toBe(fingerprint(['not_configured', '1999-01-01']));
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
  it('a token with a trailing literal "\\n" (hand-set env value) is cleaned and the run proceeds', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'eyJhIjoxfQ.c2ln\\n');
    h.runBatch.mockResolvedValue({ run_id: 'amr-4', ran: ['competition:C1'], remaining: 42, completed: false });
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(r.status).toBe(200);
    expect(h.runBatch).toHaveBeenCalledTimes(1);
  });
  it('a token still malformed after cleaning skips the fire (no doomed requests), like an unset token', async () => {
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'not a token');
    const { POST } = await import('./route');
    const r = await POST(req('Bearer sekret'));
    expect(await r.json()).toEqual({ ok: true, skipped: 'token_malformed', alerted: true });
    expect(h.runBatch).not.toHaveBeenCalled();
    expect(h.sent).toEqual([expect.objectContaining({ subject: 'Ask Mindy regression skipped: token_malformed' })]);
  });
  it('a research turn gets the time left in the fire (up to the 720 s research deadline), never the 240 s default', async () => {
    const { turnTimeoutMs, HARD_DEADLINE_MS } = await import('./route');
    expect(HARD_DEADLINE_MS).toBe(755_000);
    expect(turnTimeoutMs(HARD_DEADLINE_MS)).toBe(740_000); // a fire's first turn can finish a 720 s research answer
    expect(turnTimeoutMs(10_000_000)).toBe(750_000); // capped at the research deadline plus a margin
    expect(turnTimeoutMs(20_000)).toBe(30_000); // floor
    vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com');
    vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'tok');
    h.runBatch.mockResolvedValue({ run_id: 'amr-5', ran: [], remaining: 43, completed: false });
    const { POST } = await import('./route');
    await POST(req('Bearer sekret'));
    expect(h.runBatch.mock.calls[0][0]).toMatchObject({ hardDeadlineMs: 755_000 });
  });
});
