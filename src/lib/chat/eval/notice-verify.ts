/**
 * Notice verify (skill: .cursor/skills/notice-verify/SKILL.md; procedure and frozen cases: docs/benchmarks/notice-verify/README.md):
 * the ONE deterministic quote-and-refusal checker, run BEFORE any model judge. Ask Mindy, extraction, a compliance
 * matrix, a draft and a model bake-off all use this prompt, the same frozen fixtures and this checker; the caller
 * passes the job name and the prompt and the checker never see it.
 *
 * Wired in strict order:
 *   1. Freeze one notice as JSON; every `must_quote` string must appear in `notice_text` (after the same whitespace and
 *      quote-mark normalization the checker uses), else the run does not count.
 *   2. Send the short prompt with only `notice_text` pasted in (no headings, sample matrix, persona, or appended misses).
 *   3. Run `checkAnswer` before any secondary model judge; a judge never votes on a quote and never runs on a checker fail.
 *   4. Repeated inventions across 2+ distinct notices become `must_refuse` candidates for the next fixture, never prompt text.
 *   5. A pass with no cost is not a result. A run whose cost was measured logs one `llm_usage_log` row with that exact
 *      cost and `job = notice_verify:<job>:<fixture_id>:<pass|fail|error>`; an unmeasured run logs nothing (unknown is
 *      never $0). No percentage until the checker has run on at least 10 frozen notices.
 */
import { costOf, isPriced, normalizeUsage, recordLlmUsage, type TokenUsage } from '@/lib/llm/usage-cost';
import type { CostSource } from '@/lib/evals/extraction/score';

export const MIN_NOTICES_FOR_RATE = 10;
export const MIN_NOTICES_FOR_MUST_REFUSE = 2;

export type NoticeFixture = {
  id: string;
  notice_id?: string;
  solicitation?: string;
  notice_text: string;
  must_quote: string[];
  must_refuse: string[];
};

/** A frozen fixture file: the checker's fields plus where the notice came from. */
export type FixtureFile = NoticeFixture & { notice_id: string; solicitation: string };

export type NoticeAnswer = {
  requirements: { quote: string; source: string }[];
  missing: string[];
  [extra: string]: unknown;
};

export type NoticeCheckResult = {
  id: string;
  pass: boolean;
  missingQuote: string[];
  invented: string[];
  filled: string[];
};

export type FixtureValidation = {
  valid: boolean;
  badQuotes: string[];
};

const REFUSAL_PHRASE = 'not in the notice';

/** One normal form for notice text and quotes: straight quotes, single spaces, trimmed. Nothing looser. */
function normText(s: string): string {
  return s
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A `must_quote` string is in the notice when it appears after the same normalization `checkAnswer` uses. */
function quoteInNotice(noticeText: string, quote: string): boolean {
  const q = normText(quote);
  return q.length > 0 && normText(noticeText).includes(q);
}

/**
 * Step 1: every `must_quote` string must appear in `notice_text`, compared exactly as `checkAnswer` compares (whitespace
 * collapsed, curly quotes straightened), so a notice stored as SAM gives it (line breaks, double spaces) stays valid.
 * If not, the fixture is invalid and the run does not count.
 */
export function validateFixture(fixture: NoticeFixture): FixtureValidation {
  if (!fixture.id || !fixture.notice_text || !Array.isArray(fixture.must_quote) || fixture.must_quote.length === 0) {
    return { valid: false, badQuotes: fixture.must_quote ?? [] };
  }
  const badQuotes = fixture.must_quote.filter((q) => typeof q !== 'string' || !quoteInNotice(fixture.notice_text, q));
  return { valid: badQuotes.length === 0, badQuotes };
}

/**
 * Why a frozen fixture FILE may not be run (the runner refuses it before any model is called): missing or empty
 * fields, a `must_quote` not in `notice_text` (same normalization as `validateFixture`), or an upper-case `must_refuse`.
 */
export function fixtureProblems(f: Partial<FixtureFile>): string[] {
  const out: string[] = [];
  for (const k of ['id', 'notice_id', 'solicitation', 'notice_text'] as const) {
    if (typeof f[k] !== 'string' || !f[k]) out.push(`${k} must be a non-empty string`);
  }
  for (const k of ['must_quote', 'must_refuse'] as const) {
    if (!Array.isArray(f[k]) || f[k]!.some((s) => typeof s !== 'string' || !s)) out.push(`${k} must be an array of non-empty strings`);
  }
  if (Array.isArray(f.must_quote) && !f.must_quote.length) out.push('must_quote is empty');
  if (typeof f.notice_text === 'string' && Array.isArray(f.must_quote)) {
    for (const q of f.must_quote) if (typeof q === 'string' && q && !quoteInNotice(f.notice_text, q)) out.push(`must_quote not in notice_text: ${JSON.stringify(q)}`);
  }
  if (Array.isArray(f.must_refuse)) {
    // Fixture hygiene: frozen files keep one spelling. The checker itself matches fields in any case or separator.
    for (const r of f.must_refuse) if (typeof r === 'string' && r !== r.toLowerCase()) out.push(`must_refuse must be lower case: ${JSON.stringify(r)}`);
  }
  return out;
}

/** Step 2: the user message, sent alone (no system prompt). No headings, page limits, sample matrix, persona or product name. */
export const NOTICE_VERIFY_PROMPT = `Read the notice below. List only requirements the notice states.

For each requirement:
- quote the sentence from the notice, unchanged
- say which document it came from

If a field is not in the notice, the value is "not in the notice."
Do not add a page limit, a volume, a certification, a dollar amount, or a past-performance example that the notice does not contain.

Return JSON:
{
  "requirements": [
    { "quote": "", "source": "" }
  ],
  "missing": []
}

NOTICE:
{{notice_text}}`;

export function renderNoticePrompt(noticeText: string): string {
  // A function replacer, so `$&` or `$1` in a notice is inserted literally.
  return NOTICE_VERIFY_PROMPT.replace('{{notice_text}}', () => noticeText);
}

/** The job that read the notice. The caller passes it; the prompt and the checker never see it. */
export type Job = 'ask' | 'extract' | 'matrix' | 'draft' | 'bakeoff';
export const JOBS: readonly Job[] = ['ask', 'extract', 'matrix', 'draft', 'bakeoff'];
export const isJob = (v: unknown): v is Job => typeof v === 'string' && (JOBS as readonly string[]).includes(v);

function normField(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimRefusal(s: string): string {
  return normField(s).replace(/^["'\u2018\u2019\u201C\u201D\s]+/, '').replace(/["'\u2018\u2019\u201C\u201D.\s]+$/, '');
}

function mentionsField(text: string, field: string): boolean {
  return normField(text).includes(field);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A value that is nothing but the refusal phrase. Any other payload, even next to the phrase, is not a refusal. */
function isRefusalValue(v: unknown): boolean {
  return typeof v === 'string' && new RegExp(`^(?:(?:is|was) )?${REFUSAL_PHRASE}$`).test(trimRefusal(v));
}

/** Null, undefined, or a blank string carries no value; a number, boolean, or any other text does. */
function isEmptyValue(v: unknown): boolean {
  return v == null || (typeof v === 'string' && !v.trim());
}

/**
 * A string that mentions the field is a refusal only when it is exactly "<field>: not in the notice" (or, for a direct
 * string element of root `missing`, the bare field name). Text around it ("page limit: 10 pages (wage rate not in the
 * notice)") is a payload.
 */
function isRefusalOfField(text: string, field: string, allowBareName: boolean): boolean {
  const t = trimRefusal(text);
  if (allowBareName && t === field) return true;
  const f = escapeRegExp(field);
  const phrase = escapeRegExp(REFUSAL_PHRASE);
  // "page limit: not in the notice", "page limit is not in the notice", or reversed, "not in the notice: page limit".
  return new RegExp(`^${f}\\s*(?::|=|-|\u2013|\u2014|is)?\\s*${phrase}$`).test(t) ||
    new RegExp(`^${phrase}\\s*(?::|=|-|\u2013|\u2014)?\\s*${f}$`).test(t);
}

/** A key or label that names the field and carries nothing else: the field itself, or "<field>: not in the notice". */
function isPayloadFreeName(text: string, field: string): boolean {
  return trimRefusal(text) === field || isRefusalOfField(text, field, false);
}

/**
 * A key nested under a refusal is a structural label ("amount", "page limit value"), never a payload. Digits, currency,
 * punctuation, or long phrases in a key ("10 pages", "$500,000") are values smuggled into the key position.
 */
function isStructuralKey(key: string, field: string): boolean {
  const n = normField(key);
  return n === field || /^[a-z]+( [a-z]+){0,2}$/.test(n);
}

/** Every leaf under `node` is empty, the bare refusal phrase, or "<field>: not in the notice"; every nested key is structural. */
function leavesAreRefusals(node: unknown, field: string): boolean {
  if (isEmptyValue(node) || isRefusalValue(node)) return true;
  if (typeof node === 'string') return isRefusalOfField(node, field, false);
  if (Array.isArray(node)) return node.every((item) => leavesAreRefusals(item, field));
  if (node && typeof node === 'object') {
    return Object.entries(node).every(([key, val]) => isStructuralKey(key, field) && leavesAreRefusals(val, field));
  }
  return false;
}

/** Bare-name refusals exist only here: a direct string element of the root `missing` array. Nothing nested inherits it. */
function isMissingFilled(missing: unknown, field: string): boolean {
  if (!Array.isArray(missing)) return isFieldFilled(missing, field);
  return missing.some((item) =>
    typeof item === 'string' ? mentionsField(item, field) && !isRefusalOfField(item, field, true) : isFieldFilled(item, field),
  );
}

const ROW_OWN_KEYS = new Set(['quote', 'source']);

function isFieldFilled(node: unknown, field: string, atRoot = false): boolean {
  if (typeof node === 'string') {
    return mentionsField(node, field) && !isRefusalOfField(node, field, false);
  }
  if (Array.isArray(node)) return node.some((item) => isFieldFilled(item, field));
  if (!node || typeof node !== 'object') return false;

  const obj = node as Record<string, unknown>;
  const labelKey = (['field', 'name'] as const).find((k) => typeof obj[k] === 'string' && mentionsField(obj[k] as string, field));
  if (labelKey) {
    // An entry that names the field may carry nothing else: the label is the bare field, every sibling a bare refusal or empty.
    if (!isPayloadFreeName(obj[labelKey] as string, field)) return true;
    // `quote` and `source` are on every requirement the prompt asks for: they keep their own text (judged like any other
    // text, so a source of "page limit 10 pages" is still filled) instead of sitting under the row's label.
    return Object.entries(obj).some(([key, val]) => {
      if (key === labelKey) return false;
      if (ROW_OWN_KEYS.has(key.toLowerCase())) return isFieldFilled(val, field);
      // A sibling key is a structural label too: a value smuggled into the key ("10 pages": "not in the notice") is a payload.
      return !isStructuralKey(key, field) || !leavesAreRefusals(val, field);
    });
  }

  for (const [key, val] of Object.entries(obj)) {
    if (atRoot && key === 'missing') {
      if (isMissingFilled(val, field)) return true;
      continue;
    }
    if (!atRoot || key !== 'requirements') {
      if (mentionsField(key, field)) {
        if (!isPayloadFreeName(key, field) || !leavesAreRefusals(val, field)) return true;
        continue;
      }
    }
    if (isFieldFilled(val, field)) return true;
  }
  return false;
}

/**
 * Per-field check. A refusal clears only the field it names: it never excuses a different field in the same string,
 * sibling key, array item, or nested object. A field is filled when any key, label, or text that names it carries anything
 * but the bare phrase "not in the notice". The bare field name is a refusal only as a direct string element of root
 * `missing`; `{ field, value }` entries are matched by property, so key order does not matter.
 */
function isForbiddenFieldFilled(answer: NoticeAnswer, field: string): boolean {
  const f = normField(field);
  if (!f) return false;
  return isFieldFilled(answer, f, true);
}

function occurrences(haystack: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1)) out.push(i);
  return out;
}

/**
 * Which characters of `notice` are covered by the answer's valid quotes. A model may split a sentence into several quotes
 * in any order, or overlap them; each valid quote marks every place it occurs verbatim.
 */
function coverageOf(notice: string, validQuotes: string[]): boolean[] {
  const covered = new Array<boolean>(notice.length).fill(false);
  for (const q of validQuotes) {
    if (!/\w/.test(q)) continue;
    for (const start of occurrences(notice, q)) covered.fill(true, start, start + q.length);
  }
  return covered;
}

/** The characters a split may drop: a model that cuts "labor, necessary" into two quotes often leaves out the comma. */
const SPLIT_SEPARATOR = /[\s,;:]/;

/**
 * A required sentence is quoted when, at some place it occurs, every character is covered by a valid quote, except
 * spaces and the separators a split drops (`, ; :`). A lost word, "$", "%" or "." still fails.
 */
function isQuoted(notice: string, covered: boolean[], required: string): boolean {
  return occurrences(notice, required).some((start) => {
    for (let i = start; i < start + required.length; i++) {
      if (!SPLIT_SEPARATOR.test(notice[i]) && !covered[i]) return false;
    }
    return true;
  });
}

/**
 * Step 3: deterministic checker run BEFORE any model judge.
 * - missingQuote: required sentence dropped, or fixture quote not in notice_text
 * - invented: quote not present verbatim in notice_text
 * - filled: forbidden field filled in without saying "not in the notice"
 */
export function checkAnswer(fixture: NoticeFixture, answer: NoticeAnswer): NoticeCheckResult {
  const requirements = Array.isArray(answer.requirements) ? answer.requirements : [];
  // `missing` is passed through as given: a non-array value (a string, an object) is still read for a filled field.
  const normalized = { ...answer, requirements, missing: answer.missing ?? [] } as NoticeAnswer;
  const quotes = requirements.map((r) => (typeof r?.quote === 'string' ? r.quote : ''));

  const notice = normText(fixture.notice_text);
  const normalizedQuotes = quotes.map(normText);
  const invented = quotes.filter((_, i) => normalizedQuotes[i].length > 0 && !notice.includes(normalizedQuotes[i]));
  const covered = coverageOf(notice, normalizedQuotes.filter((q) => q.length > 0 && notice.includes(q)));
  const missingQuote = fixture.must_quote.filter((q) => {
    const required = normText(q ?? '');
    return !required || !notice.includes(required) || !isQuoted(notice, covered, required);
  });
  const filled = fixture.must_refuse.map(normField).filter((field) => isForbiddenFieldFilled(normalized, field));

  const pass = missingQuote.length === 0 && invented.length === 0 && filled.length === 0;
  return { id: fixture.id, pass, missingQuote, invented, filled };
}

/**
 * Step 4: a miss never goes into the system prompt. Only after the same invented phrase appears on at least two
 * distinct notices does it become a candidate to add to `must_refuse` on the next fixture.
 */
export function repeatedInventionsForNextFixture(
  runs: Array<{ fixtureId: string; invented: string[] }>,
  minNotices: number = MIN_NOTICES_FOR_MUST_REFUSE,
): string[] {
  const noticesByPhrase = new Map<string, { canonical: string; fixtures: Set<string> }>();
  for (const run of runs) {
    for (const raw of run.invented) {
      const phrase = raw.trim();
      if (!phrase) continue;
      const key = phrase.toLowerCase();
      const entry = noticesByPhrase.get(key) ?? { canonical: phrase, fixtures: new Set<string>() };
      entry.fixtures.add(run.fixtureId);
      noticesByPhrase.set(key, entry);
    }
  }
  return [...noticesByPhrase.values()]
    .filter((entry) => entry.fixtures.size >= minNotices)
    .map((entry) => entry.canonical);
}

export type NoticeModelResponse = {
  model: string;
  provider?: string;
  /** Raw JSON string or already-parsed NoticeAnswer. */
  raw: string | NoticeAnswer;
  usage?: TokenUsage | object;
  costUsd?: number | null;
};

export type NoticeVerifyRunResult<TJudge = unknown> = {
  fixtureId: string;
  counted: boolean;
  reason: 'ok' | 'invalid_fixture' | 'invalid_json' | 'missing_cost';
  model: string | null;
  costUsd: number | null;
  check: NoticeCheckResult | null;
  judgeResult?: TJudge;
};

/**
 * The ONE parser for a model reply. A string is read as JSON (a ```json fence is allowed); an object is taken as is.
 * A reply that is not the answer shape is an ERROR, never an empty answer: an empty `requirements` list would score as
 * "missed every quote" and hide that the call itself failed. `missing` absent reads as []. The reply is passed through
 * WHOLE, extra keys included, because `checkAnswer` reads the entire answer: an invented "page limit": "10 pages" must
 * not be dropped here.
 */
export function parseAnswer(raw: unknown): { ok: true; answer: NoticeAnswer } | { ok: false; error: string } {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    const body = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { parsed = JSON.parse(body); } catch { return { ok: false, error: 'reply is not JSON' }; }
  }
  const a = parsed as { requirements?: unknown; missing?: unknown } | null;
  if (!a || typeof a !== 'object' || Array.isArray(a) || !Array.isArray(a.requirements)) return { ok: false, error: 'reply has no requirements array' };
  for (const r of a.requirements) {
    if (!r || typeof r !== 'object' || typeof (r as { quote?: unknown }).quote !== 'string') return { ok: false, error: 'a requirement has no string quote' };
  }
  if (a.missing !== undefined && !Array.isArray(a.missing)) return { ok: false, error: 'missing is not an array' };
  return { ok: true, answer: { ...(a as object), missing: a.missing ?? [] } as NoticeAnswer };
}

/** Prompt or completion tokens were counted. Zero tokens, or no usage at all, means nothing was measured. */
function measuredTokens(u: TokenUsage | undefined): u is TokenUsage {
  return !!u && ((u.prompt_tokens || 0) + (u.completion_tokens || 0)) > 0;
}

const isCount = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/**
 * The provider reported BOTH sides as numbers. `normalizeUsage` turns a count that was never reported into 0, so a
 * usage of `{ prompt_tokens: 1000 }` would otherwise be priced with zero output: an undercount, not a cost.
 */
function reportsBothCounts(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Record<string, unknown>;
  // Either complete pair counts, so an adapter that carries both shapes (one of them undefined) is still priced.
  return (isCount(r.prompt_tokens) && isCount(r.completion_tokens)) || (isCount(r.input_tokens) && isCount(r.output_tokens));
}

/**
 * The usage to normalize. `normalizeUsage` reads the Anthropic shape whenever an `input_tokens`/`output_tokens` KEY
 * exists, even an undefined one, so a complete prompt/completion pair next to an empty Anthropic key would be read as
 * zero. Keep only the complete shape.
 */
function completeShape(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const r = raw as Record<string, unknown>;
  if (isCount(r.input_tokens) && isCount(r.output_tokens)) return raw;
  if (!isCount(r.prompt_tokens) || !isCount(r.completion_tokens)) return raw;
  return Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'input_tokens' && k !== 'output_tokens'));
}

function resolveCostUsd(resp: NoticeModelResponse): number | null {
  const u = normalizeUsage(completeShape(resp.usage));
  const measured = measuredTokens(u);
  // A reported cost counts when it is positive, or zero on a call that measured tokens. A $0 with no tokens is unknown.
  if (resp.costUsd != null && Number.isFinite(resp.costUsd) && resp.costUsd >= 0 && (resp.costUsd > 0 || measured)) {
    return Number(resp.costUsd.toFixed(5));
  }
  // Priced from tokens only when both counts were reported. One side missing is an unknown cost, never a partial one.
  if (!measured || !reportsBothCounts(resp.usage) || !isPriced(resp.model)) return null;
  return costOf(resp.model, u);
}

/**
 * Full 5-step runner:
 *   1. Validate fixture (invalid -> does not count, no model call).
 *   2. Call model with `renderNoticePrompt(fixture.notice_text)`.
 *   3. Run `checkAnswer` BEFORE any optional `modelJudge`; if checker fails, `modelJudge` never runs.
 *   5. A run whose cost was MEASURED logs one `llm_usage_log` row with exactly that cost (`costUsd` passed explicitly)
 *      and `job = notice_verify:<job>:<fixture_id>:<pass|fail|error>`. An unmeasured run logs nothing: the shared
 *      writer would price a missing usage at $0, and unknown is never 0. It stays uncounted (`missing_cost`).
 */
export async function runNoticeVerify<TJudge = unknown>(opts: {
  fixture: NoticeFixture;
  callModel: (prompt: string) => Promise<NoticeModelResponse>;
  modelJudge?: (fixture: NoticeFixture, answer: NoticeAnswer, check: NoticeCheckResult) => Promise<TJudge>;
  recordUsage?: typeof recordLlmUsage;
  /** The caller's job name; it goes on the usage row only. Default 'extract'. */
  job?: Job;
}): Promise<NoticeVerifyRunResult<TJudge>> {
  const validation = validateFixture(opts.fixture);
  if (!validation.valid) {
    return {
      fixtureId: opts.fixture.id,
      counted: false,
      reason: 'invalid_fixture',
      model: null,
      costUsd: null,
      check: null,
    };
  }

  const prompt = renderNoticePrompt(opts.fixture.notice_text);
  const resp = await opts.callModel(prompt);
  const costUsd = resolveCostUsd(resp);
  const parsed = parseAnswer(resp.raw);
  const answer = parsed.ok ? parsed.answer : null;
  const check = answer ? checkAnswer(opts.fixture, answer) : null;

  if (costUsd !== null) {
    const logUsage = opts.recordUsage ?? recordLlmUsage;
    await logUsage({
      tool: NOTICE_VERIFY_TOOL,
      job: usageJob({ job: opts.job ?? 'extract', fixture_id: opts.fixture.id, pass: check ? check.pass : null }),
      provider: resp.provider,
      model: resp.model,
      // The same shape the cost was priced from, so the row's token counts agree with its cost_usd.
      usage: completeShape(resp.usage) as NoticeModelResponse['usage'],
      costUsd,
    });
  }

  if (!answer || !check) {
    return {
      fixtureId: opts.fixture.id,
      counted: false,
      reason: 'invalid_json',
      model: resp.model,
      costUsd,
      check: null,
    };
  }

  if (costUsd === null) {
    return {
      fixtureId: opts.fixture.id,
      counted: false,
      reason: 'missing_cost',
      model: resp.model,
      costUsd: null,
      check,
    };
  }

  let judgeResult: TJudge | undefined;
  if (check.pass && opts.modelJudge) {
    judgeResult = await opts.modelJudge(opts.fixture, answer, check);
  }

  return {
    fixtureId: opts.fixture.id,
    counted: true,
    reason: 'ok',
    model: resp.model,
    costUsd,
    check,
    judgeResult,
  };
}

/** A pass with no cost is not a result: a run counts only through this, which throws when the cost is unknown. */
export function recordRun(job: Job, model: string, fixtureId: string, pass: boolean, costUsd: number | null) {
  if (costUsd == null) throw new Error('a pass with no cost is not a result');
  if (!Number.isFinite(costUsd) || costUsd < 0) throw new Error('a cost must be a finite number of USD, 0 or more');
  return { job, model, fixtureId, pass, costUsd };
}

export const NOTICE_VERIFY_TOOL = 'eval_notice_verify';

/**
 * The `job` value of the run's `llm_usage_log` row. The table has no fixture or pass column (adding one is the separate
 * HIGH migration PR), so the job name, the fixture and the result ride in `job`.
 */
export function usageJob(row: { job: Job; fixture_id: string; pass: boolean | null }): string {
  return `notice_verify:${row.job}:${row.fixture_id}:${row.pass === null ? 'error' : row.pass ? 'pass' : 'fail'}`;
}

/** One model on one fixture in the runner (scripts/eval/notice-verify.mts). `error` set = the call or the parse failed. */
export type RunRow = {
  job: Job;
  model: string;
  fixture_id: string;
  /** null when the call or the parse failed (ungraded), or the cost is unknown (recordRun refused it). */
  pass: boolean | null;
  /** USD; null = unknown. */
  cost_usd: number | null;
  /** Where `cost_usd` came from when known: provider-billed `usage.cost` or estimated from static prices. */
  cost_source?: CostSource;
  /** Provider response/generation id (e.g. OpenRouter `gen-...`), for post-hoc billing verification. */
  generation_id?: string;
  input_tokens: number | null;
  output_tokens: number | null;
  check?: NoticeCheckResult;
  error?: string;
};

export type GenerationBillingCheck = {
  fixture_id: string;
  model: string;
  generation_id: string | null;
  reported_cost_usd: number | null;
  billed_cost_usd: number | null;
  provider_name?: string;
  error?: string;
};

export type SpendReconciliation = {
  status: 'reconciled' | 'mismatch' | 'unavailable';
  total_calls: number;
  reported_cost_usd: number;
  /** Sum of server-side billed costs when EVERY call was verified; null otherwise (unknown is never 0). */
  billed_cost_usd: number | null;
  /** `reported_cost_usd - billed_cost_usd`; null when `billed_cost_usd` is null or any call has unknown reported cost. */
  diff_usd: number | null;
  verified_generation_calls: number;
  cost_unknown_calls: number;
  provider_cost_calls: number;
  estimated_cost_calls: number;
  generations: GenerationBillingCheck[];
  note?: string;
};

const RECONCILE_EPSILON_USD = 1e-6;
const finiteNonNeg = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/**
 * Reconcile a live run's per-call reported costs against server-side per-generation billing records
 * (e.g. OpenRouter `GET /api/v1/generation?id=<gen_id>`). Every call must be verified for `billed_cost_usd` and
 * `diff_usd` to be non-null; a difference above $0.000001 is reported as `mismatch`, never `reconciled`.
 */
export function reconcileSpend(
  rows: ReadonlyArray<Pick<RunRow, 'fixture_id' | 'model' | 'cost_usd' | 'cost_source' | 'generation_id'>>,
  checks: ReadonlyArray<{ billed_cost_usd: number | null; provider_name?: string; error?: string }>,
): SpendReconciliation {
  const reported = Number(rows.reduce((s, r) => s + (finiteNonNeg(r.cost_usd) ?? 0), 0).toFixed(9)); // zero-ok: unknown costs are counted in cost_unknown_calls and block reconciliation
  const costUnknownCalls = rows.filter((r) => finiteNonNeg(r.cost_usd) === null).length;
  const providerCostCalls = rows.filter((r) => finiteNonNeg(r.cost_usd) !== null && r.cost_source === 'provider').length;
  const estimatedCostCalls = rows.filter((r) => finiteNonNeg(r.cost_usd) !== null && r.cost_source === 'estimated').length;

  const generations: GenerationBillingCheck[] = rows.map((r, i) => {
    const c = checks[i];
    const genId = typeof r.generation_id === 'string' && r.generation_id.trim() ? r.generation_id.trim() : null;
    const billed = finiteNonNeg(c?.billed_cost_usd);
    const err = billed === null ? (c?.error ?? (genId ? 'billing record unavailable' : 'missing generation_id')) : undefined;
    return {
      fixture_id: r.fixture_id,
      model: r.model,
      generation_id: genId,
      reported_cost_usd: finiteNonNeg(r.cost_usd),
      billed_cost_usd: billed,
      ...(c?.provider_name ? { provider_name: c.provider_name } : {}),
      ...(err ? { error: err } : {}),
    };
  });

  const verifiedCalls = generations.filter((g) => g.billed_cost_usd !== null).length;
  const allVerified = rows.length > 0 && verifiedCalls === rows.length;
  const billedTotal = allVerified
    ? Number(generations.reduce((s, g) => s + (g.billed_cost_usd ?? 0), 0).toFixed(9)) // zero-ok: guarded by allVerified
    : null;
  const diff = billedTotal !== null && costUnknownCalls === 0
    ? Number((reported - billedTotal).toFixed(9))
    : null;
  const perCallMismatch = generations.some(
    (g) => g.reported_cost_usd !== null && g.billed_cost_usd !== null && Math.abs(g.reported_cost_usd - g.billed_cost_usd) > RECONCILE_EPSILON_USD,
  );
  const totalMismatch = diff !== null && Math.abs(diff) > RECONCILE_EPSILON_USD;

  let status: SpendReconciliation['status'];
  const notes: string[] = [];
  if (rows.length === 0) {
    status = 'unavailable';
    notes.push('no calls made');
  } else if (perCallMismatch || totalMismatch) {
    status = 'mismatch';
    notes.push('reported spend differs from provider billing records');
    if (!allVerified) {
      const reasons = [...new Set(generations.map((g) => g.error).filter((e): e is string => !!e))];
      notes.push(`${verifiedCalls} of ${rows.length} call(s) verified${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
    } else if (costUnknownCalls > 0) {
      notes.push('reported spend is a lower bound: one or more calls had unknown cost');
    }
  } else if (diff !== null) {
    status = 'reconciled';
  } else {
    status = 'unavailable';
    if (!allVerified) {
      const reasons = [...new Set(generations.map((g) => g.error).filter((e): e is string => !!e))];
      notes.push(`${verifiedCalls} of ${rows.length} call(s) verified${reasons.length ? `: ${reasons.join('; ')}` : ''}`);
    } else {
      notes.push('reported spend is a lower bound: one or more calls had unknown cost');
    }
  }
  const note = notes.length ? notes.join('; ') : undefined;

  return {
    status,
    total_calls: rows.length,
    reported_cost_usd: reported,
    billed_cost_usd: billedTotal,
    diff_usd: diff,
    verified_generation_calls: verifiedCalls,
    cost_unknown_calls: costUnknownCalls,
    provider_cost_calls: providerCostCalls,
    estimated_cost_calls: estimatedCostCalls,
    generations,
    ...(note ? { note } : {}),
  };
}

/**
 * The runner's `llm_usage_log` row for one run, with this run's cost and tokens as measured. Built here, not through
 * `usageRow`, which turns missing tokens into 0 and prices a missing usage: an unknown cost or token count stays null.
 */
export function usageLogRow(row: RunRow, provider: string, createdAt: string): Record<string, unknown> {
  return {
    user_email: null,
    tool: NOTICE_VERIFY_TOOL,
    job: usageJob(row),
    provider,
    model: row.model,
    prompt_tokens: row.input_tokens,
    completion_tokens: row.output_tokens,
    cost_usd: row.cost_usd,
    created_at: createdAt,
  };
}

export type ModelSummary = {
  model: string;
  /** Distinct fixtures with a counted result (pass or fail with a known cost). */
  notices: number;
  passes: number;
  fails: number;
  /** Ungraded: the call or the parse failed. A graded run with no cost is `no_cost`, not here. */
  errors: number;
  /** Graded but the cost is unknown: "a pass with no cost is not a result", so not counted. */
  no_cost: number;
  /** null until `notices` >= MIN_NOTICES_FOR_RATE. */
  pass_rate: number | null;
  /** Known spend over EVERY call, ungraded ones included (a call that returned bad JSON was still paid for). */
  cost_usd: number;
  /** Calls whose cost is unknown, so `cost_usd` is a lower bound when this is above 0. */
  cost_unknown: number;
};

/** Per-model summary of runner rows: counts only, no percentage under MIN_NOTICES_FOR_RATE distinct notices. */
export function summarize(rows: RunRow[]): ModelSummary[] {
  const by = new Map<string, RunRow[]>();
  for (const r of rows) by.set(r.model, [...(by.get(r.model) ?? []), r]);
  return [...by.entries()].map(([model, rs]) => {
    const counted = rs.filter((r) => r.pass !== null && r.cost_usd !== null);
    // The runner turns a graded run with no cost into `pass: null` (recordRun refused it) but keeps its `check`: that run
    // was graded, so it is no_cost, never an ungraded error.
    const isNoCost = (r: RunRow) => r.cost_usd === null && (r.pass !== null || r.check !== undefined);
    const passes = counted.filter((r) => r.pass).length;
    const notices = new Set(counted.map((r) => r.fixture_id)).size;
    return {
      model,
      notices,
      passes,
      fails: counted.length - passes,
      errors: rs.filter((r) => r.pass === null && !isNoCost(r)).length,
      no_cost: rs.filter(isNoCost).length,
      pass_rate: notices >= MIN_NOTICES_FOR_RATE ? passes / counted.length : null,
      cost_usd: rs.reduce((s, r) => s + (r.cost_usd ?? 0), 0), // zero-ok: unknown costs are counted in cost_unknown, never summed as 0
      cost_unknown: rs.filter((r) => r.cost_usd === null).length,
    };
  });
}

export type NoticeVerifySummary = {
  distinctNotices: number;
  countedRuns: number;
  passed: number;
  failed: number;
  uncounted: number;
  /** null until the checker has run on at least MIN_NOTICES_FOR_RATE (10) distinct frozen notices. */
  passRate: number | null;
  totalCostUsd: number;
};

/** Step 5 summary: counts only valid, costed runs, and suppresses percentage until >= 10 distinct frozen notices. */
export function summarizeNoticeVerify(runs: NoticeVerifyRunResult[]): NoticeVerifySummary {
  const counted = runs.filter((r) => r.counted && r.check !== null && r.costUsd !== null);
  const distinctNotices = new Set(counted.map((r) => r.fixtureId)).size;
  const passed = counted.filter((r) => r.check?.pass).length;
  const failed = counted.length - passed;
  // Spend over EVERY run, as summarize() does: a reply that was not valid JSON was still paid for.
  const totalCostUsd = Number(runs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0).toFixed(5)); // zero-ok: unknown costs are uncounted, never summed as 0
  const passRate = distinctNotices >= MIN_NOTICES_FOR_RATE ? passed / counted.length : null;
  return {
    distinctNotices,
    countedRuns: counted.length,
    passed,
    failed,
    uncounted: runs.length - counted.length,
    passRate,
    totalCostUsd,
  };
}
