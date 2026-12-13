/**
 * GAO protest base rates (list item 2, Eric 2026-12-13). Offline and read-only: reads the dataset file that was
 * loaded into public.gao_protest_decisions, labels each decision with the same rule labeller the protest test uses
 * (src/lib/evals/gao-protest/outcome.ts), and counts outcomes by year and by department.
 *
 *   npx tsx scripts/gao-protest-eval/base-rates.mts --file <GAO5kSplit_0.5Beta_CSV.csv> --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
 *
 * Writes docs/research/gao-protest-base-rates/base-rates.json and prints a summary.
 *
 * Rules (decided, do not change silently):
 *   - An outcome counts as CONFIRMED only when GAO's ruling line and its closing ruling agree (labelDecision ok, or
 *     excluded afterwards only for test reasons: facts_leak, facts_too_short). "no_closing_ruling" (ruling line only)
 *     is reported separately as RULING_ONLY and is never mixed into confirmed rates.
 *   - Everything else is UNLABELED with its reason. Unknown is never zero: unlabeled decisions are counted, not dropped.
 *   - Sustain rate = sustained / (sustained + denied): decisions on the merits. Dismissals are reported beside it.
 *   - Published decisions only (the dataset's scope): GAO's own annual sustain rate also counts unpublished decisions,
 *     so these rates are not GAO's reported effectiveness rate.
 *   - Department comes from the opening paragraph ("issued by the Department of ..."). No match = "not stated".
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDecisionRecords, parseDatasetCsv } from '../../src/lib/gao-protests/dataset';
import { labelDecision, type Outcome } from '../../src/lib/evals/gao-protest/outcome';
import { departmentOf, summarize, type Labeled } from '../../src/lib/evals/gao-protest/base-rates';

const arg = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
const file = arg('file');
const commit = arg('commit');
if (!file || !commit) throw new Error('usage: --file <csv> --commit <dataset commit hash>');

const bytes = readFileSync(file);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const { records } = buildDecisionRecords(parseDatasetCsv(bytes.toString('utf8')), commit);

const rows: Labeled[] = records.map((r) => {
  const year = Number(String(r.published_date).slice(0, 4));
  if (r.text_status !== 'decision_found' || !r.decision_text) return { year, department: 'not stated', status: 'unlabeled', reason: `text_${r.text_status}` };
  const department = departmentOf(r.decision_text);
  const x = labelDecision(r.decision_text, { caseName: r.case_name });
  if (x.ok) return { year, department, status: 'confirmed', outcome: x.value.outcome };
  if ((x.reason === 'facts_leak' || x.reason === 'facts_too_short') && x.outcome) return { year, department, status: 'confirmed', outcome: x.outcome as Outcome };
  if (x.reason === 'no_closing_ruling' && x.outcome) return { year, department, status: 'ruling_only', outcome: x.outcome as Outcome };
  return { year, department, status: 'unlabeled', reason: x.reason };
});

const out = { dataset_commit: commit, file_sha256: sha256, decisions: records.length, ...summarize(rows) };
const dir = join(process.cwd(), 'docs', 'research', 'gao-protest-base-rates');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'base-rates.json'), JSON.stringify(out, null, 1) + '\n');
console.log(JSON.stringify({ decisions: out.decisions, coverage: out.coverage, overall: out.overall }, null, 1));
