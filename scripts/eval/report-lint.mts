/**
 * Lint a results summary against its data before anyone reads it (known-traps.md T9).
 *
 *   npx tsx scripts/eval/report-lint.mts <summary.md> <data.json>
 *
 * data.json: `coverage-diff.mts --json` output as is (its report_data is used), or { "records": [{ "id", "fate" }],
 * "shares": { "<cause>": <count> } } with the cause table the summary draws from. Exits 1 on any issue.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { lintReport, type ReportData } from '../../src/lib/evals/report-lint';

export function main(argv: string[]): number {
  const [summaryPath, dataPath] = argv;
  if (!summaryPath || !dataPath) { console.error('usage: report-lint.mts <summary.md> <data.json>'); return 2; }
  // Accepts coverage-diff.mts --json output as is ({ report_data: { records } }) or a bare ReportData (Neon on #3547).
  const raw = JSON.parse(readFileSync(resolve(dataPath), 'utf8')) as { report_data?: ReportData } & Partial<ReportData>;
  const data: ReportData = raw.report_data ? { ...raw.report_data, shares: raw.report_data.shares ?? raw.shares } : (raw as ReportData);
  if (!Array.isArray(data.records)) { console.error('data.json has no records[] (or report_data.records[])'); return 2; }
  const issues = lintReport(readFileSync(resolve(summaryPath), 'utf8'), data);
  for (const i of issues) console.log(`✗ ${i.rule}: ${i.message}${i.sentence ? `\n    "${i.sentence}"` : ''}`);
  console.log(issues.length ? `✗ report lint: ${issues.length} issue(s). Fix the summary, not the data.` : '✓ report lint passed');
  return issues.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exit(main(process.argv.slice(2)));
