/**
 * One model call's output size and the output ceiling it was sent, for the preview-only `trace_usage` event of the
 * Ask Mindy chat route. The planner can call a model several times in one turn (round 1 with its fallbacks, round 2,
 * FMP phases), and `trace_usage.planner.usage` is the SUM of those calls, so it cannot show the longest single output
 * or which ceiling each call had. `trace_usage.planner.calls` lists every planner call that returned output.
 *
 * Read by the eval runner's longest-output report (src/lib/chat/eval/longest-output.ts), which feeds the measured
 * longest output that model-table.params.unit.test.ts (#3331) requires before a slot default changes.
 */
export interface OutputCall {
  model: string;
  /** Output tokens the provider reported (reasoning included). null = the response carried no usage (unknown, never 0). */
  completion_tokens: number | null;
  /** The output ceiling this request sent (max_tokens / max_completion_tokens). */
  max_tokens: number;
  /** Provider stop reason: OpenAI finish_reason ('length' = stopped at the ceiling), Anthropic stop_reason ('max_tokens'). */
  finish_reason: string | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** From a non-streaming response body: OpenAI chat.completions, or an Anthropic messages response (`provider: 'anthropic'`). */
export function outputCall(provider: string, model: string, body: unknown, maxTokens: number): OutputCall {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b = body as any;
  if (provider === 'anthropic') {
    return { model, completion_tokens: num(b?.usage?.output_tokens), max_tokens: maxTokens, finish_reason: typeof b?.stop_reason === 'string' ? b.stop_reason : null };
  }
  const fr = b?.choices?.[0]?.finish_reason;
  return { model, completion_tokens: num(b?.usage?.completion_tokens), max_tokens: maxTokens, finish_reason: typeof fr === 'string' ? fr : null };
}

/**
 * `trace_usage.planner`: the planner that answered (provider, model, summed usage) and every planner call that returned
 * output. When NO planner attempt succeeded (e.g. an Anthropic planner cut off inside a tool call, then the rest
 * failed), the calls are still reported, with provider, model and usage null: dropping them would hide a ceiling hit
 * from the longest-output report (Codex on #3409). Usage null is unpriced (turnUsage counts it), never $0.
 */
export function plannerTraceStep<U>(provider: string, model: string, usage: U, calls: OutputCall[]) {
  if (provider) return { provider, model, usage, calls };
  return calls.length ? { provider: null, model: null, usage: null, calls } : null;
}
