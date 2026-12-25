/**
 * Ask Mindy answer step on Claude: a staging arm of the in-app model benchmark, or production when CHAT_CLAUDE_ANSWER=true
 * and the Claude planner is on (planner-config.ts resolveAnswerPrimary; Eric 2026-12-22: standard chat on Opus).
 *
 * Eric's benchmark (2026-12-11): in-app Ask Mindy must beat Claude Opus + the Mindy MCP connector, and Claude must be
 * in the in-app test. The answer step only spoke OpenAI-compatible streaming (openai | groq), so no Claude model could
 * be measured in the app. This module adds a Claude answer path that the chat route reaches ONLY through a named
 * staging config (staging-model-config.ts, honoured only when the preview trace gate is on) or, in production, through
 * resolveAnswerPrimary. CHAT_ANSWER_FALLBACKS still cannot name it.
 *
 * Two pieces:
 *  - toAnthropicConversation: the route's OpenAI-shaped messages → Messages API system + messages. Tool calls and
 *    tool results become plain text, because the answer call sends no tool definitions and the API rejects tool_use
 *    / tool_result blocks without them. Leading system messages become the system prompt; later system notes (the
 *    route appends some after the tool results on purpose) stay in place as user-turn text.
 *  - streamAnthropicAnswer: one streaming Messages call, re-emitted as OpenAI-style SSE (`data: {choices:[{delta}]}`
 *    + finish_reason + a final usage frame + [DONE]) so the route's existing reader, markup filter, idle timeout and
 *    cost attribution run unchanged. Usage is the whole prompt (input + cache read + cache write) and output, so a
 *    Claude answer is costed, never logged as $0.
 *
 * Request shape for the Claude 5.5 models this is used with: adaptive thinking, effort in output_config, no
 * temperature (non-default sampling is a 400), and max_tokens with thinking headroom (thinking is billed inside
 * output tokens and counts against max_tokens). No server-side refusal fallback: in a benchmark arm a silent switch
 * to another model would hide which model answered. A refusal ends as finish_reason 'content_filter'.
 */
import Anthropic from '@anthropic-ai/sdk';

export type ClaudeEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Room for adaptive thinking on top of the answer budget (thinking counts against max_tokens). */
export const CLAUDE_THINKING_HEADROOM = 16_000;

interface OpenAiShapedMessage {
  role: string;
  content?: unknown;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
  tool_call_id?: string;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

export function toAnthropicConversation(msgs: OpenAiShapedMessage[]): { system: string; messages: Anthropic.MessageParam[] } {
  const systemParts: string[] = [];
  let i = 0;
  for (; i < msgs.length && msgs[i].role === 'system'; i++) {
    const t = textOf(msgs[i].content);
    if (t) systemParts.push(t);
  }
  const toolNames = new Map<string, string>();
  const turns: Array<{ role: 'user' | 'assistant'; text: string }> = [];
  const push = (role: 'user' | 'assistant', text: string) => {
    if (!text) return;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.text += `\n\n${text}`;
    else turns.push({ role, text });
  };
  for (; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.role === 'assistant') {
      const parts = [textOf(m.content)];
      for (const c of m.tool_calls ?? []) {
        const name = c.function?.name || 'tool';
        if (c.id) toolNames.set(c.id, name);
        parts.push(`[Called tool ${name} with arguments ${c.function?.arguments || '{}'}]`);
      }
      push('assistant', parts.filter(Boolean).join('\n'));
    } else if (m.role === 'tool') {
      const name = (m.tool_call_id && toolNames.get(m.tool_call_id)) || 'tool';
      push('user', `[Result of tool ${name}]\n${textOf(m.content)}`);
    } else if (m.role === 'system') {
      const t = textOf(m.content);
      if (t) push('user', `[Mindy instructions]\n${t}`);
    } else {
      push('user', textOf(m.content));
    }
  }
  if (turns[0]?.role === 'assistant') turns.unshift({ role: 'user', text: '(conversation start)' });
  return { system: systemParts.join('\n\n'), messages: turns.map((t) => ({ role: t.role, content: t.text })) };
}

export function anthropicAnswerParams(
  model: string,
  msgs: OpenAiShapedMessage[],
  opts: { maxTokens: number; effort?: ClaudeEffort },
): Anthropic.MessageCreateParamsStreaming {
  const { system, messages } = toAnthropicConversation(msgs);
  return {
    model,
    max_tokens: opts.maxTokens + CLAUDE_THINKING_HEADROOM,
    // A cache breakpoint on the system prompt: the base prompt is the same across a user's turns.
    ...(system ? { system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] } : {}),
    messages,
    thinking: { type: 'adaptive' },
    ...(opts.effort ? { output_config: { effort: opts.effort } } : {}),
    stream: true,
  } as Anthropic.MessageCreateParamsStreaming;
}

const FINISH: Record<string, string> = { end_turn: 'stop', stop_sequence: 'stop', max_tokens: 'length', refusal: 'content_filter' };

/**
 * Start the streaming call. An HTTP error reply before the stream starts comes back as a non-OK Response (status +
 * message), which the route records and falls through on, exactly like an OpenAI error. A request lost without a reply
 * throws (the route's catch logs it as possibly billed).
 */
export async function streamAnthropicAnswer(
  client: Anthropic,
  params: Anthropic.MessageCreateParamsStreaming,
  signal: AbortSignal,
): Promise<Response> {
  let stream: AsyncIterable<Anthropic.MessageStreamEvent> & { controller?: AbortController };
  try {
    stream = await client.messages.create(params, { signal, maxRetries: 0 });
  } catch (e) {
    // Only a real HTTP error reply (a status) is a refused, unbilled request. A connection drop, timeout or abort has no
    // status: it may still be billed, so it throws and the route logs it with an unknown cost (keeps the spending hold).
    if (e instanceof Anthropic.APIError && typeof e.status === 'number') {
      return new Response(JSON.stringify({ error: { message: e.message } }), { status: e.status });
    }
    throw e;
  }
  const enc = new TextEncoder();
  const frame = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let input = 0; let read: number | null = null; let write: number | null = null; let output = 0;
      let stop: string | null = null;
      try {
        for await (const ev of stream) {
          if (ev.type === 'message_start') {
            const u = ev.message.usage;
            input = u.input_tokens ?? 0;
            read = u.cache_read_input_tokens ?? null;
            write = u.cache_creation_input_tokens ?? null;
            output = u.output_tokens ?? 0;
          } else if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') {
            controller.enqueue(frame({ choices: [{ delta: { content: ev.delta.text } }] }));
          } else if (ev.type === 'message_delta') {
            if (ev.delta.stop_reason) stop = ev.delta.stop_reason;
            if (typeof ev.usage?.output_tokens === 'number') output = ev.usage.output_tokens;
          }
        }
        controller.enqueue(frame({ choices: [{ delta: {}, finish_reason: stop ? FINISH[stop] ?? stop : 'stop' }] }));
        const prompt = input + (read ?? 0) + (write ?? 0);
        controller.enqueue(frame({
          choices: [],
          usage: { prompt_tokens: prompt, completion_tokens: output, total_tokens: prompt + output, cached_input_tokens: read, cache_write_tokens: write },
        }));
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    },
    cancel() {
      try { stream.controller?.abort(); } catch { /* already done */ }
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}
