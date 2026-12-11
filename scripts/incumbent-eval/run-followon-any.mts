/**
 * T4: score the any-winner follow-on matcher (src/lib/recompete/find-followon-any.ts, branch claude/kind-lovelace-brbw9s)
 * on the labelled cases. Tune = the 26 pilot cases, test = the other 83. Public USAspending only; responses cached in out/.
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/incumbent-eval/run-followon-any.mts
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { findFollowOnAnyWinner } from '../../src/lib/recompete/find-followon-any';

// Same rules as src/lib/evals/incumbent/followon-find.ts on the benchmark branch.
const normPiid = (s: string | null) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const SUFFIX = new Set('LLC INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED LP LLP PLLC PC THE OF AND JV JOINT VENTURE GROUP'.split(' '));
const toks = (s: string | null) => new Set((s ?? '').toUpperCase().replace(/\./g, '').replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !SUFFIX.has(w)));
function sameCompany(a: string | null, b: string | null): boolean {
  const x = toks(a), y = toks(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  for (const w of small) if (!big.has(w)) return false;
  return true;
}
const E = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
// labels.json and out/*parents.json come from the T4 benchmark (branch claude/recompete-defense-eval).
const labels = JSON.parse(readFileSync(`${E}/labels.json`, 'utf8')).labels;
const pilot = new Set(JSON.parse(readFileSync(`${E}/out/pilot/parents.json`, 'utf8')).parents.map((p: any) => p.piid));
const P = new Map<string, any>();
for (const f of [`${E}/out/pilot/parents.json`, `${E}/out/parents.json`]) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) P.set(p.piid, p);
const cases = Object.entries(labels).filter(([, l]: any) => l.outcome === 'KEPT' || l.outcome === 'LOST').map(([piid, l]: any) => ({ piid, l, p: P.get(piid) }));
const cache = `${E}/out/followon-any-cache.json`;
const C: Record<string, any> = existsSync(cache) ? JSON.parse(readFileSync(cache, 'utf8')) : {};
const memo: typeof fetch = async (url, init) => {
  const k = String(url) + '|' + (init?.body ?? '');
  if (!C[k]) {
    for (let a = 0; ; a++) {
      const r = await fetch(url, init);
      if (r.ok || a >= 3 || (r.status < 500 && r.status !== 429)) { C[k] = { status: r.status, body: await r.text() }; break; }
      await new Promise((ok) => setTimeout(ok, 2000 * 2 ** a));
    }
  }
  return new Response(C[k].body, { status: C[k].status });
};
const out: any[] = [];
let i = 0;
await Promise.all(Array.from({ length: 3 }, async () => {
  while (i < cases.length) {
    const { piid, l, p } = cases[i++];
    const r = await findFollowOnAnyWinner({
      piid, incumbent_name: p.recipient, incumbent_uei: p.uei, incumbent_parent_uei: p.parent_uei, naics_code: p.naics, psc_code: p.psc,
      awarding_sub_agency: p.sub_agency, awarding_office: p.office, description: p.description, place_of_performance_state: p.pop_state, period_of_performance_current_end: p.end,
      period_of_performance_start: p.start, total_obligation: p.amount, potential_total_value: p.base_and_all_options,
    }, { fetchImpl: memo });
    const kept = l.outcome === 'KEPT';
    const o = r.status === 'ok' ? r : null;
    const winOk = !!o?.award && (kept ? sameCompany(o.award.recipient_name, p.recipient) || sameCompany(o.award.recipient_name, l.winner) || o.outcome === 'kept' : sameCompany(o.award.recipient_name, l.winner));
    out.push({ piid, split: pilot.has(piid) ? 'tune' : 'test', kept, status: r.status, outcome: o?.outcome ?? 'failed', call_right: o ? (o.outcome === 'kept') === kept && o.outcome !== 'unknown' : false,
      winner_right: winOk, piid_right: !!o?.award && !!l.followon && normPiid(o.award.piid) === normPiid(l.followon), found: o?.award?.piid ?? null, label: l.followon, sim: o?.similarity ?? null, family: o?.family ?? null, reasons: o?.reasons ?? [(r as any).error] });
    process.stdout.write('.');
  }
}));
writeFileSync(cache, JSON.stringify(C));
writeFileSync(`${E}/out/find/followon-any.json`, JSON.stringify(out, null, 1));
const rep = (name: string, rs: any[]) => {
  const n = rs.length, pc = (k: string, x = rs) => x.length ? Math.round(100 * x.filter((r) => r[k]).length / x.length) + '%' : '—';
  const lost = rs.filter((r) => !r.kept), keptR = rs.filter((r) => r.kept);
  console.log(`${name.padEnd(5)} n=${n}  call right ${pc('call_right')} (kept ${pc('call_right', keptR)}, lost ${pc('call_right', lost)})  winner ${pc('winner_right')}  award no. ${pc('piid_right')}  unknown ${rs.filter((r) => r.outcome === 'unknown').length}  failed ${rs.filter((r) => r.status === 'failed').length}  false keeps ${lost.filter((r) => r.outcome === 'kept').length}  false losses ${keptR.filter((r) => r.outcome === 'lost').length}`);
};
console.log();
rep('tune', out.filter((r) => r.split === 'tune')); rep('test', out.filter((r) => r.split === 'test')); rep('all', out);
