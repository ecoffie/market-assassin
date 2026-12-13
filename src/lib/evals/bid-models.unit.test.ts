import { describe, it, expect } from 'vitest';
import {
  parseBidModelArgs, filledProfileFields, pickEvalProfile, callRecord, longestOutput, agreementWithBaseline, parseGates,
  type CallRecord,
} from './bid-models';

const rec = (o: Partial<CallRecord> = {}): CallRecord => ({ model: 'gpt-4o', ceiling: 1200, completionTokens: 300, finish: 'stop', failed: false, ...o });

describe('parseBidModelArgs', () => {
  it('defaults to 15 inputs on gpt-4o and gpt-6.1-terra', () => {
    expect(parseBidModelArgs([])).toEqual({ n: 15, models: ['gpt-4o', 'gpt-6.1-terra'], out: null });
  });
  it('reads --n, --models and --out', () => {
    expect(parseBidModelArgs(['--n', '3', '--models', 'gpt-6.1-terra, gpt-4o', '--out', 'x.json']))
      .toEqual({ n: 3, models: ['gpt-6.1-terra', 'gpt-4o'], out: 'x.json' });
  });
  it.each([
    [['--n', '0']], [['--n', '61']], [['--n', '2.5']], [['--n', 'ten']], [['--n']], [['--n', '--models']],
    [['--models', ',']], [['--models', 'gpt-4o,gpt-4o']], [['--model', 'gpt-4o']],
  ])('refuses %j', (argv) => {
    expect(parseBidModelArgs(argv)).toHaveProperty('error');
  });
  it('refuses a model OpenAI does not serve (the eval is OpenAI only)', () => {
    const r = parseBidModelArgs(['--models', 'gpt-4o,claude-haiku-4-5-20251001']);
    expect(r).toEqual({ error: expect.stringMatching(/OpenAI only: claude-haiku-4-5-20251001/) });
    expect(parseBidModelArgs(['--models', 'openai/gpt-oss-120b'])).toHaveProperty('error');
  });
});

describe('empty company profile is refused, never sent as {}', () => {
  it('lists filled fields by name only', () => {
    expect(filledProfileFields(null)).toEqual([]);
    expect(filledProfileFields({})).toEqual([]);
    expect(filledProfileFields({ naics_codes: [], business_type: '  ', set_aside_preferences: [''], agencies: null })).toEqual([]);
    expect(filledProfileFields({ naics_codes: ['541512'], business_type: 'WOSB' })).toEqual(['naics_codes', 'business_type']);
  });
  it('refuses when no listed account has a profile with NAICS codes', () => {
    const accounts = ['a@example.test', 'b@example.test'];
    expect(pickEvalProfile(accounts, [])).toHaveProperty('error');
    expect(pickEvalProfile(accounts, [{ user_email: 'a@example.test', naics_codes: [] }, { user_email: 'b@example.test', business_type: '8(a)' }]))
      .toEqual({ error: expect.stringMatching(/refusing to run with an empty profile/) });
  });
  it('the refusal never echoes an address', () => {
    const r = pickEvalProfile(['secret@example.test'], []);
    expect(JSON.stringify(r)).not.toContain('secret');
  });
  it('picks the first listed account with NAICS codes, labelled by position, matching case-insensitively', () => {
    const r = pickEvalProfile(['a@example.test', 'b@example.test'], [
      { user_email: 'B@Example.test', naics_codes: ['561210'], agencies: ['Navy'] },
      { user_email: 'a@example.test', naics_codes: [] },
    ]);
    expect(r).toMatchObject({ index: 2, fields: ['naics_codes', 'agencies'] });
  });
});

describe('callRecord reads the wire', () => {
  it('gpt-4o sends max_tokens; GPT-6 sends max_completion_tokens', () => {
    expect(callRecord({ model: 'gpt-4o', max_tokens: 1200 }, 200, { usage: { completion_tokens: 410 }, choices: [{ finish_reason: 'stop' }] }))
      .toEqual({ model: 'gpt-4o', ceiling: 1200, completionTokens: 410, finish: 'stop', failed: false });
    expect(callRecord({ model: 'gpt-6.1-terra', max_completion_tokens: 2400 }, 200, { usage: { completion_tokens: 2400 }, choices: [{ finish_reason: 'length' }] }))
      .toMatchObject({ ceiling: 2400, completionTokens: 2400, finish: 'length', failed: false });
  });
  it('a failed request or missing usage is unknown, not zero', () => {
    expect(callRecord({ model: 'gpt-4o', max_tokens: 1200 }, 500, { usage: { completion_tokens: 0 } })).toMatchObject({ completionTokens: null, failed: true });
    expect(callRecord({ model: 'gpt-4o', max_tokens: 1200 }, 200, null)).toMatchObject({ completionTokens: null, failed: true });
    expect(callRecord({ model: 'gpt-4o', max_tokens: 1200 }, 200, { choices: [] })).toMatchObject({ completionTokens: null, failed: false });
    expect(callRecord(null, 0, null)).toEqual({ model: null, ceiling: null, completionTokens: null, finish: null, failed: true });
  });
});

describe('longestOutput: unknown is never zero', () => {
  it('measured: the max over every call, with the ceiling sent', () => {
    const r = longestOutput([rec({ completionTokens: 300 }), rec({ completionTokens: 712 })], 1200);
    expect(r).toEqual({ line: 'longest output: 712 tokens over 2 call(s); ceiling 1200', ok: true, longest: 712, ceiling: 1200 });
  });
  it('names the doubled wire ceiling for GPT-6 against the route maxTokens', () => {
    const r = longestOutput([rec({ ceiling: 2400, completionTokens: 900 })], 1200);
    expect(r.line).toBe('longest output: 900 tokens over 1 call(s); ceiling 2400 (route maxTokens 1200; callLLM sends 2400)');
    expect(r.ok).toBe(true);
  });
  it('one call without usage makes the longest unknown, not the max of the rest', () => {
    const r = longestOutput([rec({ completionTokens: 700 }), rec({ completionTokens: null })], 1200);
    expect(r).toMatchObject({ ok: false, longest: null });
    expect(r.line).toMatch(/^longest output: unknown \(1\/2 calls reported usage; 0 failed\); ceiling 1200$/);
  });
  it('a failed call makes it unknown', () => {
    expect(longestOutput([rec(), rec({ failed: true, completionTokens: null })], 1200)).toMatchObject({ ok: false, longest: null });
  });
  it('a call cut off at the ceiling is HIT CEILING, never a measurement', () => {
    const r = longestOutput([rec({ completionTokens: 1200, finish: 'length' }), rec()], 1200);
    expect(r).toMatchObject({ ok: false, longest: null });
    expect(r.line).toMatch(/HIT CEILING/);
  });
  it('no calls is unknown', () => {
    expect(longestOutput([], 1200)).toMatchObject({ ok: false, longest: null, line: 'longest output: unknown (0 calls); ceiling unknown' });
  });
  it('an unknown or mixed ceiling is not clean', () => {
    expect(longestOutput([rec({ ceiling: null })], 1200)).toMatchObject({ ok: false, longest: 300 });
    expect(longestOutput([rec({ ceiling: 1200 }), rec({ ceiling: 2400 })], 1200).line).toMatch(/ceiling unknown \(sent 1200, 2400\)/);
  });
  it('a longest output over the ceiling is not clean', () => {
    expect(longestOutput([rec({ completionTokens: 1300 })], 1200)).toMatchObject({ ok: false, longest: 1300 });
  });
});

describe('agreementWithBaseline', () => {
  const v = (recommendation: string, score: number) => ({ recommendation, score });
  it('compares only rows where the baseline and the model both answered; never re-bases', () => {
    const rows = [
      { 'gpt-4o': v('skip', 20), terra: v('skip', 30) },
      { 'gpt-4o': v('pursue', 80), terra: v('watch', 60) },
      { 'gpt-4o': null, terra: v('pursue', 90) },
      { 'gpt-4o': v('watch', 50), terra: null },
    ];
    expect(agreementWithBaseline(rows, 'gpt-4o', 'terra')).toEqual({ compared: 2, same: 1, meanAbsScoreDiff: 15 });
    expect(agreementWithBaseline(rows, 'gpt-4o', 'gpt-4o')).toEqual({ compared: 3, same: 3, meanAbsScoreDiff: 0 });
  });
  it('nothing compared is unknown, not 0', () => {
    expect(agreementWithBaseline([{ 'gpt-4o': null, terra: v('skip', 1) }], 'gpt-4o', 'terra')).toEqual({ compared: 0, same: 0, meanAbsScoreDiff: null });
  });
});

describe('parseGates (the route parse)', () => {
  it('accepts fenced JSON with a gates array', () => {
    expect(parseGates('```json\n{"gates":[{"question":"q"}]}\n```')).toEqual([{ question: 'q' }]);
    expect(parseGates('{"gates":[]}')).toEqual([]);
  });
  it('rejects non-JSON and a missing gates array', () => {
    expect(parseGates('no')).toBeNull();
    expect(parseGates('{"items":[]}')).toBeNull();
  });
});
