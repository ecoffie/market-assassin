/**
 * Loop 2, step 3: the frozen golden set (docs/agents/harness-improvement-loop.md).
 *
 * `evals/golden/manifest.json` pins every gold case of suites A, B and D by the SHA-256 of its canonical JSON (the
 * question AND its expected answer or checks). A change to any pinned case, a pinned case that disappears, or a new
 * case that is not pinned fails `golden.unit.test.ts`, which runs in CI. So an optimizer, a proposed patch or a
 * session cannot quietly move a golden answer to make a score go up: re-pinning is a visible manifest diff that a
 * reviewer has to accept (`npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze`, with the reason in the PR body).
 *
 * Suites (Eric 2026-12-12 named A, B and D; the mapping is this module's reading, stated in the manifest):
 *   A  Ask Mindy end to end (ask-mindy: R10, competition, benchmark, trajectory, failure cases)
 *   B  extraction (the step a small open model has to win before any weights change)
 *   D  deterministic Ask Mindy understanding (ask-mindy-routing + search-plan), which already block in CI
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalJson } from './fingerprint';
import { suiteRegistry } from './registry';
import type { EvalCase } from './types';

export const GOLDEN_MANIFEST_PATH = 'evals/golden/manifest.json';

export const GOLDEN_GROUPS: Record<'A' | 'B' | 'D', { suites: string[]; what: string }> = {
  A: { suites: ['ask-mindy'], what: 'Ask Mindy end to end: R10 regression, competition, benchmark, trajectory and failure cases' },
  B: { suites: ['extraction'], what: 'Compliance-matrix extraction against reviewed gold anchors' },
  D: { suites: ['ask-mindy-routing', 'search-plan'], what: 'Deterministic Ask Mindy understanding: tool routing and the search planner' },
};

export interface GoldenManifest {
  version: number;
  note: string;
  frozen_at: string;
  groups: Record<string, { suites: string[]; what: string; cases: Record<string, string>; blockers: string[] }>;
}

export const caseHash = (c: EvalCase) => createHash('sha256').update(canonicalJson(c)).digest('hex');

/** The golden set as the code sees it now: `<suite>/<case id>` → hash, per group. */
export function currentGolden(root = process.cwd()): GoldenManifest['groups'] {
  const reg = suiteRegistry(root);
  const out: GoldenManifest['groups'] = {};
  for (const [g, def] of Object.entries(GOLDEN_GROUPS)) {
    const cases: Record<string, string> = {};
    const blockers: string[] = [];
    for (const s of def.suites) {
      for (const c of reg[s]().cases()) {
        cases[`${s}/${c.id}`] = caseHash(c);
        if (c.blocker && !c.retired) blockers.push(`${s}/${c.id}`);
      }
    }
    out[g] = { ...def, cases, blockers: blockers.sort() };
  }
  return out;
}

export function readGoldenManifest(root = process.cwd()): GoldenManifest {
  return JSON.parse(readFileSync(join(root, GOLDEN_MANIFEST_PATH), 'utf8')) as GoldenManifest;
}

export interface GoldenDrift { changed: string[]; removed: string[]; added: string[]; blockerFlagChanged: string[] }

/** What moved between the pinned manifest and the code. Empty everywhere = frozen. */
export function goldenDrift(pinned: GoldenManifest['groups'], now: GoldenManifest['groups']): GoldenDrift {
  const d: GoldenDrift = { changed: [], removed: [], added: [], blockerFlagChanged: [] };
  for (const g of new Set([...Object.keys(pinned), ...Object.keys(now)])) {
    const a = pinned[g]?.cases ?? {}, b = now[g]?.cases ?? {};
    for (const [id, h] of Object.entries(a)) {
      if (!(id in b)) d.removed.push(`${g}:${id}`);
      else if (b[id] !== h) d.changed.push(`${g}:${id}`);
    }
    for (const id of Object.keys(b)) if (!(id in a)) d.added.push(`${g}:${id}`);
    const pa = new Set(pinned[g]?.blockers ?? []), pb = new Set(now[g]?.blockers ?? []);
    for (const id of new Set([...pa, ...pb])) if (pa.has(id) !== pb.has(id)) d.blockerFlagChanged.push(`${g}:${id}`);
  }
  return d;
}

export const driftIsEmpty = (d: GoldenDrift) => !d.changed.length && !d.removed.length && !d.added.length && !d.blockerFlagChanged.length;

/**
 * Paths a proposed harness patch may never touch: the golden questions and answers, baselines, the graders and the
 * harness that decides keep-or-drop. Editing any of them could raise a score without improving Mindy.
 */
export const GOLDEN_PROTECTED_PATHS: readonly RegExp[] = [
  /^evals\//,
  /^tests\/fixtures\/ask-mindy-/,
  /^tests\/fixtures\/claude-mcp-baseline/,
  /^scripts\/extraction-eval\/gold\//,
  /^src\/lib\/evals\//,
  /^src\/lib\/chat\/eval\//,
  /^scripts\/eval\//,
  /^docs\/benchmarks\/harness\//,
];
