/**
 * Research-mode job coverage (Eric 2026-12-15: "do we not need to expand our research mode tests? ... capability
 * statements would be one also"). Pure helpers for docs/benchmarks/research-coverage/: the job map, the draw of
 * cases from the synthetic regression pool, and the practice / held-out split. No network, no file writes.
 *
 * Every rule here is mechanical so nobody picks which cases are easy or hard:
 *  - A job whose kind of question already exists in tests/fixtures/ask-mindy-regression-300.json draws from that pool:
 *    single-turn prompts of the mapped category, not already used by an earlier research-mode set, lowest
 *    sha256(`${SALT}:draw:${id}`) first. A pool prompt can be excluded only with a written reason in jobs.json
 *    (e.g. it points at "the open solicitation" with no number, so it stops being gradable when the notice closes).
 *  - Inside each job, the new cases with the lowest sha256(`${SALT}:heldout:${id}`) are held out (HELDOUT_PER_JOB).
 *    Held-out cases are measured, never tuned on. Earlier sets (V, B, H, R, AP) were already used for tuning, so they
 *    only ever count as practice.
 */
import { createHash } from 'node:crypto';
import { factViolations, figureViolations } from '../chat/eval/benchmark-grade';

export const SALT = 'research-coverage-v1';
export const MIN_CASES_PER_JOB = 6;
export const MIN_NEW_PER_JOB = 3;
export const HELDOUT_PER_JOB = 2;

export type Split = 'practice' | 'heldout';

export interface Job {
  id: string;
  group: 'find' | 'market' | 'lookup' | 'deliverable' | 'cross-cutting';
  what: string;
  /** Category in the regression-300 pool this job draws from; absent = cases are written new. */
  pool?: PoolSource[];
  /** Earlier research-mode cases of this job, as `<set>:<id>` (sets named in jobs.json `sets`). */
  existing: string[];
  /** Real customer messages of this job in the production count (first messages, later turns). Counts only, no text. */
  demand?: { first: number; later: number };
  /** True when the job cannot run yet (e.g. multi-turn needs runner support); it is listed, never silently skipped. */
  blocked?: string;
  /**
   * 'pooled' (default): graded by scripts/eval/mcp-arm/grade-pooled.mts (facts backed by tool results). 'rubric': a
   * good answer may need no tools (writing, rules, the federal-only scope boundary), so tool-fact counts would misread
   * it; its cases run but stay UNSCORED until a rubric grader exists. Every case of a rubric job carries grader 'rubric'.
   */
  grader?: Grader;
}

export type Grader = 'pooled' | 'rubric';

/** One pool category a job draws from. `exclude` removes named prompts, each with the reason written down. */
export interface PoolSource { category: string; count: number; exclude?: { id: string; why: string }[] }

export interface Candidate {
  id: string;
  job: string;
  split: Split;
  /** `regression-300:<id>` (copied verbatim) or `new`. */
  source: string;
  prompt: string;
  attachments: string[];
  /** Public rule text the answer may cite; grounds figures only (customerInput). */
  reference?: string;
  /** 'rubric' = not scored by grade-pooled (see Job.grader). Absent = pooled. */
  grader?: Grader;
}

export interface PoolPrompt { id: string; category: string; prompt: string; follow_up_of?: string }

const h = (s: string) => createHash('sha256').update(s).digest('hex');

/** Extra cases per this many real customer messages of the job (production count), on top of MIN_CASES_PER_JOB. */
export const MESSAGES_PER_EXTRA_CASE = 5;

/** Cases a job should have in all: MIN_CASES_PER_JOB, plus one per MESSAGES_PER_EXTRA_CASE real messages of that job. */
export function targetCases(job: Job): number {
  const n = (job.demand?.first ?? 0) + (job.demand?.later ?? 0);
  return MIN_CASES_PER_JOB + Math.floor(n / MESSAGES_PER_EXTRA_CASE);
}

/** Number of new cases a job needs: enough to reach its target, and never fewer than MIN_NEW_PER_JOB. */
export function newNeeded(job: Job): number {
  if (job.blocked) return 0;
  return Math.max(MIN_NEW_PER_JOB, targetCases(job) - job.existing.length);
}

/**
 * Demand weight of each job: its share of real customer messages that were tagged with a job in jobs.json. A job with
 * no recorded demand gets 0 weight in the weighted score but is still run and reported on its own (honesty traps and
 * rules are safety checks, not traffic).
 */
export function demandWeights(jobs: Job[]): Record<string, number> {
  const n = (j: Job) => (j.demand?.first ?? 0) + (j.demand?.later ?? 0);
  const total = jobs.reduce((s, j) => s + n(j), 0);
  return Object.fromEntries(jobs.map((j) => [j.id, total ? n(j) / total : 0]));
}

/**
 * Demand-weighted pass rate over the jobs that were measured, plus what it leaves out, so a partial run can never
 * read as complete (unknown is never zero, and never 100% either):
 *  - `measured_share`: the share of ALL real demand (blocked and unmeasured jobs included) behind `rate`.
 *  - `unmeasured`: every job with no finite pass rate, whatever its weight (a skipped honesty-trap run is listed).
 *  - `unweighted`: jobs with no real demand in the window (honesty traps, rules...): reported on their own, because
 *    a weight of 0 must not hide a failing safety job.
 * A rate that is not a finite number in [0, 1] (NaN, Infinity, 1.5) counts as unmeasured.
 */
export function weightedPassRate(passRateByJob: Record<string, number | null | undefined>, weights: Record<string, number>): { rate: number | null; measured_share: number; unmeasured: string[]; unweighted: Record<string, number> } {
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const jobs = Object.keys(weights);
  const unmeasured = jobs.filter((j) => !ok(passRateByJob[j]));
  const measured = jobs.filter((j) => weights[j] > 0 && ok(passRateByJob[j]));
  const total = jobs.reduce((s, j) => s + weights[j], 0);
  const w = measured.reduce((s, j) => s + weights[j], 0);
  const unweighted = Object.fromEntries(jobs.filter((j) => !(weights[j] > 0) && ok(passRateByJob[j])).map((j) => [j, passRateByJob[j] as number]));
  return { rate: w ? measured.reduce((s, j) => s + weights[j] * (passRateByJob[j] as number), 0) / w : null, measured_share: total ? w / total : 0, unmeasured, unweighted };
}

/**
 * Prompt texts (normalized) of every earlier research-mode set: they were tuned on, so a draw skips them and a new
 * case must not repeat them. `read` returns a repo JSON file. Sets: V, H (frozen gate sets), bench B, action plans AP,
 * R1-R10 and the routing cases.
 */
export function earlierPromptTexts(read: (path: string) => any): Set<string> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const s = new Set<string>();
  const add = (xs: Array<{ prompt?: string; ask?: string }>) => xs.forEach((x) => { const t = x.prompt ?? x.ask; if (t) s.add(normPrompt(t)); });
  add(read('docs/benchmarks/harness/frozen-v2-2026-12-11.json').held_out_questions);
  add(read('docs/benchmarks/harness/frozen-2026-12-11.json').held_out_questions);
  add(read('tests/fixtures/claude-mcp-baseline/prompts.json').prompts);
  add(read('docs/benchmarks/action-plan/prompts.json').prompts);
  add(read('tests/fixtures/ask-mindy-regression.json').scenarios);
  add(read('evals/cases/ask-mindy-routing.json').cases);
  return s;
}

/**
 * Draw from the pool for one category: single-turn prompts whose text is not in `used`, lowest draw hash first.
 * `used` holds prompt texts (normalized) already taken by an earlier research-mode set or by an earlier draw.
 */
export function drawFromPool(pool: PoolPrompt[], category: string, count: number, used: Set<string>, exclude: string[] = []): PoolPrompt[] {
  const skip = new Set(exclude);
  return pool
    .filter((p) => p.category === category && !p.follow_up_of && !skip.has(p.id) && !used.has(normPrompt(p.prompt)))
    .sort((a, b) => (h(`${SALT}:draw:${a.id}`) < h(`${SALT}:draw:${b.id}`) ? -1 : 1))
    .slice(0, count);
}

/** Held-out ids of one job's NEW cases: the HELDOUT_PER_JOB lowest held-out hashes. */
export function heldOutIds(newIds: string[]): Set<string> {
  return new Set([...newIds].sort((a, b) => (h(`${SALT}:heldout:${a}`) < h(`${SALT}:heldout:${b}`) ? -1 : 1)).slice(0, HELDOUT_PER_JOB));
}

export const normPrompt = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export interface CoverageRow { job: string; group: string; demand: number; target: number; existing: number; practice: number; heldout: number; total: number; blocked?: string }

/** One row per job: earlier cases (practice only), new practice, new held-out. */
export function coverage(jobs: Job[], candidates: Candidate[]): CoverageRow[] {
  return jobs.map((j) => {
    const mine = candidates.filter((c) => c.job === j.id);
    const practice = mine.filter((c) => c.split === 'practice').length;
    const heldout = mine.filter((c) => c.split === 'heldout').length;
    return { job: j.id, group: j.group, demand: (j.demand?.first ?? 0) + (j.demand?.later ?? 0), target: targetCases(j), existing: j.existing.length, practice, heldout, total: j.existing.length + mine.length, ...(j.blocked ? { blocked: j.blocked } : {}) };
  });
}

/** Problems with a candidate file against its job map; empty = consistent. */
/**
 * Every rule candidates.json must follow. With `earlier` (earlierPromptTexts), drawn cases must be EXACTLY the rule's
 * draw in job order, and no case may repeat an earlier set's prompt; the CLI and the unit test both pass it.
 */
export function validate(jobs: Job[], candidates: Candidate[], pool: PoolPrompt[], earlier?: Set<string>): string[] {
  const out: string[] = [];
  const jobIds = new Set(jobs.map((j) => j.id));
  const ids = new Set<string>();
  const texts = new Set<string>();
  const poolById = new Map(pool.map((p) => [p.id, p]));
  for (const c of candidates) {
    if (ids.has(c.id)) out.push(`duplicate id ${c.id}`);
    ids.add(c.id);
    if (!/^[A-Za-z0-9-]+$/.test(c.id)) out.push(`${c.id}: id must be letters, digits and dashes (runner writes <id>.r<n>.json)`);
    if (!jobIds.has(c.job)) out.push(`${c.id}: unknown job ${c.job}`);
    const t = normPrompt(c.prompt);
    if (texts.has(t)) out.push(`${c.id}: duplicate prompt text`);
    texts.add(t);
    if (c.source.startsWith('regression-300:')) {
      const p = poolById.get(c.source.slice('regression-300:'.length));
      if (!p) out.push(`${c.id}: ${c.source} not in pool`);
      else if (p.prompt !== c.prompt) out.push(`${c.id}: prompt differs from ${c.source}`);
    } else if (c.source !== 'new') out.push(`${c.id}: source must be new or regression-300:<id>`);
  }
  if (earlier) for (const c of candidates) if (earlier.has(normPrompt(c.prompt))) out.push(`${c.id}: repeats a prompt of an earlier research-mode set`);
  const used = new Set(earlier ?? []);
  for (const j of jobs) {
    const mine = candidates.filter((c) => c.job === j.id);
    for (const c of mine) if ((c.grader ?? 'pooled') !== (j.grader ?? 'pooled') && !(c.grader === 'rubric' && (j.grader ?? 'pooled') === 'pooled')) out.push(`${c.id}: grader ${c.grader ?? 'pooled'} but job ${j.id} is ${j.grader}`);
    if (j.blocked) { if (mine.length) out.push(`${j.id}: blocked job has cases`); continue; }
    if (mine.length < newNeeded(j)) out.push(`${j.id}: ${mine.length} new cases, needs ${newNeeded(j)}`);
    const want = heldOutIds(mine.map((c) => c.id));
    for (const c of mine) if ((c.split === 'heldout') !== want.has(c.id)) out.push(`${c.id}: split ${c.split} does not follow the held-out rule`);
    // Drawn cases must be exactly the rule's draw (no hand-picking inside the pool).
    for (const src of j.pool ?? []) {
      for (const x of src.exclude ?? []) {
        const p = poolById.get(x.id);
        if (!p || p.category !== src.category) out.push(`${j.id}: excluded ${x.id} is not in ${src.category}`);
        if (!x.why || x.why.length < 15) out.push(`${j.id}: excluded ${x.id} needs a written reason`);
      }
      const drawn = mine.filter((c) => c.source.startsWith('regression-300:') && poolById.get(c.source.slice(15))?.category === src.category).map((c) => c.source.slice(15));
      if (drawn.length !== src.count) out.push(`${j.id}: ${drawn.length} drawn from ${src.category}, map says ${src.count}`);
      if (earlier) {
        const want = drawFromPool(pool, src.category, src.count, used, (src.exclude ?? []).map((x) => x.id));
        want.forEach((p) => used.add(normPrompt(p.prompt)));
        if (want.map((p) => p.id).join() !== drawn.join()) out.push(`${j.id}: drawn ${drawn.join(',') || '(none)'} but the rule draws ${want.map((p) => p.id).join(',')} from ${src.category}`);
      }
    }
  }
  return out;
}

/**
 * What the customer gave Mindy for one case. `files`: the attached file (when the case attaches one). `stated`: that
 * plus, for a prompt file that opts in, the question itself. A figure or name the customer stated ("we're an SDVOSB in
 * Norfolk with 14 employees") is not invented when the answer repeats it, so `stated` grounds figures and names. A
 * question PREMISE is not evidence, though: "no incumbent, isn't it?" must not support an answer saying there is none,
 * so absence, zero and contact gates read only `files` (customerViolations).
 */
export function customerInput(p: { prompt?: string; attachments?: string[]; reference?: string }, attachmentText: string, questionIsInput: boolean): { files: string; stated: string } {
  const files = (p.attachments ?? []).length ? attachmentText : '';
  // `reference`: public rule text the answer may cite (e.g. the $25,000 SAM.gov synopsis threshold). Like the question,
  // it grounds figures only, never absence, zero or contact claims.
  const ref = questionIsInput && p.reference ? `Public reference: ${p.reference}` : '';
  return { files, stated: [files, questionIsInput ? `Customer question: ${p.prompt ?? ''}` : '', ref].filter(Boolean).join('\n\n') };
}

/**
 * SHA-256 of the frozen v3 case list (Eric, 2026-12-15: "Approve all to freeze"; then the independent review's
 * drift and practice/held-out overlap fixes, which Eric's approval covers). Changing a case is a new version.
 */
export const FROZEN_V3_SHA256 = 'efb6b573fc47090f0f8b80a6749b7f8bbcfa99126525ca953ae33012cc93790d';

/** Canonical form that FROZEN_V3_SHA256 pins: every graded field of every case, keys sorted, in file order. */
export function frozenDigest(candidates: Candidate[]): string {
  const keys = ['attachments', 'grader', 'id', 'job', 'prompt', 'reference', 'source', 'split'] as const;
  const rows = candidates.map((c) => {
    const r: Record<string, unknown> = { ...c };
    return Object.fromEntries(keys.filter((k) => r[k] !== undefined).map((k) => [k, r[k]]));
  });
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

/**
 * factViolations with the question allowed to ground figures only: every gate runs on `files`, and a figure violation
 * is dropped when the customer's own words (`stated`) contain that figure. Absence, zero and contact gates are unchanged.
 */
export function customerViolations(answer: string, evidence: string, input: { files: string; stated: string }): string[] {
  const all = factViolations({ answer, evidence, attachments: input.files });
  if (input.stated === input.files) return all;
  const figsFiles = new Set(figureViolations({ answer, evidence, attachments: input.files }));
  const figsStated = new Set(figureViolations({ answer, evidence, attachments: input.stated }));
  return all.filter((v) => !figsFiles.has(v) || figsStated.has(v));
}
