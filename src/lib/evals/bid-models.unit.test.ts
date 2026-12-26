import { describe, it, expect } from 'vitest';
import { CLAUDE_THINKING_HEADROOM } from '@/lib/llm/claude-models';
import {
  parseBidModelArgs, filledProfileFields, pickEvalProfile, callRecord, openAiArmRecord, longestOutput, agreementWithBaseline, parseGates,
  armOf, armLabel, anthropicBody, anthropicCallRecord, anthropicText, blindLabels, buildReviewPacket, parseGold,
  gateKeywords, gateMatches, scoreGates, scoreRecommendations, pctOfCeiling, isInside,
  type CallRecord, type Gold,
} from './bid-models';

const rec = (o: Partial<CallRecord> = {}): CallRecord => ({ model: 'gpt-4o', ceiling: 1200, completionTokens: 300, finish: 'stop', failed: false, ...o });

describe('parseBidModelArgs', () => {
  it('defaults to 15 inputs on gpt-4o (floor), gpt-6.1-terra (candidate) and claude-opus-5-5 (ceiling)', () => {
    expect(parseBidModelArgs([])).toEqual({ n: 15, models: ['gpt-4o', 'gpt-6.1-terra', 'claude-opus-5-5'], out: null, packet: null, gold: null });
  });
  it('reads --n, --models, --out, --packet and --gold', () => {
    expect(parseBidModelArgs(['--n', '3', '--models', 'gpt-6.1-terra, gpt-4o', '--out', 'x.json', '--packet', 'p.md', '--gold', 'g.json']))
      .toEqual({ n: 3, models: ['gpt-6.1-terra', 'gpt-4o'], out: 'x.json', packet: 'p.md', gold: 'g.json' });
  });
  it.each([
    [['--n', '0']], [['--n', '61']], [['--n', '2.5']], [['--n', 'ten']], [['--n']], [['--n', '--models']],
    [['--models', ',']], [['--models', 'gpt-4o,gpt-4o']], [['--model', 'gpt-4o']],
  ])('refuses %j', (argv) => {
    expect(parseBidModelArgs(argv)).toHaveProperty('error');
  });
  it('accepts one Anthropic model as the reference arm; refuses a second one and any other provider', () => {
    expect(parseBidModelArgs(['--models', 'gpt-4o,claude-opus-5-5'])).toMatchObject({ models: ['gpt-4o', 'claude-opus-5-5'] });
    expect(parseBidModelArgs(['--models', 'claude-opus-5-5,claude-sonnet-5-5'])).toEqual({ error: expect.stringMatching(/one reference/) });
    expect(parseBidModelArgs(['--models', 'openai/gpt-oss-120b'])).toEqual({ error: expect.stringMatching(/is neither/) });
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
    expect(callRecord({ model: 'gpt-4o', max_tokens: 1200 }, 200, { model: 'gpt-4o-2024-11-20', usage: { completion_tokens: 410 }, choices: [{ finish_reason: 'stop' }] }))
      .toEqual({ model: 'gpt-4o-2024-11-20', ceiling: 1200, completionTokens: 410, finish: 'stop', failed: false });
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

describe('the served model is the one the response names (Neon on #3691)', () => {
  const req = { model: 'gpt-6.1-terra', max_completion_tokens: 2400 };
  const res = (model?: string) => ({ ...(model ? { model } : {}), usage: { completion_tokens: 288 }, choices: [{ finish_reason: 'stop' }] });
  it('callRecord records the response model, not the requested one', () => {
    expect(callRecord(req, 200, res('gpt-4o-2024-11-20')).model).toBe('gpt-4o-2024-11-20');
    expect(callRecord(req, 200, res()).model).toBeNull();
  });
  it('an OpenAI-arm call answered by another model, or naming none, fails; a dated snapshot of the model passes', () => {
    expect(openAiArmRecord('gpt-6.1-terra', [callRecord(req, 200, res('gpt-4o-2024-11-20'))], true)).toMatchObject({ model: 'gpt-4o-2024-11-20', failed: true });
    expect(openAiArmRecord('gpt-6.1-terra', [callRecord(req, 200, res())], true)).toMatchObject({ model: null, failed: true });
    expect(openAiArmRecord('gpt-6.1-terra', [callRecord(req, 200, res('gpt-6.1-terra-2026-11-01'))], true)).toMatchObject({ completionTokens: 288, finish: 'stop', failed: false });
    expect(openAiArmRecord('gpt-6.1-terra', [callRecord(req, 200, res('gpt-6.1-terra'))], true)).toMatchObject({ failed: false });
    expect(openAiArmRecord('gpt-6.1-terra', [], false)).toMatchObject({ model: null, failed: true });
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

describe('arms: gpt-4o is the floor, an Anthropic model the ceiling, never the answer key', () => {
  it('labels each arm', () => {
    expect(armOf('gpt-4o')).toBe('floor');
    expect(armOf('gpt-6.1-terra')).toBe('candidate');
    expect(armOf('claude-opus-5-5')).toBe('reference');
    expect(armLabel('claude-opus-5-5')).toBe('claude-opus-5-5 [reference (ceiling)]');
  });
});

describe('reference arm request and record', () => {
  const call = { maxTokens: 1200, temperature: 0.2 };
  it('sends the route system, prompt (+ callLLM\'s JSON instruction) and maxTokens + 5.x thinking headroom at low effort; no temperature where the model rejects it', () => {
    // A 5.x ceiling arm gets the repo's short-call shape (claude-models.ts), so its thinking can't eat the answer budget.
    expect(anthropicBody('claude-opus-5-5', 'SYS', 'PROMPT', call)).toEqual({
      model: 'claude-opus-5-5', max_tokens: 1200 + CLAUDE_THINKING_HEADROOM, output_config: { effort: 'low' }, system: 'SYS', messages: [{ role: 'user', content: 'PROMPT\n\nRespond with ONLY valid JSON.' }],
    });
    expect(anthropicBody('claude-haiku-4-5', 'SYS', 'PROMPT', call)).toMatchObject({ max_tokens: 1200 });
    expect(anthropicBody('claude-haiku-4-5', 'SYS', 'PROMPT', call)).toMatchObject({ temperature: 0.2 });
  });
  it('reads the model from the response, maps max_tokens to a cut-off, and a refusal to a failure', () => {
    const body = { max_tokens: 1200 };
    expect(anthropicCallRecord(body, { model: 'claude-opus-5-5', stop_reason: 'end_turn', usage: { output_tokens: 640 } }))
      .toEqual({ model: 'claude-opus-5-5', ceiling: 1200, completionTokens: 640, finish: 'end_turn', failed: false });
    expect(anthropicCallRecord(body, { model: 'claude-opus-5', stop_reason: 'end_turn', usage: { output_tokens: 1 } }).model).toBe('claude-opus-5');
    expect(anthropicCallRecord(body, { model: 'claude-opus-5-5', stop_reason: 'max_tokens', usage: { output_tokens: 1200 } }).finish).toBe('length');
    expect(anthropicCallRecord(body, { model: 'claude-opus-5-5', stop_reason: 'refusal', usage: { output_tokens: 3 } }).failed).toBe(true);
    expect(anthropicCallRecord(body, null)).toEqual({ model: null, ceiling: 1200, completionTokens: null, finish: null, failed: true });
  });
  it('the answer is the text blocks only', () => {
    expect(anthropicText([{ type: 'thinking' }, { type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }])).toBe('{"a":1}');
  });
});

describe('blinded review packet', () => {
  const models = ['gpt-4o', 'gpt-6.1-terra', 'claude-opus-5-5'];
  const inputs = [
    { id: 'bid:N1', task: 'bid' as const, summary: 'Title: Janitorial services', outputs: { 'gpt-4o': { recommendation: 'skip' }, 'gpt-6.1-terra': { recommendation: 'watch' }, 'claude-opus-5-5': null } },
    { id: 'gates:D1', task: 'gates' as const, summary: 'Solicitation excerpt', outputs: { 'gpt-4o': [{ question: 'Hold a TS clearance?' }], 'gpt-6.1-terra': [], 'claude-opus-5-5': [] } },
  ];
  const seq = [0.9, 0.1, 0.5, 0.3];
  let k = 0;
  const rng = () => seq[k++ % seq.length];
  const blinding = Object.fromEntries(inputs.map((i) => [i.id, blindLabels(models, rng)]));
  const packet = buildReviewPacket(inputs, blinding, 'company profile: NAICS 561720');

  it('every model gets one label per input', () => {
    for (const b of Object.values(blinding)) {
      expect(Object.keys(b)).toEqual(['A', 'B', 'C']);
      expect(Object.values(b).sort()).toEqual([...models].sort());
    }
  });
  it('hides the model names (and providers) from the packet', () => {
    for (const name of [...models, 'gpt', 'claude', 'opus', 'terra', 'openai', 'anthropic']) expect(packet.toLowerCase()).not.toContain(name);
    expect(packet).toContain('### Output A');
    expect(packet).toContain('(no output: the call failed)');
  });
  it('puts each output under the label the blinding gives it', () => {
    const label = Object.entries(blinding['bid:N1']).find(([, m]) => m === 'gpt-6.1-terra')![0];
    expect(packet).toMatch(new RegExp(`### Output ${label}\\n\\n\`\`\`\\n\\{\\n  "recommendation": "watch"`));
  });
  it('ends with a gold template whose ids match the inputs', () => {
    const json = packet.slice(packet.lastIndexOf('```json') + 7, packet.lastIndexOf('```'));
    expect(Object.keys(JSON.parse(json))).toEqual(['bid:N1', 'gates:D1']);
  });
});

describe('parseGold: validated at the boundary', () => {
  it('accepts recommendation for bid ids and gates for gates ids', () => {
    expect(parseGold({ 'bid:N1': { recommendation: 'pursue', note: 'fits' }, 'gates:D1': { gates: ['TS/SCI clearance'] }, 'gates:D2': { gates: [] } }))
      .toEqual({ gold: { 'bid:N1': { recommendation: 'pursue', note: 'fits' }, 'gates:D1': { gates: ['TS/SCI clearance'] }, 'gates:D2': { gates: [] } } });
  });
  it.each([
    [[], /JSON object/],
    [{ 'bid:N1': { recommendation: 'bid' } }, /"bid" is not pursue, watch or skip/],
    [{ 'bid:N1': { recommendation: '<pursue|watch|skip>' } }, /is not pursue/],
    [{ 'bid:N1': { recomendation: 'skip' } }, /unknown key\(s\) recomendation/],
    [{ 'bid:N1': {} }, /needs a recommendation/],
    [{ 'gates:D1': { gates: 'bonding' } }, /array of non-empty strings/],
    [{ 'gates:D1': { gates: [' '] } }, /array of non-empty strings/],
    [{ 'gates:D1': {} }, /needs gates/],
    [{ N1: { recommendation: 'skip' } }, /must be bid:<notice_id> or gates:<document id>/],
    [{ 'bid:N1': 'skip' }, /must be an object/],
  ])('refuses %j', (raw, msg) => {
    expect(parseGold(raw)).toEqual({ error: expect.stringMatching(msg) });
  });
});

describe('scoring against gold', () => {
  const gold: Gold = {
    'gates:D1': { gates: ['TS/SCI clearance', 'Performance bond 100%'] },
    'gates:D2': { gates: [] },
    'bid:N1': { recommendation: 'pursue' },
    'bid:N2': { recommendation: 'skip' },
  };
  it('gate keywords: lower-case, stopwords dropped; a match needs every keyword', () => {
    expect(gateKeywords('Must hold a TS/SCI clearance')).toEqual(['hold', 'ts', 'sci', 'clearance']);
    expect(gateMatches('TS/SCI clearance', { question: 'Do you hold an active Top Secret (TS/SCI) facility clearance?', detail: '', source: 'L.4' })).toBe(true);
    expect(gateMatches('TS/SCI clearance', { question: 'Secret clearance?' })).toBe(false);
    expect(gateMatches('the', 'the')).toBe(false);
  });
  it('recall counts gold gates found; invented counts returned gates matching no gold gate', () => {
    const rows = [
      { id: 'gates:D1', byModel: { m: [{ question: 'TS/SCI clearance held?' }, { question: 'SAM registration?' }], n: null } },
      { id: 'gates:D2', byModel: { m: [{ question: 'ISO 9001?' }], n: [] } },
    ];
    expect(scoreGates(rows, gold, 'm')).toEqual({ graded: 2, ungraded: 0, goldTotal: 2, found: 1, recall: 0.5, returned: 3, invented: 2 });
    expect(scoreGates(rows, gold, 'n')).toEqual({ graded: 2, ungraded: 0, goldTotal: 2, found: 0, recall: 0, returned: 0, invented: 0 });
  });
  it('recommendation accuracy; a failed output on a graded input is wrong', () => {
    const rows = [
      { id: 'bid:N1', byModel: { m: 'pursue', n: null } },
      { id: 'bid:N2', byModel: { m: 'watch', n: 'skip' } },
    ];
    expect(scoreRecommendations(rows, gold, 'm')).toEqual({ graded: 2, ungraded: 0, correct: 1, accuracy: 0.5 });
    expect(scoreRecommendations(rows, gold, 'n')).toEqual({ graded: 2, ungraded: 0, correct: 1, accuracy: 0.5 });
  });
  it('an input without a gold entry is ungraded, never counted right or wrong', () => {
    const recs = scoreRecommendations([{ id: 'bid:N9', byModel: { m: 'skip' } }, { id: 'bid:N1', byModel: { m: 'pursue' } }], gold, 'm');
    expect(recs).toEqual({ graded: 1, ungraded: 1, correct: 1, accuracy: 1 });
    expect(scoreRecommendations([{ id: 'bid:N9', byModel: { m: 'skip' } }], gold, 'm')).toEqual({ graded: 0, ungraded: 1, correct: 0, accuracy: null });
    expect(scoreGates([{ id: 'gates:D9', byModel: { m: [{ question: 'x' }] } }], gold, 'm'))
      .toEqual({ graded: 0, ungraded: 1, goldTotal: 0, found: 0, recall: null, returned: 0, invented: 0 });
  });
  it('% of ceiling: candidate / reference; an unknown (or zero) reference is unknown', () => {
    expect(pctOfCeiling(0.6, 0.8)).toBeCloseTo(0.75);
    expect(pctOfCeiling(0.6, null)).toBeNull();
    expect(pctOfCeiling(null, 0.8)).toBeNull();
    expect(pctOfCeiling(0.6, 0)).toBeNull();
  });
});

describe('isInside: packets and gold stay outside the public repo', () => {
  it('detects a path inside the directory', () => {
    expect(isInside('/r/x/p.md', '/r/x')).toBe(true);
    expect(isInside('/r/x', '/r/x')).toBe(true);
    expect(isInside('/r/xy/p.md', '/r/x')).toBe(false);
    expect(isInside('/tmp/p.md', '/r/x')).toBe(false);
  });
});

describe('review fixes (#3407 Codex)', () => {
  it('a number in a gold gate matches only the same whole number', () => {
    expect(gateMatches('3 projects', 'must show 30 similar projects')).toBe(false);
    expect(gateMatches('3 projects', 'at least 3 past projects')).toBe(true);
  });
  it('a word still matches its plural', () => {
    expect(gateMatches('ISO certification', 'requires ISO 9001 certifications')).toBe(true);
  });
});
