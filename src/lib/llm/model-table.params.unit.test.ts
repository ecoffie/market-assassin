import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MODEL_TABLE, CALL_LLM_SLOTS, ASK_MINDY_SLOTS, CALL_SITE_SLOTS, type ModelJob, type ModelSlot } from './model-table';
import { isReasoningFamily, openAiChatParams, resolveAnswerReasoningEffort } from '@/lib/chat/planner-config';
import { groqChatParams, isGptOss } from './groq-models';

/**
 * A model swap must not silently change the other request settings (#3328, lane skills review 2026-12-12).
 * Four PRs changed more than a model name: #3315 (pinning grok changed the reasoning effort), #3278 (hit the
 * max_completion_tokens ceiling, 0/5), #3275 (temperature no longer sent), #3277 (`none` hard-coded).
 * model-table.snapshot records request bodies but accepts any body. Two checks:
 *
 *  1. WIRE = TABLE. Every slot's request is recorded through the real request builders (callLLM and the briefing
 *     router via a fetch mock that fails every provider; Ask Mindy and proposal chat via openAiChatParams /
 *     groqChatParams). A reasoning-family model (OpenAI gpt-5/6/o, Groq gpt-oss, xAI grok-4) must send an EXPLICIT
 *     reasoning_effort equal to the slot's declared `reasoningEffort`, and that declaration may not be null. Any other
 *     model sends none.
 *  2. CEILINGS. model-output-ceilings.json names each slot's default model, its longest measured output and the
 *     ceiling the job sends. Changing a default fails until the entry names the new model with a measured longest
 *     output at or under the ceiling and its evidence. Entries recorded before this check (nulls) are grandfathered
 *     only for the exact model they name (GRANDFATHERED below is frozen: never add to it).
 */

/** Does this provider's model reason by default (so an omitted reasoning_effort lets the provider pick)? */
export function reasonsByDefault(provider: string, model: string): boolean {
  if (provider === 'openai') return isReasoningFamily(model);
  if (provider === 'groq') return isGptOss(model);
  if (provider === 'grok') return /^grok-4/i.test(model) && !/non-reasoning/i.test(model);
  return false; // Anthropic: effort is not a reasoning_effort field
}

const HOSTS: Array<[string, string]> = [['api.openai.com', 'openai'], ['api.groq.com', 'groq'], ['api.anthropic.com', 'anthropic'], ['api.x.ai', 'grok']];
const ENV_CLEAR = ['LLM_CHAIN', 'SENSITIVE_LLM_PROVIDERS', 'LLM_CLAUDE_MODEL', 'PROPOSAL_GROQ_MODEL', 'LLM_OPENAI_MODEL', 'LLM_GROK_MODEL', 'BRIEFING_DAILY_PRIMARY_MODEL', 'BRIEFING_DAILY_GROQ_MODEL', 'BRIEFING_DAILY_FALLBACK_MODEL', 'BRIEFING_WEEKLY_PRIMARY_MODEL', 'BRIEFING_WEEKLY_GROQ_MODEL', 'BRIEFING_WEEKLY_FALLBACK_MODEL', 'BRIEFING_PURSUIT_PRIMARY_MODEL', 'BRIEFING_PURSUIT_FALLBACK_MODEL', 'BRIEFING_ANTHROPIC_API_KEY'];
const ORIGINAL_ENV = { ...process.env };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  for (const k of ENV_CLEAR) delete process.env[k];
  Object.assign(process.env, { GROQ_API_KEY: 'k', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', GROK_API_KEY: 'k' });
  fetchMock = vi.fn(async () => ({ ok: false, status: 503, text: async () => 'down', json: async () => ({}) }) as unknown as Response);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); process.env = { ...ORIGINAL_ENV }; });

type Wire = { provider: string; model: string; body: Record<string, unknown> };
const wire = (): Wire[] => fetchMock.mock.calls.map(([url, init]) => {
  const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
  return { provider: HOSTS.find(([h]) => String(url).includes(h))?.[1] ?? String(url), model: String(body.model), body };
});

/** The request each slot of a job sends, through the job's real builder. */
async function bodiesFor(job: ModelJob): Promise<Wire[]> {
  fetchMock.mockClear();
  if (job.surface === 'callLLM') {
    const { callLLM } = await import('./call-llm');
    const base = job.job.split('.')[1] as 'extraction' | 'drafting' | 'referee' | 'reasoning';
    const opt = job.job.split('.').length > 2 ? { openaiModel: job.primary.default } : {};
    await callLLM({ system: 's', user: 'u', job: base, maxTokens: 500, temperature: 0.3, ...opt }).catch(() => undefined);
    return wire();
  }
  if (job.surface === 'briefings') {
    const { generateBriefingJson } = await import('@/lib/briefings/delivery/llm-router');
    await generateBriefingJson(job.job.split('.')[1] as 'daily' | 'weekly' | 'pursuit', 's', 'u', 500).catch(() => undefined);
    return wire();
  }
  return [job.primary, ...job.fallbacks].filter((s) => s.provider !== 'anthropic').map((s) => ({
    provider: s.provider, model: s.default, body: routeBody(job, s),
  }));
}

/**
 * The body Ask Mindy / proposal chat send for a slot, built from the call's own arguments and NEVER from the slot's
 * declaration (that would compare the table with itself). Planner (chat/route.ts:2002) and proposal chat
 * (proposal/chat/route.ts:297) pass no reasoningEffort; the answer step (chat/route.ts:3053) passes
 * resolveAnswerReasoningEffort(env), which is undefined here because the test env sets no CHAT_ANSWER_REASONING_EFFORT.
 */
export function routeBody(job: Pick<ModelJob, 'job'>, s: Pick<ModelSlot, 'provider' | 'default'>): Record<string, unknown> {
  if (s.provider !== 'openai') return groqChatParams(s.default, 500);
  const reasoningEffort = job.job === 'ask-mindy.answer' ? resolveAnswerReasoningEffort({}) : undefined;
  return openAiChatParams(s.default, { temperature: 0.3, maxTokens: 500, reasoningEffort });
}

/** Rule 1 for one slot and the body it sent. Returns the violation, or null. */
export function reasoningViolation(slot: Pick<ModelSlot, 'id' | 'provider' | 'reasoningEffort'>, w: Wire): string | null {
  const sent = w.body.reasoning_effort;
  if (reasonsByDefault(w.provider, w.model)) {
    if (sent === undefined) return `${slot.id} (${w.model}) reasons by default but sends no explicit reasoning_effort`;
    if (slot.reasoningEffort === null) return `${slot.id} (${w.model}) sends reasoning_effort ${JSON.stringify(sent)} but the model table declares null`;
    if (sent !== slot.reasoningEffort) return `${slot.id} (${w.model}) sends reasoning_effort ${JSON.stringify(sent)} but the table declares ${slot.reasoningEffort}`;
    return null;
  }
  return sent === undefined ? null : `${slot.id} (${w.model}) is not a reasoning model but sends reasoning_effort ${JSON.stringify(sent)}`;
}

describe('rule 1: every slot sends the reasoning_effort its table entry declares', () => {
  it.each(MODEL_TABLE.map((j) => [j.job, j] as const))('%s', async (_name, job) => {
    const sent = await bodiesFor(job);
    const problems: string[] = [];
    for (const slot of [job.primary, ...job.fallbacks]) {
      const w = sent.find((x) => x.model === slot.default && (x.provider === slot.provider || (slot.provider === 'anthropic' && x.provider === 'anthropic')));
      if (!w) { if (slot.provider !== 'anthropic' || job.surface === 'callLLM' || job.surface === 'briefings') problems.push(`${slot.id} (${slot.default}): no request recorded`); continue; }
      const v = reasoningViolation(slot, w);
      if (v) problems.push(v);
    }
    expect(problems).toEqual([]);
  });

  it('routeBody ignores the table: a reasoning slot declaring low fails against the none the routes send', () => {
    const slot = { id: 'chat', provider: 'openai' as const, default: 'gpt-6-luna', reasoningEffort: 'low' as const };
    for (const job of ['ask-mindy.planner', 'ask-mindy.answer', 'proposal.chat']) {
      const body = routeBody({ job }, slot);
      expect(body.reasoning_effort).toBe('none');
      expect(reasoningViolation(slot, { provider: 'openai', model: slot.default, body })).toMatch(/sends reasoning_effort "none" but the table declares low/);
      expect(reasoningViolation({ ...slot, reasoningEffort: 'none' }, { provider: 'openai', model: slot.default, body })).toBeNull();
    }
  });

  it('the checker itself: omitted, mismatched and undeclared efforts are caught; a non-reasoning model sends none', () => {
    const grok = { id: 'grok', provider: 'grok' as const, reasoningEffort: 'none' as const };
    expect(reasoningViolation(grok, { provider: 'grok', model: 'grok-4.3', body: {} })).toMatch(/sends no explicit reasoning_effort/);
    expect(reasoningViolation({ ...grok, reasoningEffort: null }, { provider: 'grok', model: 'grok-4.3', body: { reasoning_effort: 'none' } })).toMatch(/declares null/);
    expect(reasoningViolation({ ...grok, reasoningEffort: 'low' }, { provider: 'grok', model: 'grok-4.3', body: { reasoning_effort: 'none' } })).toMatch(/declares low/);
    expect(reasoningViolation({ id: 'o', provider: 'openai', reasoningEffort: 'none' }, { provider: 'openai', model: 'gpt-4o-mini', body: {} })).toBeNull();
    expect(reasoningViolation({ id: 'o', provider: 'openai', reasoningEffort: 'none' }, { provider: 'openai', model: 'gpt-4o', body: { reasoning_effort: 'none' } })).toMatch(/not a reasoning model/);
  });
});

// Frozen at creation (2026-12-12): the only entries allowed to have no measurement. Never add to this list.
const GRANDFATHERED: Readonly<Record<string, string>> = {
  'llm.extraction:openai': 'gpt-6-luna',
  'llm.extraction:groq70b': 'openai/gpt-oss-120b',
  'llm.extraction:grok': 'grok-4.3',
  'llm.drafting:claude': 'claude-haiku-4-5-20251001',
  'llm.drafting:openai': 'gpt-6-luna',
  'llm.drafting:groq70b': 'openai/gpt-oss-120b',
  'llm.drafting:grok': 'grok-4.3',
  'llm.referee:claude': 'claude-haiku-4-5-20251001',
  'llm.referee:openai': 'gpt-6-luna',
  'llm.referee:groq70b': 'openai/gpt-oss-120b',
  'llm.reasoning:openai': 'gpt-6-luna',
  'llm.reasoning:claude': 'claude-haiku-4-5-20251001',
  'llm.reasoning:groq70b': 'openai/gpt-oss-120b',
  'briefing.daily:openai': 'gpt-4o-mini',
  'briefing.daily:groq': 'openai/gpt-oss-120b',
  'briefing.daily:anthropic': 'claude-haiku-5-5',
  'briefing.weekly:openai': 'gpt-6-luna',
  'briefing.weekly:groq': 'openai/gpt-oss-120b',
  'briefing.weekly:anthropic': 'claude-sonnet-5-5',
  'briefing.pursuit:openai': 'gpt-6-luna',
  'briefing.pursuit:groq': 'openai/gpt-oss-120b',
  'briefing.pursuit:anthropic': 'claude-opus-5-5',
  'ask-mindy.planner:chat': 'gpt-4o',
  'ask-mindy.answer:chat': 'gpt-4o',
  'ask-mindy.answer:answerFallback': 'gpt-4o-mini',
  'llm.reasoning.vault-doc-parse:vaultDocParse': 'gpt-4o',
  'llm.reasoning.vault-doc-parse:claude': 'claude-haiku-4-5-20251001',
  'llm.reasoning.vault-doc-parse:groq70b': 'openai/gpt-oss-120b',
  'llm.reasoning.proposal-bid-gates:proposalBidGates': 'gpt-4o',
  'llm.reasoning.proposal-bid-gates:claude': 'claude-haiku-4-5-20251001',
  'llm.reasoning.proposal-bid-gates:groq70b': 'openai/gpt-oss-120b',
  'llm.reasoning.bid-no-bid:bidNoBid': 'gpt-4o',
  'llm.reasoning.bid-no-bid:claude': 'claude-haiku-4-5-20251001',
  'llm.reasoning.bid-no-bid:groq70b': 'openai/gpt-oss-120b',
  'proposal.chat:proposalChat': 'gpt-4o',
  'proposal.chat:groqFast': 'openai/gpt-oss-20b',
  'proposal.chat:groqLarge': 'openai/gpt-oss-120b',
  // Named slots no MODEL_TABLE job lists (only code paths reach them), keyed `COLLECTION.slot` as retiringModelReport does.
  'CALL_LLM_SLOTS.groq8b': 'openai/gpt-oss-20b',
  'ASK_MINDY_SLOTS.downgrade': 'gpt-4o-mini',
  'ASK_MINDY_SLOTS.claudePlanner': 'claude-sonnet-5',
};

type Ceiling = { model: string; longest_output_tokens: number | null; ceiling_tokens: number | null; evidence: string | null };
const CEILINGS = (JSON.parse(readFileSync(join(__dirname, 'model-output-ceilings.json'), 'utf8')) as { slots: Record<string, Ceiling> }).slots;

/** Rule 2 for one slot. Returns the violation, or null. */
export function ceilingViolation(key: string, slotDefault: string, c: Ceiling | undefined, grandfathered: Readonly<Record<string, string>> = GRANDFATHERED): string | null {
  if (!c) return `${key}: no entry in model-output-ceilings.json`;
  if (c.model !== slotDefault) return `${key}: the default is ${slotDefault} but the ceilings entry names ${c.model}; record the new model's measured longest output, ceiling and evidence`;
  if (grandfathered[key] === slotDefault && c.longest_output_tokens === null) return null;
  if (typeof c.longest_output_tokens !== 'number' || typeof c.ceiling_tokens !== 'number' || !c.evidence?.trim()) return `${key} (${slotDefault}): needs a measured longest_output_tokens, ceiling_tokens and evidence`;
  if (c.longest_output_tokens > c.ceiling_tokens) return `${key} (${slotDefault}): longest measured output ${c.longest_output_tokens} exceeds the ceiling ${c.ceiling_tokens}`;
  return null;
}

describe('rule 2: a default model change needs a measured output ceiling', () => {
  it('every model-table slot has a matching, valid ceilings entry', () => {
    const problems = MODEL_TABLE.flatMap((j) => [j.primary, ...j.fallbacks].map((s) => ceilingViolation(`${j.job}:${s.id}`, s.default, CEILINGS[`${j.job}:${s.id}`]))).filter(Boolean);
    expect(problems).toEqual([]);
  });

  it('a named slot no MODEL_TABLE job lists (e.g. the over-budget downgrade) is covered too, keyed COLLECTION.slot', () => {
    // Found 2026-12-13: ASK_MINDY_SLOTS.downgrade (gpt-4o-mini, retiring) is reached only from code, so the check above
    // never saw it and its default could change with no measured output.
    const inTable = new Set(MODEL_TABLE.flatMap((j) => [j.primary, ...j.fallbacks]));
    const codeOnly = ([['CALL_LLM_SLOTS', CALL_LLM_SLOTS], ['ASK_MINDY_SLOTS', ASK_MINDY_SLOTS], ['CALL_SITE_SLOTS', CALL_SITE_SLOTS]] as const)
      .flatMap(([coll, slots]) => Object.entries(slots as Record<string, ModelSlot>).filter(([, s]) => !inTable.has(s)).map(([name, s]) => [`${coll}.${name}`, s] as const));
    expect(codeOnly.map(([k]) => k)).toContain('ASK_MINDY_SLOTS.downgrade');
    expect(codeOnly.map(([k, s]) => ceilingViolation(k, s.default, CEILINGS[k])).filter(Boolean)).toEqual([]);
  });

  it('the checker itself: a swapped default is caught until measured; grandfathering covers only the model it names', () => {
    const gf = { 'briefing.weekly:openai': 'gpt-6-luna' };
    const old: Ceiling = { model: 'gpt-6-luna', longest_output_tokens: null, ceiling_tokens: null, evidence: null };
    expect(ceilingViolation('briefing.weekly:openai', 'gpt-6-luna', old, gf)).toBeNull();
    expect(ceilingViolation('briefing.weekly:openai', 'gpt-6.1-terra', old, gf)).toMatch(/names gpt-6-luna/);
    expect(ceilingViolation('briefing.weekly:openai', 'gpt-6.1-terra', { ...old, model: 'gpt-6.1-terra' }, gf)).toMatch(/needs a measured/);
    expect(ceilingViolation('briefing.weekly:openai', 'gpt-6.1-terra', { model: 'gpt-6.1-terra', longest_output_tokens: 7000, ceiling_tokens: 6000, evidence: 'eval run' }, gf)).toMatch(/exceeds the ceiling/);
    expect(ceilingViolation('briefing.weekly:openai', 'gpt-6.1-terra', { model: 'gpt-6.1-terra', longest_output_tokens: 5100, ceiling_tokens: 12000, evidence: 'eval run' }, gf)).toBeNull();
    expect(ceilingViolation('x:new', 'm', undefined, gf)).toMatch(/no entry/);
  });
});
