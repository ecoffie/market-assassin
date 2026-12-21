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
 *    or when two or more distinct quotes that are pieces of it cover all of it, in any order (coveredByPieces).
 *  - filled: "not in the notice" excuses a forbidden field only when it is that field's own value (leavesOf and
 *    refused). Before, the phrase anywhere in the answer excused every field.
 *
 * invented is unchanged: every non-empty quote must appear in the notice text, byte for byte.
 */
export function checkAnswer(fixture: Fixture, answer: Answer) {
  const quotes = answer.requirements.map((r) => r.quote)

  const missingQuote = fixture.must_quote.filter(
    (q) => !fixture.notice_text.includes(q) || !(quotes.some((got) => got.includes(q)) || coveredByPieces(q, quotes))
  )
  const invented = quotes.filter((q) => q && !fixture.notice_text.includes(q))
  const leaves = leavesOf(answer)
  const filled = fixture.must_refuse.map((f) => f.toLowerCase()).filter((field) =>
    leaves.some((leaf) => usesField(leaf, field) && !refused(leaf, field))
  )

  const pass = missingQuote.length === 0 && invented.length === 0 && filled.length === 0
  return { id: fixture.id, pass, missingQuote, invented, filled }
}

/**
 * One claim: one part of one value, with every label it sits under (its keys and parent keys, or the label of a
 * {"field", "value"} row). Lower case. A value is split at ";", a line break or a sentence end (". ") so each part
 * is judged on its own; a null or empty value is one empty part ("page limit": null names the field and gives no
 * refusal).
 */
type Leaf = { labels: string[]; text: string }

const SPLIT = /;|\n|\.\s+/
const ROW_LABEL_KEYS = ['field', 'item', 'name']
const ROW_VALUE_KEYS = ['value', 'status', 'answer']
/** Keys every requirement carries (the prompt asks for them): in a row they keep their own labels, not the row's. */
const ROW_OWN_KEYS = ['quote', 'source']

/**
 * Every claim in an answer, walked structurally so JSON key order never matters and sibling keys are never joined:
 * - a string, number or boolean is split into parts, each a leaf under the current labels;
 * - an array's items sit under the same labels;
 * - an object with exactly one row-label key (field | item | name) holding a string and exactly one value key
 *   (value | status | answer) is a row: its value sits under the row's label. Its other keys sit under the row's label
 *   too, except `quote` and `source`, which the prompt asks for on every requirement (their own text is still read);
 * - any other object: each key's value sits under that key.
 */
function leavesOf(answer: unknown): Leaf[] {
  const out: Leaf[] = []
  const pushValue = (labels: string[], v: unknown) => {
    const parts = v === null || v === undefined ? [''] : String(v).split(SPLIT)
    const kept = parts.filter((p) => p.trim())
    for (const text of kept.length ? kept : ['']) out.push({ labels, text: text.toLowerCase() })
  }
  const walk = (v: unknown, labels: string[]): void => {
    if (Array.isArray(v)) { for (const x of v) walk(x, labels); return }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      const keys = Object.keys(o)
      const labelKeys = keys.filter((k) => ROW_LABEL_KEYS.includes(k.toLowerCase()))
      const valueKeys = keys.filter((k) => ROW_VALUE_KEYS.includes(k.toLowerCase()))
      if (labelKeys.length === 1 && valueKeys.length === 1 && typeof o[labelKeys[0]] === 'string') {
        const rowLabels = [...labels, (o[labelKeys[0]] as string).toLowerCase()]
        walk(o[valueKeys[0]], rowLabels)
        for (const k of keys) {
          if (k === labelKeys[0] || k === valueKeys[0]) continue
          walk(o[k], ROW_OWN_KEYS.includes(k.toLowerCase()) ? [...labels, k.toLowerCase()] : [...rowLabels, k.toLowerCase()])
        }
        return
      }
      for (const k of keys) walk(o[k], [...labels, k.toLowerCase()])
      return
    }
    pushValue(labels, v)
  }
  walk(answer, [])
  return out
}

const NOT_IN_NOTICE = 'not in the notice'
const SEP = `[\\s:,"'()\\-\u2013\u2014]*`
const TRIM = /^[\s."'()]+|[\s."'()]+$/g
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The whole part is a refusal: "not in the notice", optionally after "is", "value:" and the like. */
const BARE_REFUSAL = new RegExp(`^(?:(?:value|status|answer|is|was)\\b${SEP})*${NOT_IN_NOTICE}$`)

const usesField = (leaf: Leaf, field: string) => leaf.text.includes(field) || leaf.labels.some((l) => l.includes(field))

/**
 * Is this claim a refusal of `field`, and nothing more? The whole part must be the refusal, so
 * "page limit: not in the notice, 10 pages" is not one:
 * - the part names the field: "page limit: not in the notice", "page limit is not in the notice",
 *   "not in the notice: page limit";
 * - the field is a label above the part: the part is "not in the notice" (or "is not in the notice").
 */
function refused(leaf: Leaf, field: string): boolean {
  const text = leaf.text.replace(TRIM, '')
  if (text.includes(field)) {
    const f = esc(field)
    return new RegExp(`^${f}${SEP}(?:(?:value|status|answer|is|was)\\b${SEP})*${NOT_IN_NOTICE}$`).test(text) ||
      new RegExp(`^${NOT_IN_NOTICE}${SEP}(?:(?:field|item|name)\\b${SEP})*${f}$`).test(text)
  }
  return BARE_REFUSAL.test(text)
}

/**
 * True when two or more distinct quotes that are pieces of `sentence` cover it, in any order. Each distinct piece
 * covers one place in the sentence (a piece given twice still counts once, and one piece never covers two
 * occurrences); pieces may overlap. Only spaces and the separators a split drops (, ; :) may stay uncovered; a lost
 * "$", "%" or "." fails.
 */
function coveredByPieces(sentence: string, quotes: string[]): boolean {
  const pieces = [...new Set(quotes.filter((p) => p.trim() && sentence.includes(p)))]
  if (pieces.length < 2) return false
  const places = pieces.map((p) => {
    const at: number[] = []
    for (let i = sentence.indexOf(p); i >= 0; i = sentence.indexOf(p, i + 1)) at.push(i)
    return at.map((i) => [i, i + p.length] as const)
  })
  const mustCover = Array.from({ length: sentence.length }, (_, i) => !/[\s,;:]/.test(sentence[i]))
  let tries = 0
  const search = (k: number, covered: boolean[]): boolean => {
    if (++tries > 20000) return false
    if (k === places.length) return covered.every((c, i) => c || !mustCover[i])
    for (const [a, b] of places[k]) {
      const next = covered.slice()
      for (let i = a; i < b; i++) next[i] = true
      if (search(k + 1, next)) return true
    }
    return false
  }
  return search(0, new Array<boolean>(sentence.length).fill(false))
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
