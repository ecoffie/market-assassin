import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Resolved model chain per job, before and after the model-table refactor (GPT-4o retirement, Track A item 3).
 *
 * The inline snapshots below were recorded against the code as it was BEFORE src/lib/llm/model-table.ts existed
 * (model literals spread over call-llm.ts, llm-router.ts and planner-config.ts). The refactor must leave every one
 * byte-identical: same providers, same order, same model IDs, same request parameters.
 *
 * Black box on purpose: callLLM and generateBriefingJson are driven through a fetch mock that fails every provider, so
 * each one is tried in order and the request it would have sent is recorded. Ask Mindy's chains are pure functions.
 */

const ENV_KEYS = [
  'GROQ_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GROK_API_KEY', 'BRIEFING_ANTHROPIC_API_KEY',
  'LLM_CHAIN', 'SENSITIVE_LLM_PROVIDERS', 'LLM_CLAUDE_MODEL', 'PROPOSAL_GROQ_MODEL', 'LLM_OPENAI_MODEL', 'LLM_GROK_MODEL',
  'BRIEFING_DAILY_PRIMARY_MODEL', 'BRIEFING_DAILY_GROQ_MODEL', 'BRIEFING_DAILY_FALLBACK_MODEL',
  'BRIEFING_WEEKLY_PRIMARY_MODEL', 'BRIEFING_WEEKLY_GROQ_MODEL', 'BRIEFING_WEEKLY_FALLBACK_MODEL',
  'BRIEFING_PURSUIT_PRIMARY_MODEL', 'BRIEFING_PURSUIT_FALLBACK_MODEL',
  'CHAT_OPENAI_MODEL', 'CHAT_CLAUDE_ENABLED', 'CHAT_CLAUDE_MODEL', 'CHAT_PLANNER_FALLBACKS', 'CHAT_ANSWER_FALLBACKS',
  'CHAT_BUDGET_DOWNGRADE',
] as const;

type Env = Partial<Record<(typeof ENV_KEYS)[number], string>>;

const ALL_KEYS: Env = { GROQ_API_KEY: 'k', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', GROK_API_KEY: 'k' };

const OVERRIDES: Env = {
  ...ALL_KEYS,
  LLM_CLAUDE_MODEL: 'claude-env',
  PROPOSAL_GROQ_MODEL: 'llama-env-groq',
  LLM_OPENAI_MODEL: 'gpt-env-openai',
  LLM_GROK_MODEL: 'grok-env',
  BRIEFING_DAILY_PRIMARY_MODEL: 'gpt-env-daily-primary',
  BRIEFING_DAILY_GROQ_MODEL: 'llama-env-daily-groq',
  BRIEFING_DAILY_FALLBACK_MODEL: 'claude-env-daily-fallback',
  BRIEFING_WEEKLY_PRIMARY_MODEL: 'gpt-env-weekly-primary',
  BRIEFING_WEEKLY_GROQ_MODEL: 'llama-env-weekly-groq',
  BRIEFING_WEEKLY_FALLBACK_MODEL: 'claude-env-weekly-fallback',
  BRIEFING_PURSUIT_PRIMARY_MODEL: 'claude-env-pursuit-primary',
  BRIEFING_PURSUIT_FALLBACK_MODEL: 'gpt-env-pursuit-fallback',
  CHAT_OPENAI_MODEL: 'gpt-env-chat',
  CHAT_CLAUDE_ENABLED: 'true',
  CHAT_CLAUDE_MODEL: 'claude-env-chat-claude',
  CHAT_PLANNER_FALLBACKS: 'openai:gpt-6-luna,openai:not-compatible',
  CHAT_ANSWER_FALLBACKS: 'groq:llama-env-answer-groq',
  CHAT_BUDGET_DOWNGRADE: 'true',
};

/** A retired Groq ID in every Groq override is ignored (groqModelFromEnv). */
const RETIRED_GROQ: Env = {
  ...ALL_KEYS,
  PROPOSAL_GROQ_MODEL: 'llama-3.3-70b-versatile',
  BRIEFING_DAILY_GROQ_MODEL: 'llama-3.3-70b-versatile',
  BRIEFING_WEEKLY_GROQ_MODEL: 'llama-3.1-8b-instant',
};

const OPENAI_ONLY: Env = { OPENAI_API_KEY: 'k' };

const ORIGINAL_ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;

function setEnv(env: Env) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, env);
}

const HOSTS: Array<[string, string]> = [
  ['api.openai.com', 'openai'], ['api.groq.com', 'groq'], ['api.anthropic.com', 'anthropic'], ['api.x.ai', 'grok'],
];

/** Every request fetch received, as "host-provider model {params}" with the prompt text dropped. */
function requests(): string[] {
  return fetchMock.mock.calls.map(([url, init]) => {
    const host = HOSTS.find(([h]) => String(url).includes(h))?.[1] ?? String(url);
    const { model, ...params } = JSON.parse(String((init as RequestInit).body));
    delete params.messages;
    delete params.system;
    return `${host} ${model} ${JSON.stringify(params)}`;
  });
}

beforeEach(() => {
  vi.resetModules();
  fetchMock = vi.fn(async () => ({ ok: false, status: 503, text: async () => 'down', json: async () => ({}) }) as unknown as Response);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  process.env = { ...ORIGINAL_ENV };
});

async function callLlmChain(env: Env, opts: { job?: 'extraction' | 'drafting' | 'referee' | 'reasoning'; openaiModel?: string; dataClass?: 'sensitive' } = {}) {
  setEnv(env);
  const { callLLM } = await import('./call-llm');
  await callLLM({ system: 's', user: 'u', ...opts }).catch(() => undefined);
  return requests();
}

async function briefingChain(env: Env, task: 'daily' | 'weekly' | 'pursuit') {
  setEnv(env);
  // TASK_ROUTES read env when the module loads, so the env is set before the import.
  const { generateBriefingJson } = await import('@/lib/briefings/delivery/llm-router');
  await generateBriefingJson(task, 's', 'u', 500).catch(() => undefined);
  return requests();
}

async function askMindyChains(env: Env, overBudget: boolean) {
  setEnv(env);
  const pc = await import('@/lib/chat/planner-config');
  const e = process.env as Record<string, string | undefined>;
  const primary = pc.resolveChatModel(e, pc.budgetDowngradeActive(e, overBudget));
  return {
    planner: pc.resolvePlannerChain(e, { overBudget }).map(pc.plannerKey),
    answer: pc.resolveAnswerChain(e, { primaryModel: primary }).map((t) => `${t.provider}:${t.model}`),
  };
}

describe('callLLM: resolved chain per job', () => {
  it('defaults, every provider funded', async () => {
    const out: Record<string, string[]> = {};
    for (const job of ['extraction', 'drafting', 'referee', 'reasoning'] as const) {
      fetchMock.mockClear();
      out[job] = await callLlmChain(ALL_KEYS, { job });
    }
    expect(out).toMatchInlineSnapshot(`
      {
        "drafting": [
          "anthropic claude-haiku-4-5-20251001 {"max_tokens":2000,"temperature":0.3}",
          "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
          "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
          "grok grok-4.3 {"max_tokens":2000,"temperature":0.3,"reasoning_effort":"none"}",
        ],
        "extraction": [
          "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
          "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
          "grok grok-4.3 {"max_tokens":2000,"temperature":0.3,"reasoning_effort":"none"}",
        ],
        "reasoning": [
          "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
          "anthropic claude-haiku-4-5-20251001 {"max_tokens":2000,"temperature":0.3}",
          "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        ],
        "referee": [
          "anthropic claude-haiku-4-5-20251001 {"max_tokens":2000,"temperature":0.3}",
          "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
          "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        ],
      }
    `);
  });

  it('no job given = extraction', async () => {
    expect(await callLlmChain(ALL_KEYS)).toMatchInlineSnapshot(`
      [
        "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
        "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        "grok grok-4.3 {"max_tokens":2000,"temperature":0.3,"reasoning_effort":"none"}",
      ]
    `);
  });

  it('every model env override set', async () => {
    const out: Record<string, string[]> = {};
    for (const job of ['extraction', 'drafting', 'referee', 'reasoning'] as const) {
      fetchMock.mockClear();
      out[job] = await callLlmChain(OVERRIDES, { job });
    }
    expect(out).toMatchInlineSnapshot(`
      {
        "drafting": [
          "anthropic claude-env {"max_tokens":2000}",
          "openai gpt-env-openai {"max_tokens":2000,"temperature":0.3}",
          "groq llama-env-groq {"max_tokens":2000,"temperature":0.3}",
          "grok grok-env {"max_tokens":2000,"temperature":0.3}",
        ],
        "extraction": [
          "openai gpt-env-openai {"max_tokens":2000,"temperature":0.3}",
          "groq llama-env-groq {"max_tokens":2000,"temperature":0.3}",
          "grok grok-env {"max_tokens":2000,"temperature":0.3}",
        ],
        "reasoning": [
          "openai gpt-env-openai {"max_tokens":2000,"temperature":0.3}",
          "anthropic claude-env {"max_tokens":2000}",
          "groq llama-env-groq {"max_tokens":2000,"temperature":0.3}",
        ],
        "referee": [
          "anthropic claude-env {"max_tokens":2000}",
          "openai gpt-env-openai {"max_tokens":2000,"temperature":0.3}",
          "groq llama-env-groq {"max_tokens":2000,"temperature":0.3}",
        ],
      }
    `);
  });

  it('per-call openaiModel wins over LLM_OPENAI_MODEL', async () => {
    expect(await callLlmChain(OVERRIDES, { job: 'reasoning', openaiModel: 'gpt-call-openai' })).toMatchInlineSnapshot(`
      [
        "openai gpt-call-openai {"max_tokens":2000,"temperature":0.3}",
        "anthropic claude-env {"max_tokens":2000}",
        "groq llama-env-groq {"max_tokens":2000,"temperature":0.3}",
      ]
    `);
  });

  it('retired Groq override falls back to the replacement', async () => {
    expect(await callLlmChain(RETIRED_GROQ, { job: 'extraction' })).toMatchInlineSnapshot(`
      [
        "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
        "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        "grok grok-4.3 {"max_tokens":2000,"temperature":0.3,"reasoning_effort":"none"}",
      ]
    `);
  });

  it('LLM_CHAIN replaces the job chain; sensitive ignores it', async () => {
    const env = { ...ALL_KEYS, LLM_CHAIN: 'grok,groq8b' };
    const plain = await callLlmChain(env, { job: 'drafting' });
    fetchMock.mockClear();
    const sensitive = await callLlmChain(env, { job: 'drafting', dataClass: 'sensitive' });
    expect({ plain, sensitive }).toMatchInlineSnapshot(`
      {
        "plain": [
          "grok grok-4.3 {"max_tokens":2000,"temperature":0.3,"reasoning_effort":"none"}",
          "groq openai/gpt-oss-20b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        ],
        "sensitive": [
          "anthropic claude-haiku-4-5-20251001 {"max_tokens":2000,"temperature":0.3}",
          "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
          "groq openai/gpt-oss-120b {"max_tokens":3024,"reasoning_effort":"low","temperature":0.3}",
        ],
      }
    `);
  });

  it('only OpenAI funded', async () => {
    expect(await callLlmChain(OPENAI_ONLY, { job: 'drafting' })).toMatchInlineSnapshot(`
      [
        "openai gpt-6-luna {"max_completion_tokens":4000,"reasoning_effort":"none"}",
      ]
    `);
  });
});

describe('briefings: resolved chain per task', () => {
  for (const [name, env] of [['defaults', ALL_KEYS], ['overrides', OVERRIDES], ['retired groq', RETIRED_GROQ], ['openai only', OPENAI_ONLY]] as const) {
    it(name, async () => {
      const out: Record<string, string[]> = {};
      for (const task of ['daily', 'weekly', 'pursuit'] as const) {
        vi.resetModules();
        fetchMock.mockClear();
        out[task] = await briefingChain(env, task);
      }
      expect(out).toMatchSnapshot();
    });
  }

  it('Anthropic reached through BRIEFING_ANTHROPIC_API_KEY alone', async () => {
    expect(await briefingChain({ BRIEFING_ANTHROPIC_API_KEY: 'k' }, 'weekly')).toMatchInlineSnapshot(`
      [
        "anthropic claude-sonnet-5-5 {"max_tokens":3048,"output_config":{"effort":"low"}}",
      ]
    `);
  });
});

describe('Ask Mindy: planner and answer chains', () => {
  it('defaults', async () => {
    expect(await askMindyChains(ALL_KEYS, false)).toMatchInlineSnapshot(`
      {
        "answer": [
          "openai:gpt-4o",
          "openai:gpt-4o-mini",
        ],
        "planner": [
          "openai:gpt-4o",
        ],
      }
    `);
  });
  it('defaults, over budget (downgrade off by default)', async () => {
    expect(await askMindyChains(ALL_KEYS, true)).toMatchInlineSnapshot(`
      {
        "answer": [
          "openai:gpt-4o",
          "openai:gpt-4o-mini",
        ],
        "planner": [
          "openai:gpt-4o",
        ],
      }
    `);
  });
  it('overrides, within budget', async () => {
    expect(await askMindyChains(OVERRIDES, false)).toMatchInlineSnapshot(`
      {
        "answer": [
          "openai:gpt-env-chat",
          "groq:llama-env-answer-groq",
        ],
        "planner": [
          "anthropic:claude-env-chat-claude",
          "openai:gpt-6-luna",
        ],
      }
    `);
  });
  it('overrides, over budget with downgrade on', async () => {
    expect(await askMindyChains(OVERRIDES, true)).toMatchInlineSnapshot(`
      {
        "answer": [
          "openai:gpt-env-openai",
          "groq:llama-env-answer-groq",
        ],
        "planner": [
          "openai:gpt-env-openai",
          "openai:gpt-6-luna",
        ],
      }
    `);
  });
  it('answer fallbacks none', async () => {
    expect(await askMindyChains({ ...ALL_KEYS, CHAT_ANSWER_FALLBACKS: 'none' }, false)).toMatchInlineSnapshot(`
      {
        "answer": [
          "openai:gpt-4o",
        ],
        "planner": [
          "openai:gpt-4o",
        ],
      }
    `);
  });
});

describe('call-site opt-ups: resolved chain per job (A3: moved from route literals, values unchanged)', () => {
  it('defaults and the proposal chat override', async () => {
    const t = await import('./model-table');
    const chains = (env: Record<string, string | undefined>) => Object.fromEntries(
      ['llm.reasoning.vault-doc-parse', 'llm.reasoning.proposal-bid-gates', 'llm.reasoning.bid-no-bid', 'proposal.chat']
        .map((job) => [job, t.jobSlots(job).map((s) => `${s.provider}:${t.resolveSlot(s, env)}`)]),
    );
    expect({ defaults: chains({}), proposalChatOverride: chains({ PROPOSAL_CHAT_OPENAI_MODEL: 'gpt-env-proposal-chat' })['proposal.chat'] }).toMatchInlineSnapshot(`
      {
        "defaults": {
          "llm.reasoning.bid-no-bid": [
            "openai:gpt-4o",
            "anthropic:claude-haiku-4-5-20251001",
            "groq:openai/gpt-oss-120b",
          ],
          "llm.reasoning.proposal-bid-gates": [
            "openai:gpt-4o",
            "anthropic:claude-haiku-4-5-20251001",
            "groq:openai/gpt-oss-120b",
          ],
          "llm.reasoning.vault-doc-parse": [
            "openai:gpt-4o",
            "anthropic:claude-haiku-4-5-20251001",
            "groq:openai/gpt-oss-120b",
          ],
          "proposal.chat": [
            "openai:gpt-6.1-terra",
            "groq:openai/gpt-oss-20b",
            "groq:openai/gpt-oss-120b",
          ],
        },
        "proposalChatOverride": [
          "openai:gpt-env-proposal-chat",
          "groq:openai/gpt-oss-20b",
          "groq:openai/gpt-oss-120b",
        ],
      }
    `);
  });
});
