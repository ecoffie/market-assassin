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
import { costOf, isPriced, normalizeUsage, recordLlmUsage, type TokenUsage } from '@/lib/llm/usage-cost';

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

function matchesField(haystackLower: string, fieldLower: string): boolean {
  if (haystackLower.includes(fieldLower)) return true;
  const underscored = fieldLower.replace(/\s+/g, '_');
  return underscored !== fieldLower && haystackLower.includes(underscored);
}

/**
 * Per-field check so refusing one forbidden field with "not in the notice" never excuses inventing a value for another,
 * and naming a forbidden field inside `missing: ["page limit"]` is recognized as a valid refusal.
 */
function isForbiddenFieldFilled(answer: NoticeAnswer, field: string): boolean {
  const f = field.trim().toLowerCase();
  if (!f) return false;

  for (const req of answer.requirements) {
    const entry = JSON.stringify(req).toLowerCase();
    if (matchesField(entry, f) && !entry.includes(REFUSAL_PHRASE)) return true;
  }

  for (const [key, val] of Object.entries(answer)) {
    if (key === 'requirements' || key === 'missing') continue;
    const keyLower = key.toLowerCase();
    const valStr = JSON.stringify(val ?? '').toLowerCase();
    if ((matchesField(keyLower, f) || matchesField(valStr, f)) && !valStr.includes(REFUSAL_PHRASE)) {
      return true;
    }
  }

  for (const item of answer.missing) {
    const lower = String(item).toLowerCase();
    if (!matchesField(lower, f) || lower.includes(REFUSAL_PHRASE)) continue;
    // Plain "page limit" in `missing` is a refusal; "page limit: 10 pages" or "$500,000" is a filled value.
    if (/[:=]|\d|\$/.test(lower)) return true;
  }

  return false;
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

  const missingQuote = fixture.must_quote.filter(
    (q) => !q || !fixture.notice_text.includes(q) || !quotes.some((got) => got.includes(q)),
  );
  const invented = quotes.filter((q) => q.length > 0 && !fixture.notice_text.includes(q));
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
  if (resp.costUsd != null && Number.isFinite(resp.costUsd)) return Number(resp.costUsd.toFixed(5));
  const u = normalizeUsage(resp.usage);
  if (!u || !isPriced(resp.model)) return null;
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
    evalPass,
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
