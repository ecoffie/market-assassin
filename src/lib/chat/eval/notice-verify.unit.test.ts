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

describe('notice-verify blocker 2: missing usage, zero tokens, and unpriced calls log NULL and never count', () => {
  const runWith = async (resp: { model: string; usage?: object; costUsd?: number | null }) => {
    const recordUsage = vi.fn(async () => {});
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ ...resp, raw: VALID_ANSWER }),
      recordUsage,
    });
    return { res, recordUsage };
  };

  const dbCapture = () => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({ from: () => ({ insert: async (row: Record<string, unknown>) => { inserted.push(row); return { error: null }; } }) }) as never;
    return { inserted, db };
  };

  it.each([
    ['usage missing on a priced model', { model: 'gpt-4o' }],
    ['usage with zero tokens', { model: 'gpt-4o', usage: { prompt_tokens: 0, completion_tokens: 0 } }],
    ['usage as an empty object', { model: 'gpt-4o', usage: {} }],
    ['an unpriced model with tokens', { model: 'unpriced-local-model', usage: { prompt_tokens: 100, completion_tokens: 20 } }],
    ['an explicit $0 with no tokens', { model: 'gpt-4o', costUsd: 0 }],
  ])('%s: not counted, cost NULL, eval_pass NULL', async (_label, resp) => {
    const { res, recordUsage } = await runWith(resp);
    expect(res).toMatchObject({ counted: false, reason: 'missing_cost', costUsd: null });
    expect(res.check?.pass).toBe(true);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    const logged = (recordUsage.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(logged.costUsd).toBeUndefined();
    expect(logged.evalPass).toBeNull();

    const { inserted, db } = dbCapture();
    await recordLlmUsage(logged as never, db);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].cost_usd).toBeNull();
    expect(inserted[0].eval_pass).toBeNull();
    expect(inserted[0].fixture_id).toBe('winhall-brook-2026-12');
  });

  it('usageRow logs NULL, never 0, for a priced model with no or zero-token usage', () => {
    expect(usageRow({ tool: 't', model: 'gpt-4o' }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: {} }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: { prompt_tokens: 0, completion_tokens: 0 } }).legacy.cost_usd).toBeNull();
    expect(usageRow({ tool: 't', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } }).legacy.cost_usd).toBeGreaterThan(0);
  });

  it('a negative reported cost is not used', async () => {
    const { res } = await runWith({ model: 'gpt-4o', costUsd: -1 });
    expect(res).toMatchObject({ counted: false, costUsd: null });
    expect(usageRow({ tool: 't', model: 'gpt-4o', costUsd: -1 }).legacy.cost_usd).toBeNull();
  });

  it('an unparseable answer is uncounted and logs eval_pass NULL even with a cost', async () => {
    const recordUsage = vi.fn(async () => {});
    const res = await runNoticeVerify({
      fixture: WINHALL,
      callModel: async () => ({ model: 'gpt-4o', raw: 'not json', usage: { prompt_tokens: 100, completion_tokens: 20 } }),
      recordUsage,
    });
    expect(res).toMatchObject({ counted: false, reason: 'invalid_json' });
    expect((recordUsage.mock.calls[0] as unknown as [Record<string, unknown>])[0].evalPass).toBeNull();
  });

  it('a measured, priced run still counts and a provider-reported cost with tokens wins', async () => {
    const priced = await runWith({ model: 'gpt-4o', usage: { prompt_tokens: 1000, completion_tokens: 200 } });
    expect(priced.res).toMatchObject({ counted: true, reason: 'ok' });
    expect(priced.res.costUsd).toBeGreaterThan(0);
    expect((priced.recordUsage.mock.calls[0] as unknown as [Record<string, unknown>])[0].evalPass).toBe(true);

    const reported = await runWith({ model: 'unpriced-local-model', usage: { prompt_tokens: 5, completion_tokens: 5 }, costUsd: 0 });
    expect(reported.res).toMatchObject({ counted: true, costUsd: 0 });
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

describe('notice-verify blocker 3: recordLlmUsage missing-column fallback (extended -> withoutEval -> legacy)', () => {
  const missing = (code = 'PGRST204') => ({ error: { code, message: "Could not find the 'fixture_id' column of 'llm_usage_log' in the schema cache" } });
  const ok = { error: null };

  const scripted = (results: Array<{ error: unknown } | Error>) => {
    const inserted: Array<Record<string, unknown>> = [];
    const db = () => ({
      from: (table: string) => {
        expect(table).toBe('llm_usage_log');
        return {
          insert: async (row: Record<string, unknown>) => {
            inserted.push(row);
            const next = results[inserted.length - 1] ?? ok;
            if (next instanceof Error) throw next;
            return next;
          },
        };
      },
    }) as never;
    return { inserted, db };
  };

  const evalCall = {
    tool: 'notice_verify',
    model: 'gpt-4o',
    usage: { prompt_tokens: 1000, completion_tokens: 200, cached_input_tokens: 400, reasoning_tokens: 50 },
    fixtureId: 'winhall-brook-2026-12',
    evalPass: true,
  };

  it('writes the full extended row once when no column is missing', async () => {
    const { inserted, db } = scripted([ok]);
    await recordLlmUsage(evalCall, db);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ fixture_id: 'winhall-brook-2026-12', eval_pass: true, cached_input_tokens: 400, reasoning_tokens: 50 });
  });

  it('hop 1: PGRST204 on the extended row retries without fixture_id/eval_pass and keeps the other extended columns', async () => {
    const { inserted, db } = scripted([missing(), ok]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBeUndefined();
    expect(inserted).toHaveLength(2);
    expect('fixture_id' in inserted[1]).toBe(false);
    expect('eval_pass' in inserted[1]).toBe(false);
    expect(inserted[1]).toMatchObject({
      tool: 'notice_verify',
      model: 'gpt-4o',
      prompt_tokens: 1000,
      cached_input_tokens: 400,
      reasoning_tokens: 50,
    });
    expect(Number(inserted[1].cost_usd)).toBeGreaterThan(0);
  });

  it('hop 2: PGRST204 on both the extended and withoutEval rows falls back to the legacy row only', async () => {
    const { inserted, db } = scripted([missing(), missing(), ok]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBeUndefined();
    expect(inserted).toHaveLength(3);
    const legacyKeys = ['user_email', 'tool', 'job', 'provider', 'model', 'prompt_tokens', 'completion_tokens', 'cost_usd'].sort();
    expect(Object.keys(inserted[2]).sort()).toEqual(legacyKeys);
    expect(inserted[2]).toMatchObject({ tool: 'notice_verify', model: 'gpt-4o', prompt_tokens: 1000, completion_tokens: 200 });
    expect(Number(inserted[2].cost_usd)).toBeGreaterThan(0);
  });

  it('a non-eval row refused as a missing column goes straight to legacy (one retry, no withoutEval hop)', async () => {
    const { inserted, db } = scripted([missing('42703'), ok]);
    await recordLlmUsage({ tool: 'mindy_chat', model: 'gpt-4o', usage: { prompt_tokens: 10, completion_tokens: 5 } }, db);
    expect(inserted).toHaveLength(2);
    expect('cached_input_tokens' in inserted[0]).toBe(true);
    expect('cached_input_tokens' in inserted[1]).toBe(false);
  });

  it('recognizes a missing-column message without a code', async () => {
    const { inserted, db } = scripted([{ error: { message: 'column "fixture_id" of relation "llm_usage_log" does not exist' } }, ok]);
    await recordLlmUsage(evalCall, db);
    expect(inserted).toHaveLength(2);
  });

  it('does not fall back on an error that is not a missing column', async () => {
    const { inserted, db } = scripted([{ error: { code: '23505', message: 'duplicate key' } }]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBeUndefined();
    expect(inserted).toHaveLength(1);
  });

  it('stops after withoutEval when that failure is not a missing column (no legacy write)', async () => {
    const { inserted, db } = scripted([missing(), { error: { code: '57014', message: 'statement timeout' } }]);
    await expect(recordLlmUsage(evalCall, db)).resolves.toBeUndefined();
    expect(inserted).toHaveLength(2);
  });

  it('never throws when the legacy write or the client itself fails', async () => {
    const legacyFails = scripted([missing(), missing(), new Error('network down')]);
    await expect(recordLlmUsage(evalCall, legacyFails.db)).resolves.toBeUndefined();
    expect(legacyFails.inserted).toHaveLength(3);

    await expect(recordLlmUsage(evalCall, (() => { throw new Error('no client'); }) as never)).resolves.toBeUndefined();
  });
});
