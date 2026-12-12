/**
 * Data-repair contract (2026-11-29) — one shared shape for every bulk-write repair script (CLAUDE.md rule 11).
 *
 * Every repair is: MEASURE the live pre-state → PLAN (count + filter + ≤3 sample rows + the expected post-state) →
 * a human approves the plan → APPLY that exact plan → VERIFY the post-state → RECORD the run.
 *
 *   <script> --dry                    measure, build the plan, print it, write <name>-<hash12>.json, print the hash
 *   <script> --apply --plan <hash12>  reload that plan; RE-MEASURE the pre-state and refuse if it drifted from the plan;
 *                                     apply; measure the post-state and refuse-to-call-it-done unless it equals the
 *                                     plan's expectation (the repair's own apply must be atomic — e.g. a BigQuery
 *                                     transaction with ASSERTs — so a failed apply rolls itself back; an optional
 *                                     rollback hook runs when the post-check fails); append a run record.
 *
 * Plans and run records live OUTSIDE the repo (the repo is public; samples can carry data): $REPAIR_PLAN_DIR, default
 * ~/.mindy/repair-plans. The run log is runs.jsonl in that directory (append-only). A shared table for run records
 * needs a migration and is a separate approval.
 *
 * The plan hash covers EVERYTHING the approval was about (name, filter, pre-state, sample, expected post-state). The
 * apply step recomputes the pre-state hash and compares — any drift (new duplicates, a changed count, a moved dollar
 * figure) refuses before a single write.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface RepairPlan {
  name: string;
  filter: string;
  count: number;
  sample: Json[];
  preState: Json;
  expectedPost: Json;
  /** Free-form extra data the apply step needs (e.g. pinned ids and keepers). Covered by the hash. */
  payload?: Json;
  createdAt: string;
  hash: string;
}

export interface RepairSpec<Pre extends Json, Post extends Json> {
  name: string;
  /** Read-only: the live pre-state (must be deterministic for an unchanged database). */
  measurePre(): Promise<Pre>;
  /** Build the plan from the pre-state. Pure. */
  plan(pre: Pre): Omit<RepairPlan, 'name' | 'createdAt' | 'hash' | 'preState'>;
  /** The write. Must be atomic and assert its own counts (a failure must leave nothing applied). */
  apply(plan: RepairPlan): Promise<void>;
  /** Read-only: the live post-state, in the same shape as plan.expectedPost. */
  measurePost(plan: RepairPlan): Promise<Post>;
  /** Optional: undo when the post-check fails (only for repairs whose apply is not already self-asserting). */
  rollback?(plan: RepairPlan): Promise<void>;
}

/** Canonical JSON: object keys sorted recursively, so the hash does not depend on key order. */
export function canonical(v: Json): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k] as Json)}`).join(',')}}`;
}

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function planHash(p: Omit<RepairPlan, 'hash' | 'createdAt'>): string {
  return sha(canonical({ name: p.name, filter: p.filter, count: p.count, sample: p.sample, preState: p.preState, expectedPost: p.expectedPost, payload: p.payload ?? null }));
}

export function buildPlan<Pre extends Json>(name: string, pre: Pre, body: Omit<RepairPlan, 'name' | 'createdAt' | 'hash' | 'preState'>, now = new Date()): RepairPlan {
  if (body.sample.length > 3) throw new Error('refused: a plan carries at most 3 sample rows');
  const core = { name, preState: pre, ...body };
  return { ...core, createdAt: now.toISOString(), hash: planHash(core) };
}

export const planDir = () => process.env.REPAIR_PLAN_DIR || join(homedir(), '.mindy', 'repair-plans');
const HASH12 = /^[0-9a-f]{12}$/;
const planFile = (dir: string, name: string, hash12: string) => join(dir, `${name}-${hash12}.json`);

export function writePlan(plan: RepairPlan, dir = planDir()): string {
  mkdirSync(dir, { recursive: true });
  const path = planFile(dir, plan.name, plan.hash.slice(0, 12));
  writeFileSync(path, `${JSON.stringify(plan, null, 2)}\n`, { mode: 0o600 });
  return path;
}

export function readPlan(name: string, hash12: string, dir = planDir()): RepairPlan {
  if (!HASH12.test(hash12)) throw new Error(`refused: --plan must be the 12-hex plan hash printed by --dry (got ${JSON.stringify(hash12)})`);
  const plan = JSON.parse(readFileSync(planFile(dir, name, hash12), 'utf8')) as RepairPlan;
  const { hash, createdAt: _c, ...core } = plan;
  void _c;
  if (planHash(core) !== hash || !hash.startsWith(hash12)) throw new Error('refused: the plan file was edited after --dry (hash mismatch)');
  return plan;
}

export interface RunRecord {
  name: string; plan: string; who: string; startedAt: string; finishedAt: string;
  outcome: 'applied' | 'refused_drift' | 'apply_failed' | 'post_state_mismatch';
  count: number; detail?: string;
}

export function recordRun(r: RunRecord, dir = planDir()): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'runs.jsonl'), `${JSON.stringify(r)}\n`, { mode: 0o600 });
}

export function printPlan(p: RepairPlan, log: (m: string) => void): void {
  log(`plan ${p.name} · hash ${p.hash.slice(0, 12)}`);
  log(`  filter:   ${p.filter}`);
  log(`  count:    ${p.count}`);
  log(`  pre:      ${canonical(p.preState)}`);
  log(`  expected: ${canonical(p.expectedPost)}`);
  p.sample.forEach((s, i) => log(`  sample ${i + 1}: ${canonical(s)}`));
}

/** The whole lifecycle. Returns the process exit code (0 ok, 1 refused/failed). */
export async function runRepair<Pre extends Json, Post extends Json>(spec: RepairSpec<Pre, Post>, argv: string[], log: (m: string) => void = (m) => console.log(m), dir = planDir()): Promise<number> {
  const apply = argv.includes('--apply');
  const i = argv.indexOf('--plan');
  const hash12 = i >= 0 ? argv[i + 1] : undefined;
  if (apply && !hash12) { log('refused: --apply requires --plan <hash12> from a --dry run'); return 1; }
  if (!apply) {
    const pre = await spec.measurePre();
    const plan = buildPlan(spec.name, pre, spec.plan(pre));
    printPlan(plan, log);
    log(`  plan file: ${writePlan(plan, dir)}`);
    log(`DRY RUN — nothing written. Apply after approval with: --apply --plan ${plan.hash.slice(0, 12)}`);
    return 0;
  }
  const plan = readPlan(spec.name, hash12!, dir);
  const who = process.env.REPAIR_OPERATOR || (() => { try { return userInfo().username; } catch { return 'unknown'; } })();
  const startedAt = new Date().toISOString();
  const rec = (outcome: RunRecord['outcome'], detail?: string) =>
    recordRun({ name: plan.name, plan: plan.hash.slice(0, 12), who, startedAt, finishedAt: new Date().toISOString(), outcome, count: plan.count, ...(detail ? { detail } : {}) }, dir);

  const pre = await spec.measurePre();
  if (canonical(pre) !== canonical(plan.preState)) {
    rec('refused_drift', `pre-state now ${canonical(pre)}`);
    log(`refused: the live pre-state drifted from the approved plan.\n  plan: ${canonical(plan.preState)}\n  now:  ${canonical(pre)}\nNothing was written. Run --dry again and get the new plan approved.`);
    return 1;
  }
  try {
    await spec.apply(plan);
  } catch (e) {
    rec('apply_failed', e instanceof Error ? e.message : String(e));
    log(`apply FAILED (the apply is atomic — nothing should have landed): ${e instanceof Error ? e.message : e}`);
    return 1;
  }
  const post = await spec.measurePost(plan);
  if (canonical(post) !== canonical(plan.expectedPost)) {
    if (spec.rollback) await spec.rollback(plan);
    rec('post_state_mismatch', `post ${canonical(post)}`);
    log(`POST-STATE MISMATCH${spec.rollback ? ' (rollback hook ran)' : ''}.\n  expected: ${canonical(plan.expectedPost)}\n  actual:   ${canonical(post)}`);
    return 1;
  }
  rec('applied');
  log(`applied plan ${plan.hash.slice(0, 12)}: post-state matches ${canonical(post)} · run recorded in ${join(dir, 'runs.jsonl')}`);
  return 0;
}
