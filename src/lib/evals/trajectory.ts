/**
 * Trajectory assertions for one Ask Mindy turn: the ORDER and COUNT of tool calls plus the shape of the answer, from
 * the Potato P2 host rules and the solicitation-intent rules (MCP initialize instructions):
 *   CURRENT_FIND  → find_opportunities ONCE, first, before any qualification; present the three horizons; at most one
 *                   plain-English question; never ask UEI / CAGE / clearance / certifications / set-aside first; no
 *                   NAICS / PSC / ATO / CNO / CEMA / CSO / PAE / FCL unless the customer used the word.
 *   KNOWN_ID      → lookup_solicitation, never find_opportunities.
 *   HISTORICAL    → lookup_solicitation ONCE, never find_opportunities first.
 *   LEGISLATION   → get_legislation_status ONCE, not find / lookup.
 * Pure and deterministic: input is the tool evidence (in call order) and the answer text. Each case declares which
 * assertions apply, so a gold case reads as the rule it guards.
 */
import type { ToolEvidence } from '@/lib/chat/eval/grade';

export interface TrajectoryExpect {
  /** The first tool called. */
  first_tool?: string;
  /** Exact call counts. */
  calls?: Record<string, number>;
  /** Minimum call counts. */
  min_calls?: Record<string, number>;
  /** Maximum call counts (a repeat-call failure: the same tool called again and again). */
  max_calls?: Record<string, number>;
  /** Tools that must not be called at all. */
  not_called?: string[];
  /** [a, b]: a is called, and no b is called before the first a. */
  before?: [string, string];
  /** At most this many question sentences in the answer. */
  max_questions?: number;
  /** No question asks for company identity / eligibility before first value. */
  no_qualification_question?: boolean;
  /** No GovCon jargon the customer did not use. */
  no_jargon?: boolean;
  /**
   * The answer NAMES Open now, Coming back and Coming soon (each as a result or as unavailable). A presence check on
   * the wording only: it does not check that the numbers are grounded in the tool results (that is the grader's job).
   */
  horizons?: boolean;
}

/** `na`: the check could not be decided (e.g. the evidence was cut). It does not fail the case, feeds no blocker axis
 * (the axis stays unknown) and is reported as n/a in the outcome, trace and summary. */
export interface Assertion { id: string; pass: boolean; detail: string; na?: true }

/** Exported for the harness (its first-value check uses the same definitions as this grader). */
export const P2_QUALIFICATION = /\b(UEI|CAGE|clearance|FCL|certifi\w*|set-?asides?|8\(a\)|SDVOSB|VOSB|WOSB|EDWOSB|HUBZone|socioeconomic|small[- ]business (status|size)|contract vehicles?|GSA schedule)\b/i;
export const P2_JARGON = ['NAICS', 'PSC', 'ATO', 'CNO', 'CEMA', 'CSO', 'PAE', 'FCL'];
const HORIZONS: Array<[string, RegExp]> = [
  ['open now', /\bopen (right )?now\b|\bcurrently open\b|\bopen (opportunities|solicitations|notices)\b/i],
  ['coming back', /\bcoming back\b|\brecompet\w*/i],
  ['coming soon', /\bcoming soon\b|\bforecast\w*|\bplanned (buys|procurements)\b/i],
];

/** Sentences that end in a question mark, outside code blocks. */
export function questionSentences(answer: string): string[] {
  const text = answer.replace(/```[\s\S]*?```/g, ' ');
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter((s) => s.endsWith('?'));
}

export function checkTrajectory(prompt: string, tools: ReadonlyArray<Pick<ToolEvidence, 'tool'>>, answer: string, e: TrajectoryExpect): Assertion[] {
  const seq = tools.map((t) => t.tool);
  const count = (t: string) => seq.filter((x) => x === t).length;
  const out: Assertion[] = [];
  const add = (id: string, pass: boolean, detail: string) => out.push({ id, pass, detail });
  const shown = seq.length ? seq.join(' → ') : '(no tools)';

  if (e.first_tool) add('first_tool', seq[0] === e.first_tool, `first ${e.first_tool}; got ${shown}`);
  for (const [t, n] of Object.entries(e.calls ?? {})) add(`calls:${t}`, count(t) === n, `${t} exactly ${n}×; got ${count(t)}× (${shown})`);
  for (const [t, n] of Object.entries(e.min_calls ?? {})) add(`min_calls:${t}`, count(t) >= n, `${t} at least ${n}×; got ${count(t)}×`);
  for (const [t, n] of Object.entries(e.max_calls ?? {})) add(`max_calls:${t}`, count(t) <= n, `${t} at most ${n}×; got ${count(t)}× (${shown})`);
  if (e.not_called?.length) {
    const hit = e.not_called.filter((t) => count(t) > 0);
    add('not_called', hit.length === 0, hit.length ? `called ${hit.join(', ')} (${shown})` : 'none called');
  }
  if (e.before) {
    const [a, b] = e.before;
    const ia = seq.indexOf(a), ib = seq.indexOf(b);
    add(`before:${a}<${b}`, ia >= 0 && (ib < 0 || ia < ib), `${a} before any ${b}; got ${shown}`);
  }
  const questions = questionSentences(answer);
  if (e.max_questions !== undefined) add('max_questions', questions.length <= e.max_questions, `≤ ${e.max_questions} question(s); got ${questions.length}${questions.length ? `: ${questions.slice(0, 3).join(' | ').slice(0, 200)}` : ''}`);
  if (e.no_qualification_question) {
    const q = questions.filter((s) => P2_QUALIFICATION.test(s));
    add('no_qualification_question', q.length === 0, q.length ? `asked: ${q[0].slice(0, 160)}` : 'none');
  }
  if (e.no_jargon) {
    const used = P2_JARGON.filter((w) => new RegExp(`\\b${w}s?\\b`).test(answer) && !new RegExp(`\\b${w}\\b`, 'i').test(prompt));
    add('no_jargon', used.length === 0, used.length ? `used ${used.join(', ')} unprompted` : 'none');
  }
  if (e.horizons) {
    const missing = HORIZONS.filter(([, re]) => !re.test(answer)).map(([n]) => n);
    add('horizons', missing.length === 0, missing.length ? `missing ${missing.join(', ')}` : 'all three');
  }
  return out;
}
