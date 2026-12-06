/**
 * Incumbent retention test, step 1b: rank each parent's candidate follow-ons so a person reads the likely ones
 * first. Ranking only, never a label. Writes out/triage.txt.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT_DIR } from './common.mjs';

const { parents } = JSON.parse(readFileSync(join(OUT_DIR, 'parents.json'), 'utf8'));
const cands: Record<string, any[]> = JSON.parse(readFileSync(join(OUT_DIR, 'candidates.json'), 'utf8'));
// Cases already labelled are skipped, so a person reads each record once.
const labelled = new Set(Object.keys(JSON.parse(readFileSync(join(OUT_DIR, '..', 'labels.json'), 'utf8')).labels));
const STOP = new Set('THE AND FOR OF TO IN A AN ON AT BY WITH SERVICES SERVICE SUPPORT CONTRACT FY IGF OT CT CL PROVIDE PROVIDES TASK ORDER BASE YEAR OPTION PERIOD NEW AWARD THIS IS'.split(' '));
const toks = (s: string) => new Set(String(s).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)));
const jac = (a: Set<string>, b: Set<string>) => { let i = 0; for (const x of a) if (b.has(x)) i++; return a.size + b.size ? i / (a.size + b.size - i) : 0; };
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 864e5;
const m = (v: number) => (v / 1e6).toFixed(2);

const out: string[] = [];
for (const p of parents) {
  if (labelled.has(p.piid)) continue;
  const pt = toks(p.full_description || p.description);
  const scored = (cands[p.id] ?? []).map((c) => {
    const text = jac(pt, toks(c.description));
    const ratio = p.amount > 0 && c.amount > 0 ? Math.abs(Math.log10(c.amount / p.amount)) : 2;
    const gap = c.start ? Math.abs(days(p.end, c.start)) : 400;
    const score = text * 3 + (c.naics === p.naics ? 0.3 : 0) + Math.max(0, 1 - ratio) * 0.5 + Math.max(0, 1 - gap / 365) * 0.5 + (c.found_by !== 'buyer' ? 0.2 : 0);
    return { ...c, score };
  }).sort((a, b) => b.score - a.score).slice(0, 6);
  out.push('', `=== ${p.piid} | ${p.recipient} (uei ${p.uei}, parent ${p.parent_name ?? '-'}) | ${p.sub_agency} / ${p.office}`,
    `    ${p.psc} ${p.naics} ${p.start}→${p.end} (potential ${p.potential_end}) $${m(p.amount)}M | ${p.extent_competed} | offers ${p.offers} | ${p.set_aside} | ${p.pop_state}`,
    `    ${String(p.full_description).slice(0, 220)}`);
  for (const c of scored) out.push(`  - [${c.score.toFixed(2)} ${c.found_by}] ${c.piid} ${c.type ?? ''} | ${c.recipient} (${c.uei}) | ${c.start}→${c.end} $${m(c.amount)}M ${c.naics}`, `      ${String(c.description).slice(0, 130)}`);
}
writeFileSync(join(OUT_DIR, 'triage.txt'), out.join('\n'));
console.log(`${parents.length} parents triaged`);
