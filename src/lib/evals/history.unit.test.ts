import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { historyRow, appendHistory, readHistory, assertPublic, historyPath } from './history';
import { buildRunFingerprint } from './fingerprint';
import type { SuiteRun } from './types';

const fp = buildRunFingerprint({
  git: { sha: 'a'.repeat(40), dirty: false }, suite: 'ask-mindy', config: 'terra-low',
  staging: { name: 'terra-low', value: { env: { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' } } }, models: ['openai:gpt-6.1-terra'],
  prompts: { 'case:r10:R1': 'Where should I start?' }, tools: [{ name: 'find_opportunities' }], cases: ['r10:R1', 'r10:R2'],
  settings: { host: 'https://my-preview.vercel.app', runs_per_case: 3, judge: null, budget_usd: 10 },
});

const run: SuiteRun = {
  suite: 'ask-mindy', kind: 'model', config: 'terra-low', sha: 'a'.repeat(40), at: '2030-01-02T03:04:05.000Z', runs_per_case: 3, stopped: null, fingerprint: fp,
  results: [
    { id: 'r10:R1', pass: true, score: 2, max: 2, axes: { grounding: true, trajectory: true }, failures: [], cost_usd: 0.01, ttft_ms: 900, latency_ms: 4000, error: null, blocker: true, held_out: false, runs: 3, passes: 3 },
    { id: 'r10:R2', pass: false, score: 0, max: 2, axes: { grounding: false }, failures: ['answer named a company that is not in the evidence: Acme Corp (acme@example.com)'], cost_usd: null, ttft_ms: 1500, latency_ms: 6000, error: 'HTTP 500 from https://my-preview.vercel.app/api', blocker: true, held_out: false, runs: 3, passes: 1 },
  ],
};

describe('eval run history (Q14): one row per run, public data only', () => {
  it('a row has suite, fingerprint, per-case and per-axis pass, cost and TTFT', () => {
    const row = historyRow(run);
    expect(row).toMatchObject({ v: 1, at: '2030-01-02T03:04:05.000Z', suite: 'ask-mindy', config: 'terra-low', kind: 'model', stopped: false, runs_per_case: 3 });
    expect(row.fingerprint!.id).toBe(fp.id);
    expect(row.cases).toEqual([
      { id: 'r10:R1', pass: true, axes: { grounding: true, trajectory: true }, blocker: true },
      { id: 'r10:R2', pass: false, axes: { grounding: false }, blocker: true },
    ]);
    expect(row.totals).toMatchObject({ cases: 2, passed: 1, failed: 1, ungraded: 0 });
    expect(row.axes).toEqual({ grounding: { passed: 1, total: 2 }, trajectory: { passed: 1, total: 1 } });
    // R2's cost is unknown for all 3 runs: counted as unmeasured runs, never $0.
    expect(row.cost).toEqual({ total_usd: 0.03, unmeasured_runs: 3, run_spend_usd: null }); // R1: $0.01 mean × 3 runs
    expect(row.ttft_ms).toEqual({ case_mean_p50: 900, case_mean_p95: 1500 });
  });

  it('PUBLIC ONLY: no answer text, failures, errors, prompt text or host ever reaches the row', () => {
    const json = JSON.stringify(historyRow(run));
    for (const leak of ['Acme Corp', 'acme@example.com', 'HTTP 500', 'my-preview.vercel.app', 'Where should I start?']) expect(json).not.toContain(leak);
    expect(historyRow(run).fingerprint!.settings).toMatchObject({ host: '[set]', runs_per_case: 3, budget_usd: 10 });
    expect(historyRow(run).fingerprint!.prompts['case:r10:R1']).toMatch(/^[0-9a-f]{64}$/); // hashes only
  });

  it('assertPublic refuses a row that carries an email, a URL or a token-like secret', () => {
    const row = historyRow(run);
    expect(() => assertPublic(row)).not.toThrow();
    expect(() => assertPublic({ ...row, config: 'a@b.com' })).toThrow(/email/);
    expect(() => assertPublic({ ...row, config: 'https://x.vercel.app' })).toThrow(/URL/);
    expect(() => assertPublic({ ...row, config: 'sk-live-ABCDEFGHIJKLMNOP1234' })).toThrow(/secret/);
  });

  it('two consecutive runs append two rows (JSONL), oldest first; readHistory parses them back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-'));
    const p = historyPath(dir, 'ask-mindy');
    expect(existsSync(p)).toBe(false);
    appendHistory(p, historyRow(run));
    appendHistory(p, historyRow({ ...run, at: '2030-01-03T00:00:00.000Z', results: run.results.map((r) => ({ ...r, pass: true })) }));
    const lines = readFileSync(p, 'utf8').trim().split('\n');
    expect(lines).toHaveLength(2);
    const rows = readHistory(p);
    expect(rows.map((r) => r.at)).toEqual(['2030-01-02T03:04:05.000Z', '2030-01-03T00:00:00.000Z']);
    expect(rows[1].totals.passed).toBe(2);
  });

  it('readHistory refuses valid JSON that is not a row, and reports the PHYSICAL line', async () => {
    const { writeFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-bad-'));
    const p = historyPath(dir, 'ask-mindy');
    appendHistory(p, historyRow(run));
    writeFileSync(p, readFileSync(p, 'utf8') + '\nnull\n');
    expect(() => readHistory(p)).toThrow(/line 3 is not a history row/);
  });

  it('a stopped run is recorded as stopped; a run without a fingerprint records null, never an invented id', () => {
    const row = historyRow({ ...run, stopped: 'budget reached', fingerprint: null });
    expect(row.stopped).toBe(true);
    expect(row.fingerprint).toBeNull();
  });
});

describe('pre-check @ d0dfe5dd: no free text in settings; cost per RUN; run spend; deployments differ', () => {
  it('P0: only allowlisted settings keep their value; profile_trade and any free text become "[set]"', () => {
    const fp2 = buildRunFingerprint({ ...{ git: { sha: 'a'.repeat(40), dirty: false }, suite: 's', config: null, staging: null, models: null, prompts: {}, tools: null, cases: [] }, settings: { runs_per_case: 3, budget_usd: 10, judge: 'claude-opus-5-5', profile_trade: 'janitorial for Acme Holdings in Tampa', token: 'abc', host: 'https://x.vercel.app' } });
    const row = historyRow({ ...run, fingerprint: fp2 });
    expect(row.fingerprint!.settings).toMatchObject({ runs_per_case: 3, budget_usd: 10, judge: '[set]', profile_trade: '[set]', token: '[set]', host: '[set]' });
    expect(row.fingerprint!.settings!.judge_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain('Acme Holdings');
  });

  it('P0: total cost sums every measured RUN (3 runs at $0.01 = $0.03), and an unpriced attempt is an unmeasured run', async () => {
    const { aggregate } = await import('./harness');
    const c = aggregate({ id: 'a' }, [
      { id: 'a', pass: true, failures: [], cost_usd: 0.01 }, { id: 'a', pass: true, failures: [], cost_usd: 0.01 }, { id: 'a', pass: true, failures: [], cost_usd: 0.01 },
    ], 3);
    const d = aggregate({ id: 'b' }, [{ id: 'b', pass: true, failures: [], cost_usd: 0.02 }, { id: 'b', pass: true, failures: [], cost_usd: null }], 2);
    const row = historyRow({ ...run, results: [c, d], fingerprint: null });
    expect(row.cost.total_usd).toBeCloseTo(0.05, 6);
    expect(row.cost.unmeasured_runs).toBe(1);
  });

  it('P0: the run’s measured spend (incl. ungraded calls like a follow-up’s parent) is recorded when supplied', () => {
    expect(historyRow(run, { runSpendUsd: 0.4321 }).cost.run_spend_usd).toBe(0.4321);
    expect(historyRow(run).cost.run_spend_usd).toBeNull();
  });

  it('P1: live-surfaces against two deployments never shares a fingerprint, and records origins only', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const { liveSurfacesSuite } = await import('./suites/live-surfaces');
    const ctx = (args: Record<string, string | undefined>) => ({ config: null, outDir: '/tmp', args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
    const git = { sha: 'a'.repeat(40), dirty: false };
    const suite = liveSurfacesSuite() as unknown as import('./types').Suite<import('./types').EvalCase>;
    const a = suiteRunFingerprint(suite, ctx({ base: 'https://a.vercel.app/x?t=SECRET' }), { git });
    const b = suiteRunFingerprint(suite, ctx({ base: 'https://b.vercel.app' }), { git });
    expect(a.id).not.toBe(b.id);
    expect(JSON.stringify(a)).not.toContain('SECRET');
  });
});

describe('pre-check @ 6024deaa: unpriced = unmeasured; spend only when fully measured; judge must be a model id; replay inputs hashed', () => {
  it('P0: a judge value that is not a model id (e.g. a credential in the wrong env var) is never stored', () => {
    const mk = (judge: string) => historyRow({ ...run, fingerprint: buildRunFingerprint({ git: { sha: null, dirty: null }, suite: 's', config: null, staging: null, models: null, prompts: {}, tools: null, cases: [], settings: { judge } }) }).fingerprint!.settings!.judge;
    // History never publishes the judge value (a credential can look like a model id, e.g. "openai…").
    expect(mk('claude-opus-5-5')).toBe('[set]');
    expect(mk('openaiXa9fKq2LmZ7tR4vB9xY')).toBe('[set]');
    expect(mk('sk-ant-api03-SECRET')).toBe('[set]');
  });

  it('P0: the spend tracker reports unmeasured calls, so a run with one is never published as a measured spend', async () => {
    const { spendTracker } = await import('./harness');
    const t = spendTracker('model', 10);
    t.addSpend(0.02);
    expect(t.unmeasuredCalls()).toBe(0);
    t.addSpend(null);
    expect(t.unmeasuredCalls()).toBe(1);
  });

  it('P1: mcp-find-replay hashes the snapshot and classification CONTENTS into the fingerprint', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'replay-fp-'));
    const a = join(dir, 'a.json'); const b = join(dir, 'b.json');
    writeFileSync(a, '{"x":1}'); writeFileSync(b, '{"x":2}');
    const { suiteRunFingerprint } = await import('./harness');
    const { findReplaySuite } = await import('./suites/find-replay');
    const suite = findReplaySuite() as unknown as import('./types').Suite<import('./types').EvalCase>;
    const ctx = (args: Record<string, string>) => ({ config: null, outDir: dir, args, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false });
    const git = { sha: 'a'.repeat(40), dirty: false };
    const fa = suiteRunFingerprint(suite, ctx({ snapshot: a }), { git });
    const fb = suiteRunFingerprint(suite, ctx({ snapshot: b }), { git });
    expect(fa.settings?.snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fa.id).not.toBe(fb.id);
    expect(historyRow({ ...run, fingerprint: fa }).fingerprint!.settings!.snapshot_sha256).toBe(fa.settings?.snapshot_sha256);
  });
});

describe('pre-check @ 3e6cecc2: one unmeasured rule; config and profile text never raw', () => {
  it('isUnmeasuredUsage: missing, zero tokens, or an unpriced model ($0) are all unmeasured', async () => {
    const { isUnmeasuredUsage } = await import('./history');
    const u = { missing: false, prompt_tokens: 100, completion_tokens: 20, cost_usd: 0.003 };
    expect(isUnmeasuredUsage(u)).toBe(false);
    expect(isUnmeasuredUsage({ ...u, missing: true })).toBe(true);
    expect(isUnmeasuredUsage({ ...u, prompt_tokens: 0, completion_tokens: 0 })).toBe(true);
    expect(isUnmeasuredUsage({ ...u, cost_usd: 0 })).toBe(true);
  });

  it('a free-form --config (e.g. a pasted token) is published as "[set]"; a config id is kept', () => {
    const known = buildRunFingerprint({ git: { sha: null, dirty: null }, suite: 's', config: 'luna-low', staging: { name: 'luna-low', value: {} }, models: null, prompts: {}, tools: null, cases: [] });
    expect(historyRow({ ...run, config: 'luna-low', fingerprint: known }).config).toBe('luna-low');
    // A lowercase token-looking value is NOT a known config: never published.
    expect(historyRow({ ...run, config: 'abc123def456ghi789', fingerprint: null }).config).toBe('[set]');
    expect(historyRow({ ...run, config: 'luna-low', fingerprint: null }).config).toBe('[set]');
  });

  it('ask-mindy: --profile-trade reaches the fingerprint as a hash only, never the words', async () => {
    const { suiteRunFingerprint } = await import('./harness');
    const { askMindySuite } = await import('./suites/ask-mindy');
    const ctx = { config: 'current', outDir: '/tmp', args: { host: 'https://x.vercel.app', 'profile-trade': 'janitorial for Acme Holdings' }, spentUsd: () => 0, addSpend: () => {}, overBudget: () => false };
    const fp2 = suiteRunFingerprint(askMindySuite() as unknown as import('./types').Suite<import('./types').EvalCase>, ctx, { git: { sha: 'a'.repeat(40), dirty: false } });
    expect(JSON.stringify(fp2)).not.toContain('Acme Holdings');
    expect(fp2.settings?.profile_trade_sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('pre-check @ 3b42cb81: summary total counts every run', () => {
  it('summarize().cost.total_usd sums every measured RUN (3 × $0.01 = $0.03); per_case stays the mean', async () => {
    const { aggregate, summarize } = await import('./harness');
    const c = aggregate({ id: 'a' }, [1, 2, 3].map(() => ({ id: 'a', pass: true, failures: [], cost_usd: 0.01 })), 3);
    const s = summarize({ suite: 's', kind: 'model', config: null, sha: null, at: '2030-01-01T00:00:00Z', runs_per_case: 3, results: [c], stopped: null, fingerprint: null });
    expect(s.cost.total_usd).toBeCloseTo(0.03, 6);
    expect(s.cost.per_case_usd).toBeCloseTo(0.01, 6);
  });
});

describe('pre-check @ 846cc97f: partial pricing is unmeasured; judge only as a model id; summary counts unmeasured RUNS', () => {
  it('a turn with a priced planner and an unpriced answer is unmeasured (partial cost)', async () => {
    const { isUnmeasuredUsage } = await import('./history');
    expect(isUnmeasuredUsage({ missing: false, prompt_tokens: 500, completion_tokens: 50, cost_usd: 0.002, unpriced_steps: 1 })).toBe(true);
    const { turnUsage } = await import('../chat/eval/eval-run');
    const u = turnUsage([{ planner: { model: 'gpt-4o', usage: { prompt_tokens: 100, completion_tokens: 10 } }, answer: { model: 'no-such-model-xyz', usage: { prompt_tokens: 100, completion_tokens: 10 } } }]);
    expect(u.unpriced_steps).toBe(1);
    expect(isUnmeasuredUsage(u)).toBe(true);
  });

  it('publicModelId keeps a model id and hides anything else', async () => {
    const { publicModelId } = await import('./history');
    expect(publicModelId('claude-opus-5-5')).toBe('claude-opus-5-5');
    expect(publicModelId('abcdef0123456789secret')).toBe('[set]');
  });

  it('summary.cost.unmeasured counts unmeasured RUNS (one priced + one unpriced attempt → 1)', async () => {
    const { aggregate, summarize } = await import('./harness');
    const c = aggregate({ id: 'a' }, [{ id: 'a', pass: true, failures: [], cost_usd: 0.01 }, { id: 'a', pass: true, failures: [], cost_usd: null }], 2);
    const s = summarize({ suite: 's', kind: 'model', config: null, sha: null, at: '2030-01-01T00:00:00Z', runs_per_case: 2, results: [c], stopped: null, fingerprint: null });
    expect(s.cost.unmeasured).toBe(1);
  });
});

describe('pre-check @ f8fc9a3f: a step without usage makes the turn unmeasured', () => {
  it('a priced planner + an answer step with no usage → unpriced_steps 1 → unmeasured', async () => {
    const { turnUsage } = await import('../chat/eval/eval-run');
    const { isUnmeasuredUsage } = await import('./history');
    const u = turnUsage([{ planner: { model: 'gpt-4o', usage: { prompt_tokens: 100, completion_tokens: 10 } }, answer: { model: 'gpt-4o' } }]);
    expect(u.unpriced_steps).toBe(1);
    expect(isUnmeasuredUsage(u)).toBe(true);
  });
});

describe('pre-check @ 1a75529c: an answer step reporting usage {} is unmeasured', () => {
  it('a priced planner + an answer with usage {} → unmeasured', async () => {
    const { turnUsage } = await import('../chat/eval/eval-run');
    const { isUnmeasuredUsage } = await import('./history');
    const u = turnUsage([{ planner: { model: 'gpt-4o', usage: { prompt_tokens: 100, completion_tokens: 10 } }, answer: { model: 'gpt-4o', usage: {} } }]);
    expect(u.unpriced_steps).toBe(1);
    expect(isUnmeasuredUsage(u)).toBe(true);
  });
});

describe('pre-check @ a8858e06: the public guard checks object KEYS too', () => {
  it('a private value in an axis name (a key) is refused', () => {
    const row = historyRow(run);
    expect(() => assertPublic({ ...row, axes: { 'leak@example.com': { passed: 1, total: 1 } } })).toThrow(/email/);
  });
});

describe('pre-check @ 4983becf: legacy totals and per-run axes', () => {
  it('a case without cost_total_usd publishes mean × runs (3 runs averaging $0.01 → $0.03)', () => {
    const legacy = { ...run.results[0], cost_total_usd: undefined, cost_unmeasured_runs: undefined, cost_usd: 0.01, runs: 3 };
    expect(historyRow({ ...run, results: [legacy], fingerprint: null }).cost.total_usd).toBeCloseTo(0.03, 6);
  });
  it('an axis that failed in ANY run is failed (two runs failing different axes)', async () => {
    const { aggregate } = await import('./harness');
    const c = aggregate({ id: 'a' }, [
      { id: 'a', pass: false, failures: ['x'], axes: { grounding: false, trajectory: true } },
      { id: 'a', pass: false, failures: ['y'], axes: { grounding: true, trajectory: false } },
    ], 2);
    expect(c.axes).toEqual({ grounding: false, trajectory: false });
  });
});

describe('pre-check @ d1ff9b09: a missing answer step is unmeasured; readHistory checks the row shape', () => {
  it('planner usage but NO answer step in the report → unmeasured (planner-only cost is partial)', async () => {
    const { turnUsage } = await import('../chat/eval/eval-run');
    const { isUnmeasuredUsage } = await import('./history');
    const u = turnUsage([{ planner: { model: 'gpt-4o', usage: { prompt_tokens: 100, completion_tokens: 10 } } }]);
    expect(u.unpriced_steps).toBe(1);
    expect(isUnmeasuredUsage(u)).toBe(true);
  });

  it('a JSON line with only v/suite/cases is not a history row', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-shape-'));
    const p = historyPath(dir, 'ask-mindy');
    mkdirSync(join(dir, 'evals', 'history'), { recursive: true });
    writeFileSync(p, JSON.stringify({ v: 1, suite: 'ask-mindy', cases: [] }) + '\n');
    expect(() => readHistory(p)).toThrow(/line 1 is not a history row/);
  });
});

describe('pre-check @ 72912d71: readHistory checks every case entry', () => {
  it('a row with cases: [null] is not a history row', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const dir = mkdtempSync(join(tmpdir(), 'eval-history-cases-'));
    const p = historyPath(dir, 'ask-mindy');
    mkdirSync(join(dir, 'evals', 'history'), { recursive: true });
    writeFileSync(p, JSON.stringify({ ...historyRow(run), cases: [null] }) + '\n');
    expect(() => readHistory(p)).toThrow(/line 1 is not a history row/);
  });
});

describe('pre-check @ 80937b26: summary and history agree on a case without a stored total', () => {
  it('summarize() total = mean × runs, like history (3 runs averaging $0.01 → $0.03)', async () => {
    const { summarize } = await import('./harness');
    const legacy = { ...run.results[0], cost_total_usd: undefined, cost_unmeasured_runs: undefined, cost_usd: 0.01, runs: 3 };
    const s = summarize({ ...run, results: [legacy], fingerprint: null });
    expect(s.cost.total_usd).toBeCloseTo(0.03, 6);
    expect(historyRow({ ...run, results: [legacy], fingerprint: null }).cost.total_usd).toBeCloseTo(0.03, 6);
  });
});
