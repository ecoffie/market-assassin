import { describe, it, expect } from 'vitest';
import {
  alertFor, classifyErrorRow, evaluateSpendAlert, readErrorsSince, readUsageSince,
  type ErrorRow, type StoreRead, type UsageRow, PAGE_ROWS, MAX_PAGES,
} from './spend-alert';

// Fixed clock: the evaluator takes `now`; nothing here reads the wall clock.
const NOW = new Date('2026-12-05T12:00:00Z');
const H = 60 * 60 * 1000;
const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * H).toISOString();

function usage(n: number, o: Partial<UsageRow> & { hoursAgo: (i: number) => number }): UsageRow[] {
  return Array.from({ length: n }, (_, i) => ({
    tool: o.tool ?? 'chat', provider: o.provider ?? 'openai', job: o.job ?? 'reasoning',
    cost_usd: o.cost_usd === undefined ? 0.01 : o.cost_usd, created_at: at(o.hoursAgo(i)),
  }));
}
function errs(n: number, o: Partial<ErrorRow> & { hoursAgo: (i: number) => number }): ErrorRow[] {
  return Array.from({ length: n }, (_, i) => ({
    tool_name: o.tool_name ?? 'ask_mindy', ai_provider: o.ai_provider ?? 'openai', ai_model: o.ai_model ?? null,
    error_message: o.error_message ?? 'answer_failure: openai:gpt-6.1-terra HTTP 500 upstream error',
    request_params: o.request_params ?? { kind: 'answer_failure' }, created_at: at(o.hoursAgo(i)),
  }));
}
const ok = <T,>(rows: T[]): StoreRead<T> => ({ rows, complete: true });

/** A normal week: 100 calls/day at $0.01 on openai, 2 failures and 1 fallback a day. Every day looks the same. */
function normalWeek(): { u: UsageRow[]; e: ErrorRow[] } {
  const u: UsageRow[] = [];
  const e: ErrorRow[] = [];
  for (let d = 0; d < 8; d++) {
    u.push(...usage(100, { hoursAgo: (i) => d * 24 + 1 + (i % 22) }));
    e.push(...errs(2, { hoursAgo: (i) => d * 24 + 2 + i }));
    e.push(...errs(1, { hoursAgo: () => d * 24 + 5, request_params: { kind: 'answer_fallback' }, error_message: 'answer_fallback: openai:gpt-6.1-terra -> anthropic:claude' }));
  }
  return { u, e };
}

describe('evaluateSpendAlert', () => {
  it('a quiet, fully-read day produces no finding and no alert', () => {
    const { u, e } = normalWeek();
    const r = evaluateSpendAlert(ok(u), ok(e), NOW);
    expect(r.complete).toBe(true);
    expect(r.findings).toEqual([]);
    expect(alertFor(r)).toBeNull();
  });

  it('cost: more than 2x the 7-day daily average AND more than $5 fires; a 2x jump under $5 does not', () => {
    const { u, e } = normalWeek();
    const spike = usage(600, { hoursAgo: (i) => 1 + (i % 20), tool: 'seo_enrich', cost_usd: 0.02 }); // $12 vs $0 baseline
    const small = usage(300, { hoursAgo: (i) => 1 + (i % 20), tool: 'chat', cost_usd: 0.01 });          // chat: $4 vs $1/day
    const r = evaluateSpendAlert(ok([...u, ...spike, ...small]), ok(e), NOW);
    expect(r.findings.map((f) => [f.kind, f.key])).toEqual([['cost', 'seo_enrich / openai']]);
    expect(r.findings[0].detail).toMatch(/^\$12\.00 in 24h vs \$0\.00\/day/);
  });

  it('cost: unpriced calls are counted and named, never priced at $0', () => {
    const r = evaluateSpendAlert(ok([...usage(700, { hoursAgo: () => 2, tool: 'x', cost_usd: 0.01 }), ...usage(5, { hoursAgo: () => 2, tool: 'x', cost_usd: null })]), ok([]), NOW);
    expect(r.findings[0].detail).toMatch(/705 calls, 5 unpriced and not counted/);
    expect(r.totals.recent_unpriced_calls).toBe(5);
  });

  it('error: failure rate over 2x baseline and over 5% fires, with at least 20 attempts', () => {
    const { u, e } = normalWeek();
    const burst = errs(20, { hoursAgo: (i) => 1 + (i % 20) }); // 22 failures / 122 attempts = 18% vs ~2%
    const r = evaluateSpendAlert(ok(u), ok([...e, ...burst]), NOW);
    expect(r.findings.map((f) => f.kind)).toEqual(['error']);
    expect(r.findings[0].detail).toMatch(/failure rate 18\.0% \(22\/122\)/);
  });

  it('error: a high rate on a handful of attempts stays quiet', () => {
    const r = evaluateSpendAlert(ok(usage(10, { hoursAgo: () => 2 })), ok(errs(5, { hoursAgo: () => 2 })), NOW);
    expect(r.findings).toEqual([]);
  });

  it('fallback: over 2x the baseline fallback rate with at least 5 fallbacks fires', () => {
    const { u, e } = normalWeek();
    const fb = errs(6, { hoursAgo: (i) => 1 + i, request_params: { kind: 'planner_fallback' }, error_message: 'planner_fallback: anthropic:claude -> openai' });
    const r = evaluateSpendAlert(ok(u), ok([...e, ...fb]), NOW);
    expect(r.findings.map((f) => [f.kind, f.key])).toEqual([['fallback', 'openai']]);
  });

  it('billing: the FIRST credit refusal alerts, whatever the rate', () => {
    const { u, e } = normalWeek();
    const one = errs(1, { hoursAgo: () => 3, ai_provider: 'anthropic', request_params: { kind: 'research_quota' }, error_message: 'research_quota: anthropic:claude HTTP 400 invalid_request_error: Your credit balance is too low' });
    const r = evaluateSpendAlert(ok(u), ok([...e, ...one]), NOW);
    expect(r.findings.map((f) => [f.kind, f.key])).toEqual([['billing', 'anthropic']]);
    expect(alertFor(r)?.subject).toMatch(/^LLM spend\/failure alert: billing/);
  });

  it('truncated: any call that failed at the token ceiling alerts (tool_errors or a tagged usage row)', () => {
    const { u, e } = normalWeek();
    const t1 = errs(1, { hoursAgo: () => 3, error_message: 'openai truncated at the token ceiling', request_params: {} });
    const t2 = usage(1, { hoursAgo: () => 4, job: 'extraction_truncated', provider: 'openai' });
    const r = evaluateSpendAlert(ok([...u, ...t2]), ok([...e, ...t1]), NOW);
    expect(r.findings.map((f) => f.kind)).toEqual(['truncated']);
    expect(r.findings[0].detail).toMatch(/^2 call\(s\)/);
  });

  it('replay 2026-12-04/05 credit outage, as llm_usage_log recorded it: hundreds of research_mode_failed rows fire the error alert', () => {
    // Baseline: ~40 research turns/day on anthropic. Outage day: 782 failed research turns (usage logged before the refusal).
    const u: UsageRow[] = [];
    for (let d = 1; d <= 7; d++) u.push(...usage(40, { hoursAgo: (i) => d * 24 + 1 + (i % 20), provider: 'anthropic', job: 'research_mode', cost_usd: 0.3 }));
    u.push(...usage(782, { hoursAgo: (i) => 1 + (i % 22), provider: 'anthropic', job: 'research_mode_failed', cost_usd: 0.004 }));
    const r = evaluateSpendAlert(ok(u), ok([]), NOW);
    expect(r.findings.map((f) => [f.kind, f.key])).toEqual([['error', 'anthropic']]);
    expect(r.findings[0].detail).toMatch(/failure rate 100\.0% \(782\/782\)/);
  });

  it('replay the same outage as tool_errors records it today (research_quota events): billing alerts first', () => {
    const u = usage(782, { hoursAgo: (i) => 1 + (i % 22), provider: 'anthropic', job: 'research_mode_failed', cost_usd: 0.004 });
    const e = errs(782, { hoursAgo: (i) => 1 + (i % 22), ai_provider: 'anthropic', request_params: { kind: 'research_quota' }, error_message: 'research_quota: anthropic:claude HTTP 400 credit_balance_too_low' });
    const r = evaluateSpendAlert(ok(u), ok(e), NOW);
    expect(r.findings[0].kind).toBe('billing');
    expect(r.findings.map((f) => f.kind)).toContain('error');
  });

  it('unknown is never zero: an incomplete read alerts that the monitor is blind, even with no finding', () => {
    const r = evaluateSpendAlert({ rows: [], complete: false, error: 'statement timeout' }, ok([]), NOW);
    expect(r.complete).toBe(false);
    expect(r.unknown).toEqual(['llm_usage_log (statement timeout)']);
    const a = alertFor(r);
    expect(a?.subject).toBe('LLM spend/failure monitor incomplete: data unknown, not zero');
    expect(a?.html).toMatch(/unknown, not zero/);
  });

  it('rows outside the 8-day window, or in the future, are ignored', () => {
    const r = evaluateSpendAlert(ok([...usage(900, { hoursAgo: () => 24 * 9, cost_usd: 1 }), ...usage(900, { hoursAgo: () => -1, cost_usd: 1 })]), ok([]), NOW);
    expect(r.totals.recent_calls).toBe(0);
    expect(r.findings).toEqual([]);
  });

  it('providers are one name across both stores (claude/anthropic, groq70b/groq)', () => {
    expect(classifyErrorRow(errs(1, { hoursAgo: () => 1, request_params: { kind: 'answer_fallback' } })[0])).toBe('fallback');
    const r = evaluateSpendAlert(ok(usage(30, { hoursAgo: () => 1, provider: 'claude' })), ok(errs(10, { hoursAgo: () => 1, ai_provider: 'anthropic' })), NOW);
    expect(r.findings.map((f) => f.key)).toEqual(['anthropic']);
  });

  it('the alert never carries an address (none is read; the alert text is built from tool/provider names only)', () => {
    const { u, e } = normalWeek();
    const a = alertFor(evaluateSpendAlert(ok([...u, ...usage(800, { hoursAgo: () => 2, cost_usd: 0.01 })]), ok(e), NOW));
    expect(a).not.toBeNull();
    expect(`${a?.subject} ${a?.html}`).not.toMatch(/@/);
  });
});

describe('readers', () => {
  it('usage: pages newest-first by id and stops at the first row older than the window', async () => {
    const since = new Date(NOW.getTime() - 8 * 24 * H);
    const all = Array.from({ length: 2500 }, (_, i) => ({ id: 2500 - i, tool: 't', provider: 'openai', job: null, cost_usd: 0.01, created_at: at(i * 0.1) }));
    const calls: Array<number | null> = [];
    const r = await readUsageSince(async (before, limit) => {
      calls.push(before);
      const rows = all.filter((x) => before == null || x.id < before).slice(0, limit);
      return { data: rows, error: null };
    }, since);
    expect(r.complete).toBe(true);
    expect(r.rows.length).toBe(1921); // rows within 192h at 0.1h spacing: i = 0..1920
    expect(calls).toEqual([null, 1501]);
    expect(Object.keys(r.rows[0])).not.toContain('user_email');
  });

  it('usage: an error or the page cap is incomplete, never a short count', async () => {
    const since = new Date(NOW.getTime() - 8 * 24 * H);
    const failed = await readUsageSince(async () => ({ data: null, error: { message: 'timeout' } }), since);
    expect(failed).toEqual({ rows: [], complete: false, error: 'timeout' });
    let id = 10_000_000;
    const capped = await readUsageSince(async (_b, limit) => ({ data: Array.from({ length: limit }, () => ({ id: id--, tool: 't', provider: 'p', job: null, cost_usd: 0, created_at: at(1) })), error: null }), since);
    expect(capped.complete).toBe(false);
    expect(capped.rows.length).toBe(MAX_PAGES * PAGE_ROWS);
  });

  it('tool_errors: a failed page is incomplete', async () => {
    let n = 0;
    const r = await readErrorsSince(async (_o, limit) => (n++ === 0 ? { data: errs(limit, { hoursAgo: () => 1 }), error: null } : { data: null, error: { message: 'boom' } }));
    expect(r.complete).toBe(false);
    expect(r.rows.length).toBe(PAGE_ROWS);
  });
});
