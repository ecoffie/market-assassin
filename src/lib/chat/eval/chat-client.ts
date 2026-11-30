/**
 * Ask Mindy over HTTP as a signed-in user (the scheduled regression's TEST account): upload a conversation's
 * attachments, ask, and read the SSE stream into {answer, evidence, actions, engine}. Evidence (trace events) arrives
 * only for a trace-enabled account (ASK_MINDY_TRACE_ACCOUNTS) or on a preview with ASK_MINDY_TRACE_EVENTS.
 * The same parsing as scripts/ask-mindy-baseline.mts.
 */
import type { ToolEvidence } from './grade';

export interface ChatTurn {
  answer: string;
  evidence: ToolEvidence[];
  actions: Array<{ name: string; needs_confirm?: boolean }>;
  engine: 'research' | 'standard';
  error: string | null;
  sessionId: string | null;
  usage: Array<Record<string, unknown>>;
}

export function evidenceFromTraces(traces: Array<{ tools?: Array<Record<string, unknown>> }>): ToolEvidence[] {
  return traces.flatMap((t) => (t.tools ?? []).map((x) => ({
    tool: String(x.tool ?? ''), status: String(x.status ?? ''), error_category: (x.error_category as string) ?? null,
    args: (x.args as Record<string, unknown>) ?? null, result_excerpt: String(x.result_excerpt ?? ''),
    truncated: typeof x.result_chars === 'number' && x.result_chars > String(x.result_excerpt ?? '').length,
  })));
}

/** Parse an SSE body (all `data:` lines) into a turn. Exported for tests. */
export function parseChatStream(raw: string): Omit<ChatTurn, 'error'> & { streamError: string | null } {
  let answer = '', sessionId: string | null = null, streamError: string | null = null;
  let engine: ChatTurn['engine'] = 'standard';
  const traces: Array<{ tools?: Array<Record<string, unknown>> }> = [];
  const actions: ChatTurn['actions'] = [];
  const usage: Array<Record<string, unknown>> = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(line.slice(5).trim()); } catch { continue; }
    if (e.type === 'token') answer += String(e.content ?? '');
    else if (e.type === 'trace') traces.push(e as { tools?: Array<Record<string, unknown>> });
    else if (e.type === 'trace_usage') usage.push(e);
    else if (e.type === 'session') sessionId = String(e.sessionId ?? '') || null;
    else if (e.type === 'mode' && e.mode === 'research') engine = 'research';
    else if (e.type === 'action' && typeof e.name === 'string') actions.push({ name: e.name, needs_confirm: e.needs_confirm === true });
    else if (e.type === 'error') streamError = String(e.message ?? 'stream error');
  }
  return { answer, evidence: evidenceFromTraces(traces), actions, engine, sessionId, usage, streamError };
}

const isRedirect = (r: Response) => r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400);

export async function askChat(opts: {
  host: string; email: string; token: string; message: string; sessionId: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>; surface?: 'app' | 'map';
  attachments?: Array<{ name: string; text: string }>;
  fetchImpl?: typeof fetch;
  /** The whole turn's budget (uploads + chat request), from the call. */
  timeoutMs?: number;
  /** Each attachment upload (it had no timeout, so a stalled upload hung the fire until the function was killed). */
  uploadTimeoutMs?: number;
  /** Extra request headers, e.g. a Vercel preview protection bypass (`x-vercel-protection-bypass`). */
  extraHeaders?: Record<string, string>;
}): Promise<ChatTurn> {
  const f = opts.fetchImpl ?? fetch;
  let origin: string;
  try { origin = new URL(opts.host).origin; } catch { return { answer: '', evidence: [], actions: [], engine: 'standard', error: 'invalid host', sessionId: opts.sessionId, usage: [] }; }
  const headers = { ...(opts.extraHeaders ?? {}), 'x-mi-auth-token': opts.token };
  const fail = (error: string): ChatTurn => ({ answer: '', evidence: [], actions: [], engine: 'standard', error, sessionId: opts.sessionId, usage: [] });
  // ONE deadline for the whole turn (uploads + chat): timeoutMs bounds the turn, not just the chat request, so a slow
  // upload cannot push the turn past the caller's hard limit (Reviewer A on #2802).
  const deadlineAt = Date.now() + (opts.timeoutMs ?? 240_000);
  const leftMs = () => Math.max(1, deadlineAt - Date.now());
  try {
    for (const a of opts.attachments ?? []) {
      const form = new FormData();
      form.append('file', new Blob([a.text], { type: 'text/plain' }), a.name);
      const up = await f(`${origin}/api/app/chat/documents?email=${encodeURIComponent(opts.email)}&session_id=${encodeURIComponent(opts.sessionId)}`, { method: 'POST', headers, body: form, redirect: 'manual', signal: AbortSignal.timeout(Math.min(opts.uploadTimeoutMs ?? 60_000, leftMs())) });
      if (!up.ok) return fail(`upload ${a.name}: HTTP ${up.status}${isRedirect(up) ? ' (redirect refused)' : ''}`);
    }
    const res = await f(`${origin}/api/app/chat`, {
      method: 'POST',
      // Never follow a redirect: fetch would resend the token, the bypass header and the body to the new origin.
      redirect: 'manual',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: opts.email, message: opts.message, history: opts.history ?? [], sessionId: opts.sessionId, ...(opts.surface ? { surface: opts.surface } : {}) }),
      signal: AbortSignal.timeout(leftMs()),
    });
    if (!res.ok) return fail(`HTTP ${res.status}${isRedirect(res) ? ' (redirect refused)' : ''}`);
    const t = parseChatStream(await res.text());
    return { answer: t.answer, evidence: t.evidence, actions: t.actions, engine: t.engine, sessionId: t.sessionId ?? opts.sessionId, usage: t.usage, error: t.streamError };
  } catch (e) {
    return fail(`request: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * The expiry of an MI session token, read from its payload (base64url JSON with `exp` in ms). Reading needs no secret
 * and proves nothing about validity; it only tells the regression when the token will lapse. null when unreadable.
 */
export function tokenExpiry(token: string): Date | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? new Date(payload.exp) : null;
  } catch {
    return null;
  }
}

/** Warn this many days before the test account's token lapses (Agent 4: the re-mint is itself a hand process). */
export const TOKEN_WARN_DAYS = 5;
export function tokenExpiryWarning(token: string, now: Date): string | null {
  const exp = tokenExpiry(token);
  if (!exp) return 'The regression token could not be read; re-mint it with scripts/provision-regression-account.ts --mint-token.';
  const days = Math.ceil((exp.getTime() - now.getTime()) / 86_400_000);
  if (days > TOKEN_WARN_DAYS) return null;
  return days <= 0
    ? 'The regression token has expired; every prompt will fail to authenticate. Re-mint it with scripts/provision-regression-account.ts --mint-token and replace ASK_MINDY_REGRESSION_TOKEN.'
    : `The regression token expires in ${days} day${days === 1 ? '' : 's'}. Re-mint it with scripts/provision-regression-account.ts --mint-token and replace ASK_MINDY_REGRESSION_TOKEN.`;
}
