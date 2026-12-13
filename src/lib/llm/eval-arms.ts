/**
 * Arms of a GPT-4o-slot measurement (scripts/eval-briefing-daily.ts, scripts/eval-proposal-chat-cap.ts). Pure: no
 * model calls, no env.
 *
 * Every slot measurement can run three arms with the same prompts and the same deterministic checks:
 *  - candidate: the model proposed for the slot;
 *  - floor: the model the slot runs today (the "no worse than today" bar);
 *  - reference (ceiling): a frontier Claude model (any `claude-*` id), so the headroom above the candidate is visible.
 * The reference arm is scored by the script's own checks like the others. It is a ceiling, never the answer key.
 */
import { claudeResponseText } from './claude-models';

export type EvalArm = 'candidate' | 'floor' | 'reference';

/** A `claude-*` model is measured as the reference (ceiling) arm, through Anthropic. */
export function isReferenceModel(model: string): boolean {
  return /^claude-/i.test(model);
}

/** Which arm a measured model is: reference for any `claude-*`, floor for the slot's model today, else candidate. */
export function evalArm(model: string, todayModel: string): EvalArm {
  if (isReferenceModel(model)) return 'reference';
  return model === todayModel ? 'floor' : 'candidate';
}

export function armLabel(arm: EvalArm): string {
  if (arm === 'reference') return 'reference (ceiling)';
  if (arm === 'floor') return 'floor (today)';
  return 'candidate';
}

/** What a script prints for one Messages call: the same fields as an OpenAI call, plus the model Anthropic served. */
export interface AnthropicCallResult {
  inputTokens?: number;
  outputTokens?: number;
  /** OpenAI's vocabulary, so one line format serves every arm: Anthropic's 'max_tokens' is 'length'. */
  finish: string;
  text: string;
  /** The model id the response reports (identity is read from the response, never assumed from the request). */
  servedModel?: string;
}

export function anthropicCallResult(j: {
  model?: string;
  stop_reason?: string | null;
  usage?: { input_tokens?: number; output_tokens?: number };
  content?: ReadonlyArray<{ type: string; text?: string }>;
}): AnthropicCallResult {
  const stop = j.stop_reason ?? 'unknown';
  return {
    inputTokens: j.usage?.input_tokens,
    outputTokens: j.usage?.output_tokens,
    finish: stop === 'max_tokens' ? 'length' : stop,
    text: claudeResponseText(j.content),
    servedModel: typeof j.model === 'string' ? j.model : undefined,
  };
}

/** Headers for an Anthropic Messages call (the same version header the production routers send). */
export function anthropicHeaders(key: string): Record<string, string> {
  return { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
}

/** A result line tagged with its arm, so candidate, floor and reference runs read side by side. */
export function armLine(arm: EvalArm, line: string): string {
  return `[${armLabel(arm)}] ${line}`;
}
