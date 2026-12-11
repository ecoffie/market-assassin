/**
 * Incumbent retention test, adjudication helper: keyword search for a parent's follow-on when the PSC-based
 * candidates missed it (a follow-on often carries a different PSC or is a task order under a new vehicle).
 *
 *   npx tsx scripts/incumbent-eval/lookup.mts --piid FA714622CB028 --kw "TOUCAN"
 *
 * Searches the parent's sub-agency, awards signed from 12 months before to 20 months after the parent ended.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { arg, OUT_DIR } from './common.mjs';

const piid = arg('piid');
const kw = arg('kw');
if (!piid || !kw) throw new Error('usage: --piid <PIID> --kw "<keyword>" [--any-agency]');
const { parents } = JSON.parse(readFileSync(join(OUT_DIR, 'parents.json'), 'utf8'));
const p = parents.find((x: any) => x.piid === piid);
if (!p) throw new Error(`${piid} is not in parents.json`);
const addMonths = (iso: string, m: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString().slice(0, 10); };
const filters: any = {
  award_type_codes: ['A', 'B', 'C', 'D'], keywords: [kw],
  time_period: [{ start_date: addMonths(p.end, -12), end_date: addMonths(p.end, 20), date_type: 'date_signed' }],
};
if (!process.argv.includes('--any-agency')) filters.agencies = [{ type: 'awarding', tier: 'subtier', name: p.sub_agency }];
const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_award/', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ filters, fields: ['Award ID', 'Recipient Name', 'Recipient UEI', 'Awarding Sub Agency', 'PSC', 'Start Date', 'End Date', 'Award Amount', 'Description', 'Contract Award Type'], limit: 15, page: 1, sort: 'Award Amount', order: 'desc' }),
});
const r: any = await res.json();
console.log(`${p.piid} ${p.recipient} (${p.uei}) ended ${p.end} | "${kw}" -> ${r.results?.length ?? 0}`);
for (const x of r.results ?? []) {
  if (x['Award ID'] === p.piid) continue;
  console.log(`  ${x['Award ID']} ${x['Contract Award Type'] ?? ''} | ${x['Recipient Name']} (${x['Recipient UEI']}) | ${x['Start Date']}→${x['End Date']} $${(x['Award Amount'] / 1e6).toFixed(2)}M ${x.PSC?.code ?? ''}\n      ${String(x.Description ?? '').slice(0, 160)}`);
}
