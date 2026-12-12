/**
 * #2970 truncation: the Vault prefill AI coach (GET preview) parsed a reply cut off at the token ceiling to {} and
 * returned a coach with empty strings and arrays: the coach section came back silently blank. A cut-off reply is
 * now no coach at all (null, `source.ai_coach: false`), exactly as on any other AI failure, and is reported.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const reported = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('@/lib/llm/truncation', async (orig) => ({ ...(await orig<object>()), reportTruncation: async (e: Record<string, unknown>) => { reported.push(e); } }));
vi.mock('@/lib/llm/usage-cost', () => ({ recordLlmUsage: async () => {} }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({}) }));
vi.mock('@/lib/api-auth', () => ({ verifyUserOwnsEmail: async (_r: unknown, e: string) => ({ authenticated: true, email: e }) }));
vi.mock('@/lib/usaspending/awards-by-uei', () => ({ fetchUSASpendingAwardsByUei: async () => [] }));
vi.mock('@/lib/rag/retrieve', () => ({ retrieveRagContext: async () => [], formatChunksForPrompt: () => '' }));
vi.mock('@/lib/sam/resolve-uei', () => ({
  ueiMessage: () => '',
  resolveUei: async () => ({
    resolution: 'found',
    entity: {
      ueiSAM: 'ABCDEF123456', legalBusinessName: 'Acme Federal Services LLC', isActive: true, registrationStatus: 'Active',
      naicsList: [{ naicsCode: '541512', naicsDescription: 'Computer Systems Design Services', isPrimary: true }],
    },
  }),
}));

const COACH = { one_liner: 'We build federal systems.', elevator_pitch: 'Acme designs systems.', capabilities: [{ capability_name: 'Systems design', description: 'Design.' }], sample_past_performance: [] };
let reply = { content: '', finish: 'stop' };

beforeEach(() => {
  reported.length = 0;
  vi.stubEnv('GROQ_API_KEY', 'gk');
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    usage: { prompt_tokens: 5, completion_tokens: 9 }, choices: [{ message: { content: reply.content }, finish_reason: reply.finish }],
  }), { status: 200 })));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

async function preview() {
  vi.resetModules();
  const { GET } = await import('./route');
  const res = await GET(new NextRequest('https://getmindy.ai/api/app/vault/prefill?uei=ABCDEF123456&email=a@example.invalid'));
  return res.json();
}

describe('vault prefill AI coach: a reply cut off at the token ceiling', () => {
  it('is no coach (null), never a blank one, and is reported', async () => {
    reply = { content: '{"one_liner": "We build federal sys', finish: 'length' };
    const body = await preview();
    expect(body.success).toBe(true);
    expect(body.source.ai_coach).toBe(false);
    expect(body.capabilities).toEqual([]);
    expect(reported).toEqual([expect.objectContaining({ site: 'vault_prefill.coach', handling: 'fallback' })]);
  });

  it('control: a complete reply is the coach', async () => {
    reply = { content: JSON.stringify(COACH), finish: 'stop' };
    const body = await preview();
    expect(body.source.ai_coach).toBe(true);
    expect(body.capabilities).toHaveLength(1);
    expect(reported).toEqual([]);
  });
});
