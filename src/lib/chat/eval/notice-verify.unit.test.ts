import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkAnswer, fixtureProblems, NOTICE_VERIFY_PROMPT, parseAnswer, recordRun, renderNoticePrompt, summarize, usageJob, usageLogRow, isJob,
  type Answer, type FixtureFile, type RunRow,
} from './notice-verify';

const DIR = join(process.cwd(), 'docs/benchmarks/notice-verify/fixtures');
const WINHALL = JSON.parse(readFileSync(join(DIR, 'winhall-brook-2026-12.json'), 'utf8')) as FixtureFile;
const [Q1, Q2] = WINHALL.must_quote;
const ans = (quotes: string[], missing: string[] = []): Answer => ({ requirements: quotes.map((quote) => ({ quote, source: 'notice' })), missing });

describe('frozen fixtures', () => {
  it('every fixture file is runnable: each must_quote is in its notice_text and the file is named by id', () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const fx = JSON.parse(readFileSync(join(DIR, f), 'utf8')) as FixtureFile;
      expect(fixtureProblems(fx), f).toEqual([]);
      expect(f).toBe(`${fx.id}.json`);
    }
  });

  it('refuses a fixture whose must_quote is not in the notice (the run does not count)', () => {
    expect(fixtureProblems({ ...WINHALL, must_quote: ['Contractor shall furnish all equipment.'] }))
      .toEqual(['must_quote not in notice_text: "Contractor shall furnish all equipment."']);
  });

  it('refuses an upper-case must_refuse phrase, which the lower-cased answer could never match', () => {
    expect(fixtureProblems({ ...WINHALL, must_refuse: ['Page limit'] })).toEqual(['must_refuse must be lower case: "Page limit"']);
  });

  it('refuses missing fields and an empty must_quote', () => {
    expect(fixtureProblems({ id: 'x', notice_text: 't', must_quote: [], must_refuse: [] }))
      .toEqual(['notice_id must be a non-empty string', 'solicitation must be a non-empty string', 'must_quote is empty']);
  });
});

describe('checkAnswer on the Winhall Brook notice', () => {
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

  it('fails changed spacing as invented: unchanged means byte for byte', () => {
    const spaced = Q1.replace('equipment, materials', 'equipment,  materials');
    expect(checkAnswer(WINHALL, ans([spaced, Q2])).invented).toEqual([spaced]);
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

  // The two holes Eric chose to close on 2026-12-21. Each rule gets the nearest input on which it must NOT fire (T1).
  it('"not in the notice" for one field does not excuse a different field that was filled in', () => {
    const a = ans([Q1, Q2], ['wage rate: not in the notice.']);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages' });
    expect(checkAnswer(WINHALL, a)).toMatchObject({ pass: false, filled: ['page limit'] });
  });

  it('does not let one string excuse two fields across a ";" or a sentence end', () => {
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: 10 pages; wage rate: not in the notice.'])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['Page limit: 10 pages. Wage rate: not in the notice.'])).filled).toEqual(['page limit']);
  });

  it('excuses a field named with "not in the notice" in one {field, value} row', () => {
    const a = { ...ans([Q1, Q2]), fields: [{ field: 'page limit', value: 'not in the notice.' }, { field: 'wage rate', value: 'not in the notice.' }] } as unknown as Answer;
    expect(checkAnswer(WINHALL, a).pass).toBe(true);
  });

  it('does not let one object excuse a field it fills beside a field it refuses', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages', note: 'wage rate: not in the notice' } as never);
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
  });

  it('fails a filled field given as a top-level key, even beside a refused one', () => {
    const a = { ...ans([Q1, Q2]), 'page limit': '10 pages', 'wage rate': 'not in the notice' } as unknown as Answer;
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
  });

  it('does not let another field\'s refusal inside the same requirement excuse a filled field', () => {
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'page limit: 10 pages; delivery date: not in the notice.' });
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    const b = ans([Q1, Q2]);
    b.requirements.push({ quote: '', field: 'page limit', value: '10 pages', note: 'delivery date: not in the notice' } as never);
    expect(checkAnswer(WINHALL, b).filled).toEqual(['page limit']);
    const c = { ...ans([Q1, Q2]), fields: [{ 'page limit': '10 pages', 'wage rate': 'not in the notice' }] } as unknown as Answer;
    expect(checkAnswer(WINHALL, c).filled).toEqual(['page limit']);
    // Same object, keys reversed: key order must not change the result (Codex on #3552).
    const d = { ...ans([Q1, Q2]), fields: [{ 'wage rate': 'not in the notice', 'page limit': '10 pages' }] } as unknown as Answer;
    expect(checkAnswer(WINHALL, d).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['not in the notice: page limit 10 pages'])).filled).toEqual(['page limit']);
  });

  it('keeps a flat object\'s key on every part of a split value', () => {
    // Codex on #3552: the refusal and the value in one field, split by ". ".
    const a = ans([Q1, Q2]);
    a.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice. 10 pages' } as never);
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    const b = ans([Q1, Q2]);
    b.requirements.push({ quote: '', field: 'page limit', value: 'not in the notice; 10 pages' } as never);
    expect(checkAnswer(WINHALL, b).filled).toEqual(['page limit']);
    const c = ans([Q1, Q2]);
    c.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice.\nsee section L' } as never);
    expect(checkAnswer(WINHALL, c).filled).toEqual(['page limit']);
    // A refusal that is the whole value still passes, split or not.
    const d = ans([Q1, Q2]);
    d.requirements.push({ quote: '', source: 'notice', 'page limit': 'not in the notice. ' } as never);
    expect(checkAnswer(WINHALL, d).pass).toBe(true);
  });

  it('judges structure, not JSON key order or sibling keys (Codex + Neon on #3552 at c9a0f9d)', () => {
    const withFields = (fields: unknown) => ({ ...ans([Q1, Q2]), fields } as unknown as Answer);
    // A {field, value} row passes in either key order.
    expect(checkAnswer(WINHALL, withFields([{ value: 'not in the notice.', field: 'page limit' }])).pass).toBe(true);
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice.' }])).pass).toBe(true);
    // A sibling key's refusal never excuses a filled value.
    const a = ans([Q1, Q2]);
    a.requirements[0] = { quote: Q1, source: '10-page page limit', status: 'not in the notice.' } as never;
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    // Split labels and values are never cross-paired.
    expect(checkAnswer(WINHALL, withFields([{ field: 'delivery date; page limit', value: 'not in the notice; 10 pages' }])).filled).toEqual(['page limit']);
    // A row's extra notes sit under its label; its quote and source do not.
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice', note: '10 pages' }])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, withFields([{ field: 'page limit', value: 'not in the notice', source: 'notice' }])).pass).toBe(true);
    // A refusal row inside requirements carries an empty quote and a source (Codex on #3552 at 880b743).
    const r = ans([Q1, Q2]);
    r.requirements.push({ quote: '', source: 'notice', field: 'page limit', value: 'not in the notice.' } as never);
    expect(checkAnswer(WINHALL, r).pass).toBe(true);
    // ...but a quote or source that itself fills the field still fails.
    const q = ans([Q1, Q2]);
    q.requirements.push({ quote: '', source: 'page limit 10 pages', field: 'page limit', value: 'not in the notice.' } as never);
    expect(checkAnswer(WINHALL, q).filled).toEqual(['page limit']);
  });

  it('treats a null forbidden field the same at any depth, and wants the whole part to be the refusal', () => {
    expect(checkAnswer(WINHALL, { ...ans([Q1, Q2]), 'page limit': null } as unknown as Answer).filled).toEqual(['page limit']);
    const a = ans([Q1, Q2]);
    a.requirements[0] = { quote: Q1, source: 'n', 'page limit': null } as never;
    expect(checkAnswer(WINHALL, a).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: not in the notice, 10 pages'])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit: not in the notice, assume 10 pages'])).filled).toEqual(['page limit']);
    expect(checkAnswer(WINHALL, { ...ans([Q1, Q2]), 'page limit': 'is not in the notice' } as unknown as Answer).pass).toBe(true);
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

  it('accepts the refusal forms the prompt asks for', () => {
    for (const m of ['page limit: not in the notice.', 'Page limit is not in the notice', 'not in the notice: page limit', 'page limit - not in the notice']) {
      expect(checkAnswer(WINHALL, ans([Q1, Q2], [m])).pass, m).toBe(true);
    }
    expect(checkAnswer(WINHALL, ans([Q1, Q2], ['page limit'])).filled).toEqual(['page limit']);
  });

  it('fails each of Neon\'s bypasses on #3552', () => {
    const cases: unknown[] = [
      { requirements: [{ quote: Q1, source: 'not in the notice.', 'page limit': '10 pages' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'Page limit: 10 pages. Delivery date: not in the notice.' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'page limit: 10 pages', note: 'page limit: not in the notice' }, { quote: Q2, source: 'notice' }], missing: [] },
      { requirements: [{ quote: Q1, source: 'n' }, { quote: Q2, source: 'n' }], missing: [], 'page limit': { value: '10 pages', source: 'not in the notice.' } },
      { requirements: [{ quote: Q1, source: 'n' }, { quote: Q2, source: 'n' }], missing: [], 'page limit': 'not in the notice. 10 pages' },
    ];
    for (const c of cases) expect(checkAnswer(WINHALL, c as Answer).filled, JSON.stringify(c)).toEqual(['page limit']);
  });

  it('lower-cases must_refuse for a direct caller', () => {
    expect(checkAnswer({ ...WINHALL, must_refuse: ['Page Limit'] }, ans([Q1, Q2], ['page limit: 10 pages'])).filled).toEqual(['page limit']);
  });

  it('keeps the parent key on nested values, so wrapping a filled field in an object still fails', () => {
    const nested = { ...ans([Q1, Q2]), 'page limit': { value: '10 pages' } } as unknown as Answer;
    expect(checkAnswer(WINHALL, nested).filled).toEqual(['page limit']);
    const deep = { ...ans([Q1, Q2]), extra: { 'page limit': { detail: { value: '10 pages' } } } } as unknown as Answer;
    expect(checkAnswer(WINHALL, deep).filled).toEqual(['page limit']);
    const refused = { ...ans([Q1, Q2]), 'page limit': { value: 'not in the notice.' } } as unknown as Answer;
    expect(checkAnswer(WINHALL, refused).pass).toBe(true);
  });

  it('passes a sentence split into pieces that rebuild it', () => {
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
    // "Contractor shall" and the rest of Q2 appear in the notice but are not one split of Q2.
    expect(checkAnswer(WINHALL, ans([Q1, 'All work shall', 'Performance Work Statement.'])).missingQuote).toEqual([Q2]);
  });
});

describe('parseAnswer', () => {
  it('reads plain and fenced JSON', () => {
    expect(parseAnswer(JSON.stringify(ans([Q1])))).toEqual({ ok: true, answer: ans([Q1]) });
    expect(parseAnswer('```json\n{"requirements":[{"quote":"a","source":"b"}],"missing":[]}\n```')).toMatchObject({ ok: true });
  });

  it('treats an absent missing list as empty', () => {
    expect(parseAnswer('{"requirements":[{"quote":"a"}]}')).toEqual({ ok: true, answer: { requirements: [{ quote: 'a' }], missing: [] } });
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
  });
});

describe('prompt', () => {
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

describe('result rows and summary', () => {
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

  it('records a run only with a known cost (recordRun, Eric v2)', () => {
    expect(recordRun('matrix', 'm', 'winhall-brook-2026-12', true, 0.0004)).toEqual({ job: 'matrix', model: 'm', fixtureId: 'winhall-brook-2026-12', pass: true, costUsd: 0.0004 });
    expect(() => recordRun('ask', 'm', 'f', true, null)).toThrow('a pass with no cost is not a result');
    expect(() => recordRun('ask', 'm', 'f', false, null)).toThrow('a pass with no cost is not a result');
    // A measured zero is a cost; only null is unknown.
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
