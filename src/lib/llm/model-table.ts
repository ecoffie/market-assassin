/**
 * Every default model choice for the server-side LLM jobs, in one typed table.
 *
 * Before this table the defaults were string literals spread over call-llm.ts (callLLM jobs), llm-router.ts
 * (briefings) and planner-config.ts (Ask Mindy). Changing a model, for example for the gpt-4o / gpt-4o-mini shutdown
 * on 2027-01-14 (tasks/gpt-4o-retirement-dependencies-2026-11-15.md), meant finding each one. Now each job lists its
 * primary and fallbacks here, and the three modules build their chains from it.
 *
 * Data only: this file chooses nothing new. Every value is the one the code used before the table existed, and
 * model-table.snapshot.unit.test.ts (recorded before the move) proves the resolved chains are byte-identical.
 * Changing a default here is a model decision (Eric's), not a refactor.
 *
 * Env overrides keep their names and semantics. A slot's `env` names the variable that replaces `default` when it is
 * set and non-empty; `groq: true` means the Groq rule instead (groqModelFromEnv: a retired Groq ID is ignored), and an
 * Anthropic slot ignores an override that names a retired Claude model (claudeModelFromEnv).
 */
import { CLAUDE_FAST_MODEL, CLAUDE_PREMIUM_MODEL, CLAUDE_QUALITY_MODEL, claudeModelFromEnv } from './claude-models';
import { GROQ_FAST_MODEL, GROQ_LARGE_MODEL, groqModelFromEnv } from './groq-models';
import { allowedOrDefault, isAllowedModel, providerServesModel } from './model-makers';

export type ModelProvider = 'openai' | 'anthropic' | 'groq' | 'grok';

/**
 * The `reasoning_effort` the caller sends to this slot when its model is a reasoning model, or null when the caller
 * never sends one. Descriptive: the request builders (groqChatParams, openAiChatParams) decide; the table records it
 * so a reader sees, per job, what a reasoning-model replacement would be asked for.
 */
export type SlotReasoningEffort = 'none' | 'low' | null;

export interface ModelSlot {
  /** Stable name for the slot (callLLM uses it as its provider id). */
  id: string;
  provider: ModelProvider;
  /** The model used when the env override is unset. */
  default: string;
  /** Env var that replaces `default` when set. Absent = no override. */
  env?: string;
  /** Resolve the env override with groqModelFromEnv (retired Groq IDs are ignored). */
  groq?: true;
  reasoningEffort: SlotReasoningEffort;
}

export interface ModelJob {
  job: string;
  /** Which module builds the chain from this entry. */
  surface: 'callLLM' | 'briefings' | 'ask-mindy' | 'proposal-chat';
  primary: ModelSlot;
  fallbacks: readonly ModelSlot[];
  /** Env-driven behaviour this entry cannot express as slots (overrides, gates). */
  notes?: string;
}

type Env = Record<string, string | undefined>;

/** The model a slot resolves to under `env` (defaults to process.env, read at call time). */
export function resolveSlot(slot: ModelSlot, env: Env = process.env): string {
  let raw = slot.env ? env[slot.env] : undefined;
  // An override naming a model this slot's provider does not serve (a Claude id on the OpenAI slot) would fail on
  // every call: it is logged and the default is used (fail closed). Disallowed makers are refused below.
  if (raw?.trim() && isAllowedModel(raw) && !providerServesModel(slot.provider, raw.trim())) {
    console.warn(`[model-guard] refused ${slot.env}=${JSON.stringify(raw)} (${slot.provider} does not serve it); using ${slot.default}`);
    raw = undefined;
  }
  if (slot.groq) return groqModelFromEnv(raw, slot.default);
  // Allowed makers only (model-makers.ts): a refused override is logged and the default is used (fail closed).
  const allowed = raw ? allowedOrDefault(raw, slot.default, slot.env ?? slot.id) : raw;
  if (slot.provider === 'anthropic') return claudeModelFromEnv(allowed, slot.default);
  return allowed || slot.default;
}

// ── callLLM (src/lib/llm/call-llm.ts) ──────────────────────────────────────────────────────────────────────────────
// One model per provider, shared by every job; the job picks the order. LLM_CHAIN (comma list of slot ids) replaces
// the order for non-sensitive calls; a per-call `openaiModel` replaces the openai slot's model.

export const CALL_LLM_SLOTS = {
  // gpt-6-luna replaced gpt-4o-mini (shutdown 2027-01-14) on 2026-12-12: same provider, lower price (0.10/0.50 vs 0.15/0.60),
  // sent the reasoning-family shape (max_completion_tokens + reasoning_effort none) by openAiChatParams (#3231).
  openai: { id: 'openai', provider: 'openai', env: 'LLM_OPENAI_MODEL', default: 'gpt-6-luna', reasoningEffort: 'none' },
  claude: { id: 'claude', provider: 'anthropic', env: 'LLM_CLAUDE_MODEL', default: 'claude-haiku-4-5-20251001', reasoningEffort: null },
  groq70b: { id: 'groq70b', provider: 'groq', env: 'PROPOSAL_GROQ_MODEL', groq: true, default: GROQ_LARGE_MODEL, reasoningEffort: 'low' },
  groq8b: { id: 'groq8b', provider: 'groq', default: GROQ_FAST_MODEL, reasoningEffort: 'low' },
  // grok-3 retired 2026-05-15 and xAI redirected it to grok-4.3; pinned here so the slot names the model that answers.
  grok: { id: 'grok', provider: 'grok', env: 'LLM_GROK_MODEL', default: 'grok-4.3', reasoningEffort: 'none' }, // call-llm.ts sends 'none' to grok-4.3 (#3315)
} as const satisfies Record<string, ModelSlot>;

export type CallLlmSlotId = keyof typeof CALL_LLM_SLOTS;

const L = CALL_LLM_SLOTS;

// ── Briefings (src/lib/briefings/delivery/llm-router.ts) ────────────────────────────────────────────────────────────
// Env is read once, when llm-router.ts loads. The pursuit env names are historical: the OpenAI slot reads
// BRIEFING_PURSUIT_FALLBACK_MODEL and Anthropic reads BRIEFING_PURSUIT_PRIMARY_MODEL (Claude was moved behind OpenAI).
// The Claude fallbacks were Haiku 3.5 / Sonnet 4 / Opus 4 until those retired; claude-models.ts names the successors.

// The OpenAI request in llm-router.ts sends reasoning_effort 'none' to a reasoning-family model (gpt-5/6/o).
const briefingOpenAi = (env: string, model = 'gpt-6-luna'): ModelSlot => ({ id: 'openai', provider: 'openai', env, default: model, reasoningEffort: 'none' });
const briefingGroq = (env?: string): ModelSlot => ({ id: 'groq', provider: 'groq', ...(env ? { env, groq: true as const } : {}), default: GROQ_LARGE_MODEL, reasoningEffort: 'low' });
const briefingClaude = (env: string, model: string): ModelSlot => ({ id: 'anthropic', provider: 'anthropic', env, default: model, reasoningEffort: null });

// ── Ask Mindy (src/lib/chat/planner-config.ts) ──────────────────────────────────────────────────────────────────────
// Rows A1–A3 of tasks/gpt-4o-retirement-dependencies-2026-11-15.md. Planner and answer share the primary.
// 2026-12-25 (Eric): A1–A3 moved gpt-4o / gpt-4o-mini -> gpt-6-luna (shutdown 2027-01-14). With Claude on, these are what
// answers when Opus can't: over the monthly ceiling, unreadable spend, or a failed Claude call. A Production env
// override back to a retiring name is not caught by model-table.retiring.unit.test.ts (it checks defaults only).

export const ASK_MINDY_SLOTS = {
  /** A1: planner + answer primary (normal users). */
  chat: { id: 'chat', provider: 'openai', env: 'CHAT_OPENAI_MODEL', default: 'gpt-6-luna', reasoningEffort: 'none' },
  /** A2: planner + answer primary for an over-budget user when CHAT_BUDGET_DOWNGRADE=true. */
  downgrade: { id: 'downgrade', provider: 'openai', env: 'LLM_OPENAI_MODEL', default: 'gpt-6-luna', reasoningEffort: 'none' },
  /** Planner ahead of the OpenAI primary, only when CHAT_CLAUDE_ENABLED=true (and not downgraded). */
  claudePlanner: { id: 'claudePlanner', provider: 'anthropic', env: 'CHAT_CLAUDE_MODEL', default: 'claude-sonnet-5', reasoningEffort: null },
  /** A3: answer fallback when CHAT_ANSWER_FALLBACKS is unset. */
  answerFallback: { id: 'answerFallback', provider: 'openai', default: 'gpt-6-luna', reasoningEffort: 'none' },
} as const satisfies Record<string, ModelSlot>;

// ── Per-call opt-ups (route files) ──────────────────────────────────────────────────────────────────────────────────
// Low-volume, high-stakes calls that ask for a stronger OpenAI model than the job default. The callLLM ones pass the
// slot as `openaiModel` (it replaces the openai slot's model for that call; the rest of the reasoning chain is
// unchanged). Proposal chat streams OpenAI itself, then Groq, then callLLM('reasoning').
// 2026-12-25 (Eric): vault parse moved gpt-4o -> gpt-6.1-terra, like proposal chat on 2026-12-13. Bid gates and bid/no-bid
// followed on 2026-12-26 once their output lengths were measured (15 inputs each, model-output-ceilings.json).

export const CALL_SITE_SLOTS = {
  /** Vault capability-statement parse (src/app/api/app/vault/documents/parse/route.ts). */
  vaultDocParse: { id: 'vaultDocParse', provider: 'openai', default: 'gpt-6.1-terra', reasoningEffort: 'none' },
  /** Proposal bid gates (src/app/api/app/proposal/bid-gates/route.ts). */
  proposalBidGates: { id: 'proposalBidGates', provider: 'openai', default: 'gpt-6.1-terra', reasoningEffort: 'none' },
  /** Analyst bid/no-bid (src/app/api/analyst/bid-no-bid/route.ts). */
  bidNoBid: { id: 'bidNoBid', provider: 'openai', default: 'gpt-6.1-terra', reasoningEffort: 'none' },
  /**
   * Proposal chat primary (src/app/api/app/proposal/chat/route.ts); deliberately NOT CHAT_OPENAI_MODEL. gpt-4o shuts
   * down 2027-01-14: moved to gpt-6.1-terra on 2026-12-13 (scripts/eval-proposal-chat-cap.ts, 12 calls: longest output
   * 840 tokens vs the route's 4,000 ceiling, 0 ceiling hits). The route sends it max_completion_tokens + effort 'none'.
   */
  proposalChat: { id: 'proposalChat', provider: 'openai', env: 'PROPOSAL_CHAT_OPENAI_MODEL', default: 'gpt-6.1-terra', reasoningEffort: 'none' },
} as const satisfies Record<string, ModelSlot>;

const PROPOSAL_CHAT_GROQ_FAST: ModelSlot = { id: 'groqFast', provider: 'groq', default: GROQ_FAST_MODEL, reasoningEffort: 'low' };
const PROPOSAL_CHAT_GROQ_LARGE: ModelSlot = { id: 'groqLarge', provider: 'groq', default: GROQ_LARGE_MODEL, reasoningEffort: 'low' };

export const MODEL_TABLE: readonly ModelJob[] = [
  { job: 'llm.extraction', surface: 'callLLM', primary: L.openai, fallbacks: [L.groq70b, L.grok], notes: 'Bulk; never Claude. Also the chain when no job is given.' },
  { job: 'llm.drafting', surface: 'callLLM', primary: L.claude, fallbacks: [L.openai, L.groq70b, L.grok] },
  { job: 'llm.referee', surface: 'callLLM', primary: L.claude, fallbacks: [L.openai, L.groq70b] },
  { job: 'llm.reasoning', surface: 'callLLM', primary: L.openai, fallbacks: [L.claude, L.groq70b] },
  {
    job: 'briefing.daily', surface: 'briefings',
    primary: briefingOpenAi('BRIEFING_DAILY_PRIMARY_MODEL'),
    fallbacks: [briefingGroq('BRIEFING_DAILY_GROQ_MODEL'), briefingClaude('BRIEFING_DAILY_FALLBACK_MODEL', CLAUDE_FAST_MODEL)],
  },
  {
    job: 'briefing.weekly', surface: 'briefings',
    // gpt-4o-mini -> gpt-6-luna on 2026-12-12 (gpt-4o-mini shuts down 2027-01-14; the env var is unset in production).
    primary: briefingOpenAi('BRIEFING_WEEKLY_PRIMARY_MODEL', 'gpt-6-luna'),
    fallbacks: [briefingGroq('BRIEFING_WEEKLY_GROQ_MODEL'), briefingClaude('BRIEFING_WEEKLY_FALLBACK_MODEL', CLAUDE_QUALITY_MODEL)],
  },
  {
    job: 'briefing.pursuit', surface: 'briefings',
    // gpt-4o-mini -> gpt-6-luna on 2026-12-12, with weekly. Pursuit briefs are disabled; unit-level check only.
    primary: briefingOpenAi('BRIEFING_PURSUIT_FALLBACK_MODEL', 'gpt-6-luna'),
    fallbacks: [briefingGroq(), briefingClaude('BRIEFING_PURSUIT_PRIMARY_MODEL', CLAUDE_PREMIUM_MODEL)],
  },
  {
    job: 'ask-mindy.planner', surface: 'ask-mindy', primary: ASK_MINDY_SLOTS.chat, fallbacks: [],
    notes: 'claudePlanner leads when CHAT_CLAUDE_ENABLED=true; downgrade replaces the primary when over budget with CHAT_BUDGET_DOWNGRADE=true; CHAT_PLANNER_FALLBACKS adds tool-compatible fallbacks.',
  },
  {
    job: 'ask-mindy.answer', surface: 'ask-mindy', primary: ASK_MINDY_SLOTS.chat, fallbacks: [ASK_MINDY_SLOTS.answerFallback],
    notes: 'Primary follows the planner primary (downgrade included). CHAT_ANSWER_FALLBACKS replaces the fallbacks; "none" = no fallback.',
  },
  { job: 'llm.reasoning.vault-doc-parse', surface: 'callLLM', primary: CALL_SITE_SLOTS.vaultDocParse, fallbacks: [L.claude, L.groq70b], notes: 'Sensitive data: no-training providers only.' },
  { job: 'llm.reasoning.proposal-bid-gates', surface: 'callLLM', primary: CALL_SITE_SLOTS.proposalBidGates, fallbacks: [L.claude, L.groq70b] },
  { job: 'llm.reasoning.bid-no-bid', surface: 'callLLM', primary: CALL_SITE_SLOTS.bidNoBid, fallbacks: [L.claude, L.groq70b] },
  {
    job: 'proposal.chat', surface: 'proposal-chat', primary: CALL_SITE_SLOTS.proposalChat, fallbacks: [PROPOSAL_CHAT_GROQ_FAST, PROPOSAL_CHAT_GROQ_LARGE],
    notes: "Then callLLM('reasoning'). The per-user budget cap moves heavy users straight to Groq.",
  },
];

export function modelJob(job: string): ModelJob {
  const entry = MODEL_TABLE.find((j) => j.job === job);
  if (!entry) throw new Error(`model-table: unknown job ${job}`);
  return entry;
}

/** Primary then fallbacks. */
export function jobSlots(job: string): ModelSlot[] {
  const entry = modelJob(job);
  return [entry.primary, ...entry.fallbacks];
}

// ── Retirement check ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Models with an announced shutdown (OpenAI deprecations page; tasks/gpt-4o-retirement-dependencies-2026-11-15.md).
 * Data, not a switch: nothing here changes routing. Cite the provider's deprecations page when adding an entry.
 */
export const RETIRING_MODELS: Readonly<Record<string, { shutdown: string }>> = {
  'gpt-4o': { shutdown: '2027-01-14' },
  'gpt-4o-mini': { shutdown: '2027-01-14' },
  // xAI retired grok-3 on 2026-05-15 (docs.x.ai/developers/migration/may-15-retirement); requests to the slug are
  // redirected to grok-4.3 and billed at its price, so the call succeeds on a model nobody chose. Found by web
  // search on 2026-12-12; the page could not be opened from the session that added this line.
  'grok-3': { shutdown: '2026-05-15' },
};

export interface RetiringSlotRow {
  /** `COLLECTION.slot` for a named slot, `job:slotId` for a slot defined inline in one job. */
  key: string;
  provider: ModelProvider;
  /** The code default (env overrides are not applied: this reports what runs when the variable is unset). */
  model: string;
  env?: string;
  shutdown: string;
  /** MODEL_TABLE jobs that use the slot, in table order (empty for a slot only code paths reach, e.g. the downgrade). */
  jobs: string[];
}

/** Every code default (all named slots + every slot in MODEL_TABLE) still on a model in RETIRING_MODELS. */
export function retiringModelReport(): RetiringSlotRow[] {
  const named = new Map<ModelSlot, string>();
  for (const [coll, slots] of [['CALL_LLM_SLOTS', CALL_LLM_SLOTS], ['ASK_MINDY_SLOTS', ASK_MINDY_SLOTS], ['CALL_SITE_SLOTS', CALL_SITE_SLOTS]] as const) {
    for (const [name, slot] of Object.entries(slots)) named.set(slot, `${coll}.${name}`);
  }
  const rows = new Map<string, { slot: ModelSlot; jobs: string[] }>();
  for (const [slot, key] of named) rows.set(key, { slot, jobs: [] });
  for (const j of MODEL_TABLE) {
    for (const slot of [j.primary, ...j.fallbacks]) {
      const key = named.get(slot) ?? `${j.job}:${slot.id}`;
      const row = rows.get(key) ?? { slot, jobs: [] };
      if (!row.jobs.includes(j.job)) row.jobs.push(j.job);
      rows.set(key, row);
    }
  }
  return [...rows].flatMap(([key, { slot, jobs }]) => {
    const r = RETIRING_MODELS[slot.default];
    return r ? [{ key, provider: slot.provider, model: slot.default, ...(slot.env ? { env: slot.env } : {}), shutdown: r.shutdown, jobs }] : [];
  });
}
