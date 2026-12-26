import { recordLlmUsage } from '@/lib/llm/usage-cost';
import { GROQ_TPM_LIMITS, groqChatParams } from '@/lib/llm/groq-models';
import { claudeResponseText, claudeShortCallParams, isClaude5 } from '@/lib/llm/claude-models';
import { estimateTokens } from '@/lib/chat/token-budget';
import { jobSlots, resolveSlot } from '@/lib/llm/model-table';
import { isReasoningFamily } from '@/lib/chat/planner-config';

/**
 * A response that stopped at the token ceiling. Its JSON is cut off, so it is a FAILED attempt (the router tries the
 * next provider) and never parsed into a partial or empty briefing (eval on #3278: gpt-6-luna stopped at 6,000 tokens
 * on 5 of 5 weekly briefings). The cost is still logged before this is thrown.
 */
export class TruncatedResponseError extends Error {
  constructor(provider: string, model: string, maxTokens: number) {
    super(`${provider} ${model} response truncated at the token ceiling (${maxTokens} requested): output cut off, not used`);
    this.name = 'TruncatedResponseError';
  }
}

export type BriefingTask = 'daily' | 'weekly' | 'pursuit';
export type LlmProvider = 'groq' | 'anthropic' | 'openai';

interface RouteCandidate {
  provider: LlmProvider;
  model: string;
}

/**
 * LLM route per briefing task: primary, then fallbacks. The models, env overrides and order live in
 * src/lib/llm/model-table.ts (jobs briefing.daily / briefing.weekly / briefing.pursuit).
 *
 * Why this order (all three tasks): OpenAI gpt-4o-mini leads. Daily briefings are HIGH-VOLUME (230 templates/day)
 * and Groq's free tier is capped at 100K tokens/day (paid tier is CLOSED), so leading with Groq failed ~daily. Groq
 * is the next fallback when it has quota left that day; Claude is last because it needs funded credits (Haiku for
 * daily, Sonnet for weekly, Opus for pursuit). Pursuit briefs are currently disabled (memory pursuit_briefs_cut).
 *
 * Env is read once, when this module loads.
 */
const TASK_ROUTES: Record<BriefingTask, RouteCandidate[]> = {
  daily: routeFor('daily'),
  weekly: routeFor('weekly'),
  pursuit: routeFor('pursuit'),
};

function routeFor(task: BriefingTask): RouteCandidate[] {
  return jobSlots(`briefing.${task}`).map((slot) => ({ provider: slot.provider as LlmProvider, model: resolveSlot(slot) }));
}

function getAnthropicApiKey() {
  return process.env.BRIEFING_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;
}

function getGroqApiKey() {
  return process.env.GROQ_API_KEY;
}

function hasProviderKey(provider: LlmProvider) {
  if (provider === 'groq') return !!getGroqApiKey();
  if (provider === 'anthropic') return !!getAnthropicApiKey();
  return !!process.env.OPENAI_API_KEY;
}

function getTaskRoutes(task: BriefingTask): RouteCandidate[] {
  const configured = TASK_ROUTES[task].filter((candidate) => hasProviderKey(candidate.provider));
  if (configured.length > 0) return configured;
  return TASK_ROUTES[task];
}

/**
 * The single user message a Claude briefing sends: Claude gets no system turn, the system prompt leads the message.
 * Exported so scripts/eval-briefing-daily.ts sends a reference model exactly what this router would.
 */
export function claudeBriefingPrompt(systemPrompt: string, userPrompt: string): string {
  return `${systemPrompt}\n\n${userPrompt}\n\nRespond with valid JSON only.`;
}

/**
 * The Anthropic request body a briefing sends. Exported so scripts/eval-briefing-daily.ts measures a Claude reference
 * arm with exactly these params (the output ceiling it reports is this body's max_tokens).
 */
export function anthropicBriefingBody(model: string, prompt: string, maxTokens: number) {
  return {
    model,
    // Claude 5.x thinks by default: low effort plus headroom so thinking cannot eat the briefing budget. Like the
    // reasoning-family OpenAI route it also gets twice the answer ceiling: claude-haiku-5-5 stopped at 4,000 on a
    // daily briefing (2026-12) and the truncation guard rejected it. A cap, not a spend: unused tokens cost nothing.
    ...claudeShortCallParams(model, isClaude5(model) ? maxTokens * 2 : maxTokens),
    messages: [{ role: 'user', content: prompt }],
  };
}

async function generateWithAnthropic(
  task: BriefingTask,
  model: string,
  prompt: string,
  maxTokens: number,
  signal?: AbortSignal
) {
  const apiKey = getAnthropicApiKey();
  if (!apiKey) {
    throw new Error('BRIEFING_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY not configured');
  }

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(anthropicBriefingBody(model, prompt, maxTokens)),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    throw new Error(`Anthropic ${response.status}: ${await response.text()}`);
  }

  const data = await response.json() as {
    content?: Array<{ type: string; text?: string }>;
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  const text = claudeResponseText(data.content);
  if (!text) {
    throw new Error('Anthropic returned no text content');
  }

  void recordLlmUsage({
    tool: 'briefing_generate',
    // Which briefing (daily / weekly / pursuit): the effective-model report splits briefing jobs by it.
    job: `briefing_${task}`,
    userEmail: null,
    provider: 'claude',
    model,
    // Raw Anthropic usage: recordLlmUsage normalizes it (input_tokens excludes cache reads/writes).
    usage: data.usage,
  });
  if (data.stop_reason === 'max_tokens') throw new TruncatedResponseError('Anthropic', model, isClaude5(model) ? maxTokens * 2 : maxTokens);

  return text;
}

/**
 * Generate with Groq API (Llama 3.1 70B)
 *
 * Groq is 10-50x faster than Claude, making it ideal for bulk briefing generation.
 * Uses OpenAI-compatible API format.
 */
async function generateWithGroq(
  task: BriefingTask,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
  signal?: AbortSignal
) {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY not configured');
  }

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `${userPrompt}\n\nRespond with valid JSON only.` },
      ],
      temperature: 0.7,
      ...groqChatParams(model, maxTokens),
      response_format: { type: 'json_object' },
    }),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000), // 30s timeout (Groq is fast)
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Groq ${response.status}: ${errorText}`);
  }

  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('Groq returned no message content');
  }

  void recordLlmUsage({
    tool: 'briefing_generate',
    // Which briefing (daily / weekly / pursuit): the effective-model report splits briefing jobs by it.
    job: `briefing_${task}`,
    userEmail: null,
    provider: 'groq',
    model: data.model || model,
    usage: data.usage,
  });

  if (data.choices?.[0]?.finish_reason === 'length') throw new TruncatedResponseError('Groq', model, maxTokens);

  return text;
}

/**
 * The OpenAI request body a briefing sends. Exported so scripts/eval-briefing-daily.ts measures with exactly these
 * params (the output ceiling it reports is this body's max_completion_tokens).
 */
export function openAiBriefingBody(model: string, systemPrompt: string, userPrompt: string, maxTokens: number) {
  return {
    model,
    response_format: { type: 'json_object' },
    // Reasoning-family models write longer JSON than gpt-4o-mini for the same prompt (weekly: ~7K tokens for luna vs
    // under 6K for mini, eval on #3278), so they get twice the ceiling. It is a cap, not a spend: unused tokens cost nothing.
    max_completion_tokens: isReasoningFamily(model) ? maxTokens * 2 : maxTokens,
    // A reasoning-family model (gpt-5/6/o) would otherwise spend the token budget reasoning (default effort) and
    // can return empty content: same rule as openAiChatParams. Other models get no field (unchanged).
    ...(isReasoningFamily(model) ? { reasoning_effort: 'none' } : {}),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: `${userPrompt}\n\nRespond with valid JSON only.` },
    ],
  };
}

async function generateWithOpenAI(
  task: BriefingTask,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
  signal?: AbortSignal
) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY not configured');
  }

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(openAiBriefingBody(model, systemPrompt, userPrompt, maxTokens)),
    ...(signal ? { signal } : {}),
  });

  if (!response.ok) {
    throw new Error(`OpenAI ${response.status}: ${await response.text()}`);
  }

  const data = await response.json() as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
    model?: string;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('OpenAI returned no message content');
  }

  void recordLlmUsage({
    tool: 'briefing_generate',
    // Which briefing (daily / weekly / pursuit): the effective-model report splits briefing jobs by it.
    job: `briefing_${task}`,
    userEmail: null,
    provider: 'openai',
    model: data.model || model,
    usage: data.usage,
  });

  if (data.choices?.[0]?.finish_reason === 'length') throw new TruncatedResponseError('OpenAI', model, maxTokens);

  return text;
}

/** `signal` cancels the request in flight and stops the fallbacks. */
export async function generateBriefingJson(
  task: BriefingTask,
  systemPrompt: string,
  userPrompt: string,
  maxTokens: number,
  signal?: AbortSignal
) {
  const prompt = claudeBriefingPrompt(systemPrompt, userPrompt);
  const attempts = getTaskRoutes(task);
  const failures: string[] = [];

  for (const attempt of attempts) {
    // The caller has given up: never start (or fall back to) another paid call.
    if (signal?.aborted) throw new Error(`${task}: cancelled by the caller`);
    // Groq refuses (413) one request larger than the model's tokens-per-minute limit: skip it instead of calling.
    const tpm = attempt.provider === 'groq' ? GROQ_TPM_LIMITS[attempt.model] : undefined;
    if (tpm !== undefined) {
      const need = estimateTokens(`${systemPrompt}\n${userPrompt}\n\nRespond with valid JSON only.`) + groqChatParams(attempt.model, maxTokens).max_tokens;
      if (need > tpm) {
        console.warn(`[LLMRouter] ${task}: skipping groq/${attempt.model}: ~${need} tokens > ${tpm} TPM limit`);
        failures.push(`groq/${attempt.model}: skipped, request ~${need} tokens is over its ${tpm} tokens-per-minute limit`);
        continue;
      }
    }
    try {
      const startTime = Date.now();
      console.log(`[LLMRouter] ${task}: trying ${attempt.provider}/${attempt.model}`);

      let text: string;
      switch (attempt.provider) {
        case 'groq':
          text = await generateWithGroq(task, attempt.model, systemPrompt, userPrompt, maxTokens, signal);
          break;
        case 'anthropic':
          text = await generateWithAnthropic(task, attempt.model, prompt, maxTokens, signal);
          break;
        case 'openai':
          text = await generateWithOpenAI(task, attempt.model, systemPrompt, userPrompt, maxTokens, signal);
          break;
        default:
          throw new Error(`Unknown provider: ${attempt.provider}`);
      }

      const elapsed = Date.now() - startTime;
      console.log(`[LLMRouter] ${task}: ${attempt.provider}/${attempt.model} succeeded in ${elapsed}ms`);

      return {
        text,
        provider: attempt.provider,
        model: attempt.model,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[LLMRouter] ${task}: ${attempt.provider}/${attempt.model} failed`, error);
      failures.push(`${attempt.provider}/${attempt.model}: ${message}`);
    }
  }

  throw new Error(`All LLM providers failed for ${task}: ${failures.join(' | ')}`);
}

export function extractAndParseJSON<T>(responseText: string): T {
  let jsonStr = responseText.trim();

  const codeBlockMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (codeBlockMatch) {
    jsonStr = codeBlockMatch[1].trim();
  }

  const firstBrace = jsonStr.indexOf('{');
  const lastBrace = jsonStr.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    jsonStr = jsonStr.slice(firstBrace, lastBrace + 1);
  }

  jsonStr = jsonStr.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
  jsonStr = jsonStr.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  let result = '';
  let inString = false;
  let prevChar = '';

  for (let i = 0; i < jsonStr.length; i++) {
    const char = jsonStr[i];

    if (char === '"' && prevChar !== '\\') {
      inString = !inString;
    }

    result += (char === '\n' && inString) ? ' ' : char;
    prevChar = (char === '\\' && prevChar === '\\') ? '' : char;
  }

  jsonStr = result;

  try {
    return JSON.parse(jsonStr) as T;
  } catch (firstError) {
    const sanitized = jsonStr.replace(/\n/g, ' ').replace(/\s+/g, ' ');
    try {
      return JSON.parse(sanitized) as T;
    } catch (secondError) {
      console.error('[extractAndParseJSON] First parse attempt failed:', firstError);
      console.error('[extractAndParseJSON] Second parse attempt failed:', secondError);
      console.error('[extractAndParseJSON] Original response (first 500 chars):', responseText.slice(0, 500));
      throw new Error(`Failed to parse AI response as JSON: ${firstError instanceof Error ? firstError.message : String(firstError)}`);
    }
  }
}
