/**
 * Mindy Institute study: turn the war.gov archive (raw/FY*.jsonl.gz from fetch-war-gov.mts) into one row per
 * announced award paragraph.
 *
 *   npx tsx scripts/dod-announcements/parse.mts [--raw <dir>]
 *
 * Writes docs/research/dod-announcements/awards.csv.gz and prints coverage stats. Per paragraph: announcement date,
 * service (the section heading above it), company (text before the first comma), first dollar amount, kind
 * (new / modification / order), every DoD contract number in it (dashes removed) and the primary one (the first).
 * A paragraph with no contract number is kept with an empty piid and counted, never dropped silently.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const i = process.argv.indexOf('--raw');
const RAW = i >= 0 ? process.argv[i + 1] : join(ROOT, 'docs', 'research', 'dod-announcements', 'raw');
const OUT = join(ROOT, 'docs', 'research', 'dod-announcements', 'awards.csv.gz');

// DoD PIID: 6-character activity code (letter first), 2-digit fiscal year, 1-letter instrument type, 4 characters.
// Matches with or without dashes; a trailing order suffix (e.g. -0003) is ignored.
export const PIID_RE = /\b([A-Z][A-Z0-9]{5})-?(\d{2})-?([A-Z])-?([A-Z0-9]{4})\b/g;
export const piids = (text: string): string[] => [...new Set([...text.matchAll(PIID_RE)].map((m) => m.slice(1, 5).join('')))];
export const isHeading = (p: string) => p.length <= 80 && /[A-Z]/.test(p) && p === p.toUpperCase() && !/\$|\d{4}/.test(p);
export function kind(p: string): 'modification' | 'order' | 'new' {
  if (/\bmodification\b|\bmodifies\b|\bexercis(e|ed|ing) (an |the )?option/i.test(p)) return 'modification';
  if (/\b(task|delivery) order\b|\border\b.{0,40}\bagainst\b|\bcall order\b/i.test(p)) return 'order';
  return 'new';
}
export function amount(p: string): number | null {
  const m = p.match(/\$\s?([\d,]+(?:\.\d+)?)(\s?(million|billion))?/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return m[3]?.toLowerCase() === 'billion' ? n * 1e9 : m[3]?.toLowerCase() === 'million' ? n * 1e6 : n;
}

const esc = (v: unknown) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const rows: string[] = ['date,article_id,service,para,company,amount,kind,piid,all_piids'];
let pages = 0, paras = 0, noPiid = 0, skipped = 0;
const byFy = new Map<string, { paras: number; withPiid: number }>();
for (const f of readdirSync(RAW).filter((x) => /^FY\d{4}\.jsonl\.gz$/.test(x)).sort()) {
  for (const line of gunzipSync(readFileSync(join(RAW, f))).toString('utf8').split('\n')) {
    if (!line) continue;
    const pg = JSON.parse(line) as { date: string; article_id: string; paragraphs: string[] };
    pages++;
    let service = '';
    pg.paragraphs.forEach((p, n) => {
      if (isHeading(p)) { service = p.replace(/\s+/g, ' ').trim(); return; }
      // An award paragraph names a dollar amount; boilerplate ("*Small business", "-- END --") does not.
      if (!/\$\s?\d/.test(p)) { skipped++; return; }
      const ids = piids(p);
      paras++; if (!ids.length) noPiid++;
      const fy = f.slice(2, 6); const s = byFy.get(fy) ?? { paras: 0, withPiid: 0 }; s.paras++; if (ids.length) s.withPiid++; byFy.set(fy, s);
      rows.push([pg.date, pg.article_id, service, n, p.split(',')[0].trim(), amount(p), kind(p), ids[0] ?? '', ids.join(' ')].map(esc).join(','));
    });
  }
}
writeFileSync(OUT, gzipSync(rows.join('\n') + '\n'));
console.log(`${pages} pages, ${paras} award paragraphs (${skipped} non-award paragraphs skipped), ${paras - noPiid} with a contract number, ${noPiid} without`);
for (const [fy, s] of byFy) console.log(`FY${fy}: ${s.paras} paragraphs, ${Math.round((100 * s.withPiid) / s.paras)}% with a contract number`);
console.log(`wrote ${OUT}`);
