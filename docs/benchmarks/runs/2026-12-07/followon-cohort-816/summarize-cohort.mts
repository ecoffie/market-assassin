/**
 * Turns run-cohort.mts's raw-results.json into the committed artifacts: results.csv, keeps.csv, run.json, summary.md.
 *   npx tsx docs/benchmarks/runs/2026-12-07/followon-cohort-816/summarize-cohort.mts --raw <raw-results.json> --out <dir> --new-ref <sha> --base-ref <sha>
 *
 * Classes, per stored link, for one matcher:
 *   INCOMPLETE  the candidate search hit the three-page guard, failed, or the parent was not found in USAspending
 *   KEEPS       the matcher names the stored follow-on PIID (call kept or lost)
 *   CHANGES     the matcher names a different follow-on PIID (call kept or lost)
 *   DROPS       the matcher abstains (`unknown`): no follow-on is named
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const argv = process.argv.slice(2);
const argOf = (n: string) => { const i = argv.indexOf(`--${n}`); return i >= 0 ? argv[i + 1] : undefined; };
const out = resolve(argOf('out') ?? '.');
const raw = JSON.parse(readFileSync(resolve(argOf('raw')!), 'utf8'));
const norm = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const COHORT = 816;

type R = { outcome: string; found: string | null; family: string | null };
const classify = (stored: string, r: R) => r.outcome === 'incomplete' || r.outcome === 'failed' ? 'INCOMPLETE'
  : !r.found ? 'DROPS' : norm(r.found) === norm(stored) ? 'KEEPS' : 'CHANGES';

const rows = (raw.results as any[]).map((r, i) => ({ ...r, cohort: i < COHORT ? 'first816' : 'late11', new_class: classify(r.stored_followon_piid, r.new), old_class: classify(r.stored_followon_piid, r.old) }));
const csvEsc = (v: unknown) => String(v ?? '');
writeFileSync(resolve(out, 'results.csv'), ['predecessor_piid,stored_followon_piid,captured_at_utc,cohort,parent_found,parent_end,new_class,new_outcome,new_followon_piid,new_family,old_class,old_outcome,old_followon_piid,old_family']
  .concat(rows.map((r) => [r.predecessor_piid, r.stored_followon_piid, r.captured_at_utc, r.cohort, r.parent_found, r.parent_end, r.new_class, r.new.outcome, r.new.found, r.new.family, r.old_class, r.old.outcome, r.old.found, r.old.family].map(csvEsc).join(','))).join('\n') + '\n');
const keeps = rows.filter((r) => r.cohort === 'first816' && r.new_class === 'KEEPS');
writeFileSync(resolve(out, 'keeps.csv'), ['predecessor_piid,followon_piid'].concat(keeps.map((r) => `${r.predecessor_piid},${r.new.found}`)).join('\n') + '\n');

const count = (set: any[], key: 'new' | 'old', f: (r: any) => boolean) => set.filter(f).length;
function table(set: any[]) {
  const classes = ['KEEPS', 'CHANGES', 'DROPS', 'INCOMPLETE'];
  const line = (label: string, key: 'new' | 'old') => `| ${label} | ${classes.map((c) => count(set, key, (r) => r[`${key}_class`] === c)).join(' | ')} | ${set.length} |`;
  const outcomes = ['kept', 'lost', 'unknown', 'incomplete', 'failed'];
  const oline = (label: string, key: 'new' | 'old') => `| ${label} | ${outcomes.map((o) => count(set, key, (r) => r[key].outcome === o)).join(' | ')} | ${set.length} |`;
  const cross = (key: 'new' | 'old') => ['KEEPS', 'CHANGES'].map((c) => `| ${key} ${c} | ${['kept', 'lost'].map((o) => count(set, key, (r) => r[`${key}_class`] === c && r[key].outcome === o)).join(' | ')} |`).join('\n');
  return [
    '| Matcher | KEEPS | CHANGES | DROPS | INCOMPLETE | Links |', '|---|---:|---:|---:|---:|---:|', line(`New (\`${argOf('new-ref')?.slice(0, 8)}\`)`, 'new'), line('Old (main `08a20d7b`)', 'old'), '',
    '| Matcher | kept | lost | unknown | incomplete search | failed lookup | Links |', '|---|---:|---:|---:|---:|---:|---:|', oline('New', 'new'), oline('Old', 'old'), '',
    '| Class (matcher) | named a kept call | named a lost call |', '|---|---:|---:|', cross('new'), cross('old'),
  ].join('\n');
}
const first = rows.filter((r) => r.cohort === 'first816'), late = rows.filter((r) => r.cohort === 'late11');
const complete = first.filter((r) => r.new_class !== 'INCOMPLETE');
const agree = first.filter((r) => r.new_class !== 'INCOMPLETE' && r.old_class !== 'INCOMPLETE');
const notFound = first.filter((r) => !r.parent_found).length;
const multi = first.filter((r) => r.parent_matches > 1).length;
const sameCall = agree.filter((r) => r.new.outcome === r.old.outcome && norm(r.new.found) === norm(r.old.found)).length;
const lateRows = late.map((r) => `| ${r.predecessor_piid} | ${r.stored_followon_piid} | ${r.captured_at_utc} | ${r.new_class} (${r.new.outcome}${r.new.found ? ' ' + r.new.found : ''}) | ${r.old_class} (${r.old.outcome}${r.old.found ? ' ' + r.old.found : ''}) |`).join('\n');

writeFileSync(resolve(out, 'run.json'), JSON.stringify({
  purpose: 'read-only replay of the follow-on matcher over the stored follow-on cohort (contract IDs only)',
  new_matcher_ref: argOf('new-ref'), old_matcher_ref: argOf('base-ref'), started_at_utc: raw.started_at, finished_at_utc: raw.finished_at,
  input: 'followon-cohort-827.csv (export of recompete_opportunities where data_source = usaspending_followon, contract ids only, ordered by capture time); first 816 rows = cohort, last 11 = captured later on 2026-12-07 by the old finder',
  cohort_boundary: { first816_last_captured_at_utc: first.at(-1)?.captured_at_utc, late11_first_captured_at_utc: late[0]?.captured_at_utc },
  data_source: 'public USAspending API v2 only (spending_by_award, awards detail, recipient); no database access, no writes, no secrets',
  parents_not_found_in_usaspending: notFound, parents_with_more_than_one_matching_award: multi,
  counts: Object.fromEntries(['new', 'old'].map((k) => [k, Object.fromEntries(['KEEPS', 'CHANGES', 'DROPS', 'INCOMPLETE'].map((c) => [c, first.filter((r) => r[`${k}_class`] === c).length]))])),
}, null, 1) + '\n');

writeFileSync(resolve(out, 'summary.md'), `# Follow-on matcher replay over the stored cohort (read-only)

New matcher = \`followon-match.ts\` at \`${argOf('new-ref')}\` (PR #3152). Old = main \`${argOf('base-ref')}\`. Both ran through the same \`findFollowOnAnyWinner\` on the same live USAspending responses (same three-page guard). Run ${raw.started_at} to ${raw.finished_at}. Nothing was written to any database; the only inputs are the 827 contract-ID pairs and the public USAspending API.

## Cohort: first 816 links (captured through ${first.at(-1)?.captured_at_utc}Z)

Class definitions: **KEEPS** = names the stored follow-on PIID; **CHANGES** = names a different PIID; **DROPS** = abstains (\`unknown\`, no follow-on named); **INCOMPLETE** = three-page guard hit, failed lookup, or parent not found in USAspending.

${table(first)}

"Named a lost call" under KEEPS or CHANGES means the matcher found that award but ruled it went to another company. If a lost call is counted as a drop, add the lost columns to DROPS.

- On searches that completed (new matcher, ${complete.length} of 816), old and new agree on the same call and award for ${sameCall} of ${agree.length} links complete under both.
- Parents not found in USAspending by PIID (counted as INCOMPLETE): ${notFound}. PIIDs that matched more than one award, where the first was used: ${multi}.
- \`keeps.csv\` lists the ${keeps.length} first-816 links the new matcher reproduces exactly (\`predecessor_piid,followon_piid\`).

## The 11 links captured later today by the old finder (reported separately)

| Predecessor | Stored follow-on | Captured (UTC) | New | Old |
|---|---|---|---|---|
${lateRows}

${table(late)}

## Caveats

- **Drift.** USAspending is live. Parent end dates, award lists and recipient parents can differ from what the capture saw; the parent record here comes from USAspending by PIID, not from the production table. A different result is not by itself an error in the stored link.
- **No holdout yet.** These links are Mindy's own stored output, not labels. KEEPS means agreement with the stored link, not correctness; the stored links come from an incumbent-anchored capture and are mostly same-vendor (see the #3148 and #3150 notes). A fresh 40-case hand-labelled holdout is being prepared separately.
- **Incomplete searches** dominate: the three-page candidate guard is the subject of #3160 and is untouched here.
- This run reproduces from \`run-cohort.mts\` and \`summarize-cohort.mts\` in this folder; the input CSV is not committed.
`);
console.log(readFileSync(resolve(out, 'summary.md'), 'utf8'));
