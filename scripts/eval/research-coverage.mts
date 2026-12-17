/**
 * Research-mode job coverage: prints the job map, checks candidates.json against its rules, and prints the case ids
 * of one split for the runner's --only flag. Reads repo files only; no network.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/eval/research-coverage.mts                 # table + check
 *   npx tsx --tsconfig tsconfig.json scripts/eval/research-coverage.mts --ids practice   # ids, comma-separated
 *   npx tsx --tsconfig tsconfig.json scripts/eval/research-coverage.mts --ids heldout --job capability-statement
 *   npx tsx --tsconfig tsconfig.json scripts/eval/research-coverage.mts --ids practice --grader pooled  # only cases grade-pooled scores
 *
 * Exit 1 when candidates.json breaks a rule (src/lib/evals/research-coverage.ts validate).
 */
import { readFileSync } from 'node:fs';
import { coverage, earlierPromptTexts, validate, type Candidate, type Job } from '../../src/lib/evals/research-coverage';

const arg = (k: string) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : undefined; };
const jobs: Job[] = JSON.parse(readFileSync('docs/benchmarks/research-coverage/jobs.json', 'utf8')).jobs;
const candidates: Candidate[] = JSON.parse(readFileSync('docs/benchmarks/research-coverage/candidates.json', 'utf8')).prompts;
const pool = JSON.parse(readFileSync('tests/fixtures/ask-mindy-regression-300.json', 'utf8')).prompts;

const errors = validate(jobs, candidates, pool, earlierPromptTexts((p) => JSON.parse(readFileSync(p, 'utf8'))));
const split = arg('ids');
if (split) {
  if (split !== 'practice' && split !== 'heldout') { console.error('--ids practice|heldout'); process.exit(2); }
  const job = arg('job'), grader = arg('grader');
  if (grader && grader !== 'pooled' && grader !== 'rubric') { console.error('--grader pooled|rubric'); process.exit(2); }
  console.log(candidates.filter((c) => c.split === split && (!job || c.job === job) && (!grader || (c.grader ?? 'pooled') === grader)).map((c) => c.id).join(','));
} else {
  const rows = coverage(jobs, candidates);
  console.log('| job | group | real msgs (30 d) | target | earlier (practice) | new practice | new held-out | total |\n|---|---|---|---|---|---|---|---|');
  for (const r of rows) console.log(`| ${r.job} | ${r.group} | ${r.demand} | ${r.blocked ? '-' : r.target} | ${r.existing} | ${r.practice} | ${r.heldout} | ${r.blocked ? 'blocked' : r.total} |`);
  const sum = (k: 'existing' | 'practice' | 'heldout') => rows.reduce((s, r) => s + r[k], 0);
  console.log(`\n${rows.length} jobs · earlier ${sum('existing')} · new practice ${sum('practice')} · new held-out ${sum('heldout')}`);
}
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
