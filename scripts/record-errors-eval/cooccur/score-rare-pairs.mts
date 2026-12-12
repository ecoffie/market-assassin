/**
 * PARKED sizing option (not built): would a "rare NAICS↔PSC pair" rule catch wrong codes that have no telltale word?
 * Pure and offline. Reads the pair counts exported by pair-counts.sql (FY2021–25, award grain) and scores the
 * rule against every FY2026 labelled set, at several thresholds, beside the current checks.
 *
 *   npx tsx scripts/record-errors-eval/cooccur/score-rare-pairs.mts [--pairs out/pair-counts.csv] [--sets heldout,fresh,fresh-v3]
 *
 * Rule under test: flag a record when its (NAICS, PSC) pair is rare, i.e. its share of the PSC's awards is
 * below a threshold, and the pair was seen at most `maxSeen` times. A pair never seen counts as rare only if the PSC
 * itself has history (an unseen PSC is unknown, never an alarm). Labels only: a code field error counts as a catch.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkAwardRecord, type RecordCheckInput } from '../../../src/lib/usaspending/record-checks';

const D = join(import.meta.dirname, '..');
// Same mapping as score-checks-by-rule.mts (not imported: that script runs on import).
const toInput = (r: Record<string, any>): RecordCheckInput => ({
  description: r.description, naicsCode: r.naics, naicsDescription: r.naics_description, pscCode: r.psc, pscDescription: r.psc_description,
  recipientName: r.recipient, recipientCity: r.recipient_city ?? null, recipientState: r.recipient_state, popCity: r.pop_city, popState: r.pop_state,
  awardingOffice: r.office, offersReceived: r.number_of_offers,
});
const args = process.argv.slice(2);
const arg = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
const pairsPath = arg('pairs') ?? join(D, 'out', 'pair-counts.csv');
const sets = (arg('sets') ?? 'heldout,fresh,fresh-v3').split(',');
if (!existsSync(pairsPath)) { console.error(`no pair counts at ${pairsPath}; run pair-counts.sql first (BigQuery, read-only)`); process.exit(2); }

const pair = new Map<string, number>(), pscTotal = new Map<string, number>();
for (const line of readFileSync(pairsPath, 'utf8').trim().split('\n').slice(1)) {
  const [naics, psc, n] = line.split(',');
  const k = `${naics}|${psc}`, c = Number(n);
  pair.set(k, c); pscTotal.set(psc, (pscTotal.get(psc) ?? 0) + c);
}

const FILES: Record<string, string> = { heldout: 'heldout-labels.json', fresh: 'fresh-labels.json', 'fresh-v3': 'fresh-v3-labels.json' };
type Case = { id: string; record: Record<string, any>; errors: Array<{ field: string }>; excluded?: string | null };
const load = (s: string): Case[] => JSON.parse(readFileSync(join(D, FILES[s]), 'utf8')).cases.filter((c: Case) => !c.excluded);
const isCodeErr = (c: Case) => c.errors.some((e) => e.field === 'codes' || e.field === 'naics' || e.field === 'psc');

function rare(r: Record<string, any>, share: number, maxSeen: number): boolean | null {
  const psc = String(r.psc ?? '').toUpperCase().trim(), naics = String(r.naics ?? '').trim();
  const tot = pscTotal.get(psc);
  if (!psc || !naics || !tot) return null; // unknown, never an alarm
  const n = pair.get(`${naics}|${psc}`) ?? 0;
  return n <= maxSeen && n / tot < share;
}

for (const s of sets) {
  const cases = load(s);
  const codeErrs = cases.filter(isCodeErr).length, clean = cases.filter((c) => !c.errors.length).length;
  const cur = new Set(cases.filter((c) => checkAwardRecord(toInput(c.record)).issues.length).map((c) => c.id));
  console.log(`\n${s}: ${cases.length} scored · ${codeErrs} code errors · ${clean} clean · current checks catch ${cases.filter((c) => isCodeErr(c) && cur.has(c.id)).length}/${codeErrs} code errors`);
  const rows = [];
  for (const share of [0.001, 0.005, 0.01, 0.02]) for (const maxSeen of [0, 5, 25]) {
    let caught = 0, newCaught = 0, alarms = 0, unknown = 0;
    for (const c of cases) {
      const f = rare(c.record, share, maxSeen);
      if (f === null) { unknown++; continue; }
      if (!f) continue;
      if (isCodeErr(c)) { caught++; if (!cur.has(c.id)) newCaught++; }
      else if (!c.errors.length) alarms++;
    }
    rows.push({ share, maxSeen, caught: `${caught}/${codeErrs}`, new_vs_current: newCaught, alarms: `${alarms}/${clean}`, unknown });
  }
  console.table(rows);
}
console.log('\nPick a threshold on heldout+fresh only; report fresh-v3 at that threshold as the unseen score.');
