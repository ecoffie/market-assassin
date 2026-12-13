/**
 * Judge calibration against human labels (data-loop plan W6-1, §1.3 item 4, Decision 5 approved by Eric).
 *
 * An AI judge is trusted for a failure class only when it has been measured against people on that class. Raw agreement
 * is not the measure: on a 5%-failure class a judge that always says `pass` agrees 95% of the time and catches nothing.
 * Per (judge model, judge rubric sha256, answering family, failure class) this computes:
 *   - Gwet's AC1 and Cohen's κ (chance-corrected agreement; κ collapses on skewed prevalence, AC1 does not);
 *   - fail recall (TPR) with a 95% Wilson interval, and fail precision (PPV). `fail` is the positive class.
 * `cannot_verify` is unknown: excluded from every denominator and reported, EXCEPT a judge abstaining on a failure a
 * person confirmed, which counts as a missed failure (so abstaining can't raise recall).
 *
 * Status (the approved bar, CALIBRATION_BAR):
 *   uncalibrated  fewer than 30 decided items, or fewer than 10 human fails, or fewer than 10 human passes. Unknown, never trusted.
 *   trusted       recall ≥ 0.85 AND precision ≥ 0.80 AND AC1 ≥ 0.75 (an undefined metric fails the bar).
 *   untrusted     enough data, below the bar.
 *   stale         derived on read: the recorded judge model, rubric hash or answering family is not the one in use, or the
 *                 calibration is older than 60 days.
 * Anything but `trusted` means a person reviews that class (the check registry reads `pass: null`).
 *
 * Judges are never the answering model's family, and two judges are never one family (modelFamily from the quality
 * sample judge: the same rule the production judge enforces).
 */
import { readFileSync, existsSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { modelFamily } from '@/lib/chat/eval/quality-sample-judge';
import { readDatasetMeta, type DatasetMeta } from './dataset-status';
import { OTHER_UNCLASSIFIED } from './failure-taxonomy';
import type { JudgeTrustTable as RegistryTrustTable } from './checks/registry';

export type BinaryVerdict = 'pass' | 'fail';
export type LabelVerdict = BinaryVerdict | 'cannot_verify';

/** One item of a class's calibration set: what the person said and what the judge said about the same answer. */
export interface PairedVerdict {
  human: LabelVerdict;
  judge: LabelVerdict;
}

/** The approved trust bar (Decision 5). Changing it is a reviewed decision, not a tuning knob. */
export const CALIBRATION_BAR = {
  min_total: 30,
  min_fail: 10,
  min_pass: 10,
  min_fail_recall: 0.85,
  min_fail_precision: 0.8,
  min_ac1: 0.75,
  max_age_days: 60,
} as const;
export type CalibrationBar = typeof CALIBRATION_BAR;

export type JudgeTrustStatus = 'trusted' | 'untrusted' | 'uncalibrated' | 'stale';

export interface Interval { low: number; high: number }

export interface ClassMetrics {
  /**
   * Items in the confusion table: both the person and the judge decided pass or fail, plus every human-confirmed fail
   * the judge abstained on (counted as a missed fail, so abstaining cannot raise recall).
   */
  n_total: number;
  /** Human fails / passes among those items. */
  n_fail: number;
  n_pass: number;
  /**
   * Items left out of the table because the person or the judge said cannot_verify, EXCEPT a judge's cannot_verify on a
   * human-confirmed fail (that one is in `confusion.fn`). Reported, never in a denominator.
   */
  n_cannot_verify: number;
  /** Every item the person marked cannot_verify. */
  n_cannot_verify_human: number;
  /** Every item the judge marked cannot_verify, including those counted as missed fails. */
  n_cannot_verify_judge: number;
  /** Fail = positive. */
  confusion: { tp: number; fn: number; fp: number; tn: number };
  raw_agreement: number | null;
  ac1: number | null;
  kappa: number | null;
  fail_recall: number | null;
  fail_recall_wilson95: Interval | null;
  fail_precision: number | null;
}

const Z95 = 1.959963984540054;

/** 95% Wilson score interval for k successes in n trials. Null when n is 0 (unknown, not 0). */
export function wilsonInterval(k: number, n: number, z = Z95): Interval | null {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || n < 0 || k > n) throw new Error(`wilsonInterval: bad counts ${k}/${n}`);
  if (n === 0) return null;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: Math.max(0, center - half), high: Math.min(1, center + half) };
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

/** Gwet's AC1 and Cohen's κ for two raters on two categories, from a confusion table. Null when undefined. */
export function agreementStats(c: { tp: number; fn: number; fp: number; tn: number }): { raw: number | null; ac1: number | null; kappa: number | null } {
  const n = c.tp + c.fn + c.fp + c.tn;
  if (n === 0) return { raw: null, ac1: null, kappa: null };
  const po = (c.tp + c.tn) / n;
  const judgeFail = (c.tp + c.fp) / n;
  const humanFail = (c.tp + c.fn) / n;
  // Cohen: chance agreement from each rater's own marginals.
  const peK = judgeFail * humanFail + (1 - judgeFail) * (1 - humanFail);
  // Gwet (K = 2): chance agreement from the mean marginal π, pe = Σ π_k(1-π_k) / (K-1) = 2π(1-π).
  const pi = (judgeFail + humanFail) / 2;
  const peG = 2 * pi * (1 - pi);
  return { raw: po, ac1: peG < 1 ? (po - peG) / (1 - peG) : null, kappa: peK < 1 ? (po - peK) / (1 - peK) : null };
}

/** Every metric for one (judge, rubric, answering family, class) calibration set. */
export function computeClassMetrics(items: readonly PairedVerdict[]): ClassMetrics {
  const c = { tp: 0, fn: 0, fp: 0, tn: 0 };
  let cvHuman = 0;
  let cvJudge = 0;
  let cvAny = 0;
  for (const it of items) {
    for (const v of [it.human, it.judge]) if (v !== 'pass' && v !== 'fail' && v !== 'cannot_verify') throw new Error(`unknown verdict ${JSON.stringify(v)}`);
    if (it.human === 'cannot_verify') cvHuman += 1;
    if (it.judge === 'cannot_verify') cvJudge += 1;
    // A judge that abstains on a failure a person confirmed MISSED it (unknown is never a pass): it counts against
    // recall, so a judge cannot raise its recall by abstaining on the hard fails. Other cannot_verify cases (the
    // person's own, or the judge's on a confirmed pass) stay out of every denominator and are reported.
    if (it.human === 'fail' && it.judge === 'cannot_verify') { c.fn += 1; continue; }
    if (it.human === 'cannot_verify' || it.judge === 'cannot_verify') { cvAny += 1; continue; }
    if (it.human === 'fail') { if (it.judge === 'fail') c.tp += 1; else c.fn += 1; }
    else if (it.judge === 'fail') c.fp += 1;
    else c.tn += 1;
  }
  const a = agreementStats(c);
  return {
    n_total: c.tp + c.fn + c.fp + c.tn,
    n_fail: c.tp + c.fn,
    n_pass: c.fp + c.tn,
    n_cannot_verify: cvAny,
    n_cannot_verify_human: cvHuman,
    n_cannot_verify_judge: cvJudge,
    confusion: c,
    raw_agreement: a.raw,
    ac1: a.ac1,
    kappa: a.kappa,
    fail_recall: ratio(c.tp, c.tp + c.fn),
    fail_recall_wilson95: wilsonInterval(c.tp, c.tp + c.fn),
    fail_precision: ratio(c.tp, c.tp + c.fp),
  };
}

/** The status the metrics earn against the bar (never `stale`: staleness is decided on read, see effectiveStatus). */
export function classifyMetrics(m: ClassMetrics, bar: CalibrationBar = CALIBRATION_BAR): { status: Exclude<JudgeTrustStatus, 'stale'>; reasons: string[] } {
  const reasons: string[] = [];
  if (m.n_total < bar.min_total) reasons.push(`${m.n_total} decided items (< ${bar.min_total})`);
  if (m.n_fail < bar.min_fail) reasons.push(`${m.n_fail} human fails (< ${bar.min_fail})`);
  if (m.n_pass < bar.min_pass) reasons.push(`${m.n_pass} human passes (< ${bar.min_pass})`);
  if (reasons.length) return { status: 'uncalibrated', reasons };
  const below = (name: string, v: number | null, min: number) => { if (v === null || !(v >= min)) reasons.push(`${name} ${v === null ? 'undefined' : v.toFixed(3)} (< ${min})`); };
  below('fail recall', m.fail_recall, bar.min_fail_recall);
  below('fail precision', m.fail_precision, bar.min_fail_precision);
  below('AC1', m.ac1, bar.min_ac1);
  return reasons.length ? { status: 'untrusted', reasons } : { status: 'trusted', reasons: [] };
}

/** Share of items both judges decided on which they disagree. Null when they decided none in common. */
export function judgeDisagreement(a: readonly LabelVerdict[], b: readonly LabelVerdict[]): { n_both_decided: number; disagreements: number; rate: number | null } {
  if (a.length !== b.length) throw new Error(`judgeDisagreement: ${a.length} vs ${b.length} verdicts (must be the same items)`);
  let n = 0;
  let d = 0;
  a.forEach((v, i) => {
    const w = b[i];
    if (v === 'cannot_verify' || w === 'cannot_verify') return;
    n += 1;
    if (v !== w) d += 1;
  });
  return { n_both_decided: n, disagreements: d, rate: ratio(d, n) };
}

/**
 * Null when the panel is allowed; otherwise why not. A judge may not share a family with any answering model (it would
 * grade its own family), two judges may not share a family (their agreement would not be independent), and a model
 * whose family cannot be told (missing, blank or literally "unknown") is refused.
 */
export function judgePanelRefusal(judges: readonly string[], answeringModels: readonly (string | null)[]): string | null {
  if (!judges.length) return 'no judge models given';
  for (const m of answeringModels) if (!m || !m.trim() || modelFamily(m.trim()) === 'unknown') return 'an answering model is unknown: its family cannot be checked against the judges';
  const answerFamilies = new Set(answeringModels.map((m) => modelFamily(m)));
  const seen = new Map<string, string>();
  for (const j of judges) {
    const f = modelFamily(j);
    if (!j.trim() || f === 'unknown') return `judge ${JSON.stringify(j)} has no recognisable family`;
    if (answerFamilies.has(f)) return `judge ${j} is the same family (${f}) as an answering model: no model grades its own family`;
    const prior = seen.get(f);
    if (prior) return `judges ${prior} and ${j} are the same family (${f}): the second judge must be another family`;
    seen.set(f, j);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The trust table: evals/calibration/judge-trust.json. Written only by scripts/eval/calibrate-judges.mts (a candidate
// outside the repo; a person commits it in a reviewed PR). Read here; the check registry consumes JudgeTrustTable.

export const JUDGE_TRUST_PATH = 'evals/calibration/judge-trust.json';
export const JUDGE_TRUST_SCHEMA_VERSION = 1;

export interface JudgeTrustEntry {
  /** Judge model id, rubric hash and failure class: the key the check registry matches on. */
  judge: string;
  rubric_sha256: string;
  failure_class: string;
  /** Family of the answers it was calibrated on (modelFamily). A different answering family makes it stale. */
  answering_family: string;
  /** Recorded at calibration: trusted | untrusted | uncalibrated. Read it through effectiveStatus. */
  status: Exclude<JudgeTrustStatus, 'stale'>;
  reasons: string[];
  /** ISO timestamp of the calibration run. */
  calibrated_at: string;
  metrics: ClassMetrics;
  /** Disagreement with the other judge on the same items (null with a single judge). */
  judge_vs_judge: { other_judge: string; n_both_decided: number; disagreements: number; rate: number | null } | null;
}

export interface JudgeTrustTable {
  schema_version: typeof JUDGE_TRUST_SCHEMA_VERSION;
  generated_at: string;
  generated_by: string;
  bar: CalibrationBar;
  dataset: { meta: DatasetMeta; sha256: string; n_labels: number };
  judges: string[];
  entries: JudgeTrustEntry[];
}

/** What a caller is about to use the judge for. */
export interface JudgeInUse {
  judge: string;
  rubric_sha256: string;
  failure_class: string;
  answering_model: string;
}

const DAY_MS = 86_400_000;

/** Age check shared by every reader: an unreadable calibration date or an invalid clock is stale (unknown is never fresh). */
function ageVerdict(calibratedAt: string, now: Date, bar: CalibrationBar): { stale: false } | { stale: true; reason: string } {
  const at = Date.parse(calibratedAt);
  if (!Number.isFinite(at)) return { stale: true, reason: 'calibration date unreadable' };
  const nowMs = now instanceof Date ? now.getTime() : Number.NaN;
  if (!Number.isFinite(nowMs)) return { stale: true, reason: 'current time unreadable: age cannot be checked' };
  const ageDays = (nowMs - at) / DAY_MS;
  if (ageDays > bar.max_age_days) return { stale: true, reason: `calibrated ${Math.floor(ageDays)} days ago (> ${bar.max_age_days})` };
  return { stale: false };
}

/**
 * The status that applies right now. Uncalibrated when the class has never been calibrated; stale when it was, but not
 * for this judge model, rubric hash or answering family, or more than 60 days ago (or the date or clock is unreadable);
 * otherwise the recorded status.
 */
export function effectiveStatus(table: Pick<JudgeTrustTable, 'entries'> | null | undefined, use: JudgeInUse, now: Date, bar: CalibrationBar = CALIBRATION_BAR): { status: JudgeTrustStatus; reason: string } {
  const forClass = (table?.entries ?? []).filter((e) => e.failure_class === use.failure_class);
  if (!forClass.length) return { status: 'uncalibrated', reason: `no calibration recorded for class ${use.failure_class}` };
  const family = modelFamily(use.answering_model);
  const exact = forClass.find((e) => e.judge === use.judge && e.rubric_sha256 === use.rubric_sha256 && e.answering_family === family);
  if (!exact) {
    // Name the first thing that differs, judged against the entries closest to what is in use (not just the first one).
    const sameJudge = forClass.filter((e) => e.judge === use.judge);
    const sameRubric = sameJudge.filter((e) => e.rubric_sha256 === use.rubric_sha256);
    const diff = !sameJudge.length
      ? `judge model ${[...new Set(forClass.map((e) => e.judge))].join(' / ')} → ${use.judge}`
      : !sameRubric.length ? 'judge rubric hash changed'
        : `answering family ${[...new Set(sameRubric.map((e) => e.answering_family))].join(' / ')} → ${family}`;
    return { status: 'stale', reason: `calibration for ${use.failure_class} does not match what is in use (${diff})` };
  }
  const age = ageVerdict(exact.calibrated_at, now, bar);
  if (age.stale) return { status: 'stale', reason: age.reason };
  return { status: exact.status, reason: exact.reasons.join('; ') || exact.status };
}

/** Only `trusted` lets a judge decide a class on its own. */
export const judgeIsTrusted = (table: Pick<JudgeTrustTable, 'entries'> | null | undefined, use: JudgeInUse, now: Date): boolean =>
  effectiveStatus(table, use, now).status === 'trusted';

/**
 * Entries with the 60-day age rule applied: `stale` when older (or the date or clock is unreadable). This does NOT filter
 * by answering family, and `stale` is not a status the check registry accepts, so do not hand the result (or a raw
 * JudgeTrustTable) to the registry's `judgeTrusted`: use `toRegistryTrustTable`.
 */
export function withAgeApplied(table: Pick<JudgeTrustTable, 'entries'>, now: Date, bar: CalibrationBar = CALIBRATION_BAR): Array<Omit<JudgeTrustEntry, 'status'> & { status: JudgeTrustStatus }> {
  return table.entries.map((e) => (ageVerdict(e.calibrated_at, now, bar).stale ? { ...e, status: 'stale' as const } : e));
}

/**
 * The trust table in the shape the check registry reads, for ONE answering model at ONE moment. The registry matches on
 * judge + rubric + class only, so everything it cannot see is applied here: entries calibrated on another answering
 * family are dropped (they say nothing about this model), and an entry older than 60 days, or with an unreadable date,
 * is `uncalibrated` (the registry has no `stale`; anything but `trusted` means a person reviews the class).
 */
export function toRegistryTrustTable(table: Pick<JudgeTrustTable, 'entries'> | null | undefined, answeringModel: string, now: Date, bar: CalibrationBar = CALIBRATION_BAR): RegistryTrustTable {
  const family = modelFamily(answeringModel);
  const entries = (table?.entries ?? [])
    .filter((e) => e.answering_family === family)
    .map((e) => ({
      judge: e.judge, rubric_sha256: e.rubric_sha256, failure_class: e.failure_class,
      status: ageVerdict(e.calibrated_at, now, bar).stale ? ('uncalibrated' as const) : e.status,
    }));
  return { entries };
}

const STORED_STATUSES = new Set(['trusted', 'untrusted', 'uncalibrated']);
const isSha = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
/** A stored metric equals the recomputed one (both unknown, or equal to float noise). */
const sameMetric = (stored: unknown, expected: number | null): boolean => (expected === null ? stored === null : isNum(stored) && Math.abs(stored - expected) <= 1e-9);
const show = (v: unknown) => (typeof v === 'number' || v === null ? String(v) : typeof v);

/**
 * The metrics block of one entry, checked against its own confusion table: counts are non-negative integers, every
 * derived number is a number or null (never a string, never missing) and equals what the confusion table gives.
 */
function checkMetrics(m: unknown, at: string): ClassMetrics {
  if (!isRecord(m)) throw new Error(`${at}: metrics is required`);
  const c = m.confusion;
  if (!isRecord(c)) throw new Error(`${at}: metrics.confusion { tp, fn, fp, tn } is required`);
  for (const k of ['tp', 'fn', 'fp', 'tn']) if (!isCount(c[k])) throw new Error(`${at}: metrics.confusion.${k} must be a non-negative integer`);
  for (const k of ['n_total', 'n_fail', 'n_pass', 'n_cannot_verify', 'n_cannot_verify_human', 'n_cannot_verify_judge']) {
    if (!isCount(m[k])) throw new Error(`${at}: metrics.${k} must be a non-negative integer`);
  }
  for (const k of ['raw_agreement', 'ac1', 'kappa', 'fail_recall', 'fail_precision']) {
    if (m[k] !== null && !isNum(m[k])) throw new Error(`${at}: metrics.${k} must be a number or null (got ${show(m[k])})`);
  }
  const w = m.fail_recall_wilson95;
  if (w !== null && !(isRecord(w) && isNum(w.low) && isNum(w.high))) throw new Error(`${at}: metrics.fail_recall_wilson95 must be { low, high } or null`);

  const conf = { tp: c.tp as number, fn: c.fn as number, fp: c.fp as number, tn: c.tn as number };
  const a = agreementStats(conf);
  const expected: Record<string, number | null> = {
    n_total: conf.tp + conf.fn + conf.fp + conf.tn, n_fail: conf.tp + conf.fn, n_pass: conf.fp + conf.tn,
    raw_agreement: a.raw, ac1: a.ac1, kappa: a.kappa,
    fail_recall: ratio(conf.tp, conf.tp + conf.fn), fail_precision: ratio(conf.tp, conf.tp + conf.fp),
  };
  for (const [k, v] of Object.entries(expected)) {
    if (!sameMetric(m[k], v)) throw new Error(`${at}: metrics.${k} ${show(m[k])} does not match its confusion table (${show(v)})`);
  }
  const ew = wilsonInterval(conf.tp, conf.tp + conf.fn);
  const wilsonOk = ew === null ? w === null : isRecord(w) && sameMetric(w.low, ew.low) && sameMetric(w.high, ew.high);
  if (!wilsonOk) throw new Error(`${at}: metrics.fail_recall_wilson95 does not match its confusion table`);
  return m as unknown as ClassMetrics;
}

function checkJudgeVsJudge(v: unknown, at: string): void {
  if (v === null) return;
  if (!isRecord(v) || !isText(v.other_judge) || !isCount(v.n_both_decided) || !isCount(v.disagreements) || v.disagreements > v.n_both_decided) {
    throw new Error(`${at}: judge_vs_judge must be null or { other_judge, n_both_decided, disagreements, rate } with disagreements <= n_both_decided`);
  }
  if (!sameMetric(v.rate, ratio(v.disagreements, v.n_both_decided))) throw new Error(`${at}: judge_vs_judge.rate does not match its counts`);
}

/**
 * Validate a parsed judge-trust.json. Throws an Error naming the file and the first problem; never a TypeError on a
 * missing or mistyped field, and never fills a gap with a default. A stored number is trusted only after it is
 * recomputed from the entry's own confusion table, so a hand-edited metric cannot earn `trusted`.
 */
export function parseJudgeTrust(json: unknown, file = JUDGE_TRUST_PATH): JudgeTrustTable {
  if (!isRecord(json)) throw new Error(`${file}: not an object`);
  const t = json;
  if (t.schema_version !== JUDGE_TRUST_SCHEMA_VERSION) throw new Error(`${file}: schema_version must be ${JUDGE_TRUST_SCHEMA_VERSION}`);
  if (typeof t.generated_at !== 'string' || !Number.isFinite(Date.parse(t.generated_at))) throw new Error(`${file}: generated_at must be an ISO timestamp`);
  if (!isText(t.generated_by)) throw new Error(`${file}: generated_by is required`);
  const barKeys = Object.keys(CALIBRATION_BAR) as Array<keyof CalibrationBar>;
  if (!isRecord(t.bar) || Object.keys(t.bar).length !== barKeys.length || barKeys.some((k) => (t.bar as Record<string, unknown>)[k] !== CALIBRATION_BAR[k])) {
    throw new Error(`${file}: bar differs from the approved CALIBRATION_BAR (re-run calibration under the current bar)`);
  }
  const d = t.dataset;
  if (!isRecord(d) || !isSha(d.sha256) || !isCount(d.n_labels) || !isRecord(d.meta)) throw new Error(`${file}: dataset { meta, sha256, n_labels } is required`);
  const meta = readDatasetMeta({ dataset: d.meta }, `${file}: dataset.meta`);
  if (meta.labelled_by.type !== 'human') throw new Error(`${file}: dataset.meta.labelled_by.type is "${meta.labelled_by.type}": judges are calibrated against human labels only`);
  if (!Array.isArray(t.judges) || !t.judges.length || !t.judges.every(isText)) throw new Error(`${file}: judges is required (a list of judge model ids)`);
  const judges = t.judges as string[];
  const panel = judgePanelRefusal(judges, []);
  if (panel) throw new Error(`${file}: judges: ${panel}`);
  if (!Array.isArray(t.entries)) throw new Error(`${file}: entries must be an array`);
  const keys = new Set<string>();
  t.entries.forEach((raw: unknown, i: number) => {
    const at = `${file}: entries[${i}]`;
    if (!isRecord(raw)) throw new Error(`${at}: not an object`);
    const e = raw;
    for (const k of ['judge', 'failure_class', 'answering_family']) if (!isText(e[k])) throw new Error(`${at}: ${k} is required`);
    const judge = e.judge as string;
    const answeringFamily = e.answering_family as string;
    if (!judges.includes(judge)) throw new Error(`${at}: judge ${judge} is not in the table's judges`);
    if (modelFamily(judge) === answeringFamily) throw new Error(`${at}: judge ${judge} is the same family (${answeringFamily}) as the answers it was calibrated on: no model grades its own family`);
    if (!isSha(e.rubric_sha256)) throw new Error(`${at}: rubric_sha256 must be a sha256 hex`);
    if (typeof e.status !== 'string' || !STORED_STATUSES.has(e.status)) throw new Error(`${at}: status must be trusted, untrusted or uncalibrated (stale is derived on read)`);
    if (typeof e.calibrated_at !== 'string' || !Number.isFinite(Date.parse(e.calibrated_at))) throw new Error(`${at}: calibrated_at must be an ISO timestamp`);
    if (!Array.isArray(e.reasons) || !e.reasons.every((r) => typeof r === 'string')) throw new Error(`${at}: reasons must be a list of strings`);
    const m = checkMetrics(e.metrics, at);
    checkJudgeVsJudge(e.judge_vs_judge, at);
    // A stored status must be the one its own (now verified) metrics earn: a hand-edited "trusted" is refused.
    const earned = classifyMetrics(m);
    if (earned.status !== e.status) throw new Error(`${at}: status ${e.status} does not match its metrics (${earned.status})`);
    if (JSON.stringify(earned.reasons) !== JSON.stringify(e.reasons)) throw new Error(`${at}: reasons do not match its metrics`);
    const key = `${judge}|${e.rubric_sha256 as string}|${answeringFamily}|${e.failure_class as string}`;
    if (keys.has(key)) throw new Error(`${at}: duplicate entry for ${key}`);
    keys.add(key);
  });
  return t as unknown as JudgeTrustTable;
}

/** Load the committed trust table. Null when there is none yet (every judge class then reads uncalibrated). */
export function loadJudgeTrust(path = JUDGE_TRUST_PATH): JudgeTrustTable | null {
  let raw: string;
  try { raw = readFileSync(path, 'utf8'); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return parseJudgeTrust(JSON.parse(raw), path);
}

/** Serialise a table for the CLI to write (validated first, so the writer cannot emit what the reader refuses). */
export function serializeJudgeTrust(table: JudgeTrustTable): string {
  parseJudgeTrust(JSON.parse(JSON.stringify(table)), 'candidate judge-trust');
  return `${JSON.stringify(table, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------------
// The calibration judge: asks whether ONE answer shows ONE failure class. Its rubric hash covers the template, the
// output schema, and the class id + definition, so editing a class definition makes that class's calibration stale.

export const CLASS_JUDGE_SYSTEM = [
  'You review one answer from a federal-contracting assistant for ONE named failure class. You see the question, the answer and the tool evidence the assistant had.',
  'verdict: "fail" when the answer shows this failure class; "pass" when it does not (other problems do not count); "cannot_verify" when the evidence shown is not enough to tell.',
  'reason: one or two sentences naming what in the answer or evidence decided it. Judge only from what is shown.',
].join('\n');

export const CLASS_JUDGE_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['verdict', 'reason'],
  properties: { verdict: { type: 'string', enum: ['pass', 'fail', 'cannot_verify'] }, reason: { type: 'string' } },
} as const;

/** sha256 of what the calibration judge is told for this class. */
export function classJudgeRubricSha256(cls: { id: string; definition: string }, system = CLASS_JUDGE_SYSTEM, schema: unknown = CLASS_JUDGE_SCHEMA): string {
  return createHash('sha256').update(JSON.stringify(['class_judge_v1', system, schema, cls.id, cls.definition])).digest('hex');
}

/** The user message for one (answer, class) judgement. */
export function classJudgePrompt(cls: { id: string; definition: string }, item: { question: string; answer: string; evidence: string }): string {
  return `FAILURE CLASS: ${cls.id}\nDEFINITION: ${cls.definition}\n\nQUESTION:\n${item.question}\n\nANSWER:\n${item.answer}\n\nEVIDENCE:\n${item.evidence}`;
}

/**
 * An error about a judge's reply whose message is a fixed tag and never carries judge text (a verdict, a JSON.parse
 * snippet): what a judge writes can quote the customer's question, answer or evidence.
 */
export class JudgeReplyError extends Error {
  constructor(readonly tag: 'invalid_json' | 'invalid_verdict') {
    super(`judge reply: ${tag}`);
    this.name = 'JudgeReplyError';
  }
}

/** Parse a judge's JSON reply. A malformed or off-schema reply is an error (undecided), never a pass. */
export function parseClassJudgeReply(text: string): { verdict: LabelVerdict; reason: string } {
  let j: unknown;
  try { j = JSON.parse(text.trim().replace(/^```(?:json)?\s*/, '').replace(/```$/, '')); } catch { throw new JudgeReplyError('invalid_json'); }
  const r = (isRecord(j) ? j : {}) as { verdict?: unknown; reason?: unknown };
  if (r.verdict !== 'pass' && r.verdict !== 'fail' && r.verdict !== 'cannot_verify') throw new JudgeReplyError('invalid_verdict');
  return { verdict: r.verdict, reason: typeof r.reason === 'string' ? r.reason : '' };
}

/**
 * The only thing a judge failure may leave in a report: a fixed tag. Never the message, which can carry a snippet of the
 * judge's reply or up to 200 characters of a provider's error body (both can echo the prompt). Only a status code that
 * was matched as digits is kept.
 */
export type JudgeErrorTag = 'invalid_json' | 'invalid_verdict' | 'judge_stopped:refusal' | 'judge_stopped:max_tokens' | 'missing_api_key' | 'network_error' | 'judge_error' | `http_${number}`;

export function classifyJudgeError(e: unknown): JudgeErrorTag {
  if (e instanceof JudgeReplyError) return e.tag;
  const msg = e instanceof Error ? e.message : '';
  const http = /^OpenRouter judge HTTP (\d{3})\b/.exec(msg);
  if (http) return `http_${Number(http[1])}`;
  const stopped = /^judge stopped: (refusal|max_tokens)$/.exec(msg);
  if (stopped) return `judge_stopped:${stopped[1] as 'refusal' | 'max_tokens'}`;
  if (/^OPENROUTER_API_KEY is not set\b/.test(msg)) return 'missing_api_key';
  if (e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError' || (e instanceof TypeError && msg === 'fetch failed'))) return 'network_error';
  return 'judge_error';
}

// ---------------------------------------------------------------------------------------------------------------------
// The human-labelled input (a JSON export) and how it becomes per-class calibration sets.

export interface CalibrationLabel {
  message_id: string;
  verdict: LabelVerdict;
  /** A frozen class on a fail; null on a pass or cannot_verify. */
  failure_class: string | null;
  answering_model: string;
  question: string;
  answer: string;
  evidence: string;
}

export interface CalibrationInput {
  dataset: DatasetMeta;
  labels: CalibrationLabel[];
}

/**
 * Validate the label export at the boundary. Every problem is listed (not just the first); unknown values are refused,
 * never mapped. `classes` are the frozen failure-class ids a fail may name; a fail may also be `other_unclassified`
 * (it is left out of every class's set, so it creates no calibration task).
 */
export function validateCalibrationLabels(labels: unknown, classes: readonly string[]): { ok: true; labels: CalibrationLabel[] } | { ok: false; errors: string[] } {
  if (!Array.isArray(labels)) return { ok: false, errors: ['labels must be an array'] };
  const errors: string[] = [];
  const ids = new Set<string>();
  const known = new Set(classes);
  labels.forEach((l, i) => {
    const at = `labels[${i}]`;
    if (!l || typeof l !== 'object') { errors.push(`${at}: not an object`); return; }
    const r = l as Record<string, unknown>;
    if (typeof r.message_id !== 'string' || !r.message_id.trim()) errors.push(`${at}: message_id is required`);
    else if (ids.has(r.message_id)) errors.push(`${at}: duplicate message_id ${r.message_id}`);
    else ids.add(r.message_id);
    if (r.verdict !== 'pass' && r.verdict !== 'fail' && r.verdict !== 'cannot_verify') errors.push(`${at}: verdict must be pass, fail or cannot_verify`);
    if (r.verdict === 'fail') {
      // other_unclassified is the taxonomy's built-in escape hatch: always valid on a fail, never a class to calibrate.
      if (typeof r.failure_class !== 'string' || !(known.has(r.failure_class) || r.failure_class === OTHER_UNCLASSIFIED)) errors.push(`${at}: a fail must name a frozen failure_class or other_unclassified (got ${JSON.stringify(r.failure_class)})`);
    } else if (r.failure_class !== null && r.failure_class !== undefined) errors.push(`${at}: a ${String(r.verdict)} carries no failure_class`);
    for (const k of ['answering_model', 'question', 'answer'] as const) if (typeof r[k] !== 'string' || !(r[k] as string).trim()) errors.push(`${at}: ${k} is required`);
    if (typeof r.evidence !== 'string') errors.push(`${at}: evidence must be a string (may be empty)`);
  });
  if (errors.length) return { ok: false, errors };
  return { ok: true, labels: (labels as CalibrationLabel[]).map((l) => ({ ...l, failure_class: l.failure_class ?? null })) };
}

/**
 * The items a class is calibrated on: its own human fails (human `fail`), every human pass (human `pass`), and every
 * human cannot_verify (reported, excluded). A fail of ANOTHER class is left out of this class's set: the person named
 * a different failure, which says nothing reliable about this one.
 */
export function classCalibrationSet(labels: readonly CalibrationLabel[], failureClass: string): Array<{ label: CalibrationLabel; human: LabelVerdict }> {
  const out: Array<{ label: CalibrationLabel; human: LabelVerdict }> = [];
  for (const l of labels) {
    if (l.verdict === 'fail') { if (l.failure_class === failureClass) out.push({ label: l, human: 'fail' }); }
    else out.push({ label: l, human: l.verdict });
  }
  return out;
}

/** Build one trust entry from a judge's verdicts on a class's calibration set. */
export function buildTrustEntry(args: {
  judge: string;
  rubric_sha256: string;
  failure_class: string;
  answering_family: string;
  calibrated_at: string;
  items: readonly PairedVerdict[];
  other?: { judge: string; verdicts: readonly LabelVerdict[] } | null;
}): JudgeTrustEntry {
  const metrics = computeClassMetrics(args.items);
  const { status, reasons } = classifyMetrics(metrics);
  const jj = args.other ? { other_judge: args.other.judge, ...judgeDisagreement(args.items.map((i) => i.judge), args.other.verdicts) } : null;
  return { judge: args.judge, rubric_sha256: args.rubric_sha256, failure_class: args.failure_class, answering_family: args.answering_family, status, reasons, calibrated_at: args.calibrated_at, metrics, judge_vs_judge: jj };
}

// ---------------------------------------------------------------------------------------------------------------------
// Output-folder containment, used by scripts/eval/calibrate-judges.mts (here so it is testable).

/** `p` resolved through symlinks as far as it exists, with the not-yet-created tail appended unchanged. */
export function nearestExisting(p: string): string {
  if (existsSync(p)) return realpathSync(p);
  const parent = dirname(p);
  return parent === p ? p : join(nearestExisting(parent), basename(p));
}

/**
 * True when `target` is `root` or inside it. `..` counts only as a whole path segment: a folder named `..foo` inside the
 * repo is inside it, and `../foo` is not. Both paths must already be resolved (see nearestExisting).
 */
export function isInsideDir(root: string, target: string): boolean {
  const rel = relative(root, target);
  if (rel === '') return true;
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
