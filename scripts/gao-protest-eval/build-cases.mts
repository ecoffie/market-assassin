/**
 * GAO protest outcome test STEP 1: build the case list from the public dataset. Offline: reads one file.
 *
 *   npx tsx scripts/gao-protest-eval/build-cases.mts --file <GAO5kSplit_0.5Beta_CSV.csv> --commit fc0791030c6bcc2d4c4368a777ab58df4f198f6d
 *
 * The file is the CC BY 4.0 dataset at https://github.com/KMisener90/GAO-Bid-Protest-Dataset
 * (data/GAO5kSplit_0.5Beta_CSV.csv, a Git LFS file; download it from media.githubusercontent.com at the commit).
 * Options: --seed (default gao-protest-v1), --sustained / --denied / --dismissed (cases per outcome, default 100 each),
 * --max-chars (longest model input, default 12000).
 *
 * Writes out/cases.json (the cases, the label counts and every exclusion, by reason and by outcome) and
 * out/label-audit.md (20 random cases with GAO's ruling line, for a person to spot-check the answer key).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildDecisionRecords, DATASET_ID, DATASET_LICENSE, DATASET_URL, parseDatasetCsv } from '../../src/lib/gao-protests/dataset';
import { labelDecision, OUTCOMES, type Outcome } from '../../src/lib/evals/gao-protest/outcome';
import { PROMPT_VERSION, sampleCases, seededRandom, type ProtestCase } from '../../src/lib/evals/gao-protest/cases';
import { OUT_DIR, arg, writeJson } from './common.mjs';

const file = arg('file');
const commit = arg('commit');
if (!file || !commit) throw new Error('usage: --file <csv> --commit <dataset commit hash>');
const seed = arg('seed') ?? 'gao-protest-v1';
const perClass: Record<Outcome, number> = {
  sustained: Number(arg('sustained') ?? 100),
  denied: Number(arg('denied') ?? 100),
  dismissed: Number(arg('dismissed') ?? 100),
};
const maxChars = Number(arg('max-chars') ?? 12_000);

const bytes = readFileSync(file);
const fileSha256 = createHash('sha256').update(bytes).digest('hex');
const { records } = buildDecisionRecords(parseDatasetCsv(bytes.toString('utf8')), commit);

const excluded: Record<string, number> = {};
const excludedByOutcome: Record<string, Record<string, number>> = {};
const labeled: Record<Outcome, number> = { sustained: 0, denied: 0, dismissed: 0 };
const all: ProtestCase[] = [];
for (const r of records) {
  if (r.text_status !== 'decision_found' || !r.decision_text) {
    excluded[`text_${r.text_status}`] = (excluded[`text_${r.text_status}`] ?? 0) + 1;
    continue;
  }
  const x = labelDecision(r.decision_text, { caseName: r.case_name, maxFactsChars: maxChars });
  if (!x.ok) {
    excluded[x.reason] = (excluded[x.reason] ?? 0) + 1;
    if (x.outcome) (excludedByOutcome[x.outcome] ??= {})[x.reason] = (excludedByOutcome[x.outcome][x.reason] ?? 0) + 1;
    continue;
  }
  labeled[x.value.outcome]++;
  all.push({
    id: r.id,
    case_name: r.case_name,
    b_number_field: r.b_number_field,
    published_date: r.published_date,
    outcome: x.value.outcome,
    mixed: x.value.mixed,
    facts: x.value.facts,
    facts_truncated: x.value.facts_truncated,
  });
}

const cases = sampleCases(all, perClass, seed);
const meta = {
  test: 'gao-protest-outcome',
  prompt_version: PROMPT_VERSION,
  source: { dataset: DATASET_ID, url: DATASET_URL, license: DATASET_LICENSE, commit, file_sha256: fileSha256 },
  seed,
  per_class: perClass,
  max_chars: maxChars,
  decisions: records.length,
  labeled,
  excluded,
  excluded_by_outcome: excludedByOutcome,
  sample: Object.fromEntries(OUTCOMES.map((o) => [o, cases.filter((c) => c.outcome === o).length])),
  built_at: new Date().toISOString(),
};
writeJson(join(OUT_DIR, 'cases.json'), { meta, cases });

const rand = seededRandom(`${seed}|audit`);
const audit = [...cases].sort(() => rand() - 0.5).slice(0, 20);
const fullText = new Map(records.map((r) => [r.id, r.decision_text ?? '']));
const rulingOf = (id: string) => {
  const lines = (fullText.get(id) ?? '').split('\n').map((l) => l.trim());
  const di = lines.indexOf('DECISION');
  return lines.slice(di + 1, di + 8).find((l) => /^(?:accordingly, )?(?:we|the protests? (?:is|are))\b/i.test(l)) ?? '(not found)';
};
writeFileSync(
  join(OUT_DIR, 'label-audit.md'),
  [
    '# GAO protest outcome test: answer-key spot check',
    '',
    `Built from ${DATASET_ID} at ${commit}. ${records.length} decisions; labeled ${JSON.stringify(labeled)}.`,
    '',
    'Excluded, by reason:',
    '',
    ...Object.entries(excluded).sort((a, b) => b[1] - a[1]).map(([k, v]) => `- ${k}: ${v}`),
    '',
    'Excluded after GAO\'s ruling was read, by outcome (shows whether an exclusion rule removes one outcome more than another):',
    '',
    ...Object.entries(excludedByOutcome).map(([o, m]) => `- ${o}: ${Object.entries(m).map(([k, v]) => `${k} ${v}`).join(', ')}`),
    '',
    'For each case: does the label match GAO\'s ruling, and does the input stop before GAO\'s reasoning?',
    '',
    ...audit.flatMap((c) => [
      `## ${c.case_name} (${c.b_number_field}, ${c.published_date})`,
      '',
      `Label: **${c.outcome}**${c.mixed ? ' (mixed ruling)' : ''}. GAO's ruling line: "${rulingOf(c.id)}"`,
      '',
      `Input starts: ${c.facts.slice(0, 400).replace(/\n/g, ' ')}...`,
      '',
      `Input ends: ...${c.facts.slice(-300).replace(/\n/g, ' ')}`,
      '',
    ]),
  ].join('\n'),
);

console.log(`decisions ${records.length}; labeled ${JSON.stringify(labeled)}`);
console.log(`excluded ${JSON.stringify(excluded)}`);
console.log(`sample ${JSON.stringify(meta.sample)} (seed ${seed}) -> out/cases.json, out/label-audit.md`);
