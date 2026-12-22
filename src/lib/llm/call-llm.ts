/**
 * Provider-agnostic LLM call with FALLBACK CHAIN (Eric: Groq's paid tier is
 * closed "due to high demand", so we can't be hostage to one provider). Tries
 * providers in order; on rate-limit / too-large / unavailable, falls through to
 * the next. Combined with the shared compliance cache, this keeps proposals
 * working at scale regardless of any single provider's capacity.
 *
 * Chain is env-configurable (LLM_CHAIN). Each provider is only attempted if its
 * key is set — so it works today with whatever's funded and slots in Claude/etc
 * the moment they're funded, no code change.
 *
 * Use: const text = await callLLM({ system, user, json: true, maxTokens });
 */
import { reportTruncation } from './truncation';
import { recordLlmUsage } from './usage-cost';
import { normalizeUsage, type TokenUsage as NormalizedUsage } from './usage-normalize';
import { groqChatParams } from './groq-models';
import { allowedOrDefault } from './model-makers';
import { isReasoningFamily, openAiChatParams } from '@/lib/chat/planner-config';
import { CALL_LLM_SLOTS, jobSlots, resolveSlot, type CallLlmSlotId } from './model-table';

// Per-JOB chains (Eric: Claude's limits hit fast + it's pricey — use it ONLY for
// low-volume high-value calls, NEVER bulk extraction). The job determines which
// providers are eligible, so Claude is simply absent from the high-volume path.
export type LlmJob = 'extraction' | 'drafting' | 'referee' | 'reasoning';

export interface LlmOpts {
  system: string;
  user: string;
  json?: boolean;        // request JSON object output
  maxTokens?: number;
  temperature?: number;
  job?: LlmJob;          // picks the per-job provider chain (default 'extraction')
  // Optional per-call model override for the OpenAI-compatible providers
  // (openai/groq70b/groq8b/grok). Lets a specific high-value call opt UP to a
  // stronger model (e.g. gpt-4o) without changing the global default for every
  // other call. Ignored for Claude (which has its own model env) and for any
  // provider it doesn't apply to. Only honored for the 'openai' provider unless
  // it looks like that provider's model family.
  openaiModel?: string;
  // Data Trust Phase 3.1 — data classification. When 'sensitive', the call
  // carries customer vault PII (identity, past performance, resumes, uploaded
  // docs), so the provider chain is RESTRICTED to the vetted no-training
  // allow-list (SENSITIVE_PROVIDERS) — never the ad-hoc fallback that could send
  // PII to whichever provider answers first. This is what lets us tell a customer
  // exactly which providers ever see their data. Default 'standard' = today's
  // behavior (non-PII: SAM notices, agency data, public RFP text).
  dataClass?: 'standard' | 'sensitive';
  // Cost attribution (usage-cost.ts). Every successful call is logged (unnamed → 'untagged'); name it so the call
  // is attributable. Originally: when set, every successful call
  // is logged to llm_usage_log with its real token cost so per-user / per-tool
  // spend becomes MEASURED, not estimated. `tool` = the feature (e.g. 'chat',
  // 'proposal_draft', 'briefing'); `userEmail` = who to bill it to (null for
  // system/cron work). Logging is fire-and-forget and never affects the call.
  tool?: string;
  userEmail?: string | null;
  // A prose answer cut off at the token ceiling is a failed attempt (next provider) instead of being returned with
  // `truncated: true`. Set it where the text is stored or parsed. JSON calls always behave this way.
  requireComplete?: boolean;
}

export type CallLlmResult = { text: string; provider: Provider; model?: string; usage?: TokenUsage; truncated?: boolean };

export type Provider = CallLlmSlotId;

// EXTRACTION = high volume (every doc, chunked) → cheap/fast only, NO Claude.
//   The cache absorbs most of these anyway.
// DRAFTING   = low volume (user-triggered) → Claude for quality.
// REFEREE    = once per proposal, must differ from drafter → Claude first.
//
// Groq is OUTAGE COVER in every chain, after the provider that answers today. Groq shut down the Llama models these
// chains used to lead with on 2026-08-16 (groq-models.ts), so since then every extraction call failed twice on Groq
// before OpenAI answered, and every drafting fallback skipped straight past Groq to OpenAI. Putting OpenAI ahead of
// Groq keeps the model that answers in production unchanged; Groq's gpt-oss replacements now answer only when the
// providers ahead of it fail.
// Order per job lives in model-table.ts (MODEL_TABLE, jobs llm.*), with the reasons for each order.
const chainFor = (job: LlmJob) => jobSlots(`llm.${job}`).map((slot) => slot.id as Provider);
const JOB_CHAINS: Record<LlmJob, Provider[]> = {
  extraction: chainFor('extraction'), // no Claude — bulk
  drafting: chainFor('drafting'),     // Claude first for quality (low volume)
  referee: chainFor('referee'),       // Claude OK — 1x/proposal
  reasoning: chainFor('reasoning'),   // OpenAI first; Claude, then Groq
};
const DEFAULT_CHAIN: Provider[] = JOB_CHAINS.extraction;

// Data Trust Phase 3.1 — providers vetted as NO-TRAINING-on-API-data, allowed to
// receive customer vault PII. OpenAI + Anthropic API tiers contractually don't
// train on API inputs; Groq is inference-only. xAI/Grok is EXCLUDED (training
// policy is not clearly a no-train guarantee) — we'd rather be conservative with
// PII than send it somewhere we can't cleanly promise a customer about.
// Env-overridable (SENSITIVE_LLM_PROVIDERS) so the allow-list can tighten to a
// single provider (e.g. just 'openai') for a customer who wants one named vendor.
const DEFAULT_SENSITIVE_PROVIDERS: Provider[] = ['openai', 'claude', 'groq70b', 'groq8b'];

function sensitiveProviders(): Provider[] {
  const raw = process.env.SENSITIVE_LLM_PROVIDERS;
  if (!raw) return DEFAULT_SENSITIVE_PROVIDERS;
  return raw.split(',').map(s => s.trim()).filter(Boolean) as Provider[];
}

/**
 * True when `p` is on the approved provider list for customer-private (Vault/proposal) data.
 * Exported for callers that talk to providers directly instead of through callLLM (the Ask
 * Mindy chat route), so they honor the SAME list, including a SENSITIVE_LLM_PROVIDERS override.
 */
export function isSensitiveApprovedProvider(p: Provider): boolean {
  return sensitiveProviders().includes(p);
}

function envChain(): Provider[] | null {
  const raw = process.env.LLM_CHAIN;
  if (!raw) return null;
  return raw.split(',').map(s => s.trim()).filter(Boolean) as Provider[];
}

// Is a provider usable (key present)? We skip ones with no key so the chain
// adapts to whatever is funded.
function hasKey(p: Provider): boolean {
  switch (p) {
    case 'groq70b':
    case 'groq8b': return !!process.env.GROQ_API_KEY;
    case 'claude': return !!process.env.ANTHROPIC_API_KEY;
    case 'openai': return !!process.env.OPENAI_API_KEY;
    case 'grok': return !!process.env.GROK_API_KEY;
  }
}

/** Normalized usage (usage-cost.ts) + the total. prompt_tokens is the whole prompt, cache counts included. */
type TokenUsage = NormalizedUsage & { total_tokens?: number };
/** `truncated`: the answer stopped at the token ceiling (finish_reason 'length' / stop_reason 'max_tokens'). */
interface CallResult { text: string; provider: Provider; model?: string; usage?: TokenUsage; truncated?: boolean }

async function callProvider(p: Provider, opts: LlmOpts): Promise<CallResult | { retry: true } | null> {
  const max = opts.maxTokens ?? 2000;
  const temp = opts.temperature ?? 0.3;
  try {
    if (p === 'claude') {
      const model = resolveSlot(CALL_LLM_SLOTS.claude);
      // New-generation Claude (Sonnet 5 / Opus 4.7+ / Fable 5) REJECTS any
      // non-default temperature/top_p/top_k with a 400. Older models (Haiku 4.5,
      // Sonnet/Opus 4.x) still accept temperature. So only send `temperature` on
      // models that allow it — otherwise a Sonnet-5 upgrade would 400 on every
      // draft and silently fall through to Groq (the opposite of the upgrade).
      const acceptsTemperature = /haiku-4-5|sonnet-4-|opus-4-[0-5]|claude-3/i.test(model);
      const body: Record<string, unknown> = {
        model, max_tokens: max, system: opts.system,
        messages: [{ role: 'user', content: opts.json ? `${opts.user}\n\nRespond with ONLY valid JSON.` : opts.user }],
      };
      if (acceptsTemperature) body.temperature = temp;
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || res.status === 529 || res.status === 400) return { retry: true };
      if (!res.ok) return { retry: true };
      const j = await res.json();
      // Anthropic usage shape → normalized (input_tokens excludes cache reads/writes; normalizeUsage adds them back).
      const nu = normalizeUsage(j.usage);
      const u = nu ? { ...nu, total_tokens: (nu.prompt_tokens || 0) + (nu.completion_tokens || 0) } : undefined;
      return { text: j.content?.[0]?.text || '', provider: p, model, usage: u, truncated: j.stop_reason === 'max_tokens' };
    }
    // OpenAI-compatible providers (Groq, OpenAI, Grok all share the schema).
    const cfg = {
      groq70b: { url: 'https://api.groq.com/openai/v1/chat/completions', key: process.env.GROQ_API_KEY, model: resolveSlot(CALL_LLM_SLOTS.groq70b) },
      groq8b: { url: 'https://api.groq.com/openai/v1/chat/completions', key: process.env.GROQ_API_KEY, model: resolveSlot(CALL_LLM_SLOTS.groq8b) },
      openai: { url: 'https://api.openai.com/v1/chat/completions', key: process.env.OPENAI_API_KEY, model: opts.openaiModel ? allowedOrDefault(opts.openaiModel, resolveSlot(CALL_LLM_SLOTS.openai), 'callLLM openaiModel') : resolveSlot(CALL_LLM_SLOTS.openai) },
      grok: { url: 'https://api.x.ai/v1/chat/completions', key: process.env.GROK_API_KEY, model: resolveSlot(CALL_LLM_SLOTS.grok) },
    }[p]!;
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: 'system', content: opts.system }, { role: 'user', content: opts.user }],
        // A GPT-5/6/o-series model on the openai slot takes the reasoning-family shape (max_completion_tokens +
        // reasoning_effort 'none', no temperature): sent max_tokens + temperature it returns a 400 and the chain fell
        // through to Groq without saying so. Every other model keeps max_tokens + temperature, unchanged.
        ...(p === 'openai' && isReasoningFamily(cfg.model)
          // Twice the ceiling: reasoning-family models write longer answers than gpt-4o-mini for the same prompt (#3278
          // eval: luna ran past the briefing ceiling). It is a cap, not a spend: unused tokens cost nothing.
          ? openAiChatParams(cfg.model, { temperature: temp, maxTokens: max * 2 })
          : { ...(p === 'groq70b' || p === 'groq8b' ? groqChatParams(cfg.model, max) : { max_tokens: max }), temperature: temp }),
        // grok-3 (retired 2026-05-15) answered with no reasoning; grok-4.3 defaults to 'low' when this is omitted, which
        // spends part of the token ceiling and adds latency on the last fallback. Only the grok slot on grok-4.3 sends it.
        ...(p === 'grok' && /^grok-4\.3\b/i.test(cfg.model) ? { reasoning_effort: 'none' } : {}),
        ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    // 429 rate-limit, 413/400 too-large/bad, 403 auth/quota → try next provider.
    if ([429, 413, 400, 403, 401, 503].includes(res.status)) return { retry: true };
    if (!res.ok) return { retry: true };
    const j = await res.json();
    // OpenAI-compatible usage → normalized (cached_tokens / reasoning_tokens kept; null when not reported).
    const ou = normalizeUsage(j.usage);
    return { text: j.choices?.[0]?.message?.content || '', provider: p, model: cfg.model, usage: ou ? { ...ou, total_tokens: j.usage?.total_tokens ?? (ou.prompt_tokens || 0) + (ou.completion_tokens || 0) } : undefined, truncated: j.choices?.[0]?.finish_reason === 'length' };
  } catch {
    return { retry: true };
  }
}

/**
 * Call the LLM with automatic provider fallback. Returns the text + which
 * provider answered. Throws only if EVERY available provider failed.
 */
export async function callLLM(opts: LlmOpts): Promise<CallLlmResult> {
  // env LLM_CHAIN overrides everything; otherwise pick the per-job chain so
  // Claude is only eligible for drafting/referee, never bulk extraction.
  const jobChain = JOB_CHAINS[opts.job ?? 'extraction'] ?? DEFAULT_CHAIN;
  let chain = (envChain() || jobChain).filter(hasKey);

  // Data Trust Phase 3.1 — a sensitive (vault-PII) call may ONLY use the vetted
  // no-training allow-list, and IGNORES the LLM_CHAIN env override (which could
  // otherwise route PII to an un-vetted provider). We keep the per-job ordering
  // but drop any provider not on the allow-list. Result: customer PII is only
  // ever sent to providers we can name and promise about.
  if (opts.dataClass === 'sensitive') {
    const allow = new Set(sensitiveProviders());
    chain = (jobChain.filter(hasKey)).filter(p => allow.has(p));
    if (chain.length === 0) {
      throw new Error('No no-training LLM provider available for sensitive data');
    }
  }

  if (chain.length === 0) throw new Error('No LLM provider keys configured');
  let lastErr = '';
  for (const p of chain) {
    const r = await callProvider(p, opts);
    // A JSON answer cut off at the token ceiling cannot parse: a failed attempt (its cost is still logged), never
    // returned. A prose answer at the ceiling is returned as before. (#3278 eval: luna ran past the briefing ceiling.)
    // Every truncation is reported (tool_errors, reason 'truncated'). A prose caller that did not set requireComplete
    // gets the text back with `truncated: true` and must not present it as complete (TRUNCATION_NOTICE).
    if (r && 'text' in r && r.text && r.truncated) {
      const failed = !!(opts.json || opts.requireComplete);
      void reportTruncation({ site: 'callLLM', tool: opts.tool || 'untagged', provider: r.provider, model: r.model || r.provider, handling: failed ? 'next_provider' : 'notice', maxTokens: opts.maxTokens });
      if (failed) {
        void recordLlmUsage({ userEmail: opts.userEmail ?? null, tool: opts.tool || 'untagged', job: opts.job ?? 'extraction', provider: r.provider, model: r.model, usage: r.usage });
        lastErr = `${p} truncated at the token ceiling`;
        continue;
      }
    }
    if (r && 'text' in r && r.text) {
      // Cost attribution: EVERY successful call is logged (#2970). A caller that names no `tool` is logged as
      // 'untagged' instead of not at all: 9 of 22 call sites passed none, so their spend was invisible.
      // Fire-and-forget: recordLlmUsage swallows its own errors and never blocks.
      void recordLlmUsage({
        userEmail: opts.userEmail ?? null,
        tool: opts.tool || 'untagged',
        job: opts.job ?? 'extraction',
        provider: r.provider,
        model: r.model,
        usage: r.usage,
      });
      return r;
    }
    lastErr = `${p} unavailable`;
  }
  throw new Error(`All LLM providers failed (${lastErr})`);
}
