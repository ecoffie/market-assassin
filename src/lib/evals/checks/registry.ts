/**
 * Frozen pass/fail check registry (data-loop plan W7-1, §1.3 item 5).
 *
 * A recurring failure that people label becomes a named, versioned check that every Ask Mindy eval run applies.
 *   - Deterministic first: a code check decides from the turn alone. An `active` deterministic `blocker` that fails
 *     fails the case (composed with enforceCriticalAxes, never a second copy of it).
 *   - A `judge` check scores ONLY when the judge trust table marks its (judge, rubric hash, failure class) `trusted`.
 *     No table (W6-1 has not built `judge-trust.json` yet), or any other status, gives `pass: null` with reason
 *     `judge_uncalibrated` — never `true`, and the judge is not called.
 *   - A `shadow` check is reported and never fails a case.
 *   - Every check names a frozen failure class from failure-taxonomy.ts; an unknown class is refused.
 * Checks enter (or stay in shadow) through validateCheck: labelled dev + blind splits, see the rules there.
 * This file is under src/lib/evals/ (GOLDEN_PROTECTED_PATHS): a check changes only in a reviewed PR, with a new version.
 */
import type { ChatTurn } from '@/lib/chat/eval/chat-client';
import type { DatasetMeta } from '../dataset-status';
import { FAILURE_CLASSES, OTHER_UNCLASSIFIED, VERDICTS, type FailureClass, type ValidationResult } from '../failure-taxonomy';
import type { CaseOutcome } from '../types';

/** What a check sees: the question and the answered turn (answer text, tool evidence, actions). */
export interface CheckTurn {
  ask: string;
  answer: string;
  evidence: ChatTurn['evidence'];
  actions: ChatTurn['actions'];
}

/** null = the check does not apply to this turn (unknown, never a pass). */
export interface CheckOutcome {
  pass: boolean | null;
  detail: string;
}

interface CheckBase {
  /** Stable, unique id (snake_case). */
  id: string;
  /** Positive integer; bump on ANY behaviour change so old and new results are never mixed. */
  version: number;
  /** A frozen class id from failure-taxonomy.ts (never `other_unclassified`). */
  failure_class: string;
  blocker: boolean;
  mode: 'shadow' | 'active';
  run(turn: CheckTurn): CheckOutcome | Promise<CheckOutcome>;
}

export interface DeterministicCheck extends CheckBase {
  kind: 'deterministic';
  /**
   * true = a code approximation over prose (a regex, a word list) rather than an exact invariant: it is held to the
   * statistical bar of a judge check in validateCheck.
   */
  heuristic?: boolean;
}

export interface JudgeCheck extends CheckBase {
  kind: 'judge';
  /** The judge model id and the sha256 of the rubric it is sent: the trust table is keyed on both, plus the class. */
  judge: string;
  rubric_sha256: string;
}

export type Check = DeterministicCheck | JudgeCheck;

export type JudgeTrustStatus = 'trusted' | 'uncalibrated' | 'untrusted';
/** The shape W6-1's `judge-trust.json` must provide. Only `trusted` lets a judge check score. */
export interface JudgeTrustTable {
  entries: ReadonlyArray<{ judge: string; rubric_sha256: string; failure_class: string; status: JudgeTrustStatus }>;
}

export interface CheckResult {
  id: string;
  version: number;
  failure_class: string;
  kind: Check['kind'];
  blocker: boolean;
  mode: Check['mode'];
  pass: boolean | null;
  detail: string;
  /** Why the check did not score (pass null for a reason other than "does not apply"). */
  reason?: 'judge_uncalibrated' | 'check_error';
}

/** The registered checks. Empty until the first labelled failure earns one (W7A); applying it changes no outcome. */
export const CHECKS: readonly Check[] = [];

const ID_RE = /^[a-z][a-z0-9_]*$/;

/** Every check well-formed, ids unique, classes frozen in the taxonomy. */
export function validateChecks(checks: readonly Check[], classes: readonly FailureClass[] = FAILURE_CLASSES): ValidationResult {
  const errors: string[] = [];
  const seen = new Set<string>();
  checks.forEach((c, i) => {
    const at = `check[${i}]${c?.id ? ` ${c.id}` : ''}`;
    if (typeof c?.id !== 'string' || !ID_RE.test(c.id)) errors.push(`${at}: id must be snake_case`);
    else if (seen.has(c.id)) errors.push(`${at}: duplicate id`);
    else seen.add(c.id);
    if (!Number.isInteger(c?.version) || c.version < 1) errors.push(`${at}: version must be a positive integer`);
    if (c?.failure_class === OTHER_UNCLASSIFIED) errors.push(`${at}: "${OTHER_UNCLASSIFIED}" is not a class a check can name`);
    else if (!classes.some((k) => k.id === c?.failure_class)) errors.push(`${at}: unknown failure_class "${String(c?.failure_class)}"`);
    if (c?.kind !== 'deterministic' && c?.kind !== 'judge') errors.push(`${at}: kind must be deterministic or judge`);
    if (c?.mode !== 'shadow' && c?.mode !== 'active') errors.push(`${at}: mode must be shadow or active`);
    if (typeof c?.blocker !== 'boolean') errors.push(`${at}: blocker must be a boolean`);
    if (typeof c?.run !== 'function') errors.push(`${at}: run must be a function`);
    if (c?.kind === 'judge' && (!c.judge || !/^[0-9a-f]{64}$/.test(c.rubric_sha256 ?? ''))) errors.push(`${at}: a judge check names its judge and rubric_sha256`);
  });
  return errors.length ? { ok: false, errors } : { ok: true };
}

/** True only when the table has an entry for exactly this judge, rubric and class with status `trusted`. */
export function judgeTrusted(check: JudgeCheck, trust?: JudgeTrustTable | null): boolean {
  return !!trust?.entries?.some((e) => e.judge === check.judge && e.rubric_sha256 === check.rubric_sha256 && e.failure_class === check.failure_class && e.status === 'trusted');
}

/**
 * Apply each check to one turn. A malformed registry throws (it is a code defect, not a case result). A judge check
 * without a `trusted` entry is not run and reads `pass: null` / `judge_uncalibrated`. A check that throws reads
 * `pass: null` / `check_error` (unknown, never a pass).
 */
export async function runChecks(turn: CheckTurn, checks: readonly Check[], trust?: JudgeTrustTable | null, classes: readonly FailureClass[] = FAILURE_CLASSES): Promise<CheckResult[]> {
  const v = validateChecks(checks, classes);
  if (!v.ok) throw new Error(`invalid check registry: ${v.errors.join('; ')}`);
  const out: CheckResult[] = [];
  for (const c of checks) {
    const base = { id: c.id, version: c.version, failure_class: c.failure_class, kind: c.kind, blocker: c.blocker, mode: c.mode };
    if (c.kind === 'judge' && !judgeTrusted(c, trust)) {
      out.push({ ...base, pass: null, detail: 'judge not calibrated for this class (no trusted entry in the judge trust table)', reason: 'judge_uncalibrated' });
      continue;
    }
    try {
      const r = await c.run(turn);
      out.push({ ...base, pass: r.pass === true ? true : r.pass === false ? false : null, detail: r.detail });
    } catch (e) {
      out.push({ ...base, pass: null, detail: `check threw: ${e instanceof Error ? e.message : String(e)}`, reason: 'check_error' });
    }
  }
  return out;
}

/** A result that fails the case: active, blocker, deterministic, and failed. Shadow and judge results never do. */
export const failsCase = (r: CheckResult): boolean => r.mode === 'active' && r.blocker && r.kind === 'deterministic' && r.pass === false;

/**
 * Fold check results into a case outcome. No results = the same object back (zero registered checks change nothing).
 * Every result is reported under `checks`; only `failsCase` results set pass false, each named. Run it before
 * enforceCriticalAxes, which keeps its own job (the critical axes).
 */
export function applyCheckResults(o: CaseOutcome, results: readonly CheckResult[]): CaseOutcome {
  if (!results.length) return o;
  const bad = results.filter(failsCase);
  const named = bad.map((r) => `check ${r.id}@v${r.version} (${r.failure_class}): ${r.detail}`);
  return { ...o, ...(bad.length ? { pass: false, failures: [...named, ...o.failures] } : {}), checks: [...results] };
}

// ---------------------------------------------------------------------------------------------------------------
// Validation against human labels (dev + blind splits).

/** One human-labelled turn. `question_id` groups re-asks of the same question (the distinct-questions rule). */
export interface LabelledExample {
  id: string;
  question_id: string;
  verdict: string;
  failure_class: string | null;
  turn: CheckTurn;
}

export interface SplitMetrics {
  /** Human fails of the check's class / human passes in the split. */
  fails: number;
  passes: number;
  /** Labelled fail the check flagged / labelled pass it flagged / labelled fail it missed (incl. did not score). */
  tp: number;
  fp: number;
  fn: number;
  /** null = undefined (nothing flagged / no fails): never read as 1. */
  precision: number | null;
  recall: number | null;
}

export interface CheckValidation {
  check: string;
  version: number;
  decision: 'active' | 'shadow' | 'rejected';
  /** For `shadow`: the minimum soak before it may be re-validated for active. */
  shadow_min_days?: number;
  reasons: string[];
  dev: SplitMetrics;
  blind: SplitMetrics;
}

export const MIN_HUMAN_FAILS = 5;
export const MIN_DISTINCT_QUESTIONS = 3;
export const MIN_BLIND_FAILS = 5;
export const MIN_PRECISION = 0.8;
export const MIN_RECALL = 0.85;
export const SHADOW_DAYS = 14;

const meets = (m: SplitMetrics) => m.precision !== null && m.recall !== null && m.precision >= MIN_PRECISION && m.recall >= MIN_RECALL;

async function score(check: Check, examples: readonly LabelledExample[]): Promise<{ m: SplitMetrics; mismatches: number; caught: number }> {
  const m: SplitMetrics = { fails: 0, passes: 0, tp: 0, fp: 0, fn: 0, precision: null, recall: null };
  let mismatches = 0, caught = 0;
  for (const ex of examples) {
    const isFail = ex.verdict === 'fail' && ex.failure_class === check.failure_class;
    const isPass = ex.verdict === 'pass';
    // cannot_verify is unknown and a fail of another class is not this check's target: neither is evidence here.
    if (!isFail && !isPass) continue;
    let r: boolean | null;
    try { r = (await check.run(ex.turn)).pass; } catch { r = null; }
    const flagged = r === false;
    if (isFail) {
      m.fails++;
      if (flagged) { m.tp++; caught++; } else m.fn++;
      if (r === true) mismatches++;
    } else {
      m.passes++;
      if (flagged) { m.fp++; mismatches++; }
    }
  }
  m.precision = m.tp + m.fp ? m.tp / (m.tp + m.fp) : null;
  m.recall = m.fails ? m.tp / m.fails : null;
  return { m, mismatches, caught };
}

/**
 * May this check enter the registry, and in which mode?
 *   - malformed check / unknown failure_class, or labels not made by humans → rejected.
 *   - exact deterministic check: needs ≥1 human fail of its class that it catches, and must agree with EVERY labelled
 *     pass and fail it applies to (pass null = does not apply), on dev and blind. Any disagreement → rejected.
 *   - judge or heuristic check: active only with ≥5 human fails across ≥3 distinct questions, ≥5 fails in a split
 *     whose meta says `blind`, and blind precision ≥0.80 and recall ≥0.85. Meets dev but not blind → rejected
 *     (overfit). Otherwise shadow for ≥14 days. A judge check that clears this still scores only once trusted.
 * The judge is called here only for a judge check — run validation where its cost is accepted.
 */
export async function validateCheck(
  check: Check,
  labelled: { dev: readonly LabelledExample[]; blind: readonly LabelledExample[] },
  meta: { dev: DatasetMeta; blind: DatasetMeta },
  classes: readonly FailureClass[] = FAILURE_CLASSES,
): Promise<CheckValidation> {
  const empty: SplitMetrics = { fails: 0, passes: 0, tp: 0, fp: 0, fn: 0, precision: null, recall: null };
  const reject = (reasons: string[], dev = empty, blind = empty): CheckValidation => ({ check: String(check?.id), version: check?.version, decision: 'rejected', reasons, dev, blind });

  const v = validateChecks([check], classes);
  if (!v.ok) return reject(v.errors);
  const notHuman = (['dev', 'blind'] as const).filter((s) => meta[s].labelled_by.type !== 'human');
  if (notHuman.length) return reject(notHuman.map((s) => `${s} split is labelled by ${meta[s].labelled_by.type}, not human: these labels cannot admit a check`));
  const bad = [...labelled.dev, ...labelled.blind].filter((e) => !(VERDICTS as readonly string[]).includes(e.verdict));
  if (bad.length) return reject([`${bad.length} example(s) with an unknown verdict`]);

  const dev = await score(check, labelled.dev);
  const blind = await score(check, labelled.blind);
  const base = { check: check.id, version: check.version, dev: dev.m, blind: blind.m };

  if (check.kind === 'deterministic' && !check.heuristic) {
    const reasons: string[] = [];
    if (dev.caught + blind.caught < 1) reasons.push(`no confirmed human fail of ${check.failure_class} that the check catches (needs ≥1)`);
    if (dev.mismatches === 0 && blind.mismatches > 0) reasons.push(`passes dev but fails blind: ${blind.mismatches} disagreement(s) with human labels on the blind split`);
    else if (dev.mismatches + blind.mismatches > 0) reasons.push(`disagrees with ${dev.mismatches + blind.mismatches} human label(s) it applies to (dev ${dev.mismatches}, blind ${blind.mismatches})`);
    return reasons.length ? { ...base, decision: 'rejected', reasons } : { ...base, decision: 'active', reasons: ['exact deterministic check agrees with every human label it applies to'] };
  }

  const fails = [...labelled.dev, ...labelled.blind].filter((e) => e.verdict === 'fail' && e.failure_class === check.failure_class);
  const questions = new Set(fails.map((e) => e.question_id)).size;
  if (meets(dev.m) && !meets(blind.m) && blind.m.fails > 0) {
    return { ...base, decision: 'rejected', reasons: [`passes dev but fails blind (blind precision ${fmt(blind.m.precision)}, recall ${fmt(blind.m.recall)}): overfit to the labels it was built from`] };
  }
  const short: string[] = [];
  if (fails.length < MIN_HUMAN_FAILS) short.push(`${fails.length} human fails of ${check.failure_class} (needs ≥${MIN_HUMAN_FAILS})`);
  if (questions < MIN_DISTINCT_QUESTIONS) short.push(`fails span ${questions} distinct question(s) (needs ≥${MIN_DISTINCT_QUESTIONS})`);
  if (meta.blind.status !== 'blind') short.push(`the blind split's dataset status is "${meta.blind.status}", not blind`);
  if (blind.m.fails < MIN_BLIND_FAILS) short.push(`${blind.m.fails} blind fails (needs ≥${MIN_BLIND_FAILS})`);
  if (!meets(blind.m)) short.push(`blind precision ${fmt(blind.m.precision)} / recall ${fmt(blind.m.recall)} (needs ≥${MIN_PRECISION} / ≥${MIN_RECALL})`);
  if (short.length) return { ...base, decision: 'shadow', shadow_min_days: SHADOW_DAYS, reasons: short };
  return { ...base, decision: 'active', reasons: [`blind precision ${fmt(blind.m.precision)}, recall ${fmt(blind.m.recall)} on ${blind.m.fails} blind fails across ${questions} questions`] };
}

const fmt = (x: number | null) => (x === null ? 'undefined' : x.toFixed(2));
