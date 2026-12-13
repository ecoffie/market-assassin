import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_TABLE, CALL_LLM_SLOTS, CALL_SITE_SLOTS, ASK_MINDY_SLOTS, resolveSlot, type ModelSlot } from './model-table';
import { groqChatParams } from './groq-models';
import { openAiChatParams } from '@/lib/chat/planner-config';

const allSlots: ModelSlot[] = MODEL_TABLE.flatMap((j) => [j.primary, ...j.fallbacks]);

describe('model table', () => {
  it('names each job once', () => {
    const jobs = MODEL_TABLE.map((j) => j.job);
    expect(new Set(jobs).size).toBe(jobs.length);
  });

  it('lists the jobs the modules and call sites read', () => {
    expect(MODEL_TABLE.map((j) => j.job)).toEqual([
      'llm.extraction', 'llm.drafting', 'llm.referee', 'llm.reasoning',
      'briefing.daily', 'briefing.weekly', 'briefing.pursuit',
      'ask-mindy.planner', 'ask-mindy.answer',
      'llm.reasoning.vault-doc-parse', 'llm.reasoning.proposal-bid-gates', 'llm.reasoning.bid-no-bid', 'proposal.chat',
    ]);
  });

  it('every slot resolves to its default with no env, and to the override when set', () => {
    for (const slot of allSlots) {
      expect(resolveSlot(slot, {})).toBe(slot.default);
      // An override the slot's provider serves (Claude on Anthropic, openai/... on Groq, grok on xAI, gpt-... on OpenAI).
      const override = slot.provider === 'anthropic' ? 'claude-override-model' : slot.provider === 'groq' ? 'openai/gpt-override-model' : slot.provider === 'grok' ? 'grok-override-model' : 'gpt-override-model';
      if (slot.env) expect(resolveSlot(slot, { [slot.env]: override })).toBe(override);
    }
  });

  it('a Groq slot ignores a retired Groq ID in its override', () => {
    expect(resolveSlot(CALL_LLM_SLOTS.groq70b, { PROPOSAL_GROQ_MODEL: 'llama-3.3-70b-versatile' })).toBe(CALL_LLM_SLOTS.groq70b.default);
    // A slot never takes a model its provider does not serve (a Groq or Claude id on the OpenAI slot would 404).
    expect(resolveSlot(CALL_LLM_SLOTS.openai, { LLM_OPENAI_MODEL: 'llama-3.3-70b-versatile' })).toBe(CALL_LLM_SLOTS.openai.default);
    expect(resolveSlot(CALL_LLM_SLOTS.openai, { LLM_OPENAI_MODEL: 'claude-sonnet-4-20250514' })).toBe(CALL_LLM_SLOTS.openai.default);
    expect(resolveSlot(CALL_LLM_SLOTS.groq70b, { PROPOSAL_GROQ_MODEL: 'claude-haiku-5-5' })).toBe(CALL_LLM_SLOTS.groq70b.default);
  });

  it('a slot\'s reasoningEffort matches what its request builder sends to a reasoning model', () => {
    for (const slot of allSlots.filter((s) => s.provider === 'groq')) {
      expect(groqChatParams('openai/gpt-oss-120b', 100).reasoning_effort ?? null).toBe(slot.reasoningEffort);
    }
    for (const slot of [...Object.values(ASK_MINDY_SLOTS).filter((s) => s.provider === 'openai'), CALL_LLM_SLOTS.openai]) {
      const p = openAiChatParams('gpt-6-luna', { temperature: 0, maxTokens: 100 }) as { reasoning_effort?: string };
      expect(p.reasoning_effort ?? null).toBe(slot.reasoningEffort);
    }
  });

  it('callLLM jobs use callLLM slots (a per-call opt-up may replace the openai primary)', () => {
    const ids = new Set(Object.keys(CALL_LLM_SLOTS));
    const optUps = new Set(Object.values(CALL_SITE_SLOTS).filter((s) => s.provider === 'openai').map((s) => s.id));
    for (const j of MODEL_TABLE.filter((x) => x.surface === 'callLLM')) {
      expect(ids.has(j.primary.id) || optUps.has(j.primary.id)).toBe(true);
      for (const s of j.fallbacks) expect(ids.has(s.id)).toBe(true);
    }
  });

  it('no model ID literal is left in the modules that read the table', () => {
    // A quoted model ID in one of these files is a default that bypasses the table.
    const files = ['src/lib/llm/call-llm.ts', 'src/lib/briefings/delivery/llm-router.ts', 'src/lib/chat/planner-config.ts'];
    const literal = /'(gpt-4o(-mini)?|claude-[a-z0-9.-]+|grok-\d[a-z0-9.-]*)'/g;
    const allowed = new Set([
      // planner-config: the tool-compatibility allow-list and RETIRING_MODELS are data about models, not defaults.
      "'gpt-4o'", "'gpt-4o-mini'",
    ]);
    for (const f of files) {
      const src = readFileSync(join(process.cwd(), f), 'utf8');
      const hits = (src.match(literal) ?? []).filter((h) => !(f.endsWith('planner-config.ts') && allowed.has(h)));
      expect({ file: f, hits }).toEqual({ file: f, hits: [] });
    }
  });
});
