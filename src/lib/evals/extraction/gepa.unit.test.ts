import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EXTRACTION_PROMPTS } from '@/lib/proposal/compliance-matrix';
import { cappedCall, caseFeedback, caseMetric, modelErrors, replaceSystemPrompt, withInstruction } from './gepa';
import type { CaseScore } from './score';

const score = (over: Partial<CaseScore> = {}): CaseScore => ({
  notice_id: 'n', label: 'l', reviewed: true, anchors_total: 4, anchors_found: 3, anchors_found_incl_interpretations: 3, recall: 0.75,
  category_matches: 2, rows_verified: 8, rows_interpreted: 0, rows_withheld: 2, withheld_by_reason: { quote_not_found: 2 },
  invented_share: 0.2, windows_planned: 2, windows_ok: 2, calls: 2, calls_failed: 0, input_tokens: 1, output_tokens: 1,
  cost_usd: 0.001, wall_ms: 1,
  anchors: [
    { id: 'A1', category: 'submission', found: true, found_as_interpretation: false, categories_returned: ['submission'], category_match: true },
    { id: 'A2', category: 'pricing', found: true, found_as_interpretation: false, categories_returned: ['pricing'], category_match: true },
    { id: 'A3', category: 'technical', found: true, found_as_interpretation: false, categories_returned: ['admin'], category_match: false },
    { id: 'A4', category: 'evaluation', found: false, found_as_interpretation: false, categories_returned: [], category_match: false },
  ],
  ...over,
});

describe('GEPA pieces for the extraction prompt', () => {
  it('swaps only the main extraction instruction, never the amendment prompt', async () => {
    const inner = vi.fn(async (req: { system: string }) => ({ text: req.system }));
    const call = withInstruction(inner, 'NEW');
    expect((await call({ system: EXTRACTION_PROMPTS.system, user: 'u', maxTokens: 1, temperature: 0 })).text).toBe('NEW');
    expect((await call({ system: EXTRACTION_PROMPTS.amendment, user: 'u', maxTokens: 1, temperature: 0 })).text).toBe(EXTRACTION_PROMPTS.amendment);
  });

  it('metric: found anchors (half credit for a wrong category) x clean share x usable windows', () => {
    expect(caseMetric(score())).toBeCloseTo(((1 + 1 + 0.5) / 4) * 0.8 * 1, 4);
    expect(caseMetric(score({ windows_ok: 1 }))).toBeCloseTo(0.625 * 0.8 * 0.5, 4);
    expect(caseMetric(score({ anchors_total: 0 }))).toBe(0);
    // No rows at all: unknown invented share is not read as "clean" credit for an empty answer.
    expect(caseMetric(score({ invented_share: null, anchors: score().anchors.map((a) => ({ ...a, found: false })) }))).toBe(0);
  });

  it('feedback names missed and miscategorised obligations from the gold text', () => {
    const gold = { anchors: ['A1', 'A2', 'A3', 'A4'].map((id) => ({ id, document_id: 'd', category: 'other' as const, sentence: `sentence ${id}` })) };
    const f = caseFeedback(score(), gold);
    expect(f).toContain('Found 3 of 4');
    expect(f).toContain('[evaluation] sentence A4');
    expect(f).toContain('technical -> admin: sentence A3');
    expect(f).toContain('quote_not_found 2');
  });

  it('writes a winner into the real SYSTEM_PROMPT, escaping template syntax, and nothing else', () => {
    const src = readFileSync('src/lib/proposal/compliance-matrix.ts', 'utf8');
    const out = replaceSystemPrompt(src, 'Extract every `shall` with ${no} interpolation \\ ok');
    expect(out).toContain('const SYSTEM_PROMPT = `Extract every \\`shall\\` with \\${no} interpolation \\\\ ok`;\n');
    expect(out.replace(/const SYSTEM_PROMPT = `[\s\S]*?`;\n/, '')).toBe(src.replace(/const SYSTEM_PROMPT = `[\s\S]*?`;\n/, ''));
    expect(() => replaceSystemPrompt('no prompt here', 'x')).toThrow();
    expect(() => replaceSystemPrompt(src, '  ')).toThrow();
  });

  it('budget cap holds under 16 concurrent windows and counts each call once (Codex #3373)', async () => {
    const stats: Array<{ ok: boolean; cost_usd: number | null }> = [];
    const inner = async () => { await new Promise((r) => setTimeout(r, 5)); stats.push({ ok: true, cost_usd: 0.01 }); return { text: '{}' }; };
    // Worst case per call: 300 chars / 3 = 100 tokens in at $10/M + 1,000 out at $10/M = $0.011.
    const capped = cappedCall(inner, stats, { price_in_per_m: 10, price_out_per_m: 10 }, 0.025);
    const req = { system: 'x'.repeat(150), user: 'y'.repeat(150), maxTokens: 1000, temperature: 0 };
    const results = await Promise.allSettled(Array.from({ length: 16 }, () => capped.call(req)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(stats).toHaveLength(2);
    expect(capped.spent()).toBeCloseTo(0.02, 6);
    // Two concurrent $1 calls are $2, not $3.
    const s2: typeof stats = [];
    const c2 = cappedCall(async () => { await new Promise((r) => setTimeout(r, 1)); s2.push({ ok: true, cost_usd: 1 }); return { text: '' }; }, s2, { price_in_per_m: 0, price_out_per_m: 0 }, null);
    await Promise.all([c2.call(req), c2.call(req)]);
    expect(c2.spent()).toBe(2);
    // No price under a budget: refused, never read as free.
    await expect(cappedCall(inner, [], { price_in_per_m: null, price_out_per_m: 1 }, 1).call(req)).rejects.toThrow(/no price/);
    // A failed request with unknown billing stops further budgeted calls (Codex #3373).
    const s3: typeof stats = [];
    const failing = cappedCall(async () => { s3.push({ ok: false, cost_usd: null }); throw new Error('timeout'); }, s3, { price_in_per_m: 1, price_out_per_m: 1 }, 1);
    await expect(failing.call(req)).rejects.toThrow('timeout');
    await expect(failing.call(req)).rejects.toThrow(/no measured cost/);
    expect(s3).toHaveLength(1);
    expect(failing.unmeasured()).toBe(true);
  });

  it("reserves the spec's own max_tokens, not the request's, so a raised limit cannot overrun the cap (Codex P2 on #3578)", async () => {
    const stats: Array<{ ok: boolean; cost_usd: number | null }> = [];
    const inner = async () => { await new Promise((r) => setTimeout(r, 5)); stats.push({ ok: true, cost_usd: 0.01 }); return { text: '{}' }; };
    const req = { system: 'x'.repeat(150), user: 'y'.repeat(150), maxTokens: 1000, temperature: 0 };
    // The request asks for 1,000 out, the spec sends 4,000: worst case $0.001 in + $0.04 out = $0.041 per call.
    const capped = cappedCall(inner, stats, { price_in_per_m: 10, price_out_per_m: 10, max_tokens: 4000 }, 0.1);
    const results = await Promise.allSettled(Array.from({ length: 16 }, () => capped.call(req)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect(stats).toHaveLength(2);
    // Reserving the request's 1,000 ($0.011 each) would have let 9 of 16 through.
    const loose = cappedCall(inner, [], { price_in_per_m: 10, price_out_per_m: 10 }, 0.1);
    const looseResults = await Promise.allSettled(Array.from({ length: 16 }, () => loose.call(req)));
    expect(looseResults.filter((r) => r.status === 'fulfilled')).toHaveLength(9);
  });

  it('refuses disallowed vendors and a reflection model outside Claude, GPT and Gemini', () => {
    expect(modelErrors('reflection', 'anthropic/claude-sonnet-5.5')).toEqual([]);
    expect(modelErrors('reflection', 'meta/muse-glimmer-30b')).toHaveLength(1);
    expect(modelErrors('student', 'qwen/qwen3-32b')).toHaveLength(1);
    expect(modelErrors('student', 'xiaomi/mimo-v2.6-flash')).toHaveLength(1);
    expect(modelErrors('student', 'openai/gpt-4o-mini')).toEqual([]);
  });
});
