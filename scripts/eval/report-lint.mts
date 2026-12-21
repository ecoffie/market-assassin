/**
 * Lint a results summary against its data before anyone reads it (known-traps.md T9).
 *
 *   npx tsx scripts/eval/report-lint.mts <summary.md> <data.json>
 *
 * data.json: { "records": [{ "id", "fate" }], "shares": { "<cause>": <count> } }, e.g. the across_runs records from
 * `coverage-diff.mts --json` and the cause table the summary draws from. Exits 1 on any issue.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lintReport, type ReportData } from '../../src/lib/evals/report-lint';

export function main(argv: string[]): number {
  const [summaryPath, dataPath] = argv;
  if (!summaryPath || !dataPath) { console.error('usage: report-lint.mts <summary.md> <data.json>'); return 2; }
  const issues = lintReport(readFileSync(resolve(summaryPath), 'utf8'), JSON.parse(readFileSync(resolve(dataPath), 'utf8')) as ReportData);
  for (const i of issues) console.log(`✗ ${i.rule}: ${i.message}${i.sentence ? `\n    "${i.sentence}"` : ''}`);
  console.log(issues.length ? `✗ report lint: ${issues.length} issue(s). Fix the summary, not the data.` : '✓ report lint passed');
  return issues.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
