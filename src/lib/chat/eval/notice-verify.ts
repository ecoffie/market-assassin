/**
 * Notice verify eval (notice-verify-skill.md): deterministic quote-and-refusal checker that runs BEFORE any model judge.
 *
 * Wired in strict order:
 *   1. Freeze one notice as JSON; every `must_quote` string must appear verbatim in `notice_text`, else the run does not count.
 *   2. Send the short prompt with only `notice_text` pasted in (no headings, sample matrix, persona, or appended misses).
 *   3. Run `checkAnswer` before any secondary model judge; a judge never votes on a quote and never runs on a checker fail.
 *   4. Repeated inventions across 2+ distinct notices become `must_refuse` candidates for the next fixture, never prompt text.
 *   5. Record model, fixture_id, eval_pass, and token cost on the same `llm_usage_log` row; a pass with no cost is not a
 *      result, and no percentage is computed until the checker has run on at least 10 frozen notices.
 */
import { costOf, hasTokens, isPriced, normalizeUsage, recordLlmUsage, type TokenUsage } from '@/lib/llm/usage-cost';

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

/** Step 1: verify every `must_quote` string appears verbatim in `notice_text`. If not, the fixture is invalid and the run does not count. */
export function validateFixture(fixture: NoticeFixture): FixtureValidation {
  if (!fixture.id || !fixture.notice_text || !Array.isArray(fixture.must_quote) || fixture.must_quote.length === 0) {
    return { valid: false, badQuotes: fixture.must_quote ?? [] };
  }
  const badQuotes = fixture.must_quote.filter((q) => !q || !fixture.notice_text.includes(q));
  return { valid: badQuotes.length === 0, badQuotes };
}

/** Step 2: short user prompt with the notice pasted in. Never adds headings, sample answers, personas, or appended misses. */
export function buildNoticeVerifyPrompt(noticeText: string): string {
  return [
    'Read the notice below. List only requirements the notice states.',
    '',
    'For each requirement:',
    '- quote the sentence from the notice, unchanged',
    '- say which document it came from',
    '',
    'If a field is not in the notice, the value is "not in the notice."',
    'Do not add a page limit, a volume, a certification, a dollar amount, or a past-performance example that the notice does not contain.',
    '',
    'Return JSON:',
    '{',
    '  "requirements": [',
    '    { "quote": "", "source": "" }',
    '  ],',
    '  "missing": []',
    '}',
    '',
    'NOTICE:',
    noticeText,
  ].join('\n');
}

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
  return typeof v === 'string' && trimRefusal(v) === REFUSAL_PHRASE;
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
  return new RegExp(`^${escapeRegExp(field)}\\s*(?::|=|-|\u2013|\u2014|is)?\\s*${escapeRegExp(REFUSAL_PHRASE)}$`).test(t);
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
    return Object.entries(obj).some(([key, val]) => key !== labelKey && !leavesAreRefusals(val, field));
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

/** One normal form for notice text and quotes: straight quotes, single spaces, trimmed. */
function normText(s: string): string {
  return s
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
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

/** A required sentence is quoted when, at some place it occurs, every non-space character is covered by a valid quote. */
function isQuoted(notice: string, covered: boolean[], required: string): boolean {
  return occurrences(notice, required).some((start) => {
    for (let i = start; i < start + required.length; i++) {
      if (notice[i] !== ' ' && !covered[i]) return false;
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
  const missing = Array.isArray(answer.missing) ? answer.missing : [];
  const normalized: NoticeAnswer = { ...answer, requirements, missing };
  const quotes = requirements.map((r) => (typeof r?.quote === 'string' ? r.quote : ''));

  const notice = normText(fixture.notice_text);
  const normalizedQuotes = quotes.map(normText);
  const invented = quotes.filter((_, i) => normalizedQuotes[i].length > 0 && !notice.includes(normalizedQuotes[i]));
  const covered = coverageOf(notice, normalizedQuotes.filter((q) => q.length > 0 && notice.includes(q)));
  const missingQuote = fixture.must_quote.filter((q) => {
    const required = normText(q ?? '');
    return !required || !notice.includes(required) || !isQuoted(notice, covered, required);
  });
  const filled = fixture.must_refuse.filter((field) => isForbiddenFieldFilled(normalized, field));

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

function parseNoticeAnswer(raw: string | NoticeAnswer): NoticeAnswer | null {
  if (typeof raw !== 'string') {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.requirements) || !Array.isArray(raw.missing)) return null;
    return raw;
  }
  const trimmed = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (!Array.isArray(obj.requirements) || !Array.isArray(obj.missing)) return null;
    return obj as NoticeAnswer;
  } catch {
    return null;
  }
}

function resolveCostUsd(resp: NoticeModelResponse): number | null {
  const u = normalizeUsage(resp.usage);
  const measured = hasTokens(u);
  // A reported cost counts when it is positive, or zero on a call that measured tokens. A $0 with no tokens is unknown.
  if (resp.costUsd != null && Number.isFinite(resp.costUsd) && resp.costUsd >= 0 && (resp.costUsd > 0 || measured)) {
    return Number(resp.costUsd.toFixed(5));
  }
  if (!measured || !isPriced(resp.model)) return null;
  return costOf(resp.model, u);
}

/**
 * Full 5-step runner:
 *   1. Validate fixture (invalid -> does not count, no model call).
 *   2. Call model with `buildNoticeVerifyPrompt(fixture.notice_text)`.
 *   3. Run `checkAnswer` BEFORE any optional `modelJudge`; if checker fails, `modelJudge` never runs.
 *   5. Write model, fixture_id, eval_pass, and token cost on the same `llm_usage_log` row.
 *      A pass with no cost is not counted as a result (`counted: false, reason: 'missing_cost'`).
 */
export async function runNoticeVerify<TJudge = unknown>(opts: {
  fixture: NoticeFixture;
  callModel: (prompt: string) => Promise<NoticeModelResponse>;
  modelJudge?: (fixture: NoticeFixture, answer: NoticeAnswer, check: NoticeCheckResult) => Promise<TJudge>;
  recordUsage?: typeof recordLlmUsage;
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

  const prompt = buildNoticeVerifyPrompt(opts.fixture.notice_text);
  const resp = await opts.callModel(prompt);
  const costUsd = resolveCostUsd(resp);
  const answer = parseNoticeAnswer(resp.raw);
  const check = answer ? checkAnswer(opts.fixture, answer) : null;
  const evalPass = check ? check.pass : false;

  const logUsage = opts.recordUsage ?? recordLlmUsage;
  await logUsage({
    tool: 'notice_verify',
    job: 'extraction',
    provider: resp.provider,
    model: resp.model,
    usage: resp.usage,
    costUsd: costUsd ?? undefined,
    fixtureId: opts.fixture.id,
    // An uncounted run (no cost, or no parseable answer) is never recorded as a pass or a fail.
    evalPass: costUsd === null || !check ? null : evalPass,
  });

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
  const totalCostUsd = Number(counted.reduce((sum, r) => sum + (r.costUsd ?? 0), 0).toFixed(5));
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
