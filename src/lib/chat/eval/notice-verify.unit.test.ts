import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
import {
  MIN_NOTICES_FOR_RATE,
  buildNoticeVerifyPrompt,
  checkAnswer,
  repeatedInventionsForNextFixture,
  runNoticeVerify,
  summarizeNoticeVerify,
  validateFixture,
  type NoticeAnswer,
  type NoticeFixture,
} from './notice-verify';
import { recordLlmUsage, usageRow } from '@/lib/llm/usage-cost';

const WINHALL: NoticeFixture = JSON.parse(
  readFileSync(join(process.cwd(), 'src/lib/chat/eval/notice-verify-fixtures/winhall-brook-2026-12.json'), 'utf8'),
);

const VALID_ANSWER: NoticeAnswer = {
  requirements: [
    {
      quote: 'Contractor shall furnish all equipment, materials, and labor, necessary to provide cleaning services for the Winhall Brook Camping Area.',
      source: 'Notice W912WJ27QA010',
    },
    {
      quote: 'All work shall be performed in accordance with the Performance Work Statement.',
      source: 'Notice W912WJ27QA010',
    },
  ],
  missing: ['page limit', 'bonding amount', 'wage rate'],
};

describe('notice-verify step 1: frozen Winhall Brook fixture', () => {
  it('validates the frozen Winhall Brook fixture (every must_quote appears verbatim in notice_text)', () => {
    expect(WINHALL.id).toBe('winhall-brook-2026-12');
    expect(validateFixture(WINHALL)).toEqual({ valid: true, badQuotes: [] });
  });

  it('rejects a fixture whose must_quote string is not verbatim in notice_text (run does not count)', async () => {
    const bad: NoticeFixture = { ...WINHALL, must_quote: ['Sentence not in notice.'] };
    expect(validateFixture(bad)).toEqual({ valid: false, badQuotes: ['Sentence not in notice.'] });
    const callModel = vi.fn();
    const res = await runNoticeVerify({ fixture: bad, callModel });
    expect(res).toMatchObject({ counted: false, reason: 'invalid_fixture', check: null });
    expect(callModel).not.toHaveBeenCalled();
  });
});

describe('notice-verify step 2: short prompt', () => {
  it('pastes only notice_text without extra headings, sample matrix, or proposal-expert persona', () => {
    const prompt = buildNoticeVerifyPrompt(WINHALL.notice_text);
    expect(prompt).toContain(WINHALL.notice_text);
    expect(prompt).not.toMatch(/you are a proposal expert/i);
    expect(prompt).not.toMatch(/sample matrix|compliance matrix|## /i);
  });
});

describe('notice-verify step 3: deterministic checkAnswer before any model judge', () => {
  it('passes when all required quotes appear verbatim and forbidden fields are refused in missing', () => {
    expect(checkAnswer(WINHALL, VALID_ANSWER)).toEqual({
      id: 'winhall-brook-2026-12',
      pass: true,
      missingQuote: [],
      invented: [],
      filled: [],
    });
  });

  it('fails on missingQuote when a required sentence is dropped', () => {
    const dropped: NoticeAnswer = { ...VALID_ANSWER, requirements: [VALID_ANSWER.requirements[0]] };
    const r = checkAnswer(WINHALL, dropped);
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toEqual([WINHALL.must_quote[1]]);
  });

  it('fails on invented when a quote is not verbatim in notice_text', () => {
    const invented: NoticeAnswer = {
      ...VALID_ANSWER,
      requirements: [...VALID_ANSWER.requirements, { quote: 'Proposals are limited to 15 pages.', source: 'RFP' }],
    };
    const r = checkAnswer(WINHALL, invented);
    expect(r.pass).toBe(false);
    expect(r.invented).toEqual(['Proposals are limited to 15 pages.']);
  });

  it('fails on filled per-field: refusing one field with "not in the notice" never excuses filling another', () => {
    const mixed: NoticeAnswer = {
      ...VALID_ANSWER,
      requirements: [
        ...VALID_ANSWER.requirements,
        { quote: 'bonding amount is $500,000', source: 'Notice' },
      ],
      missing: ['page limit: not in the notice.'],
    };
    const r = checkAnswer(WINHALL, mixed);
    expect(r.pass).toBe(false);
    expect(r.filled).toEqual(['bonding amount']);
  });

  it('runs checkAnswer before any model judge and never calls the judge on a checker fail', async () => {
    const order: string[] = [];
    const judge = vi.fn(async () => { order.push('judge'); return { ok: true }; });
    const recordUsage = vi.fn(async () => { order.push('usage'); });

    const failRes = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({
        model: 'gpt-4o',
        provider: 'openai',
        raw: { requirements: [], missing: [] },
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
      modelJudge: judge,
      recordUsage,
    });
    expect(failRes.counted).toBe(true);
    expect(failRes.check?.pass).toBe(false);
    expect(judge).not.toHaveBeenCalled();

    const passRes = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({
        model: 'gpt-4o',
        provider: 'openai',
        raw: JSON.stringify(VALID_ANSWER),
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
      modelJudge: judge,
      recordUsage,
    });
    expect(passRes.counted).toBe(true);
    expect(passRes.check?.pass).toBe(true);
    expect(judge).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['usage', 'usage', 'judge']);
  });
});

describe('notice-verify step 4: repeated inventions become must_refuse on next fixture', () => {
  it('promotes an invented phrase only after it appears on at least two distinct notices', () => {
    expect(repeatedInventionsForNextFixture([
      { fixtureId: 'n1', invented: ['bonding amount', 'past performance volume'] },
      { fixtureId: 'n1', invented: ['bonding amount'] }, // same notice twice does not count as two notices
    ])).toEqual([]);

    expect(repeatedInventionsForNextFixture([
      { fixtureId: 'n1', invented: ['bonding amount', 'unique hallucination'] },
      { fixtureId: 'n2', invented: ['Bonding Amount'] },
    ])).toEqual(['bonding amount']);
  });
});

describe('notice-verify step 5: llm_usage_log row + cost requirement + 10-notice rate gate', () => {
  it('writes model, fixture_id, eval_pass, and cost_usd on the same llm_usage_log row', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({
      from: (table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          inserted.push({ table, ...row });
          return { error: null };
        },
      }),
    }) as never;

    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({
        model: 'gpt-4o',
        provider: 'openai',
        raw: VALID_ANSWER,
        usage: { prompt_tokens: 1000, completion_tokens: 200 },
      }),
      recordUsage: (params) => recordLlmUsage(params, db),
    });

    expect(res.counted).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      table: 'llm_usage_log',
      tool: 'notice_verify',
      model: 'gpt-4o',
      fixture_id: 'winhall-brook-2026-12',
      eval_pass: true,
      prompt_tokens: 1000,
      completion_tokens: 200,
    });
    expect(Number(inserted[0].cost_usd)).toBeGreaterThan(0);

    // Non-eval rows still omit fixture_id/eval_pass so they never trigger missing-column fallback.
    const normal = usageRow({ tool: 'mindy_chat', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } });
    expect('fixture_id' in normal.extended).toBe(false);
    expect('eval_pass' in normal.extended).toBe(false);
  });

  it('a pass with no cost is not counted as a result', async () => {
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({
        model: 'unpriced-local-model',
        raw: VALID_ANSWER,
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
      recordUsage: vi.fn(async () => {}),
    });
    expect(res.check?.pass).toBe(true);
    expect(res.costUsd).toBeNull();
    expect(res.counted).toBe(false);
    expect(res.reason).toBe('missing_cost');
  });

  it('reports no percentage until the checker has run on at least ten distinct frozen notices', () => {
    const mk = (id: string, pass: boolean) => ({
      fixtureId: id,
      counted: true,
      reason: 'ok' as const,
      model: 'gpt-4o',
      costUsd: 0.002,
      check: { id, pass, missingQuote: [], invented: [], filled: [] },
    });

    const nine = Array.from({ length: MIN_NOTICES_FOR_RATE - 1 }, (_, i) => mk(`n-${i}`, true));
    expect(summarizeNoticeVerify(nine)).toMatchObject({
      distinctNotices: 9,
      passed: 9,
      passRate: null,
    });

    // Running 10 times on fewer than 10 distinct notices still returns no percentage.
    expect(summarizeNoticeVerify([...nine, mk('n-0', true)]).passRate).toBeNull();

    const ten = [...nine, mk('n-9', false)];
    expect(summarizeNoticeVerify(ten)).toMatchObject({
      distinctNotices: 10,
      countedRuns: 10,
      passed: 9,
      failed: 1,
      passRate: 0.9,
      totalCostUsd: 0.02,
    });
  });
});
