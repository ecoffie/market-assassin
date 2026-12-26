import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_ANSWER_FALLBACK, DEFAULT_CHAT_MODEL, DEFAULT_DOWNGRADE_MODEL, RETIRING_MODELS,
  defaultsOnRetiringModels, resolveAnswerChain, resolveChatModel, resolvePlannerChain,
} from './planner-config';
import { STAGING_MODEL_CONFIGS } from './staging-model-config';

// GPT-4o retirement Track A item 2 (tasks/gpt-4o-retirement-dependencies-2026-11-15.md rows A1–A3).
describe('Ask Mindy model defaults are single named constants', () => {
  it('values are Eric\'s replacements (2026-12-25: gpt-4o / gpt-4o-mini shut down 2027-01-14)', () => {
    expect(DEFAULT_CHAT_MODEL).toBe('gpt-6-luna');
    expect(DEFAULT_DOWNGRADE_MODEL).toBe('gpt-6-luna');
    expect(DEFAULT_ANSWER_FALLBACK).toEqual({ provider: 'openai', model: 'gpt-6-luna' });
  });

  it('resolveChatModel is the planner chain\'s OpenAI primary for every env combination', () => {
    const envs = [{}, { CHAT_OPENAI_MODEL: 'gpt-6.1-terra' }, { LLM_OPENAI_MODEL: 'gpt-6-luna' }, { CHAT_OPENAI_MODEL: 'x', LLM_OPENAI_MODEL: 'y' }];
    for (const base of envs) for (const downgrade of [false, true]) {
      const env = { ...base, OPENAI_API_KEY: 'k', ...(downgrade ? { CHAT_BUDGET_DOWNGRADE: 'true' } : {}) };
      const primary = resolvePlannerChain(env, { overBudget: downgrade }).find((t) => t.provider === 'openai');
      expect(primary?.model, JSON.stringify({ base, downgrade })).toBe(resolveChatModel(env, downgrade));
    }
    expect(resolveChatModel({}, false)).toBe(DEFAULT_CHAT_MODEL);
    expect(resolveChatModel({}, true)).toBe(DEFAULT_DOWNGRADE_MODEL);
  });

  it('the default answer chain falls back to DEFAULT_ANSWER_FALLBACK', () => {
    // The default primary and the default fallback are the same model now, so the chain dedupes to one entry.
    expect(resolveAnswerChain({ OPENAI_API_KEY: 'k' }, { primaryModel: DEFAULT_CHAT_MODEL })).toEqual([{ provider: 'openai', model: 'gpt-6-luna' }]);
    expect(resolveAnswerChain({ OPENAI_API_KEY: 'k' }, { primaryModel: 'gpt-6.1-terra' })).toEqual([{ provider: 'openai', model: 'gpt-6.1-terra' }, DEFAULT_ANSWER_FALLBACK]);
  });

  it('the chat route never hard-codes its own model default (it resolves through resolveChatModel)', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).not.toMatch(/(CHAT_OPENAI_MODEL|LLM_OPENAI_MODEL)\s*\|\|\s*['"`]/);
    expect(route).toMatch(/resolveChatModel\(/);
  });

  it('the staging eval fallback is the code default (derived, never a second copy)', () => {
    // Arms built on the eval fallback carry the code default, so moving the default moves them with it.
    for (const name of ['standard', 'terra-low', 'luna-low', 'opus-5.5-medium', 'haiku-5.5-medium']) {
      expect(STAGING_MODEL_CONFIGS[name].env.CHAT_ANSWER_FALLBACKS, name).toBe(`${DEFAULT_ANSWER_FALLBACK.provider}:${DEFAULT_ANSWER_FALLBACK.model}`);
    }
  });
});

describe('defaults on retiring models', () => {
  it('lists none: A1, A2 and A3 left gpt-4o / gpt-4o-mini (shutdown 2027-01-14) on 2026-12-25', () => {
    expect(RETIRING_MODELS['gpt-4o-mini'].shutdown).toBe(RETIRING_MODELS['gpt-4o'].shutdown);
    expect(defaultsOnRetiringModels()).toEqual([]);
  });
  it('a model with no announced shutdown is not listed', () => {
    expect(RETIRING_MODELS['gpt-6-luna']).toBeUndefined();
  });
});
