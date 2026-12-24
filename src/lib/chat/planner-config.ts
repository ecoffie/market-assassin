/**
 * Ask Mindy planner (tool round) model selection — explicit, logged, and fallback-restricted.
 *
 * Approved 2026-11-13 (D2):
 *   - gpt-4o is the explicit default planner. (It was already the effective planner: the
 *     Claude-first path has failed on every turn since the Anthropic account lapsed on
 *     2026-09-26, and fell through silently.)
 *   - Claude runs only when CHAT_CLAUDE_ENABLED === 'true' (default off). Setting
 *     CHAT_CLAUDE_MODEL alone no longer triggers an Anthropic call.
 *   - A fallback planner is allowed only if it is in TOOL_COMPATIBLE_PLANNERS (models that
 *     have passed the tool-round compatibility tests). Default: no fallback. Groq Llama 8B
 *     was the old last resort; it has not passed those tests (the ~17K-token tool catalog
 *     alone strains it), so it is no longer used for the tool round.
 *   - Every planner failure and every fallback is recorded (tool_errors + ops alert).
 */
import { ASK_MINDY_SLOTS, RETIRING_MODELS, resolveSlot } from '@/lib/llm/model-table';
import { refusalReason } from '@/lib/llm/model-makers';

export type PlannerProvider = 'openai' | 'anthropic';

export interface PlannerTarget {
  provider: PlannerProvider;
  model: string;
}

/** provider:model pairs that have passed the tool-round compatibility tests. */
export const TOOL_COMPATIBLE_PLANNERS: ReadonlySet<string> = new Set([
  'openai:gpt-4o',
  'openai:gpt-4o-mini', // already the planner for users over their monthly LLM budget
  'anthropic:claude-sonnet-5', // served 230 production tool rounds through 2026-09-25
  // gpt-6-luna (OpenAI's named replacement for gpt-4o/gpt-4o-mini, which shut down 2027-01-14):
  // route test ask-mindy-b2 "luna planner" + live replay of the 8 acceptance planner requests
  // (56 real tools, auto and required tool_choice, reasoning_effort none) 24/24 accepted, 2026-11-15.
  'openai:gpt-6-luna',
]);

export const plannerKey = (t: PlannerTarget) => `${t.provider}:${t.model}`;

type Env = Record<string, string | undefined>;

function parseTargets(raw: string | undefined): PlannerTarget[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const i = s.indexOf(':');
      return i > 0 ? { provider: s.slice(0, i) as PlannerProvider, model: s.slice(i + 1) } : null;
    })
    .filter((t): t is PlannerTarget => !!t && (t.provider === 'openai' || t.provider === 'anthropic'))
    .filter((t) => allowedFallback(t, 'CHAT_PLANNER_FALLBACKS'));
}

/** Allowed makers only (model-makers.ts): a refused fallback is logged and dropped, never called. */
function allowedFallback(t: { provider: string; model: string }, source: string): boolean {
  const reason = refusalReason(t.model);
  if (reason) console.warn(`[model-guard] refused ${source} entry ${t.provider}:${t.model} (${reason}); dropped`);
  return !reason;
}

/**
 * Ordered planner chain. The first entry is the planner; later entries are fallbacks,
 * each already filtered to the compatibility list and to providers with a configured key.
 */
/**
 * Over-budget downgrade (Eric, 2026-11-25: quality first). A user past the monthly LLM budget used to be moved
 * SILENTLY to gpt-4o-mini, and Claude was switched off for them: about a third of production chat turns ran on the
 * weaker model. The downgrade now applies only when CHAT_BUDGET_DOWNGRADE=true (an explicit cost lever).
 */
export function budgetDowngradeActive(env: Env, overBudget: boolean): boolean {
  return overBudget && spendCeilingCoversStandard(env);
}

/**
 * Whether the monthly spending ceiling (spend-ceiling.ts) applies to a standard turn: always when Claude would serve
 * it (Eric, 2026-12-24: no account runs up Opus cost past the ceiling), otherwise only with CHAT_BUDGET_DOWNGRADE=true.
 */
export function spendCeilingCoversStandard(env: Env): boolean {
  return env.CHAT_BUDGET_DOWNGRADE === 'true' || env.CHAT_CLAUDE_ENABLED === 'true';
}

/**
 * Code defaults for Ask Mindy's OpenAI models (values in src/lib/llm/model-table.ts, ASK_MINDY_SLOTS), used when the env var is unset (it is unset in Production, so these
 * are what runs). ONE constant each: the planner chain and the chat route both resolve through resolveChatModel, so a
 * default can never be changed in one place and left on the old model in another.
 * Retirement: see RETIRING_MODELS / defaultsOnRetiringModels below. Choosing replacements is Eric's decision
 * (tasks/gpt-4o-retirement-dependencies-2026-11-15.md rows A1–A4); this file only names them.
 */
/** A1: planner + answer primary for normal users (env CHAT_OPENAI_MODEL). */
export const DEFAULT_CHAT_MODEL: string = ASK_MINDY_SLOTS.chat.default;
/** A2: planner + answer primary for an over-budget user with CHAT_BUDGET_DOWNGRADE=true (env LLM_OPENAI_MODEL). */
export const DEFAULT_DOWNGRADE_MODEL: string = ASK_MINDY_SLOTS.downgrade.default;

/** The OpenAI planner/answer primary model for a turn. */
export function resolveChatModel(env: Env, downgrade: boolean): string {
  return resolveSlot(downgrade ? ASK_MINDY_SLOTS.downgrade : ASK_MINDY_SLOTS.chat, env);
}

/**
 * The Anthropic planner's `system` text: every system message in order (the base prompt and each turn note: round-1
 * results, the alert note, ledger, card context), so a Claude planner sees what an OpenAI planner sees. Before this,
 * only the first system message was sent (Neon review 2026-12-13).
 */
export function anthropicSystemText(messages: ReadonlyArray<{ role: string; content: string }>): string {
  return messages.filter((m) => m.role === 'system').map((m) => m.content).filter(Boolean).join('\n\n');
}

export function resolvePlannerChain(env: Env, opts: { overBudget: boolean }): PlannerTarget[] {
  const downgrade = budgetDowngradeActive(env, opts.overBudget);
  const openaiPrimary: PlannerTarget = { provider: 'openai', model: resolveChatModel(env, downgrade) };
  const chain: PlannerTarget[] = [];
  const claudeEnabled = env.CHAT_CLAUDE_ENABLED === 'true' && !!env.ANTHROPIC_API_KEY && !downgrade;
  if (claudeEnabled) chain.push({ provider: 'anthropic', model: resolveSlot(ASK_MINDY_SLOTS.claudePlanner, env) });
  chain.push(openaiPrimary);
  for (const t of parseTargets(env.CHAT_PLANNER_FALLBACKS)) chain.push(t);

  const hasKey = (t: PlannerTarget) => (t.provider === 'openai' ? !!env.OPENAI_API_KEY : !!env.ANTHROPIC_API_KEY);
  const seen = new Set<string>();
  return chain.filter((t, i) => {
    const k = plannerKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    if (!hasKey(t)) return false;
    // The configured primary is always kept; fallbacks must be compatibility-tested.
    return i === 0 || TOOL_COMPATIBLE_PLANNERS.has(k);
  });
}

/**
 * The Anthropic planner's `system` as content blocks: the first system message (the base prompt, the same on every
 * round of a turn) carries a cache breakpoint, so the tool catalog (rendered before `system`) and the base prompt are
 * read from the prompt cache on later rounds and turns; the turn notes follow uncached. Without it a Claude planner paid
 * full price for ~54k planner tokens a turn (standard-chat benchmark, 2026-12-16).
 */
export function anthropicSystemBlocks(
  messages: ReadonlyArray<{ role: string; content: string }>,
  split?: PlannerCacheSplit | null,
): Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> {
  const parts = messages.filter((m) => m.role === 'system').map((m) => m.content).filter(Boolean);
  if (!parts.length) return [];
  const [base, ...rest] = parts;
  // The base prompt split at the cache point: the part every account shares on every day is cached, and the date,
  // the account's profile and this question's notes follow it uncached. Only when the base is exactly the prompt the
  // split was built from; otherwise the whole base is cached, as before.
  const useSplit = !!split && base === split.whole;
  const cachedText = useSplit ? split.stable : base;
  const notes = useSplit ? [split.volatile, ...rest].filter(Boolean) : rest;
  const blocks: Array<{ type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }> = [{ type: 'text', text: cachedText, cache_control: { type: 'ephemeral' } }];
  if (notes.length) blocks.push({ type: 'text', text: notes.join('\n\n') });
  return blocks;
}

/**
 * The planner's base prompt cut at the cache point (Eric 2026-12-24). Before, the cached block began with TODAY and
 * held the account's company profile and this question's notes, so it was written on every question and read on
 * almost none (11:05Z trace: cache_write 56,135, cache_read 0): a different account could never read it, nor the same
 * account the next day. `stable` is the template without its TODAY line and USER PROFILE section, plus the shared
 * tail; `volatile` carries the dated TODAY line, the profile section and the question notes, in that order. `whole` is
 * the prompt as built for every other planner, which this split leaves byte-for-byte unchanged.
 */
export interface PlannerCacheSplit { whole: string; stable: string; volatile: string }

export function plannerCacheSplit(input: {
  template: string;
  today: string;
  userProfileBlock: string;
  /** Text appended after the filled template, identical for every account (playbooks, rules, host contract). */
  tail: string;
  /** This question's notes, joined after the base prompt. */
  notes: ReadonlyArray<string | null | undefined>;
  /** The base prompt as the route built it; the split is used only when it matches. */
  whole: string;
}): PlannerCacheSplit | null {
  const { template, today, userProfileBlock, tail, notes, whole } = input;
  const todayLine = template.split('\n').find((l) => l.includes('{today}'));
  const profileAt = template.lastIndexOf('\nUSER PROFILE');
  if (!todayLine || profileAt < 0 || !template.endsWith('{userProfile}')) return null;
  const profileSection = template.slice(profileAt + 1);
  const filled = template.replace('{today}', today).replace('{userProfile}', userProfileBlock);
  const noteText = notes.filter(Boolean) as string[];
  // Only split a prompt this function can rebuild exactly: anything else keeps the old single cached block.
  if (whole !== [filled + tail, ...noteText].join('\n\n')) return null;
  const stable = template.slice(0, profileAt).replace(`${todayLine}\n\n`, '').replace(todayLine, '').trimEnd() + tail;
  const volatile = [todayLine.replace('{today}', today), profileSection.replace('{userProfile}', userProfileBlock), ...noteText].join('\n\n');
  return { whole, stable, volatile };
}

/**
 * Claude 5-generation models think unless told otherwise (Opus 5.5, Sonnet 5.5 and Fable cannot turn it off), and
 * thinking counts against max_tokens: a planner call to one needs thinking headroom or it can stop mid tool call.
 */
export function anthropicThinksByDefault(model: string): boolean {
  return /claude-(opus|sonnet|haiku|fable|mythos)-5/i.test(model);
}

/**
 * The answer-step primary for a production turn. Claude answers only when CHAT_CLAUDE_ANSWER=true AND the Claude planner
 * is on for this turn (CHAT_CLAUDE_ENABLED=true, an Anthropic key, not budget-downgraded); it answers on the planner's
 * model (CHAT_CLAUDE_MODEL). Otherwise the OpenAI chat model answers, as before. Before this, production could plan on
 * Claude but always answered on OpenAI (Eric 2026-12-22: standard chat on Opus).
 */
export function resolveAnswerPrimary(env: Env, opts: { overBudget: boolean; openaiModel: string }): AnswerTarget {
  const claude = env.CHAT_CLAUDE_ANSWER === 'true' && env.CHAT_CLAUDE_ENABLED === 'true' && !!env.ANTHROPIC_API_KEY
    && !budgetDowngradeActive(env, opts.overBudget);
  return claude ? { provider: 'anthropic', model: resolveSlot(ASK_MINDY_SLOTS.claudePlanner, env) } : { provider: 'openai', model: opts.openaiModel };
}

/** Newer Claude models reject forced tool choice ({type:'any'}) with a 400. */
export function anthropicSupportsForcedToolChoice(model: string): boolean {
  return !/(sonnet-5-[5-9]|opus-5-[5-9]|fable-5-[12]|mythos-5-[12])/i.test(model);
}

/**
 * Answer-step (streaming, no tools) model chain — B2.
 *
 * The old answer fallback was Groq `llama-3.1-8b-instant`, chosen in May for quota reasons.
 * It is no longer a supported backup: it never passed the grounded-answer checks, and with
 * no key configured the route used to refuse EVERY chat turn up front, even when the primary
 * was healthy.
 *
 * Default chain: the configured OpenAI chat model, then `openai:gpt-4o-mini` — the model
 * already used for over-budget users, already on the private-data approved list, and already
 * compatibility-tested for the tool round. CHAT_ANSWER_FALLBACKS (comma list of
 * provider:model, providers openai|groq) replaces the default fallbacks when set; set it to
 * the literal 'none' for no fallback. Groq runs only when listed explicitly.
 */
/** 'anthropic' is reachable as a staging config's answer primary (preview benchmark) or, in production, through CHAT_CLAUDE_ANSWER (resolveAnswerPrimary); CHAT_ANSWER_FALLBACKS accepts openai|groq. */
export type AnswerProvider = 'openai' | 'groq' | 'anthropic';
export interface AnswerTarget { provider: AnswerProvider; model: string }

/** A3: the answer fallback when CHAT_ANSWER_FALLBACKS is unset. */
export const DEFAULT_ANSWER_FALLBACK: AnswerTarget = { provider: 'openai', model: ASK_MINDY_SLOTS.answerFallback.default };

/** Models with an announced shutdown: one list, kept in model-table.ts (retiringModelReport checks every slot). */
export { RETIRING_MODELS } from '@/lib/llm/model-table';

export interface RetiringDefault { row: 'A1' | 'A2' | 'A3'; name: string; model: string; shutdown: string }

/** Code defaults that still point at a model with an announced shutdown (empty once every replacement has landed). */
export function defaultsOnRetiringModels(): RetiringDefault[] {
  const defaults: Array<Omit<RetiringDefault, 'shutdown'>> = [
    { row: 'A1', name: 'DEFAULT_CHAT_MODEL', model: DEFAULT_CHAT_MODEL },
    { row: 'A2', name: 'DEFAULT_DOWNGRADE_MODEL', model: DEFAULT_DOWNGRADE_MODEL },
    { row: 'A3', name: 'DEFAULT_ANSWER_FALLBACK', model: DEFAULT_ANSWER_FALLBACK.model },
  ];
  return defaults.flatMap((d) => (RETIRING_MODELS[d.model] ? [{ ...d, shutdown: RETIRING_MODELS[d.model].shutdown }] : []));
}

export const ANSWER_ENDPOINTS: Record<AnswerProvider, string> = {
  openai: 'https://api.openai.com/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
  anthropic: 'https://api.anthropic.com/v1/messages', // called through the SDK (anthropic-answer.ts), listed for completeness
};

export function answerKey(env: Env, t: AnswerTarget): string | undefined {
  return t.provider === 'openai' ? env.OPENAI_API_KEY : t.provider === 'anthropic' ? env.ANTHROPIC_API_KEY : env.GROQ_API_KEY;
}

export function resolveAnswerChain(env: Env, opts: { primaryModel: string; primaryProvider?: AnswerProvider; secondary?: AnswerTarget }): AnswerTarget[] {
  const raw = env.CHAT_ANSWER_FALLBACKS;
  const fallbacks: AnswerTarget[] = raw === 'none'
    ? []
    : raw
      ? raw.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
        const i = s.indexOf(':');
        return i > 0 ? { provider: s.slice(0, i) as AnswerProvider, model: s.slice(i + 1) } : null;
      }).filter((t): t is AnswerTarget => !!t && (t.provider === 'openai' || t.provider === 'groq') && !!t.model)
        .filter((t) => allowedFallback(t, 'CHAT_ANSWER_FALLBACKS'))
      : [DEFAULT_ANSWER_FALLBACK];
  const seen = new Set<string>();
  // secondary: when Claude answers in production, the OpenAI chat model answers if Claude fails, before the fallbacks.
  return [{ provider: opts.primaryProvider ?? 'openai', model: opts.primaryModel }, ...(opts.secondary ? [opts.secondary] : []), ...fallbacks].filter((t) => {
    const k = `${t.provider}:${t.model}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return !!answerKey(env, t);
  });
}

/**
 * OpenAI Chat Completions parameters per model family (B2).
 *
 * gpt-4o / gpt-4o-mini (snapshots shut down Jan 14, 2027 per OpenAI's deprecations page) take
 * `temperature` + `max_tokens`. The GPT-5/GPT-6 reasoning families take `max_completion_tokens`,
 * and OpenAI documents that function calling on Chat Completions for gpt-6-luna works only with
 * `reasoning_effort: 'none'`. `temperature` is omitted for those families until a live
 * compatibility run proves it is accepted (an unsupported parameter is a 400, i.e. an outage).
 */
export function isReasoningFamily(model: string): boolean {
  return /^(gpt-5|gpt-6|o\d)/i.test(model);
}

export type ReasoningEffort = 'none' | 'low' | 'medium';

/**
 * `reasoningEffort` defaults to 'none'. The ANSWER step may pass another value from a preview staging config (#2970)
 * or CHAT_ANSWER_REASONING_EFFORT; the answer call sends no tools, so the gpt-6-luna function-calling limit above does
 * not apply to it. The planner sends 'none' unless a staging arm's plannerReasoningEffort or
 * CHAT_PLANNER_REASONING_EFFORT names another (needed for GPT-6.2 Sol, which rejects 'none').
 */
/**
 * Reasoning tokens count against max_completion_tokens, so an answer at effort 'low'/'medium' gets this much headroom
 * above the visible-text budget (Neon re-review 2026-12-14: luna-medium had 2048 for thinking AND text, Claude arms get
 * 2048 + CLAUDE_THINKING_HEADROOM). Same size as the Claude headroom so the arms are compared on equal room.
 */
export const OPENAI_REASONING_HEADROOM = 16_000;

/** max_completion_tokens an OpenAI reasoning-family call sends: the text budget, plus headroom when effort is on. */
export function openAiCompletionBudget(model: string, maxTokens: number, reasoningEffort?: ReasoningEffort): number {
  return isReasoningFamily(model) && reasoningEffort && reasoningEffort !== 'none' ? maxTokens + OPENAI_REASONING_HEADROOM : maxTokens;
}

export function openAiChatParams(model: string, opts: { temperature: number; maxTokens: number; reasoningEffort?: ReasoningEffort }): Record<string, unknown> {
  if (isReasoningFamily(model)) return { max_completion_tokens: openAiCompletionBudget(model, opts.maxTokens, opts.reasoningEffort), reasoning_effort: opts.reasoningEffort ?? 'none' };
  return { temperature: opts.temperature, max_tokens: opts.maxTokens };
}

const REASONING_EFFORTS: ReadonlySet<string> = new Set<ReasoningEffort>(['none', 'low', 'medium']);

/**
 * Planner (tool round) reasoning effort from CHAT_PLANNER_REASONING_EFFORT ('none' | 'low' | 'medium'). Unset = 'none',
 * today's behaviour (gpt-6-luna function calling on Chat Completions works only with 'none'). GPT-6.2 Sol rejects 'none'
 * (Eric, from OpenAI's API docs, 2026-12-22), so a Sol (or other reasoning-only) planner needs this set. Reasoning-family
 * models only; gpt-4o ignores it. A production env change (Eric's approval).
 */
export function resolvePlannerReasoningEffort(env: Env): ReasoningEffort | undefined {
  const v = env.CHAT_PLANNER_REASONING_EFFORT?.trim().toLowerCase();
  return v && REASONING_EFFORTS.has(v) ? (v as ReasoningEffort) : undefined;
}

/**
 * The planner effort one OpenAI tool-round call sends. The configured effort belongs to the configured planner model
 * (`effortModel`: the primary, or null when a budget downgrade replaced it), so a fallback or downgraded planner never
 * inherits it; and gpt-6-luna takes only 'none' with tools, whatever is configured (Gemini review of #3613).
 */
export function plannerEffortFor(model: string, effortModel: string | null, effort: ReasoningEffort | undefined): ReasoningEffort | undefined {
  if (!effort || model !== effortModel || /^gpt-6-luna/i.test(model)) return undefined;
  return effort;
}

const CLAUDE_EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high']);

/**
 * Production Claude effort for the standard-chat planner and answer, from CHAT_CLAUDE_EFFORT ('low' | 'medium' |
 * 'high'). Unset = the model's default (medium on Opus 5.5). A staging arm's own effort wins on a preview.
 */
export function resolveClaudeEffort(env: Env): 'low' | 'medium' | 'high' | undefined {
  const v = env.CHAT_CLAUDE_EFFORT?.trim().toLowerCase();
  return v && CLAUDE_EFFORTS.has(v) ? (v as 'low' | 'medium' | 'high') : undefined;
}

/**
 * Answer-step reasoning effort from CHAT_ANSWER_REASONING_EFFORT ('none' | 'low' | 'medium'). Unset or any other value
 * returns undefined, which openAiChatParams sends as 'none' (today's behaviour). It applies only when the answer model
 * is a reasoning model (gpt-5/gpt-6/o-series); other models ignore it. The benchmarks found effort matters as much as
 * the model (GPT-6.1 Terra with reasoning off answered wrongly instead of declining on 77% of its misses; at low effort
 * 42%), so a switch to a reasoning model is a settings change only: CHAT_OPENAI_MODEL plus this. Setting it is a
 * production env change (Eric's approval).
 */
export function resolveAnswerReasoningEffort(env: Env): ReasoningEffort | undefined {
  const v = env.CHAT_ANSWER_REASONING_EFFORT?.trim().toLowerCase();
  return v && REASONING_EFFORTS.has(v) ? (v as ReasoningEffort) : undefined;
}
