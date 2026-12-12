/**
 * Frozen golden set (loop 2 step 2, #2970 LLMOps). Cases built from failures we already have: a wrong first tool, a
 * missed fact, an invented number, date or entity. Each case FREEZES what a correct turn must do; it is graded against
 * a saved run trace (step 1), so re-judging costs no answer call.
 *
 * Read-only to the loop:
 *   - every file under evals/golden is hashed in evals/golden/MANIFEST.json, and CI fails when a file and the manifest
 *     disagree (`verifyGoldenManifest`): a golden change is a reviewed human commit that updates both;
 *   - anything loop 2 writes goes through `assertLoopMayWrite`, which refuses evals/golden/ and evals/baselines/.
 * A draft made from a failed trace (`draftFromTrace`) is printed for a human to complete; it is never written here.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { CaseOutcome, CaseTrace, CaseTraceFile } from './types';

export const GOLDEN_DIR = join('evals', 'golden');
export const GOLDEN_MANIFEST = 'MANIFEST.json';

export type GoldenKind = 'first_tool' | 'missed_fact' | 'invented_fact';

export interface GoldenCase {
  id: string;
  kind: GoldenKind;
  /** Where the failure came from: a documented miss (file + id) or a saved trace (suite/case/run/sha). */
  source: { type: 'documented' | 'trace'; ref: string };
  /** A drop on a blocker fails the loop's patch outright. */
  blocker: boolean;
  /** The customer's words, sent as-is. */
  ask: string;
  /** What a correct turn must do. At least one expectation per case. */
  expect: {
    /** The FIRST tool the turn calls must be one of these. */
    first_tool_any_of?: string[];
    /** Each must appear in the answer (case-insensitive). A missed fact. */
    must_mention?: string[];
    /** None may appear in the answer (case-insensitive). An invented number, date or entity, frozen from the failure. */
    must_not_mention?: string[];
  };
  /** The failing turn as it was, kept for reviewers. Never graded. */
  failed?: { answer?: string; first_tool?: string | null };
  note?: string;
}

export interface GoldenSet { suite: string; frozen_at: string; cases: GoldenCase[] }

export function validateGoldenCase(c: GoldenCase): string[] {
  const errs: string[] = [];
  if (!c.id) errs.push('id missing');
  if (!c.ask?.trim()) errs.push(`${c.id}: ask missing`);
  const e = c.expect ?? {};
  if (!(e.first_tool_any_of?.length || e.must_mention?.length || e.must_not_mention?.length)) errs.push(`${c.id}: no expectation`);
  if (c.kind === 'first_tool' && !e.first_tool_any_of?.length) errs.push(`${c.id}: first_tool case without first_tool_any_of`);
  return errs;
}

const lc = (s: string) => s.toLowerCase();

/** Grade one golden case against a saved trace. Deterministic; no model call. */
export function gradeGolden(c: GoldenCase, trace: Pick<CaseTrace, 'tool_calls' | 'answer'>): Pick<CaseOutcome, 'id' | 'pass' | 'failures' | 'axes'> {
  const failures: string[] = [];
  const axes: Record<string, boolean> = {};
  const e = c.expect;
  if (e.first_tool_any_of?.length) {
    const first = trace.tool_calls[0]?.tool ?? null;
    axes.first_tool = !!first && e.first_tool_any_of.includes(first);
    if (!axes.first_tool) failures.push(`first tool ${first ?? '(none)'} (expected one of ${e.first_tool_any_of.join(', ')})`);
  }
  const answer = lc(trace.answer ?? '');
  if (e.must_mention?.length) {
    const missing = e.must_mention.filter((m) => !answer.includes(lc(m)));
    axes.mentions = missing.length === 0;
    for (const m of missing) failures.push(`missed: ${m}`);
  }
  if (e.must_not_mention?.length) {
    const present = e.must_not_mention.filter((m) => answer.includes(lc(m)));
    axes.no_invention = present.length === 0;
    for (const m of present) failures.push(`invented: ${m}`);
  }
  return { id: c.id, pass: failures.length === 0, failures, axes };
}

/**
 * Re-judge: grade every golden case against the saved traces whose last user turn is the case's ask (step 1 traces).
 * A case with no matching trace is UNGRADED (pass null), never a pass.
 */
export function rejudgeGolden(set: GoldenSet, traces: CaseTraceFile[]): Array<Pick<CaseOutcome, 'id' | 'pass' | 'failures' | 'axes'> & { runs: number }> {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
  return set.cases.map((c) => {
    const runs = traces.filter((t) => norm(t.turns.at(-1)?.content ?? '') === norm(c.ask));
    if (!runs.length) return { id: c.id, pass: null, failures: [], axes: {}, runs: 0 };
    const graded = runs.map((t) => gradeGolden(c, t));
    // k-of-n with k = n, as the harness: every run must pass.
    const failed = graded.filter((g) => !g.pass);
    return { id: c.id, pass: failed.length === 0, failures: [...new Set(failed.flatMap((g) => g.failures))], axes: graded[0].axes ?? {}, runs: runs.length };
  });
}

/** A DRAFT golden case from a failed trace: the ask and the failing turn are copied; a human writes `expect`. */
export function draftFromTrace(t: CaseTraceFile, kind: GoldenKind): GoldenCase & { draft: true } {
  return {
    draft: true,
    id: `${t.case_id}:${kind}`,
    kind,
    source: { type: 'trace', ref: `${t.suite}/${t.case_id}/run${t.run}@${t.sha ?? 'unknown'}` },
    blocker: false,
    ask: t.turns.at(-1)?.content ?? '',
    expect: {},
    failed: { answer: t.answer, first_tool: t.tool_calls[0]?.tool ?? null },
    note: `TODO(human): write expect from the failure: ${t.outcome.failures.join('; ')}`.slice(0, 500),
  };
}

// ── Frozen: manifest + write guard ─────────────────────────────────────────────────────────────────────────────────

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

function goldenFiles(root: string): string[] {
  const dir = join(root, GOLDEN_DIR);
  return readdirSync(dir).filter((f) => f !== GOLDEN_MANIFEST && f.endsWith('.json')).sort();
}

export function buildGoldenManifest(root = process.cwd()): Record<string, string> {
  return Object.fromEntries(goldenFiles(root).map((f) => [f, sha256(readFileSync(join(root, GOLDEN_DIR, f)))]));
}

/** Every golden file must match its manifest hash, and the manifest must list exactly the files present. */
export function verifyGoldenManifest(root = process.cwd()): string[] {
  const manifest = JSON.parse(readFileSync(join(root, GOLDEN_DIR, GOLDEN_MANIFEST), 'utf8')) as { files: Record<string, string> };
  const actual = buildGoldenManifest(root);
  const errs: string[] = [];
  for (const [f, h] of Object.entries(actual)) {
    if (!(f in manifest.files)) errs.push(`${f}: not in the manifest`);
    else if (manifest.files[f] !== h) errs.push(`${f}: changed since it was frozen`);
  }
  for (const f of Object.keys(manifest.files)) if (!(f in actual)) errs.push(`${f}: in the manifest but missing`);
  return errs;
}

export function loadGolden(name: string, root = process.cwd()): GoldenSet {
  return JSON.parse(readFileSync(join(root, GOLDEN_DIR, `${name}.json`), 'utf8')) as GoldenSet;
}

const PROTECTED = [GOLDEN_DIR, join('evals', 'baselines')];

/** Loop 2 writes only through this: the golden set and the committed baselines are never its to change. */
export function assertLoopMayWrite(path: string, root = process.cwd()): void {
  const rel = relative(resolve(root), resolve(root, path));
  for (const p of PROTECTED) {
    if (rel === p || rel.startsWith(p + sep)) throw new Error(`loop 2 may not write ${rel}: ${p} is read-only to the loop (a human commit changes it)`);
  }
}
