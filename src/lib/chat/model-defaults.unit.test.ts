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
  it('values are unchanged (choosing replacements is Eric\'s decision)', () => {
    expect(DEFAULT_CHAT_MODEL).toBe('gpt-4o');
    expect(DEFAULT_DOWNGRADE_MODEL).toBe('gpt-4o-mini');
    expect(DEFAULT_ANSWER_FALLBACK).toEqual({ provider: 'openai', model: 'gpt-4o-mini' });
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
    expect(resolveAnswerChain({ OPENAI_API_KEY: 'k' }, { primaryModel: DEFAULT_CHAT_MODEL })).toEqual([{ provider: 'openai', model: 'gpt-4o' }, DEFAULT_ANSWER_FALLBACK]);
  });

  it('the chat route never hard-codes its own model default (it resolves through resolveChatModel)', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
    expect(route).not.toMatch(/(CHAT_OPENAI_MODEL|LLM_OPENAI_MODEL)\s*\|\|\s*['"`]/);
    expect(route).toMatch(/resolveChatModel\(/);
  });

  it('the staging eval fallback is the code default (derived, never a second copy)', () => {
    for (const [name, c] of Object.entries(STAGING_MODEL_CONFIGS)) {
      if (name === 'fallback-mini') continue; // explicit preview-only config (row A6)
      const fb = c.env.CHAT_ANSWER_FALLBACKS;
      if (fb && fb.includes('gpt-4o-mini')) expect(fb, name).toContain(`${DEFAULT_ANSWER_FALLBACK.provider}:${DEFAULT_ANSWER_FALLBACK.model}`);
    }
  });
});

describe('defaults on retiring models (open decisions, not changed here)', () => {
  it('lists A1, A2 and A3 today, each with its shutdown date', () => {
    const shutdown = RETIRING_MODELS['gpt-4o'].shutdown;
    expect(RETIRING_MODELS['gpt-4o-mini'].shutdown).toBe(shutdown);
    expect(defaultsOnRetiringModels()).toEqual([
      { row: 'A1', name: 'DEFAULT_CHAT_MODEL', model: 'gpt-4o', shutdown },
      { row: 'A2', name: 'DEFAULT_DOWNGRADE_MODEL', model: 'gpt-4o-mini', shutdown },
      { row: 'A3', name: 'DEFAULT_ANSWER_FALLBACK', model: 'gpt-4o-mini', shutdown },
    ]);
  });
  it('a model with no announced shutdown is not listed', () => {
    expect(RETIRING_MODELS['gpt-6-luna']).toBeUndefined();
  });
});
