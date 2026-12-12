import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const ME = 'pro@example.com';
const budget = { over: false };
const calls: Array<{ url: string; body: Record<string, unknown> }> = [];

vi.mock('@/lib/two-factor-session', () => ({
  requireMIAuthSession: (_r: unknown, email: string) => ({ ok: true, session: { email } }),
}));
vi.mock('@/lib/access/require-pro', () => ({ isProEmail: async () => true, proRequiredResponse: () => new Response(null, { status: 402 }) }));
const llm = vi.hoisted(() => ({ result: { text: '' } as { text: string; truncated?: boolean } }));
vi.mock('@/lib/llm/call-llm', () => ({ callLLM: async () => llm.result }));
const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/llm/truncation', async (orig) => ({ ...(await orig<object>()), reportTruncation: async (e: Record<string, unknown>) => { reported.push(e); } }));
vi.mock('@/lib/llm/usage-cost', () => ({ isUserOverBudget: async () => budget.over, recordLlmUsage: async () => {} }));
vi.mock('@/lib/proposal/loaders', () => ({
  loadBidderProfile: async () => null,
  formatProfileForPrompt: () => '',
  loadVaultContext: async () => ({ has_any: false }),
  ALL_VAULT_SECTIONS: ['identity', 'past_performance', 'capabilities', 'team'],
}));
vi.mock('@/lib/rag/retrieve', () => ({ retrieveRagContext: async () => [], formatChunksForPrompt: () => '' }));
vi.mock('@/lib/proposal/select-relevant', () => ({ selectRelevantRfp: () => '' }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));

function sse(text: string, finish: string) {
  const enc = new TextEncoder();
  return new ReadableStream({ start(c) {
    c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
    c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }] })}\n\ndata: [DONE]\n\n`));
    c.close();
  } });
}

let finish = 'stop';
let status = 200;
beforeEach(() => {
  calls.length = 0;
  reported.length = 0;
  budget.over = false;
  finish = 'stop';
  status = 200;
  llm.result = { text: '' };
  vi.stubEnv('OPENAI_API_KEY', 'ok');
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return status === 200 ? new Response(sse('The technical approach is', finish), { status }) : new Response('busy', { status });
  }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function ask() {
  vi.resetModules();
  const { POST } = await import('./route');
  const res = await POST(new Request('https://getmindy.ai/api/app/proposal/chat', {
    method: 'POST', body: JSON.stringify({ email: ME, message: 'Draft the technical approach' }),
  }) as never);
  return res.text();
}

/**
 * #2970 truncation: a proposal chat answer that stopped at MAX_TOKENS (finish_reason 'length') streamed as if
 * complete. It now keeps its text, is followed by the incomplete notice, and is reported as a truncation.
 */
describe('proposal chat: an answer cut off at the token ceiling never reads as complete', () => {
  it('stream: finish_reason length → incomplete notice + reported truncation', async () => {
    finish = 'length';
    const raw = await ask();
    expect(raw).toContain('The technical approach is');
    expect(raw).toContain('cut off at the length limit and is incomplete');
    expect(reported).toEqual([expect.objectContaining({ site: 'proposal_chat.stream', tool: 'proposal_chat', handling: 'notice', provider: 'openai' })]);
  });

  it('stream: a complete answer carries no notice and reports nothing', async () => {
    const raw = await ask();
    expect(raw).not.toContain('incomplete');
    expect(reported).toEqual([]);
  });

  it('last-resort callLLM answer that was truncated is marked incomplete too', async () => {
    status = 503;
    llm.result = { text: 'Partial fallback answer', truncated: true };
    const raw = await ask();
    expect(raw).toContain('Partial fallback answer');
    expect(raw).toContain('cut off at the length limit and is incomplete');
  });
});
