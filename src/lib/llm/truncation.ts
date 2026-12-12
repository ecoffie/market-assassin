/**
 * A response that stopped at the token ceiling (#2970: "truncation everywhere").
 *
 * OpenAI / Groq / xAI report it as finish_reason 'length'; Anthropic as stop_reason 'max_tokens'. A truncated answer is
 * a FAILURE with reason 'truncated' wherever it would be parsed, stored or shown as if complete:
 *   - JSON / stored output: the site takes its existing fallback (next provider, default value, heuristic), never the
 *     fragment;
 *   - prose shown to a user: the text may stay, but it is followed by TRUNCATION_NOTICE so it never reads as complete.
 * Every truncation is recorded by `reportTruncation`: a console warning and a tool_errors row (error_type
 * ai_token_limit, message starting "truncated:"), which the daily LLM spend/failure alert reads. Never throws.
 */
import { logToolError, ToolNames, ErrorTypes, type AIProvider } from '@/lib/tool-errors';

/** True for a finish/stop reason that means "cut off at the token ceiling". */
export function isTruncatedStop(reason: unknown): boolean {
  return reason === 'length' || reason === 'max_tokens';
}

/** Appended to prose shown to a user when the model stopped at the ceiling. */
export const TRUNCATION_NOTICE = '\n\n_(This response was cut off at the length limit and is incomplete.)_';
/** The same, without markdown, for plain-text channels (SMS). */
export const TRUNCATION_NOTICE_PLAIN = ' … (cut off at the length limit; incomplete)';

export class LlmTruncatedError extends Error {
  readonly reason = 'truncated' as const;
  constructor(readonly site: string, readonly provider: string, readonly model: string) {
    super(`truncated: ${provider}:${model} stopped at the token ceiling (${site})`);
    this.name = 'LlmTruncatedError';
  }
}

/**
 * For a site that throws on truncation: report it and return the error, carrying the call's usage and the
 * llm_usage_log job so the caller that catches it can still log what the call cost.
 */
export function truncatedCall(site: string, job: string, model: string, usage: { input_tokens?: number; output_tokens?: number } | undefined, maxTokens: number): LlmTruncatedError & { job: string; usage: { prompt_tokens: number; completion_tokens: number } } {
  void reportTruncation({ site, tool: 'chat', provider: 'anthropic', model, handling: 'dropped', maxTokens });
  return Object.assign(new LlmTruncatedError(site, 'anthropic', model), { job, usage: { prompt_tokens: usage?.input_tokens ?? 0, completion_tokens: usage?.output_tokens ?? 0 } });
}

export type TruncationEvent = {
  /** Where it happened, e.g. 'proposal_chat.stream'. */
  site: string;
  /** The llm_usage_log tool tag of the call. */
  tool: string;
  provider: string;
  model: string;
  /** What the site did instead: 'next_provider' | 'fallback' | 'notice' | 'dropped'. */
  handling: 'next_provider' | 'fallback' | 'notice' | 'dropped';
  maxTokens?: number;
};

function aiProvider(p: string): AIProvider | undefined {
  const s = p.toLowerCase();
  if (/claude|anthropic/.test(s)) return 'anthropic';
  if (/groq/.test(s)) return 'groq';
  if (/openai|gpt/.test(s)) return 'openai';
  return undefined;
}

export async function reportTruncation(e: TruncationEvent): Promise<void> {
  const message = `truncated: ${e.provider}:${e.model} stopped at the token ceiling${e.maxTokens ? ` (${e.maxTokens})` : ''} at ${e.site}; ${e.handling}`;
  console.warn(`[llm] ${message}`);
  try {
    await logToolError({
      tool: ToolNames.LLM,
      errorType: ErrorTypes.AI_TOKEN_LIMIT,
      errorMessage: message,
      requestParams: { kind: 'truncated', site: e.site, usage_tool: e.tool, provider: e.provider, handling: e.handling, max_tokens: e.maxTokens ?? null },
      aiProvider: aiProvider(e.provider),
      aiModel: e.model,
    });
  } catch (err) {
    console.error('[llm] truncation log failed:', err);
  }
}
