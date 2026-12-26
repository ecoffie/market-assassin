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
import { claudeShortCallParams } from '@/lib/llm/claude-models';
import { isAbsolute, relative, resolve } from 'node:path';
import { providerServesModel } from '@/lib/llm/model-makers';
import { sameModel } from '@/lib/llm/effective-model-report';

export interface BidModelArgs { n: number; models: string[]; out: string | null; packet: string | null; gold: string | null }

/** gpt-4o: the "no worse than today" floor. gpt-6.1-terra: the slot candidate. claude-opus-5-5: the ceiling arm. */
export const DEFAULT_MODELS = ['gpt-4o', 'gpt-6.1-terra', 'claude-opus-5-5'];
/** Today's production model on slots 6-7: the floor a candidate must not fall below, never the answer key. */
export const FLOOR_MODEL = 'gpt-4o';

/** An Anthropic model is the reference (ceiling) arm: a measure of what is achievable, never a slot candidate. */
export function armOf(model: string): 'reference' | 'floor' | 'candidate' {
  if (providerServesModel('anthropic', model)) return 'reference';
  return model === FLOOR_MODEL ? 'floor' : 'candidate';
}

/** The model as printed in the report, with its arm. */
export function armLabel(model: string): string {
  const arm = armOf(model);
  return arm === 'reference' ? `${model} [reference (ceiling)]` : arm === 'floor' ? `${model} [floor: today]` : `${model} [candidate]`;
}

/** Parse argv (after the script path). Refuses rather than guessing, before any paid call. */
export function parseBidModelArgs(argv: readonly string[]): BidModelArgs | { error: string } {
  const known = new Set(['--n', '--models', '--out', '--packet', '--gold']);
  for (let i = 0; i < argv.length; i += 2) {
    if (!known.has(argv[i])) return { error: `unknown argument ${argv[i]} (takes --n, --models, --out, --packet, --gold)` };
    if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) return { error: `${argv[i]} needs a value` };
  }
  const at = (k: string) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const nRaw = at('--n') ?? '15';
  const n = Number(nRaw);
  if (!/^\d+$/.test(nRaw) || n < 1 || n > 60) return { error: `--n must be a whole number from 1 to 60 (got ${nRaw})` };
  const models = (at('--models') ?? DEFAULT_MODELS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
  if (!models.length) return { error: '--models is empty' };
  if (new Set(models).size !== models.length) return { error: '--models lists a model twice' };
  const neither = models.filter((m) => !providerServesModel('openai', m) && !providerServesModel('anthropic', m));
  if (neither.length) return { error: `OpenAI candidates or one Anthropic reference only: ${neither.join(', ')} is neither` };
  const refs = models.filter((m) => armOf(m) === 'reference');
  if (refs.length > 1) return { error: `one reference (ceiling) arm at most: ${refs.join(', ')}` };
  return { n, models, out: at('--out') ?? null, packet: at('--packet') ?? null, gold: at('--gold') ?? null };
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

/**
 * Build a CallRecord from the request body and the parsed response (null when the request failed or was not JSON).
 * The model is the one the RESPONSE names, never the one requested, so a provider-side alias or reroute is seen
 * (as anthropicCallRecord does); a response that names no model records null.
 */
export function callRecord(reqBody: unknown, status: number, res: unknown): CallRecord {
  const b = (reqBody ?? {}) as Record<string, unknown>;
  const ceil = typeof b.max_completion_tokens === 'number' ? b.max_completion_tokens : typeof b.max_tokens === 'number' ? b.max_tokens : null;
  const r = (res ?? {}) as { model?: unknown; usage?: { completion_tokens?: unknown }; choices?: Array<{ finish_reason?: unknown }> };
  const ok = status >= 200 && status < 300 && res !== null;
  return {
    model: typeof r.model === 'string' ? r.model : null,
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

// ── Reference (ceiling) arm: an Anthropic model, called the way callLLM's Claude path calls it ──

/**
 * The Messages API body for the reference arm: the route's system message, prompt and maxTokens, with the JSON
 * instruction callLLM's Claude path appends to a json call (Anthropic has no response_format). `temperature` is sent
 * only where callLLM's Claude path sends it: new-generation Claude (Opus 5.5 included) rejects any non-default value
 * with a 400, so the route's temperature cannot be sent to it and the body says so by leaving it out.
 */
export function anthropicBody(model: string, system: string, user: string, call: { maxTokens: number; temperature: number }) {
  const acceptsTemperature = /haiku-4-5|sonnet-4-|opus-4-[0-5]|claude-3/i.test(model);
  return {
    model,
    // The repo's shape for a short Claude 5.x call (claude-models.ts): the answer budget plus thinking headroom, low
    // effort. Without the headroom a 5.x model's default thinking eats the 1200-token budget and the CEILING arm is cut
    // off, which would understate the ceiling and flatter every candidate's "% of ceiling".
    ...claudeShortCallParams(model, call.maxTokens),
    system,
    messages: [{ role: 'user' as const, content: `${user}\n\nRespond with ONLY valid JSON.` }],
    ...(acceptsTemperature ? { temperature: call.temperature } : {}),
  };
}

/**
 * A CallRecord from a Messages API response. The model is the one the RESPONSE names (never the one requested), so a
 * reroute is seen. `max_tokens` maps to finish 'length' (a cut-off answer); a refusal is a failed call.
 */
export function anthropicCallRecord(body: { max_tokens: number }, res: { model?: unknown; stop_reason?: unknown; usage?: { output_tokens?: unknown } } | null): CallRecord {
  if (!res) return { model: null, ceiling: body.max_tokens, completionTokens: null, finish: null, failed: true };
  const stop = typeof res.stop_reason === 'string' ? res.stop_reason : null;
  return {
    model: typeof res.model === 'string' ? res.model : null,
    ceiling: body.max_tokens,
    completionTokens: typeof res.usage?.output_tokens === 'number' ? res.usage.output_tokens : null,
    finish: stop === 'max_tokens' ? 'length' : stop,
    failed: stop === 'refusal',
  };
}

/** The text blocks of a Messages API response, joined (thinking blocks are not the answer). */
export function anthropicText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content.filter((b) => b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
}

// ── Review packet: models blinded per input ──

/** A per-input blinding: label (A, B, C, ...) -> model, in a random order. The packet shows labels only. */
export function blindLabels(models: readonly string[], rng: () => number = Math.random): Record<string, string> {
  const order = [...models];
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return Object.fromEntries(order.map((m, i) => [String.fromCharCode(65 + i), m]));
}

export type EvalTask = 'gates' | 'bid';

/** One input in the packet. `outputs` is keyed by MODEL; the packet renders it by blinded label only. */
export interface PacketInput { id: string; task: EvalTask; summary: string; outputs: Record<string, unknown> }

const render = (v: unknown) => (v === null || v === undefined ? '(no output: the call failed)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2));

/**
 * The review packet (markdown): per input, its summary and each model's output under a blinded label, then a gold
 * template to fill in. The model names never appear in it; `blinding` (input id -> label -> model) belongs in the
 * output JSON only.
 */
export function buildReviewPacket(inputs: readonly PacketInput[], blinding: Readonly<Record<string, Record<string, string>>>, header: string): string {
  const out: string[] = ['# Bid models review packet', '', header, '',
    'Record YOUR verdict per input, not which output you prefer: for a bid/no-bid input the right recommendation',
    '(pursue | watch | skip) for this company; for a bid gates input the REAL gating requirements as short phrases.',
    'The outputs are blinded: labels are shuffled per input. Fill in the template at the end and save it OUTSIDE the repo.', ''];
  for (const inp of inputs) {
    out.push(`## ${inp.id}`, '', `Task: ${inp.task === 'gates' ? 'bid gates (GO/NO-GO eliminators in the solicitation)' : 'bid/no-bid (pursue / watch / skip)'}`, '', inp.summary, '');
    for (const [label, model] of Object.entries(blinding[inp.id] ?? {})) {
      out.push(`### Output ${label}`, '', '```', render(inp.outputs[model]), '```', '');
    }
  }
  const template = Object.fromEntries(inputs.map((i) => [i.id, i.task === 'gates' ? { gates: ['<real gate, short phrase>'] } : { recommendation: '<pursue|watch|skip>' }]));
  out.push('## Gold template', '', 'Delete an entry you cannot judge (it is then ungraded, never right or wrong).', '', '```json', JSON.stringify(template, null, 2), '```', '');
  return out.join('\n');
}

// ── Gold: Eric's verdicts, validated at the boundary ──

export const RECOMMENDATIONS = ['pursue', 'watch', 'skip'] as const;
export type Recommendation = typeof RECOMMENDATIONS[number];
export interface GoldEntry { recommendation?: Recommendation; gates?: string[]; note?: string }
export type Gold = Record<string, GoldEntry>;

/**
 * Validate a parsed gold file: { "<bid|gates>:<id>": { recommendation?, gates?, note? } }. Anything else is refused
 * (the script exits 2): an unknown recommendation value, a misspelled key, a gate that is not a non-empty string.
 */
export function parseGold(raw: unknown): { gold: Gold } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'gold must be a JSON object keyed by input id' };
  const gold: Gold = {};
  for (const [id, e] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^(bid|gates):\S+$/.test(id)) return { error: `gold id ${JSON.stringify(id)}: must be bid:<notice_id> or gates:<document id>` };
    if (!e || typeof e !== 'object' || Array.isArray(e)) return { error: `gold ${id}: must be an object` };
    const entry = e as Record<string, unknown>;
    const unknownKeys = Object.keys(entry).filter((k) => !['recommendation', 'gates', 'note'].includes(k));
    if (unknownKeys.length) return { error: `gold ${id}: unknown key(s) ${unknownKeys.join(', ')} (takes recommendation, gates, note)` };
    const out: GoldEntry = {};
    if ('recommendation' in entry) {
      if (!RECOMMENDATIONS.includes(entry.recommendation as Recommendation)) return { error: `gold ${id}: recommendation ${JSON.stringify(entry.recommendation)} is not pursue, watch or skip` };
      out.recommendation = entry.recommendation as Recommendation;
    }
    if ('gates' in entry) {
      if (!Array.isArray(entry.gates) || entry.gates.some((g) => typeof g !== 'string' || !g.trim())) return { error: `gold ${id}: gates must be an array of non-empty strings` };
      out.gates = entry.gates as string[];
    }
    if (id.startsWith('bid:') && !out.recommendation) return { error: `gold ${id}: a bid input needs a recommendation` };
    if (id.startsWith('gates:') && !out.gates) return { error: `gold ${id}: a gates input needs gates (use [] for "no real gate")` };
    if ('note' in entry) out.note = String(entry.note);
    gold[id] = out;
  }
  return { gold };
}

// ── Scoring against gold ──

const STOPWORDS = new Set(['a', 'an', 'the', 'of', 'and', 'or', 'to', 'for', 'in', 'on', 'at', 'by', 'with', 'must', 'be', 'is', 'are', 'have', 'has', 'level']);

/** The keywords of a gold gate phrase: lower-case words, stopwords dropped. */
export function gateKeywords(phrase: string): string[] {
  return phrase.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !STOPWORDS.has(w));
}

/** The searchable text of a returned gate: a string, or the string fields of the route's {question, detail, source}. */
export function gateText(g: unknown): string {
  if (typeof g === 'string') return g.toLowerCase();
  if (g && typeof g === 'object') return Object.values(g as Record<string, unknown>).filter((v) => typeof v === 'string').join(' ').toLowerCase();
  return '';
}

/**
 * A returned gate matches a gold phrase when it carries every keyword of the phrase (case-insensitive), matched as
 * whole tokens: a number must equal a token exactly (gold "3 projects" never matches "30 projects"); a word may match
 * a token that starts with it, so "certification" still finds "certifications".
 */
export function gateMatches(goldPhrase: string, returned: unknown): boolean {
  const kws = gateKeywords(goldPhrase);
  const tokens = gateText(returned).split(/[^a-z0-9]+/).filter(Boolean);
  const has = (k: string) => (/^\d+$/.test(k) ? tokens.includes(k) : tokens.some((t) => t === k || t.startsWith(k)));
  return kws.length > 0 && kws.every(has);
}

export interface GateScore { graded: number; ungraded: number; goldTotal: number; found: number; recall: number | null; returned: number; invented: number }
export interface RecScore { graded: number; ungraded: number; correct: number; accuracy: number | null }

/**
 * Gates per model vs gold over the inputs. An input with no gold gates entry is UNGRADED (never right or wrong). On
 * a graded input a failed or invalid output (null) found nothing. recall = gold gates found / gold gates; invented =
 * returned gates that match no gold gate.
 */
export function scoreGates(rows: ReadonlyArray<{ id: string; byModel: Record<string, unknown[] | null | undefined> }>, gold: Gold, model: string): GateScore {
  const s = { graded: 0, ungraded: 0, goldTotal: 0, found: 0, returned: 0, invented: 0 };
  for (const r of rows) {
    const g = gold[r.id]?.gates;
    if (!g) { s.ungraded += 1; continue; }
    s.graded += 1;
    s.goldTotal += g.length;
    const got = r.byModel[model] ?? [];
    s.found += g.filter((p) => got.some((x) => gateMatches(p, x))).length;
    s.returned += got.length;
    s.invented += got.filter((x) => !g.some((p) => gateMatches(p, x))).length;
  }
  return { ...s, recall: s.goldTotal ? s.found / s.goldTotal : null };
}

/** Recommendation accuracy vs gold. No gold entry = ungraded; a failed output (null) on a graded input is wrong. */
export function scoreRecommendations(rows: ReadonlyArray<{ id: string; byModel: Record<string, string | null | undefined> }>, gold: Gold, model: string): RecScore {
  let graded = 0; let ungraded = 0; let correct = 0;
  for (const r of rows) {
    const g = gold[r.id]?.recommendation;
    if (!g) { ungraded += 1; continue; }
    graded += 1;
    if (r.byModel[model] === g) correct += 1;
  }
  return { graded, ungraded, correct, accuracy: graded ? correct / graded : null };
}

/** Candidate score as a share of the reference (ceiling) arm's. Unknown on either side, or a zero reference: unknown. */
export function pctOfCeiling(candidate: number | null, reference: number | null): number | null {
  if (candidate === null || reference === null || reference === 0) return null;
  return candidate / reference;
}

/** True when `path` resolves inside `dir` (the repo is public: packets and gold stay outside it). */
export function isInside(path: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The wire record of one OpenAI-arm call: failed unless the response names the requested model (or a dated snapshot). */
export function openAiArmRecord(requested: string, observed: readonly CallRecord[], textOk: boolean): CallRecord {
  const o = observed.length === 1 ? observed[0] : null;
  if (o && o.model !== null && sameModel(o.model, requested)) return { ...o, failed: o.failed || !textOk && o.finish !== 'length' };
  return { model: o?.model ?? null, ceiling: o?.ceiling ?? null, completionTokens: o?.completionTokens ?? null, finish: o?.finish ?? null, failed: true };
}
