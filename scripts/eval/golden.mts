/**
 * The frozen golden set for suites A, B and D (loop 2; src/lib/evals/golden.ts).
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts              # check: exits 1 if any golden case moved, vanished or is new and unpinned
 *   npx tsx --tsconfig tsconfig.json scripts/eval/golden.mts --refreeze  # re-pin (reviewer-visible manifest diff; give the reason in the PR body)
 */
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { currentGolden, goldenDrift, driftIsEmpty, readGoldenManifest, GOLDEN_MANIFEST_PATH, type GoldenManifest } from '../../src/lib/evals/golden';

const now = currentGolden();
if (process.argv.includes('--refreeze')) {
  const m: GoldenManifest = {
    version: 1,
    note: 'Frozen golden set for loop 2 (docs/agents/harness-improvement-loop.md). Each case is pinned by the SHA-256 of its canonical JSON (question + expected answer/checks). A loop-2 patch or optimizer may never change this file or the cases it pins; re-pinning is a reviewed PR with its reason. Groups A/B/D are this repo\'s reading of Eric\'s 2026-12-12 naming.',
    frozen_at: new Date().toISOString().slice(0, 10),
    groups: now,
  };
  mkdirSync(dirname(GOLDEN_MANIFEST_PATH), { recursive: true });
  writeFileSync(GOLDEN_MANIFEST_PATH, JSON.stringify(m, null, 2) + '\n');
  for (const [g, v] of Object.entries(now)) console.log(`${g}: ${Object.keys(v.cases).length} cases, ${v.blockers.length} blockers (${v.suites.join(', ')})`);
  console.log(`written ${GOLDEN_MANIFEST_PATH}`);
  process.exit(0);
}
if (!existsSync(GOLDEN_MANIFEST_PATH)) { console.error(`no ${GOLDEN_MANIFEST_PATH}: run with --refreeze once`); process.exit(2); }
const d = goldenDrift(readGoldenManifest().groups, now);
if (driftIsEmpty(d)) { console.log('golden set frozen: no drift'); process.exit(0); }
for (const [k, v] of Object.entries(d)) if (v.length) console.log(`${k} (${v.length}):\n  ${v.join('\n  ')}`);
process.exit(1);
