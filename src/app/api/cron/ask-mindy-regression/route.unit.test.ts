/** /api/cron/ask-mindy-regression: auth first, a no-op until configured, then one batch per fire. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ dbCalls: 0, runBatch: vi.fn(), sent: [] as unknown[], gate: { send: true, reason: 'new' } as { send: boolean; reason: string }, gateKeys: [] as string[], reports: [] as unknown[][] }));
vi.mock('@/lib/cron-self-report', () => ({ reportCronOutcome: vi.fn(async (...a: unknown[]) => { h.reports.push(a); }) }));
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

beforeEach(() => { h.dbCalls = 0; h.sent = []; h.gateKeys = []; h.reports = []; h.gate = { send: true, reason: 'new' }; h.runBatch.mockReset(); vi.stubEnv('CRON_SECRET', 'sekret'); });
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
    expect(h.runBatch.mock.calls[0][0]).toMatchObject({ requireEvidence: true, budgetMs: 600_000, minRunIntervalMs: 20 * 60 * 60 * 1000, noEvidenceProbe: 3 });
    expect(h.reports).toEqual([['ask-mindy-regression', 'continuing', 'run amr-1: 1 ran, 42 remaining']]);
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

  describe('nightly cadence and alert noise (a full run + "0 regressed" alert every 10 minutes)', () => {
    const configure = () => { vi.stubEnv('ASK_MINDY_REGRESSION_EMAIL', 'regression@example.com'); vi.stubEnv('ASK_MINDY_REGRESSION_TOKEN', 'tok'); };
    const R = (id: string, pass: boolean | null, error: string | null = null) => ({ run_id: 'amr-9', set: 'competition', prompt_id: id, pass, failed_checks: [], error, answer_excerpt: '', engine: 'research', ms: 1 });
    it('a fire after tonight\'s run finished does nothing and sends nothing', async () => {
      configure();
      h.runBatch.mockResolvedValue({ run_id: 'amr-8', ran: [], remaining: 0, completed: false, skipped: 'recent_run' });
      const { POST } = await import('./route');
      expect(await (await POST(req('Bearer sekret'))).json()).toEqual({ ok: true, skipped: 'recent_run', last_run_id: 'amr-8' });
      expect(h.sent).toEqual([]);
      expect(h.reports).toEqual([['ask-mindy-regression', 'success', 'skipped: last run amr-8 started under 20 h ago']]);
    });
    it('reproduction: a completed run with 0 regressions and nothing changed sends no alert', async () => {
      configure();
      const { diffRuns } = await import('@/lib/chat/eval/regression-run');
      const curr = [...Array.from({ length: 30 }, (_, i) => R(`C${i}`, true)), ...Array.from({ length: 13 }, (_, i) => R(`E${i}`, null, 'HTTP 500'))];
      h.runBatch.mockResolvedValue({ run_id: 'amr-9', ran: [], remaining: 0, completed: true, diff: diffRuns(curr, curr) });
      const { POST } = await import('./route');
      expect(await (await POST(req('Bearer sekret'))).json()).toMatchObject({ completed: true, regressions: 0, alerted: false, alert: 'none' });
      // Only the existing token-expiry check may speak (the test token is unreadable); no regression report.
      expect(h.sent.filter((m) => !/token needs re-minting/.test((m as { subject: string }).subject))).toEqual([]);
      expect(h.reports).toEqual([['ask-mindy-regression', 'success']]);
    });
    it('a run abandoned for no tool evidence sends ONE daily "can\'t grade" alert naming the env var, no prompt list', async () => {
      configure();
      h.runBatch.mockResolvedValue({ run_id: 'amr-10', ran: ['competition:C1', 'competition:C2', 'competition:C3'], remaining: 40, completed: false, cannot_grade: true });
      const { POST } = await import('./route');
      const body = await (await POST(req('Bearer sekret'))).json();
      expect(body).toMatchObject({ ok: true, run_id: 'amr-10', cannot_grade: true, alerted: true });
      expect(h.gateKeys).toEqual(['ask-mindy-regression-cannot-grade']);
      expect(h.sent).toHaveLength(1);
      const m = h.sent[0] as { subject: string; html: string; dedupe: { key: string; fingerprint: string } };
      expect(m.subject).toBe("Ask Mindy regression can't grade: test account not in ASK_MINDY_TRACE_ACCOUNTS");
      expect(m.html).not.toMatch(/competition\/C1/);
      const { fingerprint } = await import('@/lib/ops-alert-dedup');
      expect(m.dedupe).toEqual({ key: 'ask-mindy-regression-cannot-grade', fingerprint: fingerprint(['cannot_grade', new Date().toISOString().slice(0, 10)]) });
      expect(h.reports[0]).toEqual(['ask-mindy-regression', 'partial', expect.stringMatching(/ASK_MINDY_TRACE_ACCOUNTS/)]);
      h.gate = { send: false, reason: 'suppressed' };
      h.sent = [];
      expect(await (await POST(req('Bearer sekret'))).json()).toMatchObject({ cannot_grade: true, alerted: false });
      expect(h.sent).toEqual([]);
    });
    it('a COMPLETED run that is mostly no-evidence takes the same daily path, not the 43-line report', async () => {
      configure();
      const { diffRuns, NO_EVIDENCE_ERROR } = await import('@/lib/chat/eval/regression-run');
      const curr = [...Array.from({ length: 42 }, (_, i) => R(`C${i}`, null, NO_EVIDENCE_ERROR)), R('C99', true)];
      h.runBatch.mockResolvedValue({ run_id: 'amr-11', ran: [], remaining: 0, completed: true, diff: diffRuns(null, curr) });
      const { POST } = await import('./route');
      expect(await (await POST(req('Bearer sekret'))).json()).toMatchObject({ completed: true, alert: 'cannot_grade', alerted: true });
      expect(h.gateKeys).toEqual(['ask-mindy-regression-cannot-grade']);
      expect((h.sent[0] as { subject: string }).subject).toMatch(/can't grade/);
    });
    it('a thrown run self-reports error so the dispatcher row is not left with a null status', async () => {
      configure();
      h.runBatch.mockRejectedValue(new Error('boom'));
      const { POST } = await import('./route');
      expect((await POST(req('Bearer sekret'))).status).toBe(500);
      expect(h.reports).toEqual([['ask-mindy-regression', 'error', 'regression run failed: boom']]);
    });
  });
});

