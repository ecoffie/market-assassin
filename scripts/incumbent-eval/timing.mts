/**
 * T6 recompete timing, first cut (no model): does the follow-on start at the parent's end date?
 *
 *   npx tsx scripts/incumbent-eval/timing.mts
 *
 * Inputs (T4): labels.json (hand-confirmed follow-on PIID) + out/*parents.json + out/candidates.json (frozen pool).
 * Gap = follow-on start minus the parent's recorded end / potential end. The recorded end already includes every
 * extension, so this is hindsight: the real test uses the end date as it stood months earlier (modification history).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT_DIR, ROOT } from './common.mjs';

const labels: Record<string, { outcome: string; followon?: string }> = JSON.parse(readFileSync(join(ROOT, 'labels.json'), 'utf8')).labels;
const parents = new Map<string, any>();
for (const f of [join(OUT_DIR, 'pilot', 'parents.json'), join(OUT_DIR, 'parents.json')]) {
  if (existsSync(f)) for (const p of JSON.parse(readFileSync(f, 'utf8')).parents) parents.set(p.piid, p);
}
const cands: Record<string, Array<{ piid: string; start?: string }>> = JSON.parse(readFileSync(join(OUT_DIR, 'candidates.json'), 'utf8'));
const day = (s?: string | null) => (s ? Date.parse(s.slice(0, 10)) / 86_400_000 : null);

const rows: Array<{ outcome: string; end: number | null; pend: number | null; start: number }> = [];
for (const [piid, l] of Object.entries(labels)) {
  if ((l.outcome !== 'KEPT' && l.outcome !== 'LOST') || !l.followon) continue;
  const p = parents.get(piid);
  const f = p && (cands[p.id] ?? []).find((c) => c.piid === l.followon);
  const start = day(f?.start);
  if (start == null) continue;
  rows.push({ outcome: l.outcome, end: day(p.end), pend: day(p.potential_end), start });
}
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = (n: number, d: number) => `${Math.round((100 * n) / d)}%`;
console.log(`${rows.length} contracts with a confirmed follow-on start`);
for (const [name, key] of [['recorded end', 'end'], ['potential end', 'pend']] as const) {
  const g = rows.filter((r) => r[key] != null).map((r) => r.start - (r[key] as number));
  const a = g.map(Math.abs);
  console.log(`${name}: n=${g.length} median ${median(g)}d  within 30d ${pct(a.filter((x) => x <= 30).length, g.length)}  within 90d ${pct(a.filter((x) => x <= 90).length, g.length)}  >90d after ${pct(g.filter((x) => x > 90).length, g.length)}  >90d before ${pct(g.filter((x) => x < -90).length, g.length)}`);
}
for (const o of ['KEPT', 'LOST']) {
  const g = rows.filter((r) => r.outcome === o && r.end != null).map((r) => r.start - (r.end as number));
  console.log(`${o}: n=${g.length} median ${median(g)}d`);
}
