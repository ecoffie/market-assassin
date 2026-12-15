/**
 * Write a GEPA winner into the production extraction prompt, so the normal keep-or-drop path can judge it:
 *
 *   npx tsx --tsconfig tsconfig.json scripts/extraction-eval/gepa/apply-candidate.mts --from scripts/extraction-eval/out/gepa/<run>
 *
 * Refuses a DRAFT report (scored on unreviewed gold) unless --allow-draft, and a report whose winner did not beat the
 * seed. It only edits SYSTEM_PROMPT in src/lib/proposal/compliance-matrix.ts (an allowlisted harness path) on the
 * current branch; it never commits. Then, per harness-improvement-loop.md Step 4:
 *   npm run eval -- --suite extraction --config <student> --budget-usd 5 --out /tmp/after    (and on main: /tmp/before)
 *   npx tsx --tsconfig tsconfig.json scripts/eval/patch-gate.mts --before /tmp/before/run-<student>.json --after /tmp/after/run-<student>.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { replaceSystemPrompt } from '../../../src/lib/evals/extraction/gepa';

const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const die = (m: string): never => { console.error(m); process.exit(2); };

const dir = resolve(arg('from') ?? die('--from <gepa run dir> is required'));
const report = JSON.parse(readFileSync(join(dir, 'report.json'), 'utf8')) as { status: string; improved: boolean };
if (report.status.startsWith('DRAFT') && !argv.includes('--allow-draft')) die(`refused: ${report.status}. Pass --allow-draft only to test the path, never for a PR.`);
if (!report.improved && !argv.includes('--force')) die('refused: the winner did not beat the seed on validation (nothing to apply)');
const instruction = readFileSync(join(dir, 'best_instruction.txt'), 'utf8');
const file = resolve('src/lib/proposal/compliance-matrix.ts');
writeFileSync(file, replaceSystemPrompt(readFileSync(file, 'utf8'), instruction));
console.log(`wrote the candidate instruction into ${file} (${instruction.length} chars). Not committed.`);
