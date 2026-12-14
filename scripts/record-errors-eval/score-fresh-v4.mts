/** Scores the fresh v4 head-to-head (B4 step 6) against the pre-registered pass mark in docs/benchmarks/runs/2026-12-14/fresh-v4/preregistration.md. Pure, no network.
 *   npx tsx scripts/record-errors-eval/score-fresh-v4.mts */
import { readFileSync } from 'node:fs';
import { checkAwardRecord } from '../../src/lib/usaspending/record-checks';
const S = 'scripts/record-errors-eval/';
const W = '';
const L = JSON.parse(readFileSync(S + 'fresh-v4-labels.json', 'utf8'));
const key = JSON.parse(readFileSync(W + 'docs/benchmarks/runs/2026-12-14/fresh-v4/sealed/flag-key.json', 'utf8'));
const run = (f: string) => Object.fromEntries(JSON.parse(readFileSync(W + 'docs/benchmarks/runs/2026-12-14/fresh-v4/answers/' + f, 'utf8')).rows.map((r: any) => [r.id, !!(r.answer && r.answer.errors.length)]));
const plain = run('haiku-5.5_no_web_.json'), mh = run('mindy_haiku-5.5_Mindy_data_.json');
const inp = (r: any) => ({ description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description, recipientName: r.recipient, recipientCity: r.recipient_city ?? null, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state, awardingOffice: r.office, offersReceived: r.number_of_offers });
const flaggedIds = new Set(Object.keys(key.flagged));
const w = (id: string) => (flaggedIds.has(id) ? key.strata.flagged.pool / key.strata.flagged.sampled : key.strata.unflagged.pool / key.strata.unflagged.sampled);
const arms: Record<string, (c: any) => boolean> = {
  'Plain Haiku': (c) => plain[c.id],
  "Mindy's checks": (c) => checkAwardRecord(inp(c.record)).issues.length > 0,
  'Haiku + Mindy data': (c) => mh[c.id],
  'Mindy arm (checks OR Haiku+Mindy data)': (c) => checkAwardRecord(inp(c.record)).issues.length > 0 || mh[c.id],
};
const cases = L.cases.filter((c: any) => !c.excluded);
const pos = cases.filter((c: any) => c.errors.length), neg = cases.filter((c: any) => !c.errors.length);
const wPos = pos.reduce((s: number, c: any) => s + w(c.id), 0);
const out: any = {};
for (const [n, f] of Object.entries(arms)) {
  const caught = pos.filter(f), fa = neg.filter(f);
  out[n] = { caught: `${caught.length}/${pos.length}`, false_alarms: `${fa.length}/${neg.length}`, weighted_recall: `${Math.round(100 * caught.reduce((s: number, c: any) => s + w(c.id), 0) / wPos)}%` };
}
console.table(out);
const m = arms['Mindy arm (checks OR Haiku+Mindy data)'], p = arms['Plain Haiku'];
const mc = pos.filter(m).length, pc = pos.filter(p).length, mf = neg.filter(m).length, pf = neg.filter(p).length;
console.log(`PASS MARK (more caught AND no more false alarms): Mindy ${mc} vs plain ${pc} caught; ${mf} vs ${pf} false alarms -> ${mc > pc && mf <= pf ? 'PASS' : 'FAIL'}`);
console.log(`estimated errors in the 875-record pool: ${wPos.toFixed(0)}; scored ${cases.length}, excluded ${L.cases.length - cases.length}`);
