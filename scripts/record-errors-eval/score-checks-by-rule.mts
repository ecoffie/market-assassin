/**
 * Per-rule scorecard for Mindy's record checks (record-checks.ts) on every labelled record set: which rule fires on a
 * real error (caught) and which on a clean record (false alarm), plus the errors no rule catches. Pure: no network.
 *   npx tsx scripts/record-errors-eval/score-checks-by-rule.mts [--sets heldout,t3,fresh] [--missed] [--alarms] [--rule <rule>] [--allow-high-unknown] [--dir <label dir>]
 *
 * Sets: heldout = heldout-labels.json (148 FY2026, seen since 2026-12-06); t3 = labels.json (48, tuning set);
 * fresh = fresh-labels.json (when present: a new FY2026 sample drawn after the rules below were last changed).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkAwardRecord as checkCurrent, type RecordCheckInput } from '../../src/lib/usaspending/record-checks';
import { datasetBanner, hasFlag, perCaseOutputRefusal, readDatasetMeta, runTripwire } from '../../src/lib/evals/dataset-status';

const argv = process.argv.slice(2);
const arg = (k: string) => {
  const eq = argv.find((a) => a.startsWith(`--${k}=`));
  if (eq) return eq.slice(k.length + 3);
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
// --dir <path>: read the label files from another directory (the script tests use fixtures).
const D = (arg('dir') ? resolve(arg('dir')!) : new URL('.', import.meta.url).pathname).replace(/\/?$/, '/');
const sets = (arg('sets') ?? 'heldout,t3,fresh').split(',');
// --checks <path>: score another version of record-checks.ts (e.g. main's, saved to a file) on the same labels.
const checkAwardRecord: typeof checkCurrent = arg('checks')
  ? (await import(pathToFileURL(resolve(arg('checks')!)).href)).checkAwardRecord
  : checkCurrent;

type Case = { id: string; record: Record<string, any>; errors: Array<{ field: string; wrong_field?: string }> };
function load(name: string): Case[] | null {
  const file = { heldout: 'heldout-labels.json', t3: 'labels.json', fresh: 'fresh-labels.json', 'fresh-v3': 'fresh-v3-labels.json' }[name];
  if (!file || !existsSync(D + file)) return null;
  const j = JSON.parse(readFileSync(D + file, 'utf8'));
  // Harness rule 2: a blind set never prints per-case failures; a seen or dev set says it is not a release gate.
  const meta = readDatasetMeta(j, file);
  const refusal = perCaseOutputRefusal(meta, file, argv);
  if (refusal) { console.error(refusal); process.exit(2); }
  const banner = datasetBanner(meta, file);
  if (banner) console.log(`\n${banner}`);
  // Every record set, T3 labels.json included, is { cases: [{ id, errors, record }] }. Cases the labeller could not decide
  // carry `excluded` and are not scored.
  if (Array.isArray(j.cases)) return j.cases.filter((c: any) => !c.excluded && c.status !== 'excluded');
  return null;
}

export const toInput = (r: Record<string, any>): RecordCheckInput => ({
  description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description,
  recipientName: r.recipient, recipientCity: r.recipient_city ?? null, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state,
  awardingOffice: r.office, offersReceived: r.number_of_offers,
});

for (const name of sets) {
  const cases = load(name);
  if (!cases) { console.log(`\n${name}: no labelled file with a cases[] array here (skipped)`); continue; }
  const rules: Record<string, { caught: number; alarms: number }> = {};
  let caught = 0, errs = 0, alarms = 0, clean = 0, undecided = 0;
  const missed: string[] = [], alarmLines: string[] = [];
  for (const c of cases) {
    const chk = checkAwardRecord(toInput(c.record));
    // Undecidable = the checker could compare nothing on this record (every field in not_checked): it can neither
    // catch an error nor clear the record, so a set made of them is a broken extraction, not a result (rule 7).
    if (!chk.checked.length) undecided++;
    const isErr = c.errors.length > 0;
    if (isErr) errs++; else clean++;
    if (chk.issues.length && isErr) caught++;
    if (chk.issues.length && !isErr) { alarms++; alarmLines.push(`${c.id} ${chk.issues.map((i) => i.rule).join(',')} | ${String(c.record.description).slice(0, 90)}`); }
    if (!chk.issues.length && isErr) missed.push(`${c.id} ${c.errors.map((e) => `${e.field}/${e.wrong_field ?? ''}`).join(',')} | PSC ${c.record.psc} NAICS ${c.record.naics} | ${String(c.record.description).slice(0, 80)}`);
    for (const i of chk.issues) { rules[i.rule] ??= { caught: 0, alarms: 0 }; rules[i.rule][isErr ? 'caught' : 'alarms']++; }
    for (const i of chk.issues) if (arg('rule') === i.rule) console.log(`  ${isErr ? 'CAUGHT' : 'ALARM '} ${name} ${i.recorded} | ${String(c.record.description).slice(0, 80)}`);
  }
  const trip = runTripwire({ total: cases.length, undecided, allowHighUnknown: hasFlag(argv, '--allow-high-unknown') });
  if (trip) { console.error(`${name}: ${trip}`); process.exitCode = 1; continue; }
  console.log(`\n${name}: caught ${caught}/${errs}, false alarms ${alarms}/${clean}`);
  console.table(rules);
  if (hasFlag(argv, '--missed')) for (const m of missed) console.log('  MISSED ' + m);
  if (hasFlag(argv, '--alarms')) for (const a of alarmLines) console.log('  ALARM ' + a);
}
