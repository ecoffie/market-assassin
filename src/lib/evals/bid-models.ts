/**
 * Pure parts of scripts/eval-bid-models.mts (GPT-4o retirement, slots 6-7: CALL_SITE_SLOTS.proposalBidGates and
 * CALL_SITE_SLOTS.bidNoBid). No I/O here, so every rule the script relies on is unit-tested.
 *
 * The #3276 eval failed three ways this module guards against:
 *  - it passed an empty `{}` company profile, so every bid/no-bid score was "NAICS not set" noise (gpt-4o said skip on
 *    15/15). A profile with no NAICS, business type, set-aside or agency is refused (exit 2), never sent.
 *  - its agreement baseline was the first model that answered in each row, so a gpt-4o failure silently made terra
 *    its own baseline. The baseline is always models[0]; a row it failed is not compared.
 *  - it had no output-length measurement. #3331 (model-table.params.unit.test.ts) needs each slot's LONGEST output
 *    against the ceiling the request sends. Unknown is never zero: a call with no usage, a failed call or a call cut
 *    off at the ceiling makes the longest output unknown, never the max of the rest.
 */
import { providerServesModel } from '@/lib/llm/model-makers';

export interface BidModelArgs { n: number; models: string[]; out: string | null }

export const DEFAULT_MODELS = ['gpt-4o', 'gpt-6.1-terra'];

/** Parse argv (after the script path). Refuses rather than guessing, before any paid call. */
export function parseBidModelArgs(argv: readonly string[]): BidModelArgs | { error: string } {
  const known = new Set(['--n', '--models', '--out']);
  for (let i = 0; i < argv.length; i += 2) {
    if (!known.has(argv[i])) return { error: `unknown argument ${argv[i]} (takes --n, --models, --out)` };
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) return { error: `${argv[i]} needs a value` };
  }
  const at = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const nRaw = at('--n') ?? '15';
  const n = Number(nRaw);
  if (!/^\d+$/.test(nRaw) || n < 1 || n > 60) return { error: `--n must be a whole number from 1 to 60 (got ${nRaw})` };
  const models = (at('--models') ?? DEFAULT_MODELS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  if (!models.length) return { error: '--models is empty' };
  if (new Set(models).size !== models.length) return { error: '--models lists a model twice' };
  const notOpenAi = models.filter((m) => !providerServesModel('openai', m));
  if (notOpenAi.length) return { error: `OpenAI only: ${notOpenAi.join(', ')} is not an OpenAI model` };
  return { n, models, out: at('--out') ?? null };
}

/** The profile columns the bid/no-bid route reads (user_notification_settings). */
export interface EvalProfile {
  naics_codes?: string[] | null;
  business_type?: string | null;
  set_aside_preferences?: string[] | null;
  agencies?: string[] | null;
}

/** Which profile fields carry a value (names only, never the values). */
export function filledProfileFields(p: EvalProfile | null | undefined): string[] {
  if (!p) return [];
  const has = (v: unknown) => (Array.isArray(v) ? v.some((x) => typeof x === 'string' && x.trim() !== '') : typeof v === 'string' && v.trim() !== '');
  return (['naics_codes', 'business_type', 'set_aside_preferences', 'agencies'] as const).filter((k) => has(p[k]));
}

/**
 * The first listed account whose profile can personalize the prompt, as its 1-based label index, or a refusal.
 * A profile without NAICS codes is refused too: the prompt's main rule ("NAICS doesn't match -> drop 30") then fires on
 * every opportunity, which is the #3276 failure again.
 */
export function pickEvalProfile(accounts: readonly string[], rows: ReadonlyArray<EvalProfile & { user_email?: string | null }>):
  { index: number; profile: EvalProfile; fields: string[] } | { error: string } {
  for (const [i, email] of accounts.entries()) {
    const row = rows.find((r) => (r.user_email ?? '').toLowerCase() === email.toLowerCase());
    const fields = filledProfileFields(row);
    if (row && fields.includes('naics_codes')) return { index: i + 1, profile: row, fields };
  }
  return { error: `none of the ${accounts.length} listed account(s) has a company profile with NAICS codes (user_notification_settings); refusing to run with an empty profile` };
}

/** One OpenAI request as it went over the wire, and what came back. */
export interface CallRecord {
  model: string | null;
  /** max_completion_tokens (GPT-5/6/o: callLLM sends twice the route's maxTokens) or max_tokens (gpt-4o). */
  ceiling: number | null;
  completionTokens: number | null;
  finish: string | null;
  failed: boolean;
}

/** Build a CallRecord from the request body and the parsed response (null when the request failed or was not JSON). */
export function callRecord(reqBody: unknown, status: number, res: unknown): CallRecord {
  const b = (reqBody ?? {}) as Record<string, unknown>;
  const ceil = typeof b.max_completion_tokens === 'number' ? b.max_completion_tokens : typeof b.max_tokens === 'number' ? b.max_tokens : null;
  const r = (res ?? {}) as { usage?: { completion_tokens?: unknown }; choices?: Array<{ finish_reason?: unknown }> };
  const ok = status >= 200 && status < 300 && res !== null;
  return {
    model: typeof b.model === 'string' ? b.model : null,
    ceiling: ceil,
    completionTokens: ok && typeof r.usage?.completion_tokens === 'number' ? r.usage.completion_tokens : null,
    finish: ok && typeof r.choices?.[0]?.finish_reason === 'string' ? r.choices[0].finish_reason : null,
    failed: !ok,
  };
}

/**
 * The `longest output` line for one task and model, and whether it is a clean measurement (every call reported usage,
 * none failed, none stopped at the ceiling, longest <= ceiling). `routeMaxTokens` is what the route passes to callLLM.
 */
export function longestOutput(calls: readonly CallRecord[], routeMaxTokens: number): { line: string; ok: boolean; longest: number | null; ceiling: number | null } {
  const ceilings = [...new Set(calls.map((c) => c.ceiling).filter((c): c is number => c !== null))];
  const ceiling = ceilings.length === 1 && calls.every((c) => c.ceiling !== null) ? ceilings[0] : null;
  const ceilText = ceiling === null
    ? `ceiling unknown${ceilings.length ? ` (sent ${ceilings.join(', ')})` : ''}`
    : `ceiling ${ceiling}${ceiling !== routeMaxTokens ? ` (route maxTokens ${routeMaxTokens}; callLLM sends ${ceiling})` : ''}`;
  if (!calls.length) return { line: `longest output: unknown (0 calls); ${ceilText}`, ok: false, longest: null, ceiling };
  const hit = calls.filter((c) => c.finish === 'length').length;
  if (hit) return { line: `longest output: unknown (${hit}/${calls.length} call(s) HIT CEILING: true longest >= the ceiling); ${ceilText}`, ok: false, longest: null, ceiling };
  const measured = calls.filter((c) => !c.failed && c.completionTokens !== null);
  if (measured.length !== calls.length) {
    return { line: `longest output: unknown (${measured.length}/${calls.length} calls reported usage; ${calls.filter((c) => c.failed).length} failed); ${ceilText}`, ok: false, longest: null, ceiling };
  }
  const longest = Math.max(...measured.map((c) => c.completionTokens as number));
  return {
    line: `longest output: ${longest} tokens over ${calls.length} call(s); ${ceilText}`,
    ok: ceiling !== null && longest <= ceiling,
    longest,
    ceiling,
  };
}

export interface Verdict { recommendation: string; score: number }

/**
 * Agreement with the baseline model (models[0]) over rows where BOTH produced a valid verdict. A row the baseline
 * failed is skipped (reported as `compared`), never re-based on another model.
 */
export function agreementWithBaseline(rows: ReadonlyArray<Record<string, Verdict | null>>, baseline: string, model: string):
  { compared: number; same: number; meanAbsScoreDiff: number | null } {
  let compared = 0;
  let same = 0;
  let diff = 0;
  for (const row of rows) {
    const b = row[baseline];
    const m = row[model];
    if (!b || !m) continue;
    compared += 1;
    if (b.recommendation === m.recommendation) same += 1;
    diff += Math.abs(m.score - b.score);
  }
  return { compared, same, meanAbsScoreDiff: compared ? diff / compared : null };
}

/** The bid-gates route's parse: strip code fences, JSON.parse, `gates` must be an array. null = invalid output. */
export function parseGates(text: string): unknown[] | null {
  try {
    const parsed = JSON.parse(text.replace(/```json\n?|```\n?/g, '').trim()) as { gates?: unknown };
    return Array.isArray(parsed?.gates) ? parsed.gates : null;
  } catch {
    return null;
  }
}
