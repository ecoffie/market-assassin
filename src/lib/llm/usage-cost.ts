/**
 * LLM usage + cost tracking (Eric: protect margin — a $149/mo user can't run a
 * $200 Claude bill). Records per-call token usage + $ cost, exposes the per-user
 * monthly spend for the budget cap, and prices are centralized here.
 *
 * Prices are approximate USD per 1M tokens (update as providers change). Source
 * of truth for the cost dashboard (#37) + the per-user cap.
 */
import { getStaffRole, INTERNAL_TEAM_EMAILS } from '@/lib/access/staff-role';
import { createClient } from '@supabase/supabase-js';

import { normalizeUsage, type TokenUsage } from './usage-normalize';
import { scheduleBudgetFailOpenAlert } from './budget-fail-open-alert';
import { isSpendHold, SPEND_RESERVATION_TTL_MS } from './spend-hold-row';
export { normalizeUsage, addUsage, type TokenUsage } from './usage-normalize';

// $ per 1M tokens: in, cached-in (cache read), out. Keyed by model substring (first match wins, so specific
// families come first). An unpriced model costs $0 here, which silently disables the per-user budget cap
// and zeroes the cost dashboard for that model, so every routable model must be listed.
// Sources:
//   OpenAI  developers.openai.com/api/docs/pricing (Standard tier, read 2026-12-04).
//   Claude  Claude API models reference (cached 2026-11-03). Cache reads are 0.1x input except Opus 5.5 /
//           Sonnet 5.5 (0.05x) and Fable 5.1 / 5.2 (0.025x); cache writes 1.25x (5m) and 2x (1h) on every model.
// `long`: a model whose whole request is billed at a higher tier once the prompt passes `over` tokens.
type Price = { match: RegExp; in: number; cachedIn: number; out: number; long?: { over: number; in: number; cachedIn: number; out: number } };
const MODEL_PRICES: Price[] = [
  { match: /gpt-6(\.\d+)?-astra/i,      in: 10.0, cachedIn: 1.00,  out: 50.0 },
  { match: /gpt-6(\.\d+)?-sol/i,        in: 2.00, cachedIn: 0.20,  out: 10.0 },
  // terra: the pricing page as relayed listed cached input at $0.05 (0.05x, unlike its 0.1x siblings). Until that
  // line is confirmed first-hand it is priced at 0.1x: over-counting is the safe direction for the budget cap (#2971).
  { match: /gpt-6(\.\d+)?-terra/i,      in: 1.00, cachedIn: 0.10,  out: 5.00 },
  { match: /gpt-6(\.\d+)?-luna/i,       in: 0.10, cachedIn: 0.01,  out: 0.50 },
  // Groq's page lists no cached price for GPT-OSS: cached input is priced as input (never under-counted).
  { match: /gpt-oss-120b/i,              in: 0.15, cachedIn: 0.15,  out: 0.60 },
  // gpt-oss-20b (Groq's replacement for the retired llama-3.1-8b-instant). Groq's page was not reachable first-hand
  // (2026-12-11); third-party listings give $0.07–0.10 in and $0.30–0.50 out. Priced at the HIGH end: over-counting
  // is the safe direction for the budget cap. Cached input priced as input, like gpt-oss-120b.
  { match: /gpt-oss-20b/i,               in: 0.10, cachedIn: 0.10,  out: 0.50 },
  // gpt-4.1-mini was priced as gpt-4o-mini here (0.15/0.60); OpenAI lists 0.40/1.60.
  { match: /gpt-4\.1-mini/i,             in: 0.40, cachedIn: 0.10,  out: 1.60 },
  { match: /gpt-4o-mini/i,               in: 0.15, cachedIn: 0.075, out: 0.60 },
  // gpt-4.1 was priced as gpt-4o here (2.50/10); OpenAI lists 2.00/8.00.
  { match: /gpt-4\.1\b/i,                in: 2.00, cachedIn: 0.50,  out: 8.00 },
  { match: /gpt-4o/i,                    in: 2.50, cachedIn: 1.25,  out: 10.0 },
  { match: /claude-fable-5-2|claude-mythos-5-2/i, in: 8.00, cachedIn: 0.20, out: 40.0 },
  { match: /claude-(fable|mythos)-5(-1)?\b/i,     in: 10.0, cachedIn: 0.25, out: 50.0 },
  // Opus 5.6 (released 2026-12-21): $4/$20 per Artificial Analysis, same as 5.5; cached read 95% off, as 5.5. Without
  // this row it matched the legacy `claude.*opus` row and logged at $15/$75.
  { match: /claude-opus-5-6/i,           in: 4.00, cachedIn: 0.20,  out: 20.0 },
  { match: /claude-opus-5-5/i,           in: 4.00, cachedIn: 0.20,  out: 20.0 },
  { match: /claude-opus-5\b/i,           in: 5.00, cachedIn: 0.50,  out: 25.0 },
  { match: /claude-opus-4-[678]/i,       in: 5.00, cachedIn: 0.50,  out: 25.0 },
  { match: /claude-sonnet-5-5/i,         in: 2.00, cachedIn: 0.10,  out: 10.0 },
  { match: /claude-sonnet-5\b/i,         in: 2.00, cachedIn: 0.20,  out: 10.0 },
  // Haiku 5.5: $0.10/$0.50 up to 100K prompt tokens, $0.50/$2.50 beyond (Claude models reference; Reviewer A on #2971).
  { match: /claude-haiku-5-5/i,          in: 0.10, cachedIn: 0.01,  out: 0.50, long: { over: 100_000, in: 0.50, cachedIn: 0.05, out: 2.50 } },
  // Haiku 4.5 (callLLM's default Claude model) was priced at Haiku 3.5's 0.80/4.00 here; it is 1.00/5.00.
  { match: /claude-haiku-4-5/i,          in: 1.00, cachedIn: 0.10,  out: 5.00 },
  { match: /claude.*opus/i,              in: 15.0, cachedIn: 1.50,  out: 75.0 },
  { match: /claude.*sonnet/i,            in: 3.00, cachedIn: 0.30,  out: 15.0 },
  { match: /claude.*haiku/i,             in: 0.80, cachedIn: 0.08,  out: 4.00 },
  // Embeddings bill input only (OpenAI pricing page, 2026-12-04).
  { match: /text-embedding-3-small/i,    in: 0.02, cachedIn: 0.02,  out: 0 },
  { match: /text-embedding-3-large/i,    in: 0.13, cachedIn: 0.13,  out: 0 },
  { match: /llama.*70b|groq.*70/i,       in: 0.59, cachedIn: 0.59,  out: 0.79 },
  { match: /llama.*8b|groq.*8/i,         in: 0.05, cachedIn: 0.05,  out: 0.08 },
  // grok-4.3, prompts up to 200K tokens (docs.x.ai/developers/models, checked 2026-12-12).
  { match: /grok-4\.3/i,                 in: 1.25, cachedIn: 0.20,  out: 2.50 },
  { match: /grok/i,                      in: 2.00, cachedIn: 2.00,  out: 10.0 },
];

/** True when the model has a price here. An unpriced model's cost is UNKNOWN, logged as NULL, never $0. */
export function isPriced(model: string | undefined): boolean {
  return !!model && MODEL_PRICES.some((p) => p.match.test(model));
}

/**
 * Perplexity bills tokens plus a per-request search fee, and its current Sonar rates are not on a page we could
 * verify (2026-12-04). Its response can carry the provider's own charge (`usage.cost.total_cost`); use that when
 * present, else the cost stays unknown (NULL). Never priced from a guessed rate.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function perplexityReportedCost(usage: any): number | undefined {
  const v = usage?.cost?.total_cost;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** One Perplexity call → its usage-log fields (tokens, request count, provider-reported cost when given). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function perplexityUsageFields(usage: any): { usage?: object; costUsd?: number; billedUnits: number; billedUnit: string } {
  const costUsd = perplexityReportedCost(usage);
  return { usage: usage ?? undefined, ...(costUsd != null ? { costUsd } : {}), billedUnits: 1, billedUnit: 'request' };
}

/** whisper-1: $0.006 per minute of audio (OpenAI pricing page, 2026-12-04). */
export const WHISPER_USD_PER_MINUTE = 0.006;
export function whisperCost(audioSeconds: number): number {
  return Number(((audioSeconds / 60) * WHISPER_USD_PER_MINUTE).toFixed(5));
}

/**
 * The $ cost of a call from its model + normalized usage. Cache reads are billed at the cache-read price,
 * cache writes at 1.25x (5-minute) or 2x (1-hour) input, the rest of the prompt at the input price, and all
 * output (reasoning included: it is inside completion_tokens) at the output price.
 */
export function costOf(model: string | undefined, usage: TokenUsage | undefined): number {
  if (!model || !usage) return 0;
  const base = MODEL_PRICES.find(p => p.match.test(model));
  if (!base) return 0;
  const prompt = usage.prompt_tokens || 0;
  const price = base.long && prompt > base.long.over ? base.long : base;
  const read = Math.min(usage.cached_input_tokens || 0, prompt);
  const write = Math.min(usage.cache_write_tokens || 0, prompt - read);
  const write1h = Math.min(usage.cache_write_1h_tokens || 0, write);
  const plain = prompt - read - write;
  const pIn = (plain * price.in + read * price.cachedIn + (write - write1h) * price.in * 1.25 + write1h * price.in * 2) / 1e6;
  const pOut = (usage.completion_tokens || 0) / 1e6 * price.out;
  return Number((pIn + pOut).toFixed(5));
}

/** True when the usage reports at least one prompt or completion token. Zero tokens means nothing was measured. */
export function hasTokens(u: TokenUsage | undefined): u is TokenUsage {
  return !!u && ((u.prompt_tokens || 0) + (u.completion_tokens || 0)) > 0;
}

function sb() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
}

/**
 * One row that sums several model requests (a research loop) is priced request by request when every request's usage
 * is known: a long-context tier (Haiku 5.5 above 100,000 prompt tokens) bills each request by its own size, so pricing
 * the sum as one request overcharged a loop of mid-sized requests (2 x 60k prompts logged at the 120k long rate, 5x).
 * Undefined (the summed price is used, as before) when the list is missing or empty, or any entry is null, empty or
 * unrecognised (no tokens).
 */
function perRequestCost(model: string, requests: RecordLlmUsageParams['requests']): number | undefined {
  if (!requests || !requests.length) return undefined;
  // Normalize first: an empty or unrecognised entry has no tokens, which is unknown usage, never a $0 request.
  const us = requests.map((r) => (r ? normalizeUsage(r) ?? undefined : undefined));
  if (!us.every((u) => hasTokens(u))) return undefined;
  return Number(us.reduce((sum, u) => sum + costOf(model, u), 0).toFixed(5));
}

/** The usage row, legacy columns first. Exported for tests. */
export function usageRow(params: RecordLlmUsageParams): { legacy: Record<string, unknown>; extended: Record<string, unknown> } {
  // Normalized here too, so a caller that passes a provider's raw usage object still logs it correctly.
  const u = normalizeUsage(params.usage);
  // A provider-reported or per-unit cost wins; else the token price. Unknown is NULL, never $0: an unpriced model,
  // missing usage, and a zero-token usage object all log NULL because nothing was measured.
  const cost = params.costUsd != null && Number.isFinite(params.costUsd) && params.costUsd >= 0 ? Number(params.costUsd.toFixed(5))
    : isPriced(params.model) && hasTokens(u) ? (perRequestCost(params.model!, params.requests) ?? costOf(params.model, u)) : null;
  const legacy = {
    user_email: params.userEmail || null,
    tool: params.tool,
    job: params.job || null,
    provider: params.provider || null,
    model: params.model || null,
    prompt_tokens: u?.prompt_tokens || 0,
    completion_tokens: u?.completion_tokens || 0,
    cost_usd: cost,
  };
  // New columns (20261204_llm_usage_cache_reasoning_tokens.sql). null = the provider did not report it.
  const extended: Record<string, unknown> = {
    ...legacy,
    cached_input_tokens: u?.cached_input_tokens ?? null,
    cache_write_tokens: u?.cache_write_tokens ?? null,
    reasoning_tokens: u?.reasoning_tokens ?? null,
    billed_units: params.billedUnits ?? null,
    billed_unit: params.billedUnit ?? null,
  };
  // Eval columns (20261220_llm_usage_eval_fixture.sql): only included on eval calls so normal chat rows never hit
  // missing-column fallback before the migration is applied.
  if (params.fixtureId !== undefined || params.evalPass !== undefined) {
    extended.fixture_id = params.fixtureId ?? null;
    extended.eval_pass = params.evalPass ?? null;
  }
  return { legacy, extended };
}

export type RecordLlmUsageParams = {
  userEmail?: string | null;
  tool: string;
  job?: string;
  provider?: string;
  model?: string;
  /** Normalized usage, or a provider's raw usage object (normalizeUsage detects OpenAI vs Anthropic). */
  usage?: TokenUsage | object;
  /** For calls not billed per token (Whisper per minute, Perplexity per request): the computed $ cost. */
  costUsd?: number;
  /** When `usage` sums several model requests: each request's own usage (null = unknown), priced one by one. */
  requests?: ReadonlyArray<TokenUsage | object | null>;
  /** The non-token billing quantity and its unit, e.g. 42.5 'audio_second' or 1 'request'. */
  billedUnits?: number;
  billedUnit?: string;
  /** Frozen eval fixture id (notice_verify, etc.), stored on the same llm_usage_log row as cost_usd. */
  fixtureId?: string | null;
  /** Deterministic checker pass/fail for an eval call, stored on the same llm_usage_log row. */
  evalPass?: boolean | null;
};

/** A PostgREST error that means "this column is not in the table yet" (the migration is not applied). */
function isMissingColumn(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return err.code === 'PGRST204' || err.code === '42703' || /column .* (does not exist|of relation)|could not find the '.*' column/i.test(err.message || '');
}

/**
 * Log one LLM call's usage + cost. Never throws; resolves true when the row was saved WITH a known cost, false when it
 * was not saved or its cost is unknown (NULL, or a per-request list with an unknown entry) (callers that only log may ignore it; the spending hold waits on it,
 * spend-ceiling.ts `createTurnCosts`, and stays in place on false).
 * Until the column migration is applied, the extended row is refused as a missing column and the legacy row
 * is written instead, so logging never stops and cost_usd is correct either way.
 */
export async function recordLlmUsage(params: RecordLlmUsageParams, db: () => ReturnType<typeof sb> = sb): Promise<boolean> {
  try {
    const { legacy, extended } = usageRow(params);
    // A row saved with an unknown (NULL) cost does not account for the call: the spending hold must not be released
    // on it (a billed answer cut off mid-stream logs NULL and would otherwise add $0 to the month). Neither does a
    // row whose per-request list has an unknown entry (a research loop that lost a request): its measured cost is
    // saved, but the lost request's is not in it.
    const priced = legacy.cost_usd !== null && !(params.requests?.some((r) => r == null));
    const client = db();
    const r = await client.from('llm_usage_log').insert(extended);
    if (!r?.error) return priced;
    if (!isMissingColumn(r.error)) return false;
    if ('fixture_id' in extended || 'eval_pass' in extended) {
      const withoutEval = { ...extended };
      delete withoutEval.fixture_id;
      delete withoutEval.eval_pass;
      const r2 = await client.from('llm_usage_log').insert(withoutEval);
      if (!r2?.error) return priced;
      if (!isMissingColumn(r2.error)) return false;
    }
    const r3 = await client.from('llm_usage_log').insert(legacy);
    return !r3?.error && priced;
  } catch { /* telemetry must never break the request */
    return false;
  }
}

/** Rows per page when summing usage (PostgREST caps a response at 1,000 rows). */
export const SPEND_PAGE_ROWS = 1000;
/** Pages read at most (a runaway account still gets a bounded read). */
export const SPEND_MAX_PAGES = 50;

/**
 * Current-month LLM spend for a user, with whether every row was read. Every row of the month is summed: the read is
 * paged, because a single PostgREST response stops at 1,000 rows and a heavy user's spend was under-counted
 * (2026-11-25). `complete: false` means a page failed (or the page bound was hit): `usd` is then only what was read,
 * a LOWER BOUND, never the month's spend (Reviewer B on #2971: it used to return that partial sum, or 0 on a throw,
 * as if it were the total). NULL cost_usd rows (unpriced models) add nothing: their cost is unknown, not $0.
 */
export async function readMonthSpend(userEmail: string, db: () => ReturnType<typeof sb> = sb): Promise<{ usd: number; complete: boolean }> {
  let usd = 0;
  try {
    const start = new Date();
    const monthStart = `${start.getUTCFullYear()}-${String(start.getUTCMonth() + 1).padStart(2, '0')}-01T00:00:00.000Z`;
    // A spending hold counts only while live: an expired one (its turn's cost row never landed) stops counting, as in
    // spend-reservation.ts, even before the account's next question zeroes it.
    const liveSince = start.getTime() - SPEND_RESERVATION_TTL_MS;
    for (let page = 0; page < SPEND_MAX_PAGES; page++) {
      const from = page * SPEND_PAGE_ROWS;
      const { data, error } = await db()
        .from('llm_usage_log')
        .select('cost_usd, tool, created_at')
        .eq('user_email', userEmail)
        .gte('created_at', monthStart)
        .order('created_at', { ascending: true })
        .range(from, from + SPEND_PAGE_ROWS - 1);
      if (error) return { usd, complete: false };
      const rows = (data || []) as Array<{ cost_usd?: number | string | null; tool?: string | null; created_at?: string | null }>;
      const counted = rows.filter((r) => !isSpendHold(r) || Date.parse(String(r.created_at)) >= liveSince);
      usd += counted.reduce((sum, r) => sum + (Number(r.cost_usd) || 0), 0); // zero-ok: a NULL cost is unpriced (unknown) and adds nothing to a sum
      if (rows.length < SPEND_PAGE_ROWS) return { usd, complete: true };
    }
    return { usd, complete: false }; // page bound hit: more rows may exist
  } catch {
    return { usd, complete: false };
  }
}

/** Current-month LLM spend ($), or null when it could not be read in full (unknown, never a partial sum or 0). */
export async function getUserMonthSpend(userEmail: string, db: () => ReturnType<typeof sb> = sb): Promise<number | null> {
  const r = await readMonthSpend(userEmail, db);
  return r.complete ? r.usd : null;
}

// Per-user monthly compute budget on the $149 plan. A user at this much LLM cost
// is eating the margin — past it we downgrade them to the cheap model (never a
// hard "you can't use Mindy" — that's worse than the cost).
export const USER_MONTHLY_LLM_BUDGET_USD = Number(process.env.USER_MONTHLY_LLM_BUDGET_USD || 15);

/** Is the user over their monthly LLM budget? (→ force the cheapest model.) */
export async function isUserOverBudget(userEmail?: string | null): Promise<boolean> {
  if (!userEmail) return false;
  // Admin, staff and the internal team are never held to the monthly dollar limit (Eric, 2026-11-25).
  const e = userEmail.trim().toLowerCase();
  if (getStaffRole(e) !== 'none' || INTERNAL_TEAM_EMAILS.has(e)) return false;
  const { usd, complete } = await readMonthSpend(userEmail);
  // What was read is a lower bound: past the budget is over, read in full or not.
  if (usd >= USER_MONTHLY_LLM_BUDGET_USD) return true;
  // Unknown spend FAILS OPEN, by policy: a telemetry read must never downgrade a customer. It is deliberate and
  // logged, not a silent 0.
  if (!complete) {
    console.warn('[llm-budget] month spend unreadable; budget cap not applied (fail-open)');
    // Counted + a rate-limited ops alert, so a cap that stops working is noticed (Reviewer A on #2975). Never awaited.
    // Scheduled synchronously inside the request with after() (scheduleBudgetFailOpenAlert), so the platform does not
    // freeze the work once the response is sent.
    scheduleBudgetFailOpenAlert();
  }
  return false;
}
