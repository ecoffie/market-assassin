/**
 * Scores the fresh v4 head-to-head (B4 step 6) against the pre-registered pass mark in
 * docs/benchmarks/runs/2026-12-14/fresh-v4/preregistration.md. Pure, no network.
 *   npx tsx scripts/record-errors-eval/score-fresh-v4.mts
 *
 * Two catch measures per arm:
 *  - flagged: the arm flagged the record at all (the pre-registered pass mark uses this one);
 *  - field-matched: the arm named a labelled error's field (codes: also the same code, NAICS or PSC, when both say which),
 *    the "whether the right field was named" breakdown the pre-registration promised.
 */
import { readFileSync } from 'node:fs';
import { checkAwardRecord } from '../../src/lib/usaspending/record-checks';

const L = JSON.parse(readFileSync('scripts/record-errors-eval/fresh-v4-labels.json', 'utf8'));
const key = JSON.parse(readFileSync('docs/benchmarks/runs/2026-12-14/fresh-v4/sealed/flag-key.json', 'utf8'));
type Err = { field: string; wrong_field?: string | null };
const answers = (f: string): Record<string, Err[] | null> =>
  Object.fromEntries(JSON.parse(readFileSync(`docs/benchmarks/runs/2026-12-14/fresh-v4/answers/${f}`, 'utf8')).rows.map((r: any) => [r.id, r.answer ? r.answer.errors : null]));
const plain = answers('haiku-5.5_no_web_.json'), mh = answers('mindy_haiku-5.5_Mindy_data_.json');
const inp = (r: any) => ({
  description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description,
  recipientName: r.recipient, recipientCity: r.recipient_city ?? null, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state,
  awardingOffice: r.office, offersReceived: r.number_of_offers,
});
// Mindy's checks name fields naics / psc / codes / place_of_performance / number_of_offers / recipient: put them in the label vocabulary.
const checkErrs = (r: any): Err[] => checkAwardRecord(inp(r)).issues.map((i: any) => {
  const f = String(i.field);
  if (f === 'naics' || f === 'psc') return { field: 'codes', wrong_field: f };
  if (f === 'number_of_offers') return { field: 'offers' };
  return { field: f };
});
const matches = (want: Err, got: Err[]) => got.some((g) => g.field === want.field
  && (want.field !== 'codes' || !want.wrong_field || !g.wrong_field || g.wrong_field.includes(want.wrong_field)));
const arms: Record<string, (c: any) => Err[] | null> = {
  'Plain Haiku': (c) => plain[c.id],
  "Mindy's checks": (c) => checkErrs(c.record),
  'Haiku + Mindy data': (c) => mh[c.id],
  'Mindy arm (checks OR Haiku+Mindy data)': (c) => [...checkErrs(c.record), ...(mh[c.id] ?? [])],
};
const flaggedIds = new Set(Object.keys(key.flagged));
const w = (id: string) => (flaggedIds.has(id) ? key.strata.flagged.pool / key.strata.flagged.sampled : key.strata.unflagged.pool / key.strata.unflagged.sampled);
const cases = L.cases.filter((c: any) => !c.excluded);
const pos = cases.filter((c: any) => c.errors.length), neg = cases.filter((c: any) => !c.errors.length);
const wPos = pos.reduce((s: number, c: any) => s + w(c.id), 0);
const out: Record<string, Record<string, string>> = {};
const n: Record<string, { caught: number; fa: number }> = {};
for (const [name, f] of Object.entries(arms)) {
  const flagged = (c: any) => (f(c) ?? []).length > 0;
  const caught = pos.filter(flagged), fa = neg.filter(flagged);
  const fieldMatched = pos.filter((c: any) => c.errors.some((e: Err) => matches(e, f(c) ?? [])));
  n[name] = { caught: caught.length, fa: fa.length };
  out[name] = {
    caught_flagged: `${caught.length}/${pos.length}`,
    caught_field_matched: `${fieldMatched.length}/${pos.length}`,
    false_alarms: `${fa.length}/${neg.length}`,
    weighted_recall_flagged: `${Math.round((100 * caught.reduce((s: number, c: any) => s + w(c.id), 0)) / wPos)}%`,
  };
}
console.table(out);
const m = n['Mindy arm (checks OR Haiku+Mindy data)'], p = n['Plain Haiku'];
console.log(`PASS MARK (record-level, as pre-registered: more caught AND no more false alarms): Mindy ${m.caught} vs plain ${p.caught} caught; ${m.fa} vs ${p.fa} false alarms -> ${m.caught > p.caught && m.fa <= p.fa ? 'PASS' : 'FAIL'}`);
console.log(`estimated errors in the 875-record pool: ${wPos.toFixed(0)}; scored ${cases.length}, excluded ${L.cases.length - cases.length}`);
