/**
 * Study 5, protocol v2 amendment 1: apply identification rule 3 to the BigQuery export (bq-solicitation-link.csv) and write
 * identified-v2b.json. The 45 v2 rows that were identified or ambiguous are copied unchanged. Only the 55 v2 "none" rows are
 * re-examined, and only the 47 of them that name a solicitation can change.
 *
 *   npx tsx scripts/gao-protest-time/identify-bq.mts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DAY } from './decide';

const ROOT = resolve(import.meta.dirname, '..', '..');
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const t = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`);

function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h.trim(), r[i] ?? ''])));
}

export interface LinkRow { case_id: string; f: string; followon_offices: string; followon_awards: string; award_id: string; piid: string; recipient_name: string; awarding_office_code: string; pop_start: string; pop_end: string }

/** Pure: rule 3 for one case's export rows. */
export function applyRule3(rows: LinkRow[]): { award: any | null; rule: 'bq' | 'ambiguous' | 'none'; reason: string } {
  if (!rows.length) return { award: null, rule: 'none', reason: 'case missing from BigQuery export' };
  if (!rows.some((r) => r.followon_awards && Number(r.followon_awards) > 0)) return { award: null, rule: 'none', reason: 'solicitation not found in the warehouse' };
  const F = t(rows[0].f);
  const live = rows.filter((r) => r.award_id && r.pop_start && r.pop_end && t(r.pop_start) <= F && t(r.pop_end) >= F - 30 * DAY);
  if (!live.length) return { award: null, rule: 'none', reason: `solicitation linked (offices ${rows[0].followon_offices}), but no award to the protester from those offices live at F` };
  const s = [...live].sort((a, b) => t(a.pop_end) - t(b.pop_end));
  const after = s.filter((r) => t(r.pop_end) >= F);
  const pool = after.length ? after : s;
  if (pool.length > 1 && pool[1].award_id !== pool[0].award_id && Math.abs(t(pool[1].pop_end) - t(pool[0].pop_end)) <= 30 * DAY) {
    return { award: null, rule: 'ambiguous', reason: `ambiguous incumbent: ${pool[0].piid}, ${pool[1].piid}` };
  }
  const p = pool[0];
  return {
    award: { piid: p.piid, generated_id: p.award_id, recipient: p.recipient_name, start: p.pop_start, end: p.pop_end, type: p.award_id.startsWith('CONT_IDV') ? 'idv' : 'contract' },
    rule: 'bq', reason: `solicitation link: office ${p.awarding_office_code} (follow-on offices ${p.followon_offices}) + name + live at F (${live.length} live candidate(s))`,
  };
}

async function main() {
  const v2 = JSON.parse(readFileSync(join(STUDY, 'identified-v2.json'), 'utf8')).rows as any[];
  const link = parseCsv(readFileSync(join(STUDY, 'bq-solicitation-link.csv'), 'utf8')) as unknown as LinkRow[];
  const out = v2.map((r) => {
    if (r.rule !== 'none') return { ...r, pass: 'v2' };
    if (!r.solicitations.length) return { ...r, pass: 'v2b', reason: 'no solicitation number in decision text (out of reach of amendment 1)' };
    const res = applyRule3(link.filter((l) => l.case_id === r.b_number));
    return { ...r, pass: 'v2b', rule: res.rule, award: res.award, reason: res.reason };
  });
  writeFileSync(join(STUDY, 'identified-v2b.json'), JSON.stringify({ protocol: 'protocol-v2.md + protocol-v2-amendment-1.md', built_at: new Date().toISOString(), rows: out }, null, 1) + '\n');
  const second = out.filter((r) => r.pass === 'v2b');
  console.log(`second pass: ${second.length} cases; identified ${second.filter((r) => r.rule === 'bq').length}, ambiguous ${second.filter((r) => r.rule === 'ambiguous').length}, none ${second.filter((r) => r.rule === 'none').length}`);
}
if (process.argv[1]?.endsWith('identify-bq.mts')) await main();
