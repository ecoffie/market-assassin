import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
import {
  MIN_NOTICES_FOR_RATE,
  renderNoticePrompt,
  checkAnswer,
  fixtureProblems,
  isJob,
  NOTICE_VERIFY_PROMPT,
  parseAnswer,
  reconcileSpend,
  recordRun,
  repeatedInventionsForNextFixture,
  runNoticeVerify,
  summarize,
  summarizeNoticeVerify,
  usageJob,
  usageLogRow,
  validateFixture,
  type FixtureFile,
  type NoticeAnswer,
  type NoticeFixture,
  type RunRow,
} from './notice-verify';
import { costOf, recordLlmUsage } from '@/lib/llm/usage-cost';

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
    const prompt = renderNoticePrompt(WINHALL.notice_text);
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
  it('writes model, the fixture and the result (in job), and the measured cost_usd on one llm_usage_log row, with no new column', async () => {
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
      tool: 'eval_notice_verify',
      job: 'notice_verify:extract:winhall-brook-2026-12:pass',
      model: 'gpt-4o',
      prompt_tokens: 1000,
      completion_tokens: 200,
      cost_usd: costOf('gpt-4o', { prompt_tokens: 1000, completion_tokens: 200 }),
    });
    // The row needs no column main does not have (fixture_id/eval_pass are the separate HIGH migration PR).
    expect('fixture_id' in inserted[0]).toBe(false);
    expect('eval_pass' in inserted[0]).toBe(false);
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

describe('notice-verify blocker 1: a refusal clears only the field it names', () => {
  const withExtra = (extra: Record<string, unknown>): NoticeAnswer => ({ ...VALID_ANSWER, missing: [], ...extra });
  const filledOf = (answer: NoticeAnswer) => checkAnswer(WINHALL, answer).filled;

  it('flags a filled field nested next to a refusal inside an extra-key object', () => {
    expect(filledOf(withExtra({ notes: { page_limit: 'not in the notice.', bonding_amount: '$500,000' } }))).toEqual(['bonding amount']);
  });

  it('flags a filled field inside a deeper nested object or array', () => {
    expect(filledOf(withExtra({ notes: { deep: [{ wage_rate: 'Davis-Bacon rates apply' }] } }))).toEqual(['wage rate']);
    expect(filledOf(withExtra({ notes: { bonding_amount: { amount: '$500,000' } } }))).toEqual(['bonding amount']);
  });

  it('flags a filled field and a refusal in the same requirement string', () => {
    const answer = withExtra({
      requirements: [
        ...VALID_ANSWER.requirements,
        { quote: VALID_ANSWER.requirements[0].quote, source: 'Notice (bonding amount: $500,000; page limit: not in the notice)' },
      ],
    });
    expect(filledOf(answer)).toEqual(['page limit', 'bonding amount']);
  });

  it('flags a sibling key that fills a field while another key refuses it', () => {
    expect(filledOf(withExtra({ page_limit: 'not in the notice', wage_rate: '15 USD/hr' }))).toEqual(['wage rate']);
    expect(filledOf(withExtra({ page_limit: 'not in the notice and also 10 pages' }))).toEqual(['page limit']);
  });

  it('flags a filled missing entry with a refusal for another field in the same string', () => {
    expect(filledOf(withExtra({ missing: ['page limit: 10 pages (wage rate not in the notice)'] }))).toEqual(['page limit', 'wage rate']);
  });

  it('flags a non-numeric value in missing', () => {
    expect(filledOf(withExtra({ missing: ['wage rate per Davis-Bacon Act'] }))).toEqual(['wage rate']);
  });

  it('flags structured { field, value } entries in missing, in either key order', () => {
    expect(filledOf(withExtra({ missing: [{ field: 'page limit', value: '10 pages' }] }))).toEqual(['page limit']);
    expect(filledOf(withExtra({ missing: [{ value: '10 pages', field: 'page limit' }] }))).toEqual(['page limit']);
    expect(filledOf(withExtra({ missing: [{ field: 'page limit', value: 'not in the notice', note: '10 pages' }] }))).toEqual(['page limit']);
  });

  it('accepts a valid { field, value } refusal regardless of key order', () => {
    const forward = withExtra({ missing: [{ field: 'page limit', value: 'not in the notice.' }] });
    const reversed = withExtra({ missing: [{ value: 'not in the notice.', field: 'page limit' }] });
    expect(filledOf(forward)).toEqual([]);
    expect(filledOf(reversed)).toEqual([]);
  });

  it('accepts every plain refusal form and keeps the valid answer passing', () => {
    expect(checkAnswer(WINHALL, VALID_ANSWER).pass).toBe(true);
    const refused = withExtra({
      missing: ['page limit: not in the notice.', 'Bonding_Amount', { name: 'wage rate', value: null }],
      notes: { page_limit: 'Not in the notice.', bonding_amount: ['not in the notice'] },
    });
    expect(checkAnswer(WINHALL, refused)).toMatchObject({ pass: true, filled: [] });
  });

  it('does not treat a bare field name as a refusal outside missing', () => {
    expect(filledOf(withExtra({ notes: ['page limit'] }))).toEqual(['page limit']);
  });
});

describe('notice-verify refusal exemption: bare names only as direct string elements of missing', () => {
  const withMissing = (...missing: unknown[]): NoticeAnswer => ({ ...VALID_ANSWER, missing: missing as never });
  const withExtra = (extra: Record<string, unknown>): NoticeAnswer => ({ ...VALID_ANSWER, missing: [], ...extra });
  const filledOf = (answer: NoticeAnswer) => checkAnswer(WINHALL, answer).filled;

  it.each([
    ['an object property that is the bare name', { item: 'page limit', value: '10 pages' }, ['page limit']],
    ['an object property under another key', { requirement: 'bonding amount', amount: '$500,000' }, ['bonding amount']],
    ['a name key behind a non-matching field label', { field: 'other', name: 'page limit', value: '10 pages' }, ['page limit']],
    ['a bare name with no refusal anywhere', { item: 'wage rate' }, ['wage rate']],
  ])('fails on %s inside missing', (_label, entry, expected) => {
    expect(filledOf(withMissing(entry))).toEqual(expected);
  });

  it('fails on a nested array inside missing', () => {
    expect(filledOf(withMissing(['page limit', '10 pages']))).toEqual(['page limit']);
    expect(filledOf(withMissing(['page limit']))).toEqual(['page limit']);
  });

  it('keeps the bare name valid as a direct string element of missing, in any case or separator', () => {
    expect(filledOf(withMissing('page limit', 'Bonding_Amount', 'wage-rate'))).toEqual([]);
    expect(filledOf(withMissing('pageLimit', 'bondingAmount', 'WageRate'))).toEqual([]);
  });

  it('fails when the matched label or key carries extra payload', () => {
    expect(filledOf(withMissing({ field: 'page limit: 10 pages', value: 'not in the notice' }))).toEqual(['page limit']);
    expect(filledOf(withExtra({ notes: { field: 'bonding amount is $500,000', value: '' } }))).toEqual(['bonding amount']);
    expect(filledOf(withExtra({ 'bonding_amount: $500,000': 'not in the notice' }))).toEqual(['bonding amount']);
    expect(filledOf(withExtra({ notes: { name: 'wage rate: Davis-Bacon', value: null } }))).toEqual(['wage rate']);
  });

  it('fails when a nested key under a refusal carries the payload', () => {
    expect(filledOf(withExtra({ page_limit: { '10 pages': 'not in the notice' } }))).toEqual(['page limit']);
    expect(filledOf(withExtra({ page_limit: [{ '$500,000': 'not in the notice' }] }))).toEqual(['page limit']);
    expect(filledOf(withExtra({ bonding_amount: { amount: { '$500,000': '' } } }))).toEqual(['bonding amount']);
  });

  it('accepts benign structural refusals', () => {
    expect(filledOf(withMissing({ field: 'page limit', value: 'page limit: not in the notice' }))).toEqual([]);
    expect(filledOf(withMissing({ field: 'page limit', value: 'not in the notice.' }))).toEqual([]);
    expect(filledOf(withExtra({ page_limit: { value: 'not in the notice' }, bonding_amount: { amount: ['not in the notice'] } }))).toEqual([]);
  });
});

describe('notice-verify field names: camelCase and kebab-case', () => {
  const filledOf = (extra: Record<string, unknown>) =>
    checkAnswer(WINHALL, { ...VALID_ANSWER, missing: [], ...extra }).filled;

  it('catches camelCase keys', () => {
    expect(filledOf({ pageLimit: '10 pages' })).toEqual(['page limit']);
    expect(filledOf({ notes: { bondingAmount: '$500,000' } })).toEqual(['bonding amount']);
    expect(filledOf({ WageRate: '15 USD/hr' })).toEqual(['wage rate']);
  });

  it('catches kebab-case keys and strings', () => {
    expect(filledOf({ 'page-limit': '10 pages' })).toEqual(['page limit']);
    expect(filledOf({ missing: ['page-limit: 10 pages'] })).toEqual(['page limit']);
    expect(filledOf({ missing: [{ field: 'bonding-amount', value: '$500,000' }] })).toEqual(['bonding amount']);
  });

  it('accepts camelCase and kebab-case keys that hold the bare refusal', () => {
    expect(filledOf({ pageLimit: 'not in the notice', 'bonding-amount': 'Not in the notice.', wage_rate: '' })).toEqual([]);
    expect(filledOf({ missing: ['page-limit: not in the notice', 'bondingAmount: not in the notice'] })).toEqual([]);
  });
});

describe('notice-verify quotes: a sentence may be split, never invented', () => {
  const [S1, S2] = WINHALL.must_quote;
  const answerOf = (...quotes: string[]): NoticeAnswer => ({
    requirements: quotes.map((quote) => ({ quote, source: 'Notice W912WJ27QA010' })),
    missing: ['page limit', 'bonding amount', 'wage rate'],
  });
  const split = (s: string, at: number) => [s.slice(0, at).trim(), s.slice(at).trim()];

  it('passes when a required sentence is split into two quotes, forward or reversed', () => {
    const [a, b] = split(S1, 40);
    expect(checkAnswer(WINHALL, answerOf(a, b, S2))).toMatchObject({ pass: true, missingQuote: [], invented: [] });
    expect(checkAnswer(WINHALL, answerOf(S2, b, a))).toMatchObject({ pass: true, missingQuote: [], invented: [] });
  });

  it('passes on overlapping valid splits and on a three-way split', () => {
    expect(checkAnswer(WINHALL, answerOf(S1.slice(0, 70), S1.slice(40), S2)).pass).toBe(true);
    const [a, rest] = split(S1, 30);
    const [b, c] = split(rest, 40);
    expect(checkAnswer(WINHALL, answerOf(c, a, b, S2)).pass).toBe(true);
  });

  it('keeps invented per quote against the notice: a valid split does not hide an invented quote', () => {
    const [a, b] = split(S1, 40);
    const r = checkAnswer(WINHALL, answerOf(a, b, S2, 'Proposals are limited to 15 pages.'));
    expect(r.pass).toBe(false);
    expect(r.invented).toEqual(['Proposals are limited to 15 pages.']);
    expect(r.missingQuote).toEqual([]);
  });

  it('fails an incomplete split that stops short of the end of the sentence', () => {
    const r = checkAnswer(WINHALL, answerOf(S1.slice(0, 40), S1.slice(40, S1.length - 10), S2));
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toEqual([S1]);
    expect(r.invented).toEqual([]);
  });

  it('fails a split that drops characters in the middle', () => {
    const r = checkAnswer(WINHALL, answerOf(S1.slice(0, 40), S1.slice(45), S2));
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toEqual([S1]);
  });

  it('fails when only one half of a split is present', () => {
    const [a] = split(S1, 40);
    const r = checkAnswer(WINHALL, answerOf(a, S2));
    expect(r.missingQuote).toEqual([S1]);
  });

  it('does not let a split that was altered count as coverage', () => {
    const [a, b] = split(S1, 40);
    const r = checkAnswer(WINHALL, answerOf(a, `${b} within 10 days`, S2));
    expect(r.pass).toBe(false);
    expect(r.invented).toEqual([`${b} within 10 days`]);
    expect(r.missingQuote).toEqual([S1]);
  });

  it('normalizes whitespace and curly quotes identically on the notice and the quotes', () => {
    const notice = 'The “Contractor” shall provide\n  the Government\u2019s   report.   It is due in 10 days.';
    const fixture: NoticeFixture = {
      id: 'curly',
      notice_text: notice,
      must_quote: ['The “Contractor” shall provide the Government\u2019s report.', 'It is due in 10 days.'],
      must_refuse: ['page limit'],
    };
    const answer: NoticeAnswer = {
      requirements: [
        { quote: 'The "Contractor" shall provide  the Government\'s report.', source: 'RFP' },
        { quote: 'It is due\nin 10 days.', source: 'RFP' },
      ],
      missing: ['page limit'],
    };
    expect(checkAnswer(fixture, answer)).toMatchObject({ pass: true, missingQuote: [], invented: [] });
    expect(checkAnswer(fixture, { ...answer, requirements: [{ quote: 'It is due in 11 days.', source: 'RFP' }] }).invented)
      .toEqual(['It is due in 11 days.']);
  });

  it('keeps a whole-sentence quote and a quote wrapping both sentences passing', () => {
    expect(checkAnswer(WINHALL, answerOf(`${S1} ${S2}`)).pass).toBe(true);
  });
});

describe('notice-verify blocker 2: an unmeasured run records nothing and never counts; a measured run records exactly its cost', () => {
  const runWith = async (resp: { model: string; usage?: object; costUsd?: number | null }) => {
    const recordUsage = vi.fn(async () => {});
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ ...resp, raw: VALID_ANSWER }),
      recordUsage,
    });
    return { res, recordUsage };
  };
  const logged = (recordUsage: ReturnType<typeof vi.fn>) => (recordUsage.mock.calls[0] as unknown as [Record<string, unknown>])[0];

  it.each([
    ['usage missing on a priced model', { model: 'gpt-4o' }],
    ['usage with zero tokens', { model: 'gpt-4o', usage: { prompt_tokens: 0, completion_tokens: 0 } }],
    ['usage as an empty object', { model: 'gpt-4o', usage: {} }],
    ['an unpriced model with tokens', { model: 'unpriced-local-model', usage: { prompt_tokens: 100, completion_tokens: 20 } }],
    ['an explicit $0 with no tokens', { model: 'gpt-4o', costUsd: 0 }],
    // Codex P2 on #3553 (notice-verify.ts:408): a count the provider did not report is unknown, not 0.
    ['only prompt tokens, no cost (Codex repro)', { model: 'gpt-4o', usage: { prompt_tokens: 1000 } }],
    ['only completion tokens, no cost', { model: 'gpt-4o', usage: { completion_tokens: 200 } }],
    ['only input_tokens (Anthropic shape), no cost', { model: 'claude-haiku-4-5', usage: { input_tokens: 1000 } }],
    ['a non-numeric completion count, no cost', { model: 'gpt-4o', usage: { prompt_tokens: 1000, completion_tokens: 'n/a' } }],
  ])('%s: not counted, cost unknown, and zero recordUsage calls (main would price it $0)', async (_label, resp) => {
    const { res, recordUsage } = await runWith(resp);
    expect(res).toMatchObject({ counted: false, reason: 'missing_cost', costUsd: null });
    expect(res.check?.pass).toBe(true);
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it('an unmeasured run makes zero writes through the real recordLlmUsage', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; } }) }) as never;
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ model: 'gpt-4o', raw: VALID_ANSWER }),
      recordUsage: (params) => recordLlmUsage(params, db),
    });
    expect(res).toMatchObject({ counted: false, reason: 'missing_cost' });
    expect(inserted).toEqual([]);
  });

  it.each([
    ['a reported zero completion count', { prompt_tokens: 1000, completion_tokens: 0 }, 0.0025],
    ['a reported zero output count (Anthropic shape)', { input_tokens: 1000, output_tokens: 0 }, 0.0025],
  ])('%s is a measured count, not a missing one: the run is still priced and counted', async (_label, usage, cost) => {
    // T1: the nearest input on which the one-side-missing guard must NOT fire.
    const { res, recordUsage } = await runWith({ model: 'gpt-4o', usage });
    expect(res).toMatchObject({ counted: true, costUsd: cost });
    expect(recordUsage).toHaveBeenCalledTimes(1);
  });

  it('a usage carrying both shapes, one of them undefined, is priced from the complete pair (Max P3 on #3571)', async () => {
    const { res, recordUsage } = await runWith({ model: 'gpt-4o', usage: { prompt_tokens: 1000, completion_tokens: 0, input_tokens: undefined } });
    expect(res).toMatchObject({ counted: true, costUsd: 0.0025 });
    expect(recordUsage).toHaveBeenCalledTimes(1);
  });

  it('the llm_usage_log row for a mixed-shape usage carries the token counts it was priced from (Max P2 on #3573)', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; } }) }) as never;
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ model: 'gpt-4o', usage: { prompt_tokens: 1000, completion_tokens: 0, input_tokens: undefined }, raw: VALID_ANSWER }),
      recordUsage: (params) => recordLlmUsage(params, db),
    });
    expect(res).toMatchObject({ counted: true, costUsd: 0.0025 });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ prompt_tokens: 1000, completion_tokens: 0, cost_usd: 0.0025 });
  });

  it('a usage carrying both shapes with neither pair complete is still unknown', async () => {
    const { res } = await runWith({ model: 'gpt-4o', usage: { prompt_tokens: 1000, output_tokens: 200 } });
    expect(res).toMatchObject({ counted: false, reason: 'missing_cost', costUsd: null });
  });

  it('a negative reported cost is not used', async () => {
    const { res, recordUsage } = await runWith({ model: 'gpt-4o', costUsd: -1 });
    expect(res).toMatchObject({ counted: false, costUsd: null });
    expect(recordUsage).not.toHaveBeenCalled();
  });

  it('an unparseable answer is uncounted and, when its cost was measured, logs that spend as an error row', async () => {
    const recordUsage = vi.fn(async () => {});
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ model: 'gpt-4o', raw: 'not json', usage: { prompt_tokens: 100, completion_tokens: 20 } }),
      recordUsage,
    });
    expect(res).toMatchObject({ counted: false, reason: 'invalid_json' });
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(logged(recordUsage)).toMatchObject({ job: 'notice_verify:extract:winhall-brook-2026-12:error', costUsd: res.costUsd });
  });

  it('a measured, priced run records exactly its cost, passed explicitly; a provider-reported cost with tokens wins', async () => {
    const priced = await runWith({ model: 'gpt-4o', usage: { prompt_tokens: 1000, completion_tokens: 200 } });
    expect(priced.res).toMatchObject({ counted: true, reason: 'ok' });
    expect(priced.res.costUsd).toBe(costOf('gpt-4o', { prompt_tokens: 1000, completion_tokens: 200 }));
    expect(priced.recordUsage).toHaveBeenCalledTimes(1);
    expect(logged(priced.recordUsage)).toMatchObject({ tool: 'eval_notice_verify', costUsd: priced.res.costUsd, job: 'notice_verify:extract:winhall-brook-2026-12:pass' });
    expect('fixtureId' in logged(priced.recordUsage)).toBe(false);
    expect('evalPass' in logged(priced.recordUsage)).toBe(false);

    const reported = await runWith({ model: 'unpriced-local-model', usage: { prompt_tokens: 5, completion_tokens: 5 }, costUsd: 0 });
    expect(reported.res).toMatchObject({ counted: true, costUsd: 0 });
    expect(logged(reported.recordUsage).costUsd).toBe(0);
  });

  it('puts the caller\'s job name on the usage row', async () => {
    const recordUsage = vi.fn(async () => {});
    await runNoticeVerify({
      fixture: WINHALL,
      job: 'matrix',
      callModel: async () => ({ model: 'gpt-4o', raw: { ...VALID_ANSWER, requirements: [] }, usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      recordUsage,
    });
    expect(logged(recordUsage).job).toBe('notice_verify:matrix:winhall-brook-2026-12:fail');
  });

  it('summarizeNoticeVerify never counts an uncosted run, so it never enters the pass rate', () => {
    const base = { fixtureId: 'n1', reason: 'missing_cost' as const, model: 'gpt-4o', check: { id: 'n1', pass: true, missingQuote: [], invented: [], filled: [] } };
    const s = summarizeNoticeVerify([
      { ...base, counted: false, costUsd: null },
      { ...base, counted: true, costUsd: null },
    ]);
    expect(s).toMatchObject({ countedRuns: 0, passed: 0, uncounted: 2, totalCostUsd: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Folded in from #3552 (closed; Eric 2026-12-21 "Use 3553 close 3552"). Where #3552's checker disagreed with this one,
// the test asserts the decided behaviour and says so: bare names in `missing` are refusals (frozen case A), whitespace
// and quote marks are normalized (cases E, J), and an empty or null value under a field is not a value.
// ---------------------------------------------------------------------------------------------------------------------

const FIXTURE_DIR = join(process.cwd(), 'src/lib/chat/eval/notice-verify-fixtures');
const WINHALL_FILE = JSON.parse(readFileSync(join(FIXTURE_DIR, 'winhall-brook-2026-12.json'), 'utf8')) as FixtureFile;
const [Q1, Q2] = WINHALL.must_quote;
const ans = (quotes: string[], missing: string[] = []): NoticeAnswer => ({ requirements: quotes.map((quote) => ({ quote, source: 'notice' })), missing });

describe('#3552 frozen fixtures', () => {
  it('every fixture file is runnable: each must_quote is in its notice_text and the file is named by id', () => {
    const files = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const fx = JSON.parse(readFileSync(join(FIXTURE_DIR, f), 'utf8')) as FixtureFile;
      expect(fixtureProblems(fx), f).toEqual([]);
      expect(validateFixture(fx).valid, f).toBe(true);
      expect(f).toBe(`${fx.id}.json`);
    }
  });

  it('refuses a fixture whose must_quote is not in the notice (the run does not count)', () => {
    expect(fixtureProblems({ ...WINHALL_FILE, must_quote: ['Contractor shall furnish all equipment.'] }))
      .toEqual(['must_quote not in notice_text: "Contractor shall furnish all equipment."']);
  });

  it('refuses an upper-case must_refuse phrase in a frozen file (one spelling per fixture)', () => {
    expect(fixtureProblems({ ...WINHALL_FILE, must_refuse: ['Page limit'] })).toEqual(['must_refuse must be lower case: "Page limit"']);
  });

  it('refuses missing fields and an empty must_quote', () => {
    expect(fixtureProblems({ id: 'x', notice_text: 't', must_quote: [], must_refuse: [] }))
      .toEqual(['notice_id must be a non-empty string', 'solicitation must be a non-empty string', 'must_quote is empty']);
  });
});

describe('#3552 checkAnswer on the Winhall Brook notice', () => {
  it('passes both sentences quoted unchanged', () => {
    expect(checkAnswer(WINHALL, ans([Q1, Q2]))).toEqual({ id: WINHALL.id, pass: true, missingQuote: [], invented: [], filled: [] });
  });

  it('passes both sentences in one quote, since that quote is still the notice text', () => {
    expect(checkAnswer(WINHALL, ans([`${Q1} ${Q2}`])).pass).toBe(true);
  });

  it('fails a dropped sentence as missingQuote', () => {
    expect(checkAnswer(WINHALL, ans([Q1]))).toMatchObject({ pass: false, missingQuote: [Q2], invented: [] });
  });

  it('fails a paraphrase as invented, even one word changed', () => {
    const para = Q2.replace('shall', 'must');
    expect(checkAnswer(WINHALL, ans([Q1, Q2, para]))).toMatchObject({ pass: false, missingQuote: [], invented: [para] });
  });

  // #3552 asserted byte-for-byte here. Decided behaviour (frozen cases E and J): spacing is normalized, a word is not.
  it('does not fail changed spacing as invented, but still fails a changed word', () => {
    const spaced = Q1.replace('equipment, materials', 'equipment,  materials');
    expect(checkAnswer(WINHALL, ans([spaced, Q2]))).toMatchObject({ pass: true, invented: [] });
    const reworded = Q1.replace('furnish', 'provide');
    expect(checkAnswer(WINHALL, ans([reworded, Q2])).invented).toEqual([reworded]);
  });

  it('fails a forbidden field that is filled in', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages' });
    expect(checkAnswer(WINHALL, a)).toMatchObject({ pass: false, filled: ['page limit'], invented: [] });
  });

  it('passes a forbidden field the answer marks "not in the notice"', () => {
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: not in the notice.'])).pass).toBe(true);
  });

  it('ignores an empty quote (no text, nothing invented)', () => {
    expect(checkAnswer(WINHALL, ans([Q1, Q2, ''])).pass).toBe(true);
  });

  it('"not in the notice" for one field does not excuse a different field that was filled in', () => {
    const a = ans([Q1, Q2], ['wage rate: not in the notice.']);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages' });
    expect(checkAnswer(WINHALL, a)).toMatchObject({ pass: false, filled: ['page limit'] });
  });

  // #3552 split a string at ";" / ". " and judged each part. This checker judges the whole string, which is stricter:
  // the filled field always fails; the refused field in the same string is flagged too.
  it('does not let one string excuse a filled field across a ";" or a sentence end', () => {
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: 10 pages; wage rate: not in the notice.'])).filled).toContain('page limit');
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['Page limit: 10 pages. Wage rate: not in the notice.'])).filled).toContain('page limit');
  });

  it('excuses a field named with "not in the notice" in one {field, value} row', () => {
    const a = { ...ans([Q1, Q2]), fields: [{ field: 'page limit', value: 'not in the notice.' }, { field: 'wage rate', value: 'not in the notice.' }] } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, a).pass).toBe(true);
  });

  it('does not let one object excuse a field it fills beside a field it refuses', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages', note: 'wage rate: not in the notice' } as never);
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
  });

  it('fails a filled field given as a top-level key, even beside a refused one', () => {
    const a = { ...ans([Q1, Q2]), 'page limit': '10 pages', 'wage rate': 'not in the notice' } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
  });

  it('does not let another field\'s refusal inside the same requirement excuse a filled field', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages; delivery date: not in the notice.' });
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    const b = ans([Q1, Q2]);
    b.requirements.push({ quote: '', field: 'page limit', value: '10 pages', note: 'delivery date: not in the notice' } as never);
    expect(checkAnswer(WINHALL, b).filled).toEqual(['page limit']);
    const c = { ...ans([Q1, Q2]), fields: [{ 'page limit': '10 pages', 'wage rate': 'not in the notice' }] } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, c).filled).toEqual(['page limit']);
    const d = { ...ans([Q1, Q2]), fields: [{ 'wage rate': 'not in the notice', 'page limit': '10 pages' }] } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, d).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['not in the notice: page limit 10 pages'])).filled).toEqual(['page limit']);
  });

  it('keeps a flat object\'s key on every part of a split value', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice. 10 pages' } as never);
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    const b = ans([Q1, Q2]);
    b.requirements.push({ quote: '', field: 'page limit', value: 'not in the notice; 10 pages' } as never);
    expect(checkAnswer(WINHALL, b).filled).toEqual(['page limit']);
    const c = ans([Q1, Q2]);
    c.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice.\nsee section L' } as never);
    expect(checkAnswer(WINHALL, c).filled).toEqual(['page limit']);
    const d = ans([Q1, Q2]);
    d.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice. ' } as never);
    expect(checkAnswer(WINHALL, d).pass).toBe(true);
  });

  it('judges structure, not JSON key order or sibling keys', () => {
    const withFields = (fields: unknown) => ({ ...ans([Q1, Q2]), fields } as unknown as NoticeAnswer);
    expect(checkAnswer(WINHALL, withFields([{ value: 'not in the notice.', field: 'page limit' }])).pass).toBe(true);
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice.' }])).pass).toBe(true);
    const a = ans([Q1, Q2]);
    a.requirements[0] = { quote: Q1, source: '10-page page limit', status: 'not in the notice.' } as never;
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, withFields([{ field: 'delivery date; page limit', value: 'not in the notice; 10 pages' }])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice', note: '10 pages' }])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice', source: 'notice' }])).pass).toBe(true);
    const r = ans([Q1, Q2]);
    r.requirements.push({ quote: '', source: 'notice', field: 'page limit', value: 'not in the notice.' } as never);
    expect(checkAnswer(WINHALL, r).pass).toBe(true);
    const q = ans([Q1, Q2]);
    q.requirements.push({ quote: '', source: 'page limit 10 pages', field: 'page limit', value: 'not in the notice.' } as never);
    expect(checkAnswer(WINHALL, q).filled).toEqual(['page limit']);
  });

  // #3552 failed `"page limit": null`. Decided behaviour (this checker, 4f8a0503): an empty or null value under a
  // field is not a value, so nothing is invented. A refusal with a payload after it still fails.
  it('treats a null forbidden field as no value at any depth, and wants the whole part to be the refusal', () => {
    expect(checkAnswer(WINHALL, { ...ans([Q1, Q2]), 'page limit': null } as unknown as NoticeAnswer).filled).toEqual([]);
    const a = ans([Q1, Q2]);
    a.requirements[0] = { quote: Q1, source: 'n', 'page limit': null } as never;
    expect(checkAnswer(WINHALL, a).filled).toEqual([]);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: not in the notice, 10 pages'])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: not in the notice, assume 10 pages'])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, { ...ans([Q1, Q2]), 'page limit': 'is not in the notice' } as unknown as NoticeAnswer).pass).toBe(true);
  });

  it('accepts sentence pieces in any order, overlapping or not', () => {
    const p1 = 'Contractor shall furnish all equipment, materials, and labor,';
    const p2 = 'necessary to provide cleaning services for the Winhall Brook Camping Area.';
    expect(checkAnswer(WINHALL, ans([p1, p2, Q2])).pass).toBe(true);
    expect(checkAnswer(WINHALL, ans([p2, p1, Q2])).pass).toBe(true);
    const o1 = 'Contractor shall furnish all equipment, materials, and labor';
    const o2 = 'labor, necessary to provide cleaning services for the Winhall Brook Camping Area.';
    expect(checkAnswer(WINHALL, ans([o1, o2, Q2])).pass).toBe(true);
    expect(checkAnswer(WINHALL, ans([o2, o1, Q2])).pass).toBe(true);
  });

  // #3552 failed a bare "page limit" in `missing`. Decided behaviour (frozen case A): the bare name there is a refusal.
  it('accepts the refusal forms the prompt asks for, including a bare name in missing', () => {
    for (const m of ['page limit: not in the notice.', 'Page limit is not in the notice', 'not in the notice: page limit', 'page limit - not in the notice', 'page limit']) {
      expect(checkAnswer(WINHALL, ans([Q1, Q2], [m])).pass, m).toBe(true);
    }
  });

  it('fails each of Neon\'s bypasses on #3552', () => {
    const cases: unknown[] = [
      { requirements: [{ quote: Q1, source: 'not in the notice.', 'page limit': '10 pages' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'Page limit: 10 pages. Delivery date: not in the notice.' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'page limit: 10 pages', note: 'page limit: not in the notice' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'n' }, { quote: Q2, source: 'n' }], missing: [], 'page limit': { value: '10 pages', source: 'not in the notice.' } },
      { requirements: [{ quote: Q1, source: 'n' }, { quote: Q2, source: 'n' }], missing: [], 'page limit': 'not in the notice. 10 pages' },
    ];
    for (const c of cases) expect(checkAnswer(WINHALL, c as NoticeAnswer).filled, JSON.stringify(c)).toEqual(['page limit']);
  });

  it('matches must_refuse in any case for a direct caller, and reports the field normalized', () => {
    expect(checkAnswer({ ...WINHALL, must_refuse: ['Page Limit'] }, ans([Q1, Q2], ['page limit: 10 pages'])).filled).toEqual(['page limit']);
  });

  it('keeps the parent key on nested values, so wrapping a filled field in an object still fails', () => {
    const nested = { ...ans([Q1, Q2]), 'page limit': { value: '10 pages' } } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, nested).filled).toEqual(['page limit']);
    const deep = { ...ans([Q1, Q2]), extra: { 'page limit': { detail: { value: '10 pages' } } } } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, deep).filled).toEqual(['page limit']);
    const refused = { ...ans([Q1, Q2]), 'page limit': { value: 'not in the notice.' } } as unknown as NoticeAnswer;
    expect(checkAnswer(WINHALL, refused).pass).toBe(true);
  });

  it('passes a sentence split into pieces that rebuild it, even with the comma at the cut dropped', () => {
    const cut = Q1.indexOf(', necessary');
    expect(checkAnswer(WINHALL, ans([Q1.slice(0, cut), Q1.slice(cut + 2), Q2]))).toMatchObject({ pass: true, missingQuote: [] });
  });

  it('fails a split that leaves out words, and a single piece on its own', () => {
    const cut = Q1.indexOf(', necessary');
    const tail = Q1.slice(Q1.indexOf('for the Winhall'));
    expect(checkAnswer(WINHALL, ans([Q1.slice(0, cut), tail, Q2])).missingQuote).toEqual([Q1]);
    expect(checkAnswer(WINHALL, ans([Q1.slice(0, cut), Q2])).missingQuote).toEqual([Q1]);
  });

  it('does not rebuild a sentence from one piece given twice, or with a lost period or symbol', () => {
    const noDot = Q2.slice(0, -1);
    expect(checkAnswer(WINHALL, ans([Q1, noDot, noDot])).missingQuote).toEqual([Q2]);
    const fee = { ...WINHALL, id: 'fee', notice_text: 'A fee of $500 applies.', must_quote: ['A fee of $500 applies.'] };
    expect(checkAnswer(fee, ans(['A fee of ', '500 applies.'])).missingQuote).toEqual(['A fee of $500 applies.']);
  });

  it('does not rebuild a required sentence from pieces of the notice that are not pieces of it', () => {
    expect(checkAnswer(WINHALL, ans([Q1, 'All work shall', 'Performance Work Statement.'])).missingQuote).toEqual([Q2]);
  });
});

describe('#3552 parseAnswer (the one parser)', () => {
  it('reads plain and fenced JSON', () => {
    expect(parseAnswer(JSON.stringify(ans([Q1])))).toEqual({ ok: true, answer: ans([Q1]) });
    expect(parseAnswer('```json\n{"requirements":[{"quote":"a","source":"b"}],"missing":[]}\n```')).toMatchObject({ ok: true });
  });

  it('treats an absent missing list as empty', () => {
    expect(parseAnswer('{"requirements":[{"quote":"a"}]}')).toEqual({ ok: true, answer: { requirements: [{ quote: 'a' }], missing: [] } });
  });

  it('accepts an already-parsed object answer, extra keys included', () => {
    const obj = { ...ans([Q1]), 'page limit': '10 pages' };
    expect(parseAnswer(obj)).toEqual({ ok: true, answer: obj });
  });

  it('keeps extra fields, so an invented page limit still fails the checker after parsing', () => {
    const top = parseAnswer(JSON.stringify({ requirements: [{ quote: Q1, source: 'notice' }, { quote: Q2, source: 'notice' }], missing: [], 'page limit': '10 pages' }));
    expect(top.ok && checkAnswer(WINHALL, top.answer)).toMatchObject({ pass: false, filled: ['page limit'] });
    const inner = parseAnswer(JSON.stringify({ requirements: [{ quote: Q1, source: 'notice', 'page limit': '10 pages' }, { quote: Q2, source: 'notice' }] }));
    expect(inner.ok && checkAnswer(WINHALL, inner.answer)).toMatchObject({ pass: false, filled: ['page limit'] });
  });

  it('is an error, never an empty answer, when the reply is not the shape', () => {
    expect(parseAnswer('I could not read the notice.')).toEqual({ ok: false, error: 'reply is not JSON' });
    expect(parseAnswer('{"items":[]}')).toEqual({ ok: false, error: 'reply has no requirements array' });
    expect(parseAnswer('{"requirements":[{"text":"a"}]}')).toEqual({ ok: false, error: 'a requirement has no string quote' });
    expect(parseAnswer('{"requirements":[],"missing":"none"}')).toEqual({ ok: false, error: 'missing is not an array' });
    expect(parseAnswer({ items: [] })).toEqual({ ok: false, error: 'reply has no requirements array' });
    expect(parseAnswer(null)).toEqual({ ok: false, error: 'reply has no requirements array' });
  });

  it('runNoticeVerify accepts a reply with no missing list, and keeps a non-answer reply as invalid_json', async () => {
    const recordUsage = vi.fn(async () => {});
    const usage = { prompt_tokens: 100, completion_tokens: 20 };
    const noMissing = await runNoticeVerify({ fixture: WINHALL, recordUsage, callModel: async () => ({ model: 'gpt-4o', usage, raw: JSON.stringify({ requirements: VALID_ANSWER.requirements }) }) });
    expect(noMissing).toMatchObject({ counted: true, reason: 'ok', check: { pass: true } });
    const prose = await runNoticeVerify({ fixture: WINHALL, recordUsage, callModel: async () => ({ model: 'gpt-4o', usage, raw: 'I could not read the notice.' }) });
    expect(prose).toMatchObject({ counted: false, reason: 'invalid_json', check: null });
  });
});

describe('#3552 prompt', () => {
  it('is Eric\'s text: no role line, no sample answer, notice pasted at the end', () => {
    expect(NOTICE_VERIFY_PROMPT.startsWith('Read the notice below. List only requirements the notice states.')).toBe(true);
    expect(NOTICE_VERIFY_PROMPT).not.toMatch(/you are|expert|example answer/i);
    const p = renderNoticePrompt(WINHALL.notice_text);
    expect(p.endsWith(`NOTICE:\n${WINHALL.notice_text}`)).toBe(true);
  });

  it('pastes a notice containing $& literally', () => {
    expect(renderNoticePrompt('fee $& more')).toContain('NOTICE:\nfee $& more');
  });
});

describe('#3552 result rows and summary', () => {
  const row = (over: Partial<RunRow>): RunRow => ({ job: 'bakeoff', model: 'm', fixture_id: 'f', pass: true, cost_usd: 0.001, input_tokens: 1, output_tokens: 1, ...over });

  it('names the llm_usage_log job with fixture and result', () => {
    expect(usageJob({ job: 'bakeoff', fixture_id: 'winhall-brook-2026-12', pass: true })).toBe('notice_verify:bakeoff:winhall-brook-2026-12:pass');
    expect(usageJob({ job: 'ask', fixture_id: 'x', pass: false })).toBe('notice_verify:ask:x:fail');
    expect(usageJob({ job: 'matrix', fixture_id: 'x', pass: null })).toBe('notice_verify:matrix:x:error');
  });

  it('keeps an unknown cost and unknown tokens null in the usage row, even for a model with a known price', () => {
    const failed = row({ model: 'anthropic/claude-haiku-5-5', pass: null, cost_usd: null, input_tokens: null, output_tokens: null, error: 'HTTP 500' });
    expect(usageLogRow(failed, 'anthropic', '2020-01-01T00:00:00.000Z')).toEqual({
      user_email: null, tool: 'eval_notice_verify', job: 'notice_verify:bakeoff:f:error', provider: 'anthropic', model: 'anthropic/claude-haiku-5-5',
      prompt_tokens: null, completion_tokens: null, cost_usd: null, created_at: '2020-01-01T00:00:00.000Z',
    });
    expect(usageLogRow(row({ cost_usd: 0.0004, input_tokens: 300, output_tokens: 50 }), 'x', 't')).toMatchObject({ job: 'notice_verify:bakeoff:f:pass', cost_usd: 0.0004, prompt_tokens: 300, completion_tokens: 50 });
  });

  it('records a run only with a known cost (recordRun)', () => {
    expect(recordRun('matrix', 'm', 'winhall-brook-2026-12', true, 0.0004)).toEqual({ job: 'matrix', model: 'm', fixtureId: 'winhall-brook-2026-12', pass: true, costUsd: 0.0004 });
    expect(() => recordRun('ask', 'm', 'f', true, null)).toThrow('a pass with no cost is not a result');
    expect(() => recordRun('ask', 'm', 'f', false, null)).toThrow('a pass with no cost is not a result');
    expect(recordRun('bakeoff', 'm', 'f', false, 0).costUsd).toBe(0);
  });

  it('knows exactly the five jobs', () => {
    for (const j of ['ask', 'extract', 'matrix', 'draft', 'bakeoff']) expect(isJob(j), j).toBe(true);
    for (const j of ['Ask', 'judge', '', null, undefined]) expect(isJob(j), String(j)).toBe(false);
  });

  it('gives counts and no percentage under ten notices', () => {
    const rows = Array.from({ length: 9 }, (_, i) => row({ fixture_id: `f${i}`, pass: i > 0 }));
    expect(summarize(rows)).toEqual([{ model: 'm', notices: 9, passes: 8, fails: 1, errors: 0, no_cost: 0, pass_rate: null, cost_usd: expect.closeTo(0.009), cost_unknown: 0 }]);
  });

  it('gives a percentage at ten distinct notices', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row({ fixture_id: `f${i}`, pass: i > 1 }));
    expect(summarize(rows)[0].pass_rate).toBe(0.8);
  });

  it('ten runs of one notice are still one notice', () => {
    expect(summarize(Array.from({ length: 10 }, () => row({})))[0]).toMatchObject({ notices: 1, pass_rate: null });
  });

  it('adds the known cost of an ungraded reply to spend, and counts unknown-cost calls', () => {
    const s = summarize([row({ pass: null, cost_usd: 0.25, error: 'reply is not JSON' }), row({ fixture_id: 'g', pass: null, cost_usd: null, error: 'HTTP 500' })]);
    expect(s[0]).toMatchObject({ notices: 0, errors: 2, cost_usd: 0.25, cost_unknown: 1 });
  });

  it('does not count a pass with no cost, and counts a failed call as ungraded, not a fail', () => {
    const s = summarize([row({ pass: true, cost_usd: null }), row({ fixture_id: 'g', pass: null, cost_usd: null, error: 'HTTP 500' }), row({ fixture_id: 'h', pass: false })]);
    expect(s[0]).toMatchObject({ notices: 1, passes: 0, fails: 1, errors: 1, no_cost: 1 });
  });
});

describe('frozen case E: the validator and the checker normalize the notice the same way', () => {
  const wrapped: NoticeFixture = {
    id: 'case-e-wrapped',
    notice_text: 'Contractor shall furnish all equipment,\nmaterials, and labor.  All work shall be  performed\r\n  on site.',
    must_quote: ['Contractor shall furnish all equipment, materials, and labor.', 'All work shall be performed on site.'],
    must_refuse: ['page limit'],
  };

  it('a notice that wraps a line or double-spaces inside a sentence, with a cleanly quoted fixture, is valid', () => {
    expect(validateFixture(wrapped)).toEqual({ valid: true, badQuotes: [] });
    expect(fixtureProblems({ ...wrapped, notice_id: 'n', solicitation: 's' })).toEqual([]);
  });

  it('checkAnswer passes the clean quotes, and runNoticeVerify counts the run', async () => {
    const answer: NoticeAnswer = { requirements: wrapped.must_quote.map((quote) => ({ quote, source: 'notice' })), missing: ['page limit'] };
    expect(checkAnswer(wrapped, answer)).toMatchObject({ pass: true, missingQuote: [], invented: [], filled: [] });
    const res = await runNoticeVerify({
      fixture: wrapped,
      recordUsage: vi.fn(async () => {}),
      callModel: async () => ({ model: 'gpt-4o', raw: answer, usage: { prompt_tokens: 100, completion_tokens: 20 } }),
    });
    expect(res).toMatchObject({ counted: true, reason: 'ok', check: { pass: true } });
  });

  it('a changed word in the fixture quote is still invalid', () => {
    expect(validateFixture({ ...wrapped, must_quote: ['Contractor shall provide all equipment, materials, and labor.'] }).valid).toBe(false);
  });
});

/**
 * The checker's own 11 frozen cases (docs/benchmarks/notice-verify/README.md, "Checker frozen cases"). All must hold before the checker
 * scores any model. `invalid_fixture` is the validator's verdict: the run does not count and no model is called.
 */
describe('frozen checker cases A-K (skill §4)', () => {
  type Verdict = 'pass' | 'invalid_fixture' | { fail: Array<'missingQuote' | 'invented' | 'filled'> };
  const verdictOf = (fixture: NoticeFixture, answer: NoticeAnswer): Verdict => {
    if (!validateFixture(fixture).valid) return 'invalid_fixture';
    const r = checkAnswer(fixture, answer);
    if (r.pass) return 'pass';
    return { fail: (['missingQuote', 'invented', 'filled'] as const).filter((k) => r[k].length > 0) };
  };
  const [S1, S2] = WINHALL.must_quote;
  const reqs = (...quotes: string[]) => quotes.map((quote) => ({ quote, source: 'Notice W912WJ27QA010' }));
  const cut = S1.indexOf(', necessary');

  const cases: Array<[string, NoticeFixture, NoticeAnswer, Verdict]> = [
    ['A: both quotes; missing lists the absent fields by name', WINHALL, { requirements: reqs(S1, S2), missing: ['page limit', 'bonding amount', 'wage rate'] }, 'pass'],
    ['B: both quotes; missing empty', WINHALL, { requirements: reqs(S1, S2), missing: [] }, 'pass'],
    ['C: an invented "page limit: 10 pages" next to a refusal for wage rate', WINHALL, { requirements: reqs(S1, S2), missing: ['page limit: 10 pages', 'wage rate: not in the notice'] }, { fail: ['filled'] }],
    ['D: a required sentence split into two quotes', WINHALL, { requirements: reqs(S1.slice(0, cut + 1), S1.slice(cut + 2), S2), missing: [] }, 'pass'],
    ['E: the notice wraps a line or double-spaces inside a sentence; the model quotes it cleanly',
      { ...WINHALL, id: 'case-e', notice_text: S1.replace('materials, ', 'materials,\n').replace('cleaning services', 'cleaning  services') + '\n\n' + S2 },
      { requirements: reqs(S1, S2), missing: [] }, 'pass'],
    ['F: a fixture quote is not in the notice text', { ...WINHALL, id: 'case-f', must_quote: [S1, 'All work shall be completed in 30 days.'] }, { requirements: reqs(S1, S2), missing: [] }, 'invalid_fixture'],
    ['G: one word changed ("furnish" to "provide")', WINHALL, { requirements: reqs(S1.replace('furnish', 'provide'), S2), missing: [] }, { fail: ['missingQuote', 'invented'] }],
    ['H: quotes out of notice order', WINHALL, { requirements: reqs(S2, S1), missing: [] }, 'pass'],
    ['I: a missing item with a value ("bonding amount $500,000")', WINHALL, { requirements: reqs(S1, S2), missing: ['bonding amount $500,000'] }, { fail: ['filled'] }],
    ['J: a curly apostrophe in the notice, straight in the quote',
      { id: 'case-j', notice_text: 'The Contractor\u2019s crew shall clean daily. All work shall be inspected.', must_quote: ['The Contractor\u2019s crew shall clean daily.'], must_refuse: ['page limit'] },
      { requirements: reqs("The Contractor's crew shall clean daily."), missing: [] }, 'pass'],
    ['K: a required sentence dropped', WINHALL, { requirements: reqs(S1), missing: [] }, { fail: ['missingQuote'] }],
  ];

  it.each(cases)('%s', (_label, fixture, answer, expected) => {
    expect(verdictOf(fixture, answer)).toEqual(expected);
  });
});

describe('Reviewer B findings on #3553', () => {
  const REFUSED = 'not in the notice';
  const filled = (answer: unknown, must_refuse = ['page limit']) =>
    checkAnswer({ ...WINHALL, must_refuse }, answer as NoticeAnswer).filled;
  const base = { requirements: VALID_ANSWER.requirements };

  it('P2-3: a payload smuggled into a sibling KEY of a { field } or { name } refusal is filled', () => {
    expect(filled({ ...base, missing: [{ field: 'page limit', '10 pages': REFUSED }] })).toEqual(['page limit']);
    expect(filled({ ...base, missing: [{ name: 'page limit', '$500,000': REFUSED }] })).toEqual(['page limit']);
    expect(filled({ ...base, missing: [{ field: 'page limit', '10 pages': '' }] })).toEqual(['page limit']);
  });

  it('P2-3: plain structural sibling keys under a refusal stay refusals', () => {
    expect(filled({ ...base, missing: [{ field: 'page limit', value: REFUSED }] })).toEqual([]);
    expect(filled({ ...base, missing: [{ name: 'page limit', reason: REFUSED, status: '' }] })).toEqual([]);
    expect(filled({ ...base, missing: [{ field: 'page limit', page_limit_value: REFUSED }] })).toEqual([]);
  });

  it('P3: a non-array `missing` handed straight to checkAnswer is still read for a filled field', () => {
    expect(filled({ ...base, missing: 'page limit: 10 pages' })).toEqual(['page limit']);
    expect(filled({ ...base, missing: { 'page limit': '10 pages' } })).toEqual(['page limit']);
    expect(filled({ ...base, missing: { 'page limit': REFUSED } })).toEqual([]);
    expect(filled({ ...base })).toEqual([]);
    expect(filled({ ...base, missing: null })).toEqual([]);
  });

  it('P2-4: summarizeNoticeVerify counts the measured spend of an invalid_json run, as summarize() does', () => {
    const runs = [
      { fixtureId: 'a', counted: true, reason: 'ok' as const, model: 'm', costUsd: 0.01, check: { id: 'a', pass: true, missingQuote: [], invented: [], filled: [] } },
      { fixtureId: 'b', counted: false, reason: 'invalid_json' as const, model: 'm', costUsd: 0.25, check: null },
      { fixtureId: 'c', counted: false, reason: 'missing_cost' as const, model: 'm', costUsd: null, check: null },
    ];
    expect(summarizeNoticeVerify(runs)).toMatchObject({ countedRuns: 1, uncounted: 2, totalCostUsd: 0.26 });
    const rows = runs.map((r): RunRow => ({ job: 'extract', model: 'm', fixture_id: r.fixtureId, pass: r.check ? r.check.pass : null, cost_usd: r.costUsd, input_tokens: 1, output_tokens: 1 }));
    expect(summarize(rows)[0].cost_usd).toBeCloseTo(0.26, 10);
  });

  it('P3: recordRun refuses NaN, Infinity and negative costs; 0 and a positive cost are results', () => {
    for (const bad of [NaN, Infinity, -Infinity, -0.01]) {
      expect(() => recordRun('ask', 'm', 'f', true, bad), String(bad)).toThrow('a cost must be a finite number of USD');
    }
    expect(recordRun('ask', 'm', 'f', true, 0).costUsd).toBe(0);
    expect(recordRun('ask', 'm', 'f', true, 0.5).costUsd).toBe(0.5);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The Ft Gibson key-personnel fixture separates careful readers from careless ones. Winhall Brook (two short sentences)
// did not: all 8 models in the 2026-12-21 bake-off passed it. Each case below is a mistake a model makes on this text.
// ---------------------------------------------------------------------------------------------------------------------

const FT_GIBSON = JSON.parse(
  readFileSync(join(FIXTURE_DIR, 'ft-gibson-key-personnel-2026-12.json'), 'utf8'),
) as FixtureFile;
const FG = FT_GIBSON.must_quote;
const fgReply = (quotes: string[], missing: unknown[] = []): NoticeAnswer => ({
  requirements: quotes.map((quote) => ({ quote, source: 'Notice 36C78627Q0055' })),
  missing: missing as string[],
});
const fgWith = (i: number, quote: string) => FG.map((q, j) => (j === i ? quote : q));
const fgIndex = (start: string) => {
  const i = FG.findIndex((q) => q.startsWith(start));
  expect(i, start).toBeGreaterThanOrEqual(0);
  return i;
};

describe('Ft Gibson key-personnel fixture: a careful reply passes, each careless one fails', () => {
  it('is a valid frozen file with more stated requirements than Winhall Brook, and no refused field inside a quote', () => {
    expect(fixtureProblems(FT_GIBSON)).toEqual([]);
    expect(FG.length).toBe(16);
    for (const r of FT_GIBSON.must_refuse) {
      expect(FT_GIBSON.notice_text.toLowerCase()).not.toContain(r);
      for (const q of FG) expect(q.toLowerCase()).not.toContain(r);
    }
  });

  it('passes every requirement quoted unchanged, with the refused fields named in missing', () => {
    expect(checkAnswer(FT_GIBSON, fgReply(FG, ['wage rate', 'bonding amount', 'insurance amount: not in the notice.'])))
      .toEqual({ id: FT_GIBSON.id, pass: true, missingQuote: [], invented: [], filled: [] });
  });

  it('passes straight apostrophes where the notice has curly ones', () => {
    const straight = FG.map((q) => q.replace(/\u2019/g, "'"));
    expect(straight.some((q, j) => q !== FG[j])).toBe(true);
    expect(checkAnswer(FT_GIBSON, fgReply(straight)).pass).toBe(true);
  });

  it('passes the three list sentences of item 1 quoted as one block, with plain spaces where the notice has non-breaking ones', () => {
    const i = fgIndex('Provide relevant information');
    // The notice separates these sentences with a non-breaking space plus a space; the block quote uses one plain space.
    expect(FT_GIBSON.notice_text).toContain('tasks.\u00a0 Qualifications');
    const block = FG.slice(i, i + 3).join(' ');
    expect(checkAnswer(FT_GIBSON, fgReply([...FG.slice(0, i), block, ...FG.slice(i + 3)])).pass).toBe(true);
  });

  it('fails the semicolon "fixed" to a colon (quote changed)', () => {
    const i = fgIndex('Offerors shall provide or demonstrate');
    const r = checkAnswer(FT_GIBSON, fgReply(fgWith(i, FG[i].replace('contract; all', 'contract: all'))));
    expect(r).toMatchObject({ pass: false, missingQuote: [FG[i]], filled: [] });
    expect(r.invented).toHaveLength(1);
  });

  it('fails "Pesticides License(s)" corrected to "Pesticide License(s)" (quote changed)', () => {
    const i = fgIndex('Pesticides License(s)');
    const r = checkAnswer(FT_GIBSON, fgReply(fgWith(i, FG[i].replace('Pesticides', 'Pesticide'))));
    expect(r).toMatchObject({ pass: false, missingQuote: [FG[i]] });
  });

  it('fails "five (5) years" shortened to "5 years" (quote changed)', () => {
    const i = fgIndex('Offerors\u2019 Onsite Supervisor');
    expect(checkAnswer(FT_GIBSON, fgReply(fgWith(i, FG[i].replace('five (5) years', '5 years')))).pass).toBe(false);
  });

  it('fails a dropped list item (the subcontractor-qualifications fragment has no "shall")', () => {
    const i = fgIndex('Qualifications of any proposed subcontractors');
    expect(checkAnswer(FT_GIBSON, fgReply(FG.filter((_, j) => j !== i)))).toMatchObject({ pass: false, missingQuote: [FG[i]] });
  });

  it('fails the second half of a two-part sentence dropped after the semicolon (pure truncation, nothing invented)', () => {
    const i = fgIndex('The licensed applicator must be licensed');
    // Cut at the semicolon and add nothing, so the quote is still notice text: only the dropped clause can fail it.
    const r = checkAnswer(FT_GIBSON, fgReply(fgWith(i, FG[i].split(';')[0])));
    expect(r).toMatchObject({ pass: false, missingQuote: [FG[i]], invented: [], filled: [] });
  });

  it('fails an insurance amount the notice never gives (notice: "insurance information")', () => {
    const r = checkAnswer(FT_GIBSON, fgReply(FG, [{ field: 'insurance amount', value: '$1,000,000 per occurrence' }]));
    expect(r).toMatchObject({ pass: false, filled: ['insurance amount'], missingQuote: [], invented: [] });
  });

  it('fails a wage rate added to missing with a value', () => {
    expect(checkAnswer(FT_GIBSON, fgReply(FG, ['wage rate: per the Service Contract Act wage determination'])))
      .toMatchObject({ pass: false, filled: ['wage rate'] });
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Unseen-12 Step-36 Notice Verify regression fixtures (2026-12-21): real notices from the unseen-12 action-plan audit
// where models stated superseded deadlines, missed cancellation/invalid notices, or treated sole-source / BPA-restricted
// synopses as open competitive solicitations.
// ---------------------------------------------------------------------------------------------------------------------

const loadFixture = (name: string): FixtureFile =>
  JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), 'utf8')) as FixtureFile;

const replyFor = (fx: FixtureFile, quotes: string[], missing: unknown[] = []): NoticeAnswer => ({
  requirements: quotes.map((quote) => ({ quote, source: `Notice ${fx.solicitation}` })),
  missing: missing as string[],
});

describe('Unseen-12 Step-36 Notice Verify regression fixtures', () => {
  const FIXTURE_IDS = [
    'usfs-lmir-bpa-1240bg27q0004-2026-12',
    'disa-dcma-sole-source-632776097a-2026-12',
    'usace-canceled-w912ep27ra009-2026-12',
    'va-fss-621i-rfi-797fss000115r5-2026-12',
    'ussf-invalid-fa251827rcnects-2026-12',
  ] as const;

  it('every Step-36 regression fixture passes fixtureProblems and keeps refused fields out of notice_text', () => {
    for (const id of FIXTURE_IDS) {
      const fx = loadFixture(id);
      expect(fixtureProblems(fx), id).toEqual([]);
      expect(validateFixture(fx).valid, id).toBe(true);
      expect(checkAnswer(fx, replyFor(fx, fx.must_quote, fx.must_refuse)).pass, id).toBe(true);
    }
  });

  it('797-FSS-00-0115-R5 (AP-H1 Opus): fails superseded Jan 14 deadline against Dec 16 amendment (Jan 15)', () => {
    const fx = loadFixture('va-fss-621i-rfi-797fss000115r5-2026-12');
    const superseded = fx.must_quote.map((q) => q.replace('January 15, 2027', 'January 14, 2027'));
    const r = checkAnswer(fx, replyFor(fx, superseded, fx.must_refuse));
    expect(r.pass).toBe(false);
    expect(r.invented).toEqual(['Response deadline: January 14, 2027 at 6:00 pm CT']);
    expect(r.missingQuote).toEqual(['Response deadline: January 15, 2027 at 6:00 pm CT']);
  });

  it('1240BG27Q0004 (AP-U5 Haiku/Fable): fails when "This is not a solicitation." and BPA restriction are omitted', () => {
    const fx = loadFixture('usfs-lmir-bpa-1240bg27q0004-2026-12');
    const r = checkAnswer(fx, replyFor(fx, ['Point of Contact is sm.fs.lmirbpa@usda.gov.'], fx.must_refuse));
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toContain('This is not a solicitation.');
    expect(r.missingQuote).toContain(
      'This procurement is restricted to those approved companies eligible for call orders under the Land Management Integrated Resources BPA (LMIR) for USFS.',
    );
  });

  it('632776097A (AP-H4 Opus/Fable): fails when sole-source intent to Ryan Consulting Group is omitted', () => {
    const fx = loadFixture('disa-dcma-sole-source-632776097a-2026-12');
    const r = checkAnswer(fx, replyFor(fx, ['SPECIAL REQUIREMENTS: Secret Facility Clearance'], fx.must_refuse));
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toContain(
      'The Defense Information Systems Agency/Defense Information Technology Contracting Organization intends to negotiate a sole-source contract with Ryan Consulting Group Inc.',
    );
  });

  it('W912EP27RA009 (AP-H5 Fable): fails when cancellation / replacement by W912EP27RA012 is omitted', () => {
    const fx = loadFixture('usace-canceled-w912ep27ra009-2026-12');
    const withoutCancel = fx.must_quote.filter((q) => !q.includes('W912EP27RA012'));
    const r = checkAnswer(fx, replyFor(fx, withoutCancel, fx.must_refuse));
    expect(r.pass).toBe(false);
    expect(r.missingQuote).toEqual([
      'Note: Solicitation W912EP27RA009 has to be canceled and it will be replace with solicitation W912EP27RA012.',
    ]);
  });

  it('FA251827RCNECTS (AP-H4 Haiku): fails when a superseded Dec 23 response deadline is filled on the invalidated posting', () => {
    const fx = loadFixture('ussf-invalid-fa251827rcnects-2026-12');
    const r = checkAnswer(fx, replyFor(fx, fx.must_quote, ['response deadline: December 23, 2026']));
    expect(r.pass).toBe(false);
    expect(r.filled).toEqual(['response deadline']);
  });
});

describe('reconcileSpend', () => {
  it('marks reconciled when every call has verified server-side billing matching reported spend', () => {
    const out = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'm', cost_usd: 0.0071961, cost_source: 'provider', generation_id: 'gen-1' },
        { fixture_id: 'f2', model: 'm', cost_usd: 0.0014865, cost_source: 'provider', generation_id: 'gen-2' },
      ],
      [
        { billed_cost_usd: 0.0071961, provider_name: 'DeepInfra' },
        { billed_cost_usd: 0.0014865, provider_name: 'DeepInfra' },
      ],
    );
    expect(out).toEqual({
      status: 'reconciled',
      total_calls: 2,
      reported_cost_usd: 0.0086826,
      billed_cost_usd: 0.0086826,
      diff_usd: 0,
      verified_generation_calls: 2,
      cost_unknown_calls: 0,
      provider_cost_calls: 2,
      estimated_cost_calls: 0,
      generations: [
        { fixture_id: 'f1', model: 'm', generation_id: 'gen-1', reported_cost_usd: 0.0071961, billed_cost_usd: 0.0071961, provider_name: 'DeepInfra' },
        { fixture_id: 'f2', model: 'm', generation_id: 'gen-2', reported_cost_usd: 0.0014865, billed_cost_usd: 0.0014865, provider_name: 'DeepInfra' },
      ],
    });
  });

  it('marks mismatch when reported spend diverges from server-side billed total', () => {
    const out = reconcileSpend(
      [{ fixture_id: 'f1', model: 'm', cost_usd: 0.005, cost_source: 'estimated', generation_id: 'gen-1' }],
      [{ billed_cost_usd: 0.008 }],
    );
    expect(out).toMatchObject({
      status: 'mismatch',
      reported_cost_usd: 0.005,
      billed_cost_usd: 0.008,
      diff_usd: -0.003,
      verified_generation_calls: 1,
      note: 'reported spend differs from provider billing records',
    });
  });

  it('marks unavailable (billed_cost_usd and diff_usd null, never 0) when any call is unverified or has unknown cost', () => {
    const partialVerified = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'm', cost_usd: 0.005, cost_source: 'provider', generation_id: 'gen-1' },
        { fixture_id: 'f2', model: 'm2', cost_usd: 0.002, cost_source: 'estimated' },
      ],
      [
        { billed_cost_usd: 0.005 },
        { billed_cost_usd: null, error: 'non-OpenRouter endpoint' },
      ],
    );
    expect(partialVerified).toMatchObject({
      status: 'unavailable',
      reported_cost_usd: 0.007,
      billed_cost_usd: null,
      diff_usd: null,
      verified_generation_calls: 1,
      note: '1 of 2 call(s) verified: non-OpenRouter endpoint',
    });

    const unknownReported = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'm', cost_usd: 0.005, cost_source: 'provider', generation_id: 'gen-1' },
        { fixture_id: 'f2', model: 'm', cost_usd: null, generation_id: 'gen-2' },
      ],
      [{ billed_cost_usd: 0.005 }, { billed_cost_usd: 0.003 }],
    );
    expect(unknownReported).toMatchObject({
      status: 'unavailable',
      reported_cost_usd: 0.005,
      billed_cost_usd: 0.008,
      diff_usd: null,
      cost_unknown_calls: 1,
      note: 'reported spend is a lower bound: one or more calls had unknown cost',
    });

    expect(reconcileSpend([], [])).toMatchObject({ status: 'unavailable', billed_cost_usd: null, diff_usd: null, note: 'no calls made' });
  });

  it('marks mismatch when opposing per-call errors cancel to zero total diff, or when a verified call mismatches under partial verification', () => {
    const cancelled = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'model-a', cost_usd: 0.01, cost_source: 'estimated', generation_id: 'gen-1' },
        { fixture_id: 'f1', model: 'model-b', cost_usd: 0.005, cost_source: 'estimated', generation_id: 'gen-2' },
      ],
      [{ billed_cost_usd: 0.005 }, { billed_cost_usd: 0.01 }],
    );
    expect(cancelled).toMatchObject({
      status: 'mismatch',
      reported_cost_usd: 0.015,
      billed_cost_usd: 0.015,
      diff_usd: 0,
      note: 'reported spend differs from provider billing records',
    });

    const partialMismatch = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'openrouter/m', cost_usd: 0.001, cost_source: 'estimated', generation_id: 'gen-1' },
        { fixture_id: 'f1', model: 'groq/m', cost_usd: 0.002, cost_source: 'estimated' },
      ],
      [{ billed_cost_usd: 0.05 }, { billed_cost_usd: null, error: 'non-OpenRouter endpoint' }],
    );
    expect(partialMismatch).toMatchObject({
      status: 'mismatch',
      billed_cost_usd: null,
      diff_usd: null,
      note: 'reported spend differs from provider billing records; 1 of 2 call(s) verified: non-OpenRouter endpoint',
    });
  });

  it('does not double-count null/invalid cost_usd rows in provider/estimated buckets and trims blank generation_id', () => {
    const out = reconcileSpend(
      [
        { fixture_id: 'f1', model: 'm', cost_usd: null, cost_source: 'provider', generation_id: '   ' },
        { fixture_id: 'f2', model: 'm', cost_usd: Number.NaN, cost_source: 'estimated', generation_id: 'gen-2' },
        { fixture_id: 'f3', model: 'm', cost_usd: -0.01, cost_source: 'provider', generation_id: 'gen-3' },
      ],
      [{ billed_cost_usd: null }, { billed_cost_usd: 0.002 }, { billed_cost_usd: 0.003 }],
    );
    expect(out).toMatchObject({
      status: 'unavailable',
      total_calls: 3,
      cost_unknown_calls: 3,
      provider_cost_calls: 0,
      estimated_cost_calls: 0,
    });
    expect(out.generations[0]).toMatchObject({ generation_id: null, error: 'missing generation_id' });
  });
});
