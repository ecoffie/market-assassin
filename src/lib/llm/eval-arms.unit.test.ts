import { describe, it, expect } from 'vitest';
import { anthropicCallResult, armLabel, armLine, evalArm, isReferenceModel } from './eval-arms';

describe('eval arms: candidate, floor (today), reference (ceiling)', () => {
  it('any claude-* model is the reference arm; the slot model today is the floor; anything else is the candidate', () => {
    expect(isReferenceModel('claude-opus-5-5')).toBe(true);
    expect(isReferenceModel('claude-haiku-5-5')).toBe(true);
    expect(isReferenceModel('gpt-4o')).toBe(false);
    expect(isReferenceModel('my-claude-proxy')).toBe(false);
    expect(evalArm('claude-opus-5-5', 'gpt-4o')).toBe('reference');
    expect(evalArm('gpt-4o', 'gpt-4o')).toBe('floor');
    expect(evalArm('gpt-4o-mini', 'gpt-4o')).toBe('candidate');
    expect(evalArm('gpt-6.1-terra', 'gpt-4o')).toBe('candidate');
  });

  it('labels every line with its arm', () => {
    expect(armLabel('reference')).toBe('reference (ceiling)');
    expect(armLabel('floor')).toBe('floor (today)');
    expect(armLabel('candidate')).toBe('candidate');
    expect(armLine('reference', 'longest output: 9 tokens over 1 call(s); ceiling 10')).toBe('[reference (ceiling)] longest output: 9 tokens over 1 call(s); ceiling 10');
  });
});

describe('anthropicCallResult', () => {
  it('reads usage, the served model and the answer text (thinking blocks skipped)', () => {
    const r = anthropicCallResult({
      model: 'claude-opus-5-5-20261101',
      stop_reason: 'end_turn',
      usage: { input_tokens: 12, output_tokens: 34 },
      content: [{ type: 'thinking' }, { type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }],
    });
    expect(r).toEqual({ inputTokens: 12, outputTokens: 34, finish: 'end_turn', text: '{"a":1}', servedModel: 'claude-opus-5-5-20261101' });
  });

  it("a response cut at max_tokens finishes 'length' (the same HIT CEILING as an OpenAI call)", () => {
    expect(anthropicCallResult({ stop_reason: 'max_tokens', usage: { output_tokens: 10048 } }).finish).toBe('length');
  });

  it('missing usage stays unknown, never zero; a missing model is not guessed from the request', () => {
    const r = anthropicCallResult({ stop_reason: 'end_turn', content: [] });
    expect(r.outputTokens).toBeUndefined();
    expect(r.servedModel).toBeUndefined();
  });
});
