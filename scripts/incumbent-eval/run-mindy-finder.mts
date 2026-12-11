/**
 * Incumbent retention test (T4), web arm: Mindy's follow-on finder as it ships today.
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/incumbent-eval/run-mindy-finder.mts [--limit N]
 *
 * Runs src/lib/recompete/find-followon.ts (findFollowOnAward) unchanged on every KEPT/LOST case: a later award to the
 * incumbent's exact UEI in the parent's NAICS, from 6 months before the parent's end. It calls only the public
 * USAspending API (no key, no Mindy credits). Graded with the same gradeFind as the web models.
 *
 * The finder has no "lost" answer: no match means "not recompeted yet" in the product. So it is scored two ways:
 * - as shipped: no match = no keep call (counts as wrong, like a model that did not answer);
 * - generous: no match read as "lost".
 * A lookup that failed (HTTP error / network) is counted separately, never as "no match".
 */
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { findFollowOnAward } from '../../src/lib/recompete/find-followon';
import { gradeFind, summarizeFind, type FindAnswer, type FindRow } from '../../src/lib/evals/incumbent/followon-find';
import { arg, OUT_DIR, ROOT, writeJson } from './common.mjs';

const labels: Record<string, any> = JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')).labels;
const parents = new Map<string, any>();
for (const f of [join(OUT_DIR, 'pilot', 'parents.json'), join(OUT_DIR, 'parents.json')]) {
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) parents.set(p.piid, p);
}
const cases = Object.entries(labels)
  .filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST')
  .map(([piid, l]) => ({ piid, l, p: parents.get(piid) }))
  .sort((a, b) => a.piid.localeCompare(b.piid))
  .slice(0, arg('limit') ? Number(arg('limit')) : undefined);
const missing = cases.filter((c) => !c.p).map((c) => c.piid);
if (missing.length) throw new Error(`labels with no parent record: ${missing.join(', ')}`);

const SYSTEM = 'Mindy follow-on finder (today)';
const rows: Array<FindRow & { generous_keep_call: boolean; lookup: 'match' | 'no_match' | 'failed'; answer?: FindAnswer; error?: string }> = [];
let next = 0;
async function worker() {
  while (next < cases.length) {
    const { piid, l, p } = cases[next++];
    const kept = l.outcome === 'KEPT';
    let failure: string | null = null;
    const fetchImpl: typeof fetch = async (url, init) => {
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await fetch(url, init);
          if (res.ok || attempt >= 3 || (res.status < 500 && res.status !== 429)) {
            if (!res.ok) failure = `HTTP ${res.status}`;
            return res;
          }
        } catch (err) {
          if (attempt >= 3) { failure = (err as Error).message; throw err; }
        }
        await new Promise((ok) => setTimeout(ok, 2000 * 2 ** attempt));
      }
    };
    const t0 = Date.now();
    const f = await findFollowOnAward(
      { piid, incumbent_uei: p.uei ?? null, naics_code: p.naics ?? null, awarding_agency: p.agency ?? null, period_of_performance_current_end: p.end ?? null },
      { fetchImpl },
    );
    const ms = Date.now() - t0;
    const lookup = f ? 'match' : failure ? 'failed' : 'no_match';
    const answer: FindAnswer | null = lookup === 'failed' ? null : {
      found: !!f, followon_piid: f?.piid ?? null, winner: f?.incumbent_name ?? null, incumbent_kept: f ? true : null, source: f?.source_url || null,
    };
    const g = gradeFind({ id: piid, kept, label_followon: l.followon ?? null, label_winner: l.winner ?? null, facts: { buyer: '', description: '', psc: null, naics: p.naics, start: p.start, end: p.end, incumbent: p.recipient, place_state: p.pop_state } }, answer);
    rows.push({ id: piid, kept, ...g, ok: lookup !== 'failed', ms, cost_usd: 0, generous_keep_call: lookup === 'failed' ? false : (lookup === 'match') === kept, lookup, answer: answer ?? undefined, error: failure ?? undefined });
    process.stdout.write(lookup === 'failed' ? '!' : f ? (kept ? '.' : 'x') : (kept ? 'o' : '-'));
  }
}
await Promise.all(Array.from({ length: 3 }, worker));
rows.sort((a, b) => a.id.localeCompare(b.id));

const s = summarizeFind(SYSTEM, rows);
const n = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).length;
const lost = rows.filter((r) => !r.kept), keptRows = rows.filter((r) => r.kept);
const extra = {
  generous_keep_call: n((r) => r.generous_keep_call) / rows.length,
  generous_keep_call_lost: lost.filter((r) => r.generous_keep_call).length / (lost.length || 1),
  matched_kept: n((r) => r.kept && r.lookup === 'match'), kept: keptRows.length,
  matched_lost_wrongly: n((r) => !r.kept && r.lookup === 'match'), lost: lost.length,
  no_match: n((r) => r.lookup === 'no_match'), failed: n((r) => r.lookup === 'failed'),
};
writeJson(join(OUT_DIR, 'find', 'mindy-follow-on-finder.json'), { system: SYSTEM, code: 'src/lib/recompete/find-followon.ts', summary: { ...s, ...extra }, rows, ran_at: new Date().toISOString() });
const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
console.log(`\n${SYSTEM}: matched ${extra.matched_kept}/${extra.kept} keeps, ${extra.matched_lost_wrongly}/${extra.lost} losses matched (wrong), no match ${extra.no_match}, lookup failed ${extra.failed}`);
console.log(`  as shipped: keep call ${pct(s.keep_call)} (lost ${pct(s.keep_call_lost)})  winner ${pct(s.winner)}  award no. ${pct(s.piid)}`);
console.log(`  generous (no match = lost): keep call ${pct(extra.generous_keep_call)} (lost ${pct(extra.generous_keep_call_lost)})`);
