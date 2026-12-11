/**
 * Scores Mindy's production record checks (record-checks.ts) on the held-out set, with stratum weights for pool recall.
 *   npx tsx scripts/record-errors-eval/score-heldout-mindy.mts
 */
import { readFileSync } from 'node:fs';
import { checkAwardRecord } from '../../src/lib/usaspending/record-checks';
const D = 'scripts/record-errors-eval/';
const L = JSON.parse(readFileSync(D + 'heldout-labels.json', 'utf8'));
const K = JSON.parse(readFileSync(D + 'out/heldout-flag-key.json', 'utf8'));
const modelSample = new Set(K.model_only_sample), fill = new Set(K.random_fill);
const stratum = (id: string) => (K.flagged[id]?.includes('mindy') ? 'mindy_flagged' : modelSample.has(id) ? 'model_only_flagged' : 'unflagged');
const w: Record<string, number> = {};
for (const [s, v] of Object.entries<any>(K.strata)) w[s] = v.pool / v.sampled;
let tp = 0, fp = 0, fn = 0, tn = 0, wPos = 0, wCaught = 0, right = 0;
const missed: string[] = [];
const byStr: Record<string, { pos: number; caught: number; n: number }> = {};
for (const c of L.cases) {
  const r = c.record;
  const chk = checkAwardRecord({ description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description, recipientName: r.recipient, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state, awardingOffice: r.office, offersReceived: r.number_of_offers });
  const flagged = chk.issues.length > 0, isErr = c.errors.length > 0, s = stratum(c.id);
  byStr[s] ??= { pos: 0, caught: 0, n: 0 }; byStr[s].n++;
  if (isErr) { byStr[s].pos++; wPos += w[s]; if (flagged) { byStr[s].caught++; wCaught += w[s]; } }
  if (flagged && isErr) { tp++; const f = new Set(chk.issues.map((i: any) => i.field)); if (c.errors.some((e: any) => f.has(e.wrong_field) || (e.field === 'codes' && (f.has('psc') || f.has('naics') || f.has('codes'))) || (e.field === 'place_of_performance' && f.has('place_of_performance')) || (e.field === 'offers' && f.has('number_of_offers')))) right++; }
  else if (flagged) fp++; else if (isErr) { fn++; missed.push(`${c.errors[0].field}/${c.errors[0].wrong_field}`); } else tn++;
}
console.log({ caught: tp, of: tp + fn, right_field: right, false_alarms: fp, clean: fp + tn, by_stratum: byStr });
console.log(`weighted recall over the 1,500 pool: ${(100 * wCaught / wPos).toFixed(0)}%  (estimated errors in pool ${wPos.toFixed(0)})`);
console.log('missed:', missed.join(', '));
let n = 0;
for (const c of L.cases) {
  const r = c.record;
  const chk = checkAwardRecord({ description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description, recipientName: r.recipient, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state, awardingOffice: r.office, offersReceived: r.number_of_offers });
  if (chk.issues.length && !c.errors.length) console.log(`FA${++n} ${chk.issues.map((i: any) => i.rule + ':' + i.field + '=' + i.recorded + '->' + i.likely).join('; ').slice(0, 160)}\n   ${r.description.slice(0, 120)} | NAICS ${r.naics} | PSC ${r.psc} ${String(r.psc_description).slice(0, 30)} | pop ${r.pop_city},${r.pop_state} | rcpt ${r.recipient.slice(0, 25)} ${r.recipient_state}`);
}
