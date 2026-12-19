/**
 * Loop 2, step 1: failed traces become eval cases (docs/agents/harness-improvement-loop.md).
 *
 * A failure case is one Ask Mindy question that went wrong in a recorded run, plus the check that would have caught
 * it. The failure classes are the ones Eric named (2026-12-12): wrong tool first, a missed field, a hallucinated
 * number, plus the two the recorded runs show most often (an invented entity, the same tool called again and again).
 *
 * Every case carries what was OBSERVED (the tool sequence and the offending text from the recorded run). `replayObserved`
 * grades that recording with the case's own checks: it must FAIL, or the case would not have caught the failure it was
 * written for. `src/lib/evals/failure-cases.unit.test.ts` enforces that for every committed case.
 *
 * Pure and deterministic. The live run of these cases is the `fail:` set of the ask-mindy suite.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ToolEvidence } from '@/lib/chat/eval/grade';
import { ungroundedFiguresInText } from '@/lib/ask-mindy/figure-grounding';
import type { EvalCase } from './types';
import { checkTrajectory, type Assertion, type TrajectoryExpect } from './trajectory';

export const FAILURE_CLASSES = ['wrong_tool_first', 'repeat_call', 'missed_field', 'hallucinated_number', 'invented_entity'] as const;
export type FailureClass = (typeof FAILURE_CLASSES)[number];

export interface FailureExpect extends TrajectoryExpect {
  /** Names the answer may state only when the tool evidence contains them (an invented entity otherwise). */
  grounded_names?: string[];
  /** Every dollar figure and calendar date in the answer must appear in the tool evidence. */
  grounded_figures?: boolean;
  /**
   * Missed field. Each group is one fact: when the tool evidence contains ANY term of the group, the answer must
   * contain at least one of them. When the evidence holds none of them the check does not apply (the data moved), and
   * the case records that instead of passing or failing on it.
   */
  required_if_in_evidence?: string[][];
}

export interface FailureSource {
  /** Where the failure was recorded. */
  kind: 'harness_heldout' | 'routing_audit' | 'mcp_ledger' | 'eval_run';
  /** A committed file (or an eval run's artifact path for a draft) that shows the failure. */
  ref: string;
  /** The date the failing run happened. */
  date: string;
  note: string;
}

export interface FailureObserved {
  /** Tool calls of the failing turn, in order. Empty when the recording kept no tool list. */
  tools: string[];
  /** The part of the failing answer that shows the failure. */
  answer_excerpt: string;
  /**
   * The part of the failing turn's tool evidence the check needs. The harness run kept its grades, not its raw
   * evidence, so for those cases this holds only what the grade records (`reconstructed: true`).
   */
  evidence_excerpt?: string;
  reconstructed?: boolean;
}

export interface FailureCase extends EvalCase {
  ask: string;
  surface?: 'app' | 'map';
  failure_class: FailureClass;
  source: FailureSource;
  observed: FailureObserved;
  expect: FailureExpect;
  /** Drafts come from `mineFailures` and are never run until a person promotes them. */
  status?: 'draft' | 'active';
}

export interface FailureFile { version: number; description: string; cases: FailureCase[] }

export const FAILURE_CASES_PATH = 'evals/cases/ask-mindy-failures.json';

export function loadFailureCases(root = process.cwd()): FailureCase[] {
  const f = JSON.parse(readFileSync(join(root, FAILURE_CASES_PATH), 'utf8')) as FailureFile;
  return f.cases.filter((c) => (c.status ?? 'active') === 'active');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-word, case-insensitive: "Ames" must not match "names". */
export function mentions(text: string, term: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(term)}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
}

/** All checks for one turn. A `required_if_in_evidence` group whose terms are absent from the evidence is reported
 * with `pass: true` and detail `n/a`, so it never fails a case on data that moved; `notApplicable` counts them. */
export function checkFailureCase(
  c: Pick<FailureCase, 'ask' | 'expect'>,
  tools: ReadonlyArray<Pick<ToolEvidence, 'tool' | 'result_excerpt'> & { truncated?: boolean }>,
  answer: string,
  /**
   * Tool results from earlier turns of the same conversation (a follow-up's parent). They ground facts only: tool
   * order and call counts are this turn's. A follow-up that answers from the parent's results without a new call
   * (replace-gpt4o run 2026-12-15: "$4.8M", "Dec 18, 2026" from the parent's find) is grounded, not invented.
   */
  opts: { priorTools?: ReadonlyArray<Pick<ToolEvidence, 'result_excerpt'> & { truncated?: boolean }> } = {},
): { assertions: Assertion[]; notApplicable: number } {
  const e = c.expect;
  const out: Assertion[] = checkTrajectory(c.ask, tools, answer, e);
  const grounding = [...(opts.priorTools ?? []), ...tools];
  const evidence = grounding.map((t) => t.result_excerpt ?? '').join('\n');
  let notApplicable = 0;

  if (e.grounded_names?.length) {
    const invented = e.grounded_names.filter((n) => mentions(answer, n) && !mentions(evidence, n));
    out.push({ id: 'grounded_names', pass: invented.length === 0, detail: invented.length ? `named without evidence: ${invented.join(', ')}` : 'every named entity is in the evidence (or not named)' });
  }
  if (e.grounded_figures) {
    const bad = ungroundedFiguresInText(answer, evidence);
    // A cut tool result cannot show a figure is missing: the figure may sit in the part that was cut (a row past the
    // cut, the query window in the result's trailing meta). Reported as n/a, never as a pass or an invented figure.
    const cut = grounding.some((t) => t.truncated);
    if (bad.length && cut) { notApplicable++; out.push({ id: 'grounded_figures', pass: true, na: true, detail: `n/a: tool evidence was cut, so ${bad.length} figure(s) cannot be checked: ${bad.slice(0, 6).join(', ')}` }); }
    else out.push({ id: 'grounded_figures', pass: bad.length === 0, detail: bad.length ? `figures not in the evidence: ${bad.slice(0, 6).join(', ')}` : 'every figure is in the evidence' });
  }
  (e.required_if_in_evidence ?? []).forEach((group, i) => {
    const inEvidence = group.filter((t) => mentions(evidence, t));
    if (!inEvidence.length) { notApplicable++; out.push({ id: `required_if_in_evidence:${i}`, pass: true, na: true, detail: `n/a: evidence holds none of ${group.join(' / ')}` }); return; }
    const said = group.some((t) => mentions(answer, t));
    out.push({ id: `required_if_in_evidence:${i}`, pass: said, detail: said ? `answer states ${inEvidence[0]}` : `evidence has ${inEvidence[0]}; the answer leaves it out` });
  });
  return { assertions: out, notApplicable };
}

/** Grade the recorded failing turn with the case's own checks. A case is valid only if this FAILS. */
export function replayObserved(c: FailureCase): { caught: boolean; failed: Assertion[] } {
  const tools = (c.observed.tools.length ? c.observed.tools : ['(unrecorded)']).map((tool, i) => ({
    tool,
    // The evidence excerpt belongs to the turn as a whole: attach it once.
    result_excerpt: i === 0 ? c.observed.evidence_excerpt ?? '' : '',
  }));
  // A recording without a tool list cannot be graded on trajectory: only the answer checks replay.
  const expect: FailureExpect = c.observed.tools.length ? c.expect
    : { grounded_names: c.expect.grounded_names, grounded_figures: c.expect.grounded_figures, required_if_in_evidence: c.expect.required_if_in_evidence };
  const { assertions } = checkFailureCase({ ask: c.ask, expect }, tools, c.observed.answer_excerpt);
  const failed = assertions.filter((a) => !a.pass);
  return { caught: failed.length > 0, failed };
}

/** Structural problems in a failure file (the unit test fails on any). */
export function validateFailureFile(f: FailureFile): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  for (const c of f.cases) {
    if (!/^[a-z0-9-]+$/.test(c.id)) errs.push(`${c.id}: id must be lowercase-kebab`);
    if (seen.has(c.id)) errs.push(`${c.id}: duplicate id`);
    seen.add(c.id);
    if (!FAILURE_CLASSES.includes(c.failure_class)) errs.push(`${c.id}: unknown failure_class ${c.failure_class}`);
    if (!c.ask?.trim()) errs.push(`${c.id}: empty ask`);
    if (!c.source?.ref || !/^\d{4}-\d{2}-\d{2}$/.test(c.source?.date ?? '')) errs.push(`${c.id}: source needs ref and a YYYY-MM-DD date`);
    if (!c.observed?.answer_excerpt && !c.observed?.tools?.length) errs.push(`${c.id}: observed needs the failing tools or answer`);
    if (!Object.keys(c.expect ?? {}).length) errs.push(`${c.id}: expect is empty`);
    if ((c.status ?? 'active') === 'active' && !c.blocker) errs.push(`${c.id}: an active failure case is a blocker (a fixed failure must never come back)`);
    // Public repo: no email addresses or phone numbers in recorded text.
    const text = `${c.ask} ${c.observed?.answer_excerpt ?? ''} ${c.observed?.evidence_excerpt ?? ''}`;
    if (/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text) || /\(?\b\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/.test(text)) errs.push(`${c.id}: recorded text holds an email or phone number`);
  }
  return errs;
}
