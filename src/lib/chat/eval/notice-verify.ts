/**
 * Notice verify: does a model list only the requirements a notice states, quoting each one unchanged?
 *
 * Eric's rule (2026-12-21): the prompt does not contain the answer; a checker does. `checkAnswer` runs before any
 * model judge, and a judge never gets a vote on a quote. A miss is never appended to the prompt: a phrase a model
 * invents on two notices goes into `must_refuse` on the NEXT fixture. Fixtures are frozen: never edit one after a
 * model misses, add a new one. Procedure: docs/benchmarks/notice-verify/README.md.
 *
 * v2 (Eric, 2026-12-21 09:49Z): one shared skill for every job that reads a notice. Ask Mindy, extraction, a
 * compliance matrix, a draft and a model bake-off all use this prompt, the same fixtures and this one checker. The
 * caller passes the job name; the prompt and the checker never see it, and no product is named in the prompt.
 */

/** The user message, sent alone (no system prompt). Do not add headings, page limits, a sample matrix or a product name. */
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

export type Fixture = {
  id: string
  notice_text: string
  must_quote: string[]
  must_refuse: string[]
}

export type Answer = {
  requirements: { quote: string; source: string }[]
  missing: string[]
}

/** The job that read the notice. The caller passes it; the checker does not take one. */
export type Job = "ask" | "extract" | "matrix" | "draft" | "bakeoff"
export const JOBS: readonly Job[] = ['ask', 'extract', 'matrix', 'draft', 'bakeoff'];
export const isJob = (v: unknown): v is Job => typeof v === 'string' && (JOBS as readonly string[]).includes(v);

/**
 * Eric's checker, with the two holes he chose to close on 2026-12-21 ("Close both holes"):
 *
 *  - missingQuote: the model may split a sentence. A required sentence counts as quoted when one quote contains it,
 *    or when two or more quotes that are pieces of it cover every letter and digit of it.
 *  - filled: "not in the notice" excuses a forbidden field only when it is that field's own value, in the same claim
 *    ("page limit: not in the notice", {"field": "page limit", "value": "not in the notice."}); see claimsOf and
 *    refusedHere. Before, the phrase anywhere in the answer excused every field.
 *
 * invented is unchanged: every non-empty quote must appear in the notice text, byte for byte.
 */
export function checkAnswer(fixture: Fixture, answer: Answer) {
  const quotes = answer.requirements.map((r) => r.quote)

  const missingQuote = fixture.must_quote.filter(
    (q) => !fixture.notice_text.includes(q) || !(quotes.some((got) => got.includes(q)) || coveredByPieces(q, quotes))
  )
  const invented = quotes.filter((q) => q && !fixture.notice_text.includes(q))
  const claims = claimsOf(answer)
  const filled = fixture.must_refuse.map((f) => f.toLowerCase()).filter((field) =>
    claims.some((c) => occurrences(c, field).some((at) => !refusedHere(c, at, field)))
  )

  const pass = missingQuote.length === 0 && invented.length === 0 && filled.length === 0
  return { id: fixture.id, pass, missingQuote, invented, filled }
}

const NOT_IN_NOTICE = 'not in the notice'
// Between a field and its refusal only separators and a value label may stand: "page limit: not in the notice",
// "field: page limit | value: not in the notice", "page limit is not in the notice", "not in the notice: page limit".
const SEP = `[\\s:|,"'()\\-\u2013\u2014]*`
const REFUSED_AFTER = new RegExp(`^${SEP}(?:(?:value|status|answer|is|was)\\b${SEP})*${NOT_IN_NOTICE}`)
// The refusal-first form stays inside one key/value pair (no "|") and the field must not carry a value of its own
// after it, so {"wage rate": "not in the notice", "page limit": "10 pages"} still fails page limit.
const SEP_IN_PAIR = `[\\s:,"'()\\-\u2013\u2014]*`
const REFUSED_BEFORE = new RegExp(`${NOT_IN_NOTICE}${SEP_IN_PAIR}(?:(?:field|item|name)\\b${SEP_IN_PAIR})*$`)
const NO_VALUE_AFTER = /^[\s.,"')]*$/

function occurrences(text: string, needle: string): number[] {
  const at: number[] = []
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + 1)) at.push(i)
  return at
}

/** Is the forbidden field at `at` in `claim` refused right there ("not in the notice" is its own value)? */
function refusedHere(claim: string, at: number, field: string): boolean {
  const after = claim.slice(at + field.length)
  if (REFUSED_AFTER.test(after)) return true
  const ownRest = after.split('|')[0]
  return REFUSED_BEFORE.test(claim.slice(0, at)) && NO_VALUE_AFTER.test(ownRest)
}

/** True when quotes that are pieces of `sentence` (two or more) cover every letter and digit of it. */
function coveredByPieces(sentence: string, quotes: string[]): boolean {
  // Pieces are placed left to right in the order the answer gives them, each after the last, so a repeated or
  // duplicated piece covers one span only (Neon on #3552).
  const pieces = quotes.filter((p) => p.trim() && sentence.includes(p))
  if (new Set(pieces).size < 2) return false
  const covered = new Array<boolean>(sentence.length).fill(false)
  let cursor = 0
  for (const p of pieces) {
    const at = sentence.indexOf(p, cursor)
    if (at < 0) continue
    for (let i = at; i < at + p.length; i++) covered[i] = true
    cursor = at + p.length
  }
  // Only spaces and the separators a split drops (, ; :) may be left uncovered; a lost "$", "%" or "." fails.
  for (let i = 0; i < sentence.length; i++) if (!covered[i] && !/[\s,;:]/.test(sentence[i])) return false
  return true
}

/**
 * The claims in an answer, lower-cased, each judged on its own by refusedHere:
 * - a string is split at ";", a line break or a sentence end (". "), each part one claim;
 * - an object whose fields are all plain values (one requirement, one {"field", "value"} row) is one claim, its
 *   "key: value" pairs joined with " | "; each value is split like a string and a later part of a value stands in
 *   for that value in a claim of its own, so no part is ever separated from its key;
 * - any other object is walked key by key; `path` carries every parent key down, so
 *   {"page limit": {"value": "10 pages"}} is still a page-limit claim.
 */
const SPLIT = /;|\n|\.\s+/

function claimsOf(answer: unknown): string[] {
  const out: string[] = []
  // Every split part keeps the key path, so {"page limit": "not in the notice. 10 pages"} is two page-limit claims.
  const pushText = (path: string, text: string) => {
    for (const part of text.split(SPLIT)) if (part.trim()) out.push(`${path}${part}`.toLowerCase())
  }
  const walk = (v: unknown, path: string): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x, path); return }
    if (v && typeof v === 'object') {
      const entries = Object.entries(v as Record<string, unknown>)
      if (entries.every(([, x]) => x === null || typeof x !== 'object')) {
        // Each value is split on its own and every part stays next to its own key: one claim holds every key's
        // first part, and each later part replaces its key's first part in a claim of its own. So
        // {"page limit": "not in the notice. 10 pages"} and {"field": "page limit", "value": "not in the notice.
        // 10 pages"} both yield a page-limit claim that carries "10 pages" (Codex on #3552).
        const split = entries.map(([k, x]) => {
          const parts = String(x).split(SPLIT).filter((q) => q.trim())
          return { k, parts: parts.length ? parts : [''] }
        })
        const first = split.map(({ k, parts }) => `${k}: ${parts[0]}`)
        out.push(`${path}${first.join(' | ')}`.toLowerCase())
        split.forEach(({ k, parts }, i) => {
          for (const part of parts.slice(1)) {
            const claim = [...first]
            claim[i] = `${k}: ${part}`
            out.push(`${path}${claim.join(' | ')}`.toLowerCase())
          }
        })
        return
      }
      for (const [k, x] of entries) walk(x, `${path}${k}: `)
      return
    }
    if (v !== null && v !== undefined) pushText(path, String(v))
  }
  walk(answer, '')
  return out
}

export type CheckResult = ReturnType<typeof checkAnswer>;

/** Eric's recordRun, verbatim: a pass with no cost is not a result, so an unknown cost throws instead of logging. */
export function recordRun(job: Job, model: string, fixtureId: string, pass: boolean, costUsd: number | null) {
  if (costUsd == null) throw new Error("a pass with no cost is not a result")
  return { job, model, fixtureId, pass, costUsd }
}

/** A frozen fixture file: the checker's fields plus where the notice came from. */
export type FixtureFile = Fixture & { notice_id: string; solicitation: string };

/**
 * Why a fixture may not be run. A `must_quote` string that is not in `notice_text` means the fixture is wrong and
 * the run does not count, so it is refused before any model is called (the checker alone would score it a fail).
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
    for (const q of f.must_quote) if (typeof q === 'string' && q && !f.notice_text.includes(q)) out.push(`must_quote not in notice_text: ${JSON.stringify(q)}`);
  }
  if (Array.isArray(f.must_refuse)) {
    // checkAnswer lower-cases the answer, so an upper-case refuse phrase could never match.
    for (const r of f.must_refuse) if (typeof r === 'string' && r !== r.toLowerCase()) out.push(`must_refuse must be lower case: ${JSON.stringify(r)}`);
  }
  return out;
}

/**
 * Parse a model reply into an Answer. A reply that is not this shape is an ERROR, never an empty answer: an empty
 * `requirements` list would score as "missed every quote" and hide that the call itself failed.
 */
export function parseAnswer(text: string): { ok: true; answer: Answer } | { ok: false; error: string } {
  const body = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { return { ok: false, error: 'reply is not JSON' }; }
  const a = raw as { requirements?: unknown; missing?: unknown };
  if (!a || typeof a !== 'object' || !Array.isArray(a.requirements)) return { ok: false, error: 'reply has no requirements array' };
  for (const r of a.requirements) {
    if (!r || typeof r !== 'object' || typeof (r as { quote?: unknown }).quote !== 'string') return { ok: false, error: 'a requirement has no string quote' };
  }
  if (a.missing !== undefined && !Array.isArray(a.missing)) return { ok: false, error: 'missing is not an array' };
  // The reply is passed through WHOLE, extra keys included: checkAnswer reads the entire answer for forbidden fields,
  // so an invented "page limit": "10 pages" must not be dropped here (Codex on #3552).
  return { ok: true, answer: { ...(a as object), missing: a.missing ?? [] } as Answer };
}

/** One model on one fixture. `error` set = the call or the parse failed: no pass, no fail. */
export type RunRow = {
  job: Job;
  model: string;
  fixture_id: string;
  /** null when the call or the parse failed (ungraded), or the cost is unknown (recordRun refused it). */
  pass: boolean | null;
  /** USD; null = unknown. */
  cost_usd: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  check?: CheckResult;
  error?: string;
};

/**
 * The llm_usage_log row fields for one run. llm_usage_log has no fixture or pass column, and adding one is a
 * migration, so the job name, the fixture and the result ride in `job`:
 * `notice_verify:<job>:<fixture_id>:<pass|fail|error>`. tool = 'eval_notice_verify'.
 */
export function usageJob(row: Pick<RunRow, 'job' | 'fixture_id' | 'pass'>): string {
  return `notice_verify:${row.job}:${row.fixture_id}:${row.pass === null ? 'error' : row.pass ? 'pass' : 'fail'}`;
}
export const NOTICE_VERIFY_TOOL = 'eval_notice_verify';

/**
 * The llm_usage_log row for one run, with this run's cost and tokens as measured. Built here rather than through
 * recordLlmUsage/usageRow, which price a known model centrally and turn missing tokens into 0: an unknown cost or
 * token count stays null, so the log never says more than the run's own file (Codex on #3552).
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

/** Below this many distinct frozen notices, a model gets counts, never a percentage. */
export const MIN_NOTICES_FOR_RATE = 10;

export type ModelSummary = {
  model: string;
  /** Distinct fixtures with a counted result (pass or fail with a known cost). */
  notices: number;
  passes: number;
  fails: number;
  /** Ungraded: the call or the parse failed. */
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

export function summarize(rows: RunRow[]): ModelSummary[] {
  const by = new Map<string, RunRow[]>();
  for (const r of rows) by.set(r.model, [...(by.get(r.model) ?? []), r]);
  return [...by.entries()].map(([model, rs]) => {
    const counted = rs.filter((r) => r.pass !== null && r.cost_usd !== null);
    const passes = counted.filter((r) => r.pass).length;
    const notices = new Set(counted.map((r) => r.fixture_id)).size;
    return {
      model,
      notices,
      passes,
      fails: counted.length - passes,
      errors: rs.filter((r) => r.pass === null).length,
      no_cost: rs.filter((r) => r.pass !== null && r.cost_usd === null).length,
      pass_rate: notices >= MIN_NOTICES_FOR_RATE ? passes / counted.length : null,
      cost_usd: rs.reduce((s, r) => s + (r.cost_usd ?? 0), 0), // zero-ok: unknown costs are counted in cost_unknown, never summed as 0
      cost_unknown: rs.filter((r) => r.cost_usd === null).length,
    };
  });
}
