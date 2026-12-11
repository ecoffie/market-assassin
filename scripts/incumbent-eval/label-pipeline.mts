/**
 * T4 helper: the file plumbing around parallel labelling (govcon-labeller) and verification (govcon-label-verifier).
 *
 *   npx tsx scripts/incumbent-eval/label-pipeline.mts chunks  --out-dir out/x [--chunks 12] [--top 6]
 *       compacts <out-dir>/triage.txt (run triage.mts first) into <out-dir>/chunks/chunkNN.txt for the labellers.
 *   npx tsx scripts/incumbent-eval/label-pipeline.mts collect --out-dir out/x --from <dir with labels-chunk*.tsv>
 *       concatenates labeller output into <out-dir>/decisions.tsv, repairs 7-field lines (missing empty field 5),
 *       and fails if any parent is missing, duplicated or malformed.
 *   npx tsx scripts/incumbent-eval/label-pipeline.mts verify  --out-dir out/x [--files 4] [--cutoff 2026-07-01]
 *       writes <out-dir>/verify/verifyN.txt for every KEPT/LOST whose follow-on was signed on/after the cutoff
 *       (run followon-dates.mts first).
 *   npx tsx scripts/incumbent-eval/label-pipeline.mts merge   --out-dir out/x --verdicts <dir with verdicts-*.tsv> \
 *       --write labels-x.json [--base labels-earlier.json] [--cutoff 2026-07-01] [--test-id incumbent-retention-postcutoff-vN]
 *       builds a labels file in the labels.json schema: pre-cutoff follow-on → EXCLUDED "pre-cutoff follow-on";
 *       verifier REJECT → EXCLUDED "verifier rejected" (never flipped); CONFIRM → scored. --base labels are carried over.
 *       With --base-parents <parents.json>, also writes <out-dir>/parents-merged.json (base parents + this build's),
 *       to copy into a run directory as parents.json for run-eval / run-find --out-dir.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { arg, OUT_DIR, ROOT } from './common.mjs';

const cmd = process.argv[2];
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
/** Absolute, or relative to the current directory if that exists, else relative to scripts/incumbent-eval (like --out-dir). */
const abs = (p: string) => (isAbsolute(p) ? p : existsSync(resolve(p)) ? resolve(p) : resolve(ROOT, p));
const CONF = new Set(['high', 'medium', 'low', '']);
const ATTRS = new Set(['BRIDGE', 'VEHICLE', 'SPLIT', 'SET_ASIDE_CHANGE', 'AFFILIATE_JV', 'CONSOLIDATION']);
const parentsOf = () => (read(join(OUT_DIR, 'parents.json')).parents as any[]);

function blocks(): Map<string, string> {
  const raw = readFileSync(join(OUT_DIR, 'triage.txt'), 'utf8').split('\n=== ').filter((b) => b.trim());
  const top = Number(arg('top') ?? 6);
  const m = new Map<string, string>();
  for (const b of raw) {
    const L = b.replace(/^=== /, '').split('\n');
    const cs: string[] = [];
    for (let i = 3; i < L.length; i++) {
      if (!L[i].startsWith('  - ')) continue;
      const head = L[i].replace(/\[(\d\.\d\d) (\w+)\] /, (_, s, f) => `[${s}${f[0]}] `).replace(/ (DEFINITIVE CONTRACT|DELIVERY ORDER|PURCHASE ORDER|BPA CALL) \|/, (_, t) => ` ${t.slice(0, 3)} |`);
      cs.push(`${head.slice(0, 150)} :: ${(L[i + 1] ?? '').trim().slice(0, 70)}`);
      i++;
    }
    m.set(L[0].split(' ')[0], [`=== ${L[0].slice(0, 140)}`, L[1].slice(0, 150), `  ${L[2].trim().slice(0, 110)}`, ...cs.slice(0, top)].join('\n'));
  }
  return m;
}

if (cmd === 'chunks') {
  const all = [...blocks().values()];
  const n = Number(arg('chunks') ?? 12);
  const per = Math.ceil(all.length / n);
  mkdirSync(join(OUT_DIR, 'chunks'), { recursive: true });
  for (let k = 0; k < n; k++) {
    const part = all.slice(k * per, (k + 1) * per);
    if (!part.length) break;
    writeFileSync(join(OUT_DIR, 'chunks', `chunk${String(k + 1).padStart(2, '0')}.txt`), part.join('\n\n'));
    console.log(`chunk${String(k + 1).padStart(2, '0')}: ${part.length} parents`);
  }
} else if (cmd === 'collect') {
  const dir = abs(arg('from') ?? '');
  const files = readdirSync(dir).filter((f) => /^labels-chunk\d+\.tsv$/.test(f)).sort();
  const rows: string[][] = [];
  for (const f of files) for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r = line.split('|');
    if (r.length === 7 || (r.length === 8 && !CONF.has(r[5]) && CONF.has(r[4]))) r = [...r.slice(0, 4), '', ...r.slice(4, 7)];
    if (r.length !== 8 || !CONF.has(r[5]) || !['KEPT', 'LOST', 'PENDING', 'EXCLUDED'].includes(r[1])) throw new Error(`${f}: bad line: ${line}`);
    if (r[7] && !r[7].split(';').every((a) => ATTRS.has(a))) throw new Error(`${f}: bad attrs: ${line}`);
    rows.push(r);
  }
  const want = new Set(parentsOf().map((p) => p.piid));
  const got = rows.map((r) => r[0]);
  const dup = got.filter((p, i) => got.indexOf(p) !== i);
  const missing = [...want].filter((p) => !got.includes(p));
  if (dup.length || missing.length) throw new Error(`duplicates ${dup.length} (${dup.slice(0, 5)}), missing ${missing.length} (${missing.slice(0, 5)})`);
  writeFileSync(join(OUT_DIR, 'decisions.tsv'), rows.map((r) => r.join('|')).join('\n') + '\n');
  const c: Record<string, number> = {};
  for (const r of rows) c[r[1]] = (c[r[1]] ?? 0) + 1;
  console.log(`${rows.length} decisions from ${files.length} files`, c);
} else if (cmd === 'verify' || cmd === 'merge') {
  const cutoff = arg('cutoff') ?? '2026-07-01';
  const rows = readFileSync(join(OUT_DIR, 'decisions.tsv'), 'utf8').trim().split('\n').map((l) => l.split('|'));
  const dates: Record<string, any> = read(join(OUT_DIR, 'followon-dates.json'));
  const signed = (f: string) => dates[f]?.date_signed ?? null;
  const post = (r: string[]) => (r[1] === 'KEPT' || r[1] === 'LOST') && r[2] && (signed(r[2]) ?? '') >= cutoff;
  if (cmd === 'verify') {
    const byPiid = new Map<string, any>();
    for (const list of Object.values(read(join(OUT_DIR, 'candidates.json')) as Record<string, any[]>)) for (const c of list) byPiid.set(c.piid, c);
    const b = blocks();
    const cases = rows.filter(post).map((r) => {
      const c = byPiid.get(r[2]) ?? dates[r[2]];
      return `${b.get(r[0]) ?? `=== ${r[0]} (parent block missing)`}\n>>> LABEL: ${r[1]} confidence=${r[5]} attrs=${r[7]} | CHOSEN FOLLOW-ON ${r[2]} ${c?.recipient ?? '?'} (${c?.uei ?? '?'}) signed ${signed(r[2])} ${c?.start ?? '?'}→${c?.end ?? '?'} $${((c?.amount ?? 0) / 1e6).toFixed(2)}M NAICS ${c?.naics ?? '?'} :: ${c?.description ?? ''}\n>>> LABELLER EVIDENCE: ${r[6]}`;
    });
    const n = Number(arg('files') ?? 4);
    const per = Math.ceil(cases.length / n);
    mkdirSync(join(OUT_DIR, 'verify'), { recursive: true });
    for (let k = 0; k < n && k * per < cases.length; k++) {
      writeFileSync(join(OUT_DIR, 'verify', `verify${k + 1}.txt`), cases.slice(k * per, (k + 1) * per).join('\n\n'));
      console.log(`verify${k + 1}.txt: ${cases.slice(k * per, (k + 1) * per).length} cases`);
    }
  } else {
    const vdir = abs(arg('verdicts') ?? '');
    const verdicts = new Map<string, [string, string]>();
    for (const f of readdirSync(vdir).filter((x) => /^verdicts-.*\.tsv$/.test(x))) {
      for (const line of readFileSync(join(vdir, f), 'utf8').split('\n')) {
        const p = line.split('|');
        if (p.length >= 3 && (p[1].trim() === 'CONFIRM' || p[1].trim() === 'REJECT')) verdicts.set(p[0].trim(), [p[1].trim(), p.slice(2).join(' ').trim()]);
      }
    }
    const P = new Map(parentsOf().map((p) => [p.piid, p]));
    const labels: Record<string, any> = {};
    for (const [piid, out, fo, winRaw, , conf, ev, attrs] of rows) {
      const win = winRaw && winRaw.trim().toUpperCase() !== String(P.get(piid)?.recipient ?? '').trim().toUpperCase() ? winRaw : '';
      let L: any;
      if (out === 'KEPT' || out === 'LOST') {
        const s = signed(fo);
        if (s == null) L = { outcome: 'EXCLUDED', reason: 'follow-on signing date unknown', would_be: out, followon: fo, evidence: ev };
        else if (s < cutoff) L = { outcome: 'EXCLUDED', reason: 'pre-cutoff follow-on', would_be: out, followon: fo, followon_signed: s, confidence: conf, evidence: ev };
        else {
          const v = verdicts.get(piid);
          if (!v) throw new Error(`no verdict for ${piid}: run the verifier on every post-cutoff KEPT/LOST first`);
          L = v[0] === 'CONFIRM'
            ? { outcome: out, followon: fo, followon_signed: s, ...(win ? { winner: win } : {}), ...(attrs ? { attrs: attrs.split(';') } : {}), confidence: conf, evidence: ev, verified: true }
            : { outcome: 'EXCLUDED', reason: 'verifier rejected', would_be: out, followon: fo, followon_signed: s, verifier_reason: v[1], evidence: ev };
        }
      } else {
        L = { outcome: out, ...(fo ? { followon: fo, followon_signed: signed(fo) } : {}), ...(conf ? { confidence: conf } : {}), ...(ev ? { evidence: ev } : {}), ...(attrs ? { attrs: attrs.split(';') } : {}) };
      }
      labels[piid] = L;
    }
    const base = arg('base') ? read(abs(arg('base')!)) : null;
    for (const [k, v] of Object.entries(base?.labels ?? {})) { if (labels[k]) throw new Error(`${k} labelled twice`); labels[k] = v; }
    const counts: Record<string, number> = {};
    for (const l of Object.values(labels)) counts[l.outcome] = (counts[l.outcome] ?? 0) + 1;
    const reasons: Record<string, number> = {};
    for (const l of Object.values(labels)) if (l.reason) reasons[l.reason] = (reasons[l.reason] ?? 0) + 1;
    const meta = { ...(base?.meta ?? {}), test: arg('test-id') ?? base?.meta?.test ?? 'incumbent-retention-postcutoff', labelled_at: new Date().toISOString().slice(0, 10), cutoff, counts, exclusion_reasons: reasons, scored: (counts.KEPT ?? 0) + (counts.LOST ?? 0), parents: Object.keys(labels).length };
    const target = abs(arg('write') ?? '');
    writeFileSync(target, JSON.stringify({ meta, labels }, null, 1) + '\n');
    console.log(`wrote ${target}:`, counts, reasons);
    if (arg('base-parents')) {
      const merged = [...read(abs(arg('base-parents')!)).parents, ...parentsOf()];
      writeFileSync(join(OUT_DIR, 'parents-merged.json'), JSON.stringify({ meta: { merged: true }, parents: merged }, null, 1) + '\n');
      console.log(`parents-merged.json: ${merged.length} parents (copy to a run --out-dir as parents.json)`);
    }
    if (!existsSync(target)) throw new Error('write failed');
  }
} else {
  throw new Error('usage: label-pipeline.mts chunks|collect|verify|merge --out-dir <dir> ... (see header)');
}
