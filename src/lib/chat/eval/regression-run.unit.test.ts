import { describe, it, expect } from 'vitest';
import { ANSWER_CAP, runBatch, diffRuns, shouldAlert, alertDecision, NO_EVIDENCE_ERROR, regressionReport, remaining, gradeTurn, regressionPrompts, type RegressionStore, type RegressionResult, type RegressionRun, type RegressionPrompt, type AskResult } from './regression-run';
import type { CompetitionPrompt } from './competition-grade';
import { PROVIDER_QUOTA_ERROR } from './chat-client';
import type { BenchmarkPrompt } from './benchmark-run';

function memoryStore(): RegressionStore & { runs: RegressionRun[]; rows: RegressionResult[] } {
  const runs: RegressionRun[] = [];
  const rows: RegressionResult[] = [];
  const abandoned = new Set<string>();
  return {
    runs, rows,
    async openRun() { return runs.find((r) => !r.completed_at && !abandoned.has(r.run_id)) ?? null; },
    async startRun(run_id, started_at) { const r = { run_id, started_at, completed_at: null }; runs.push(r); return r; },
    async results(id) { return rows.filter((r) => r.run_id === id); },
    async saveResult(r) { rows.push(r); },
    async completeRun(id, at) { runs.find((r) => r.run_id === id)!.completed_at = at; },
    async lastCompletedRun(before) { return [...runs].reverse().find((r) => r.run_id !== before && r.completed_at) ?? null; },
    async latestRun() { return runs.at(-1) ?? null; },
    async abandonRun(id) { abandoned.add(id); },
  };
}

const C = (id: string, extra: Partial<CompetitionPrompt> = {}): CompetitionPrompt => ({ id, group: 'A', prompt: `prompt ${id}`, surface: 'app', trade_terms: ['plumbing'], ...extra });
const B = (id: string): BenchmarkPrompt => ({ id, prompt: `bench ${id}`, surface: 'app', mode: 'research', dimensions: ['dates'] });
const PROMPTS: RegressionPrompt[] = regressionPrompts([C('C1'), C('C31', { follow_up_of: 'C1' })], [B('B1'), B('H1')]);
const GOOD = '1. Plumbing work at the VA. Next step: start with the VA small business office.';
const answer = (text: string, ms = 10): AskResult => ({ answer: text, evidence: [], engine: 'research', error: null, ms, sessionId: 'sess-1' });

/** A clock that advances by each turn's ms. */
function clock() { let t = 0; return { now: () => t, tick: (ms: number) => { t += ms; } }; }

describe('regression run planning', () => {
  it('covers the competition suite and the baseline B-prompts only (H/N routing is a unit test)', () => {
    expect(PROMPTS.map((p) => `${p.set}:${p.id}`)).toEqual(['competition:C1', 'competition:C31', 'baseline:B1']);
  });
  it('a run spans fires: stops at the time budget, resumes the open run, completes when nothing remains', async () => {
    const store = memoryStore();
    const c = clock();
    const ask = async (p: RegressionPrompt) => { c.tick(100_000); return answer(GOOD); };
    let id = 0;
    const opts = { store, prompts: PROMPTS, ask, now: c.now, newRunId: () => `run-${++id}`, budgetMs: 250_000, estimateMs: 100_000 };
    const first = await runBatch(opts);
    expect(first).toMatchObject({ run_id: 'run-1', ran: ['competition:C1', 'competition:C31'], remaining: 1, completed: false });
    const second = await runBatch(opts);
    expect(second).toMatchObject({ run_id: 'run-1', ran: ['baseline:B1'], remaining: 0, completed: true });
    expect(second.diff!.had_previous).toBe(false);
    expect(store.runs).toHaveLength(1);
  });
  it('a follow-up gets its parent\'s turn as history and continues its session', async () => {
    const store = memoryStore();
    const c = clock();
    const seen: Array<{ id: string; history: unknown[]; session: string | null }> = [];
    const ask = async (p: RegressionPrompt, history: unknown[], session: string | null) => { seen.push({ id: p.id, history, session }); c.tick(1); return answer(GOOD); };
    await runBatch({ store, prompts: PROMPTS, ask, now: c.now, newRunId: () => 'r', budgetMs: 10_000_000 });
    expect(seen[1]).toEqual({ id: 'C31', history: [{ role: 'user', content: 'prompt C1' }, { role: 'assistant', content: GOOD }], session: 'sess-1' });
  });
  it('the whole answer is stored (capped), and a resumed run gives a follow-up its parent\'s full answer', async () => {
    const long = `${GOOD}\n${'Row detail. '.repeat(400)}`; // ~4.9k chars: past the old 600 cut
    expect(gradeTurn(PROMPTS[0], answer(long), 'r').answer_excerpt).toBe(long);
    expect(gradeTurn(PROMPTS[0], answer('x'.repeat(ANSWER_CAP + 50)), 'r').answer_excerpt).toHaveLength(ANSWER_CAP);
    const store = memoryStore();
    const c = clock();
    const seen: Array<{ id: string; history: Array<{ content: string }> }> = [];
    const ask = async (p: RegressionPrompt, history: Array<{ role: 'user' | 'assistant'; content: string }>) => { seen.push({ id: p.id, history }); c.tick(100_000); return answer(p.id === 'C1' ? long : GOOD); };
    const opts = { store, prompts: PROMPTS, ask, now: c.now, newRunId: () => 'r', budgetMs: 150_000, estimateMs: 100_000 };
    await runBatch(opts); // C1 only, then the budget stops the fire
    await runBatch(opts); // resumes: C31's parent history comes from the stored row
    expect(seen.find((x) => x.id === 'C31')?.history[1]?.content).toBe(long);
  });
  it('a thrown request is stored as an ungraded error, never a pass', async () => {
    const store = memoryStore();
    const c = clock();
    await runBatch({ store, prompts: PROMPTS.slice(0, 1), ask: async () => { throw new Error('ECONNRESET'); }, now: c.now, newRunId: () => 'r', budgetMs: 1e9 });
    expect(store.rows[0]).toMatchObject({ pass: null, error: 'request: ECONNRESET' });
  });
});

describe('grading', () => {
  it('competition prompts use the competition grader; an empty answer is ungraded', () => {
    const p = PROMPTS[0];
    expect(gradeTurn(p, answer(GOOD), 'r').pass).toBe(true);
    const bad = gradeTurn(p, answer('Here is HVAC work.'), 'r');
    expect(bad.pass).toBe(false);
    expect(bad.failed_checks.join(' ')).toMatch(/named_trade/);
    expect(gradeTurn(p, answer('   '), 'r')).toMatchObject({ pass: null, error: 'empty answer' });
  });
  it('baseline prompts use the deterministic benchmark grader (a freshness date fails the dates gate)', () => {
    const p = PROMPTS[2];
    expect(gradeTurn(p, answer('Open notice found.'), 'r').pass).toBe(true);
    expect(gradeTurn(p, answer('As of November 2026, one notice is open.'), 'r')).toMatchObject({ pass: false });
  });
});

describe('diff, alert and report', () => {
  const R = (id: string, pass: boolean | null, extra: Partial<RegressionResult> = {}): RegressionResult => ({ run_id: 'x', set: 'competition', prompt_id: id, pass, failed_checks: pass === false ? ['coverage: no line'] : [], error: null, answer_excerpt: '', engine: 'research', ms: 1, ...extra });
  it('pass→fail is a regression; fail→pass is fixed; new prompts are listed, not alerted', () => {
    const d = diffRuns([R('C1', true), R('C2', false), R('C3', true)], [R('C1', false), R('C2', true), R('C3', true), R('C9', false)]);
    expect(d.regressions.map((r) => r.prompt_id)).toEqual(['C1']);
    expect(d.fixed.map((r) => r.prompt_id)).toEqual(['C2']);
    expect(d.new_failing.map((r) => r.prompt_id)).toEqual(['C9']);
    expect(d.counts).toEqual({ total: 4, pass: 2, fail: 2, ungraded: 0 });
    expect(shouldAlert(d)).toBe(true);
  });
  it('an error on a prompt that passed is a regression; a mostly ungraded run alerts even without one', () => {
    expect(diffRuns([R('C1', true)], [R('C1', null, { error: 'HTTP 500' })]).regressions).toHaveLength(1);
    const broken = diffRuns(null, [R('C1', null, { error: 'x' }), R('C2', null, { error: 'x' }), R('C3', true)]);
    expect(broken.regressions).toEqual([]);
    expect(shouldAlert(broken)).toBe(true);
    expect(shouldAlert(diffRuns([R('C1', true)], [R('C1', true)]))).toBe(false);
  });
  it('the report names each regression with its failed checks', () => {
    const d = diffRuns([R('C1', true)], [R('C1', false)]);
    const t = regressionReport(d, { run_id: 'run-7', host: 'https://getmindy.ai', completed_at: '2026-11-29T10:00:00Z' });
    expect(t).toMatch(/^Ask Mindy scheduled regression: run-7 on https:\/\/getmindy\.ai, completed 2026-11-29 10:00 UTC/);
    expect(t).toMatch(/Regressions \(passed last run, not now\): 1\n- competition\/C1: coverage: no line/);
  });
  it('remaining() skips prompts already graded in this run', () => {
    expect(remaining(PROMPTS, [R('C1', true)]).map((p) => p.id)).toEqual(['C31', 'B1']);
  });
});

describe('requireEvidence (production runs)', () => {
  it('a turn with no tool evidence is ungraded, never a text-only pass', () => {
    const p = regressionPrompts([C('C1')], [])[0];
    const r = gradeTurn(p, { answer: GOOD, evidence: [], engine: 'research', error: null, ms: 1, sessionId: null }, 'r', { requireEvidence: true });
    expect(r).toMatchObject({ pass: null });
    expect(r.error).toMatch(/^no tool evidence/);
    const ok = gradeTurn(p, { answer: GOOD, evidence: [{ tool: 'get_expiring_contracts', status: 'success', result_excerpt: '{}' }], engine: 'research', error: null, ms: 1, sessionId: null }, 'r', { requireEvidence: true });
    expect(ok.pass).toBe(true);
  });
});

describe('per-turn deadline and save/plan evidence (stuck run, 2026-11-30)', () => {
  it('each ask gets the time left; no turn starts with less than minTurnMs before the hard deadline', async () => {
    const store = memoryStore();
    const c = clock();
    const seen: number[] = [];
    const ask = async (_p: RegressionPrompt, _h: unknown[], _s: string | null, limits?: { timeLeftMs: number }) => { seen.push(limits!.timeLeftMs); c.tick(700_000); return answer(GOOD); };
    const out = await runBatch({ store, prompts: PROMPTS, ask, now: c.now, newRunId: () => 'r', budgetMs: 1e12, hardDeadlineMs: 755_000, minTurnMs: 60_000 });
    expect(seen).toEqual([755_000]); // 55 s left after the first turn: under minTurnMs, so the next turn waits for the next fire
    expect(out).toMatchObject({ completed: false, ran: ['competition:C1'] });
  });
  it('a save follow-up with no tool evidence is graded on its save card; any other prompt with none is not graded', () => {
    const save = regressionPrompts([C('C1'), C('C35', { follow_up_of: 'C1', kind: 'save' })], [])[1];
    const carded = { ...answer('I set up the search; confirm it with the button.'), evidence: [], actions: [{ name: 'save_search', needs_confirm: true }] };
    const notCarded = { ...answer('Saved it for you.'), evidence: [], actions: [] };
    expect(gradeTurn(save, carded, 'r', { requireEvidence: true })).toMatchObject({ pass: true, error: null });
    expect(gradeTurn(save, notCarded, 'r', { requireEvidence: true })).toMatchObject({ pass: false, error: null });
    expect(gradeTurn(PROMPTS[0], { ...answer(GOOD), evidence: [] }, 'r', { requireEvidence: true })).toMatchObject({ pass: null, error: expect.stringMatching(/no tool evidence/) });
  });
  it('a plan answer with empty evidence can never pass vacuously: coverage and lag are "does not apply", and the turn is not graded (Reviewer A on #2802)', async () => {
    const { gradeCompetition } = await import('./competition-grade');
    const planP = C('C34', { follow_up_of: 'C1', kind: 'plan' });
    const planAnswer = 'Action plan: 1. Call the base contracting office. 2. Register in SAM. Defense data has a 90-day delay.';
    const g = gradeCompetition(planP, { answer: planAnswer, evidence: '', tools: [], actions: [] });
    expect(g.checks.find((c) => c.check === 'coverage')?.pass).toBeNull();
    // a lag MENTION without its source link fails; it is never a vacuous pass
    expect(g.checks.find((c) => c.check === 'sourced_lag_line')?.pass).toBe(false);
    const plan = regressionPrompts([C('C1'), planP], [])[1];
    const quiet = { ...answer('Action plan: call the base contracting office this week.'), evidence: [] };
    expect(gradeTurn(plan, quiet, 'r', { requireEvidence: true })).toMatchObject({ pass: null, error: 'no tool evidence and nothing substantive to grade' });
  });
});

describe('nightly cadence (a full run + alert every 10 minutes inside the 02:00–04:59 window)', () => {
  const H = 60 * 60 * 1000;
  it('reproduction: back-to-back fires after a completed run do NOT start a new run within the minimum interval', async () => {
    const store = memoryStore();
    let t = Date.parse('2025-01-10T03:31:00Z');
    let asks = 0;
    let id = 0;
    const opts = { store, prompts: PROMPTS, ask: async () => { asks++; return answer(GOOD); }, now: () => t, newRunId: () => `run-${++id}`, budgetMs: 10_000_000, minRunIntervalMs: 20 * H };
    expect(await runBatch(opts)).toMatchObject({ run_id: 'run-1', completed: true });
    const askedFirst = asks;
    t += 10 * 60 * 1000; // the next fire, 10 minutes later
    const next = await runBatch(opts);
    expect(next).toMatchObject({ skipped: 'recent_run', completed: false, ran: [] });
    expect(asks).toBe(askedFirst);
    expect(store.runs).toHaveLength(1);
    t += 21 * H; // the next night
    expect(await runBatch(opts)).toMatchObject({ run_id: 'run-2', completed: true });
  });
  it('an OPEN run still resumes inside the interval (batch-resume is unchanged)', async () => {
    const store = memoryStore();
    const c = clock();
    const ask = async () => { c.tick(100_000); return answer(GOOD); };
    const opts = { store, prompts: PROMPTS, ask, now: c.now, newRunId: () => 'run-1', budgetMs: 250_000, estimateMs: 100_000, minRunIntervalMs: 20 * H };
    expect(await runBatch(opts)).toMatchObject({ completed: false, remaining: 1 });
    expect(await runBatch(opts)).toMatchObject({ run_id: 'run-1', completed: true });
  });
  it('a run whose first turns all arrive without tool evidence is abandoned: no more chat calls, nothing graded', async () => {
    const store = memoryStore();
    const many = regressionPrompts([C('C1'), C('C2'), C('C3'), C('C4'), C('C5')], []);
    let asks = 0;
    const out = await runBatch({ store, prompts: many, ask: async () => { asks++; return answer(GOOD); }, now: () => 0, newRunId: () => 'run-1', budgetMs: 10_000_000, requireEvidence: true, noEvidenceProbe: 3 });
    expect(out).toMatchObject({ run_id: 'run-1', cannot_grade: true, completed: false });
    expect(asks).toBe(3);
    expect(await store.openRun()).toBeNull();
  });
  it('credit exhausted: the run stops at the first such turn, is abandoned, and saves no result (2026-12-04/05)', async () => {
    const store = memoryStore();
    const many = regressionPrompts([C('C1'), C('C2'), C('C3'), C('C4'), C('C5')], []);
    let asks = 0;
    const out = await runBatch({
      store, prompts: many, now: () => 0, newRunId: () => 'run-1', budgetMs: 10_000_000,
      ask: async () => { asks++; return { ...answer('I could not finish this research because a service did not respond.'), error: PROVIDER_QUOTA_ERROR }; },
    });
    expect(out).toMatchObject({ run_id: 'run-1', provider_quota: true, completed: false, ran: [] });
    expect(asks).toBe(1);
    expect(store.rows).toHaveLength(0);
    expect(await store.openRun()).toBeNull();
  });
  it('any other turn error is graded as not-graded and the run continues', async () => {
    const store = memoryStore();
    let asks = 0;
    const out = await runBatch({ store, prompts: PROMPTS, now: () => 0, newRunId: () => 'run-1', budgetMs: 10_000_000, ask: async () => { asks++; return { ...answer(''), error: 'turn failed: provider_error' }; } });
    expect(out.provider_quota).toBeUndefined();
    expect(asks).toBe(PROMPTS.length);
  });
  it('one turn WITH evidence among the first ones keeps the run going', async () => {
    const store = memoryStore();
    const many = regressionPrompts([C('C1'), C('C2'), C('C3'), C('C4')], []);
    let n = 0;
    const ask = async () => ({ ...answer(GOOD), evidence: ++n === 2 ? [{ tool: 'find_opportunities', status: 'ok' }] : [] });
    const out = await runBatch({ store, prompts: many, ask, now: () => 0, newRunId: () => 'run-1', budgetMs: 10_000_000, requireEvidence: true, noEvidenceProbe: 3 });
    expect(out).toMatchObject({ completed: true });
    expect(n).toBe(4);
  });
});

describe('alertDecision', () => {
  const R = (id: string, pass: boolean | null, extra: Partial<RegressionResult> = {}): RegressionResult => ({ run_id: 'x', set: 'competition', prompt_id: id, pass, failed_checks: [], error: null, answer_excerpt: '', engine: 'research', ms: 1, ...extra });
  const noEv = (id: string) => R(id, null, { error: NO_EVIDENCE_ERROR });
  it('reproduction: 42/43 ungraded for no evidence is ONE "can\'t grade" signal, not a regression list', () => {
    const curr = [...Array.from({ length: 42 }, (_, i) => noEv(`C${i}`)), R('C99', true)];
    expect(alertDecision(diffRuns(null, curr))).toBe('cannot_grade');
    expect(alertDecision(diffRuns(curr, curr))).toBe('cannot_grade');
  });
  it('0 regressions and nothing changed vs the last run: no alert', () => {
    const curr = [R('C1', true), R('C2', null, { error: 'HTTP 500' }), R('C3', null, { error: 'HTTP 500' })];
    expect(alertDecision(diffRuns(curr, curr))).toBe('none');
    expect(alertDecision(diffRuns([R('C1', true)], [R('C1', true)]))).toBe('none');
  });
  it('a regression alerts; a mostly-ungraded run alerts when it is new or changed', () => {
    expect(alertDecision(diffRuns([R('C1', true)], [R('C1', false)]))).toBe('regression');
    const broken = [R('C1', null, { error: 'x' }), R('C2', null, { error: 'x' }), R('C3', true)];
    expect(alertDecision(diffRuns(null, broken))).toBe('ungraded');
    expect(alertDecision(diffRuns([R('C1', false), R('C2', false), R('C3', false)], broken))).toBe('ungraded'); // changed, no pass→fail
  });
});

