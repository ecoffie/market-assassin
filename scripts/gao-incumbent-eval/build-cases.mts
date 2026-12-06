/**
 * T5 (what do incumbents lose GAO protests over?) STEP 1: build the model inputs for the hand-labelled cases.
 *
 *   npx tsx scripts/gao-incumbent-eval/build-cases.mts --file <GAO5kSplit_0.5Beta_CSV.csv> --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
 *
 * Same public CC BY 4.0 dataset and download as scripts/gao-protest-eval (see its README). labels.json (committed)
 * holds the answer key: 100 protests where the protester was the incumbent and lost the award, verified by hand from
 * the decision text, each with the issue GAO's DIGEST turns on. This script only rebuilds the model INPUT for those
 * cases with labelDecision (opening paragraph + BACKGROUND, ruling and DIGEST removed, leak filter applied) and
 * fails if any labelled case no longer passes the filter or changed outcome.
 *
 * Writes out/cases.json (git-ignored: rebuilt from the pinned dataset).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildDecisionRecords, DATASET_ID, DATASET_LICENSE, DATASET_URL, parseDatasetCsv } from '../../src/lib/gao-protests/dataset';
import { labelDecision } from '../../src/lib/evals/gao-protest/outcome';
import { PROMPT_VERSION, type IncumbentCase, type IncumbentLabel } from '../../src/lib/evals/gao-incumbent/score';
import { arg, writeJson } from '../gao-protest-eval/common.mjs';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const file = arg('file');
const commit = arg('commit');
if (!file || !commit) throw new Error('usage: --file <csv> --commit <dataset commit hash>');
const maxChars = Number(arg('max-chars') ?? 12_000);

const { labels } = JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')) as { labels: Record<string, IncumbentLabel> };
const bytes = readFileSync(file);
const { records } = buildDecisionRecords(parseDatasetCsv(bytes.toString('utf8')), commit);
const byId = new Map(records.map((r) => [r.id, r]));

const cases: IncumbentCase[] = [];
const problems: string[] = [];
for (const [id, l] of Object.entries(labels)) {
  const r = byId.get(id);
  if (!r?.decision_text) { problems.push(`${id} ${l.case_name}: not in dataset`); continue; }
  const x = labelDecision(r.decision_text, { caseName: r.case_name, maxFactsChars: maxChars });
  if (!x.ok) { problems.push(`${id} ${l.case_name}: leak filter excluded it (${x.reason})`); continue; }
  if (x.value.outcome !== l.outcome) { problems.push(`${id} ${l.case_name}: outcome ${x.value.outcome} != label ${l.outcome}`); continue; }
  cases.push({ id, case_name: r.case_name, published_date: r.published_date, facts: x.value.facts, facts_truncated: x.value.facts_truncated });
}
if (problems.length) throw new Error(`labelled cases that no longer build:\n${problems.join('\n')}`);
cases.sort((a, b) => a.id.localeCompare(b.id));

const count = (k: keyof IncumbentLabel) => Object.values(labels).reduce<Record<string, number>>((a, l) => {
  const v = Array.isArray(l[k]) ? (l[k] as string[])[0] : String(l[k]);
  a[v] = (a[v] ?? 0) + 1;
  return a;
}, {});
writeJson(join(ROOT, 'out', 'cases.json'), {
  meta: {
    test: 'gao-incumbent-loss-reasons',
    prompt_version: PROMPT_VERSION,
    source: { dataset: DATASET_ID, url: DATASET_URL, license: DATASET_LICENSE, commit, file_sha256: createHash('sha256').update(bytes).digest('hex') },
    max_chars: maxChars,
    cases: cases.length,
    outcomes: count('outcome'),
    main_issue_first: count('main_issue'),
    built_at: new Date().toISOString(),
  },
  cases,
});
console.log(`${cases.length} cases`, count('outcome'), count('main_issue'));
