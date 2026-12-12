import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import {
  GROQ_FAST_MODEL,
  GROQ_LARGE_MODEL,
  GPT_OSS_REASONING_HEADROOM,
  RETIRED_GROQ_MODELS,
  groqChatParams,
  groqModelFromEnv,
} from './groq-models';

/** Every Groq model ID that has been shut down and once appeared in this repo. */
const ALL_RETIRED = [...RETIRED_GROQ_MODELS, 'llama-3.1-70b-versatile'];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== 'node_modules' && name !== '__tests__' && name !== '__fixtures__') walk(p, out); }
    else if (/\.tsx?$/.test(name) && !/\.test\.|test-helper/.test(name)) out.push(p);
  }
  return out;
}

describe('retired Groq models', () => {
  it('no source file sends a retired Groq model (each call 404s since 2026-08-16)', () => {
    // A quoted string literal is a model a call can send; a mention in a comment (history) is not.
    const offenders: string[] = [];
    for (const f of walk('src')) {
      if (f.endsWith(join('llm', 'groq-models.ts'))) continue;
      const text = readFileSync(f, 'utf8');
      for (const id of ALL_RETIRED) if (text.includes(`'${id}'`) || text.includes(`"${id}"`)) offenders.push(`${f}: ${id}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the replacements are Groq\'s listed successors', () => {
    expect(GROQ_FAST_MODEL).toBe('openai/gpt-oss-20b');
    expect(GROQ_LARGE_MODEL).toBe('openai/gpt-oss-120b');
  });
});

describe('groqChatParams', () => {
  it('gives gpt-oss low reasoning effort and headroom so reasoning cannot eat the answer budget', () => {
    expect(groqChatParams(GROQ_FAST_MODEL, 100)).toEqual({ max_tokens: 100 + GPT_OSS_REASONING_HEADROOM, reasoning_effort: 'low' });
    expect(groqChatParams(GROQ_LARGE_MODEL, 2000)).toEqual({ max_tokens: 2000 + GPT_OSS_REASONING_HEADROOM, reasoning_effort: 'low' });
  });

  it('leaves a non-reasoning model (an env override) with the caller\'s budget and no reasoning field', () => {
    expect(groqChatParams('qwen/some-chat-model', 600)).toEqual({ max_tokens: 600 });
  });
});

describe('groqModelFromEnv', () => {
  it('uses the fallback when unset or blank', () => {
    expect(groqModelFromEnv(undefined, GROQ_LARGE_MODEL)).toBe(GROQ_LARGE_MODEL);
    expect(groqModelFromEnv('  ', GROQ_LARGE_MODEL)).toBe(GROQ_LARGE_MODEL);
  });

  it('ignores an override that still names a retired model', () => {
    for (const id of RETIRED_GROQ_MODELS) expect(groqModelFromEnv(id, GROQ_LARGE_MODEL)).toBe(GROQ_LARGE_MODEL);
  });

  it('honors any other override', () => {
    expect(groqModelFromEnv('openai/gpt-oss-20b', GROQ_LARGE_MODEL)).toBe('openai/gpt-oss-20b');
  });
});

describe('callLLM chains: Groq is outage cover, after the provider that answers today', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const ORIGINAL_ENV = { ...process.env };
  const bodies: Array<{ url: string; body: Record<string, unknown> }> = [];

  beforeEach(() => {
    vi.resetModules();
    bodies.length = 0;
    process.env.GROQ_API_KEY = 'k';
    process.env.OPENAI_API_KEY = 'k';
    process.env.ANTHROPIC_API_KEY = 'k';
    process.env.GROK_API_KEY = 'k';
    delete process.env.LLM_CHAIN;
    delete process.env.SENSITIVE_LLM_PROVIDERS;
    delete process.env.PROPOSAL_GROQ_MODEL;
    // OpenAI and Claude fail, so each chain shows its full order; Groq answers.
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (!/api\.(openai|anthropic|groq)\.com|api\.x\.ai/.test(u)) return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
      bodies.push({ url: u, body: init?.body ? JSON.parse(String(init.body)) : {} });
      if (u.includes('api.groq.com')) {
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'ok' } }], usage: {} }) } as unknown as Response;
      }
      return { ok: false, status: 503, json: async () => ({}) } as unknown as Response;
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  const host = (u: string) => (u.includes('api.groq.com') ? 'groq' : u.includes('api.openai.com') ? 'openai' : u.includes('anthropic') ? 'claude' : 'grok');

  it('extraction tries OpenAI first, then Groq gpt-oss-120b with low reasoning effort', async () => {
    const { callLLM } = await import('./call-llm');
    const r = await callLLM({ system: 's', user: 'u', job: 'extraction', maxTokens: 300 });
    expect(bodies.map((b) => host(b.url))).toEqual(['openai', 'groq']);
    expect(r.model).toBe(GROQ_LARGE_MODEL);
    expect(bodies[1].body).toMatchObject({ model: GROQ_LARGE_MODEL, max_tokens: 300 + GPT_OSS_REASONING_HEADROOM, reasoning_effort: 'low' });
    // OpenAI's default (gpt-6-luna since 2026-12-12) is a reasoning model: effort 'none', unlike Groq's 'low'.
    expect(bodies[0].body).toMatchObject({ reasoning_effort: 'none' });
  });

  it('drafting and referee: Claude, then OpenAI, then Groq', async () => {
    const { callLLM } = await import('./call-llm');
    await callLLM({ system: 's', user: 'u', job: 'drafting' });
    expect(bodies.map((b) => host(b.url))).toEqual(['claude', 'openai', 'groq']);
    bodies.length = 0;
    await callLLM({ system: 's', user: 'u', job: 'referee' });
    expect(bodies.map((b) => host(b.url))).toEqual(['claude', 'openai', 'groq']);
  });

  it('reasoning: OpenAI, then Claude, then Groq', async () => {
    const { callLLM } = await import('./call-llm');
    await callLLM({ system: 's', user: 'u', job: 'reasoning' });
    expect(bodies.map((b) => host(b.url))).toEqual(['openai', 'claude', 'groq']);
  });

  it('a retired PROPOSAL_GROQ_MODEL override is not sent', async () => {
    process.env.PROPOSAL_GROQ_MODEL = 'llama-3.3-70b-versatile';
    const { callLLM } = await import('./call-llm');
    await callLLM({ system: 's', user: 'u', job: 'extraction' });
    expect(bodies.find((b) => b.url.includes('groq'))?.body.model).toBe(GROQ_LARGE_MODEL);
  });
});
