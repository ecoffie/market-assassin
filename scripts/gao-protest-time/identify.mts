/**
 * Study 5 v2 step 1: identify each protest's incumbent contract (protocol-v2.md, "Identifying the incumbent contract").
 * Public USAspending search only. Responses cached in docs/research/gao-protest-time/cache-v2/ (git-ignored).
 *
 *   NODE_USE_ENV_PROXY=1 npx tsx scripts/gao-protest-time/identify.mts --gao-csv <path to GAO5kSplit_0.5Beta_CSV.csv>
 *
 * Writes docs/research/gao-protest-time/identified-v2.json: one row per labelled protest (all 100), with F, D, the
 * solicitation numbers, the rule that identified the incumbent (office | pilot | none), the chosen award, and the reason.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DAY, officeCode, solicitationNumbers, statedFilingDate } from './decide';
import { cachedPost, nameMatches, normName } from './usaspending';

const ROOT = resolve(import.meta.dirname, '..', '..');
const STUDY = join(ROOT, 'docs', 'research', 'gao-protest-time');
const argv = process.argv.slice(2);
const arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };

// --- GAO text: join decision fragments by B-number (minimal CSV parser with quoted fields).
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; } else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const norm = (p: string) => p.toUpperCase().replace(/[^A-Z0-9]/g, '');

interface Candidate { piid: string; generated_id: string; recipient: string; start: string | null; end: string | null; type: 'contract' | 'idv' }

async function candidates(name: string, from: string, to: string): Promise<{ ok: boolean; list: Candidate[] }> {
  const list: Candidate[] = [];
  for (const [type, codes] of [['contract', ['A', 'B', 'C', 'D']], ['idv', ['IDV_A', 'IDV_B', 'IDV_B_A', 'IDV_B_B', 'IDV_B_C', 'IDV_C', 'IDV_D', 'IDV_E']]] as const) {
    for (let page = 1; page <= 30; page++) {
      const j = await cachedPost('/search/spending_by_award/', {
        filters: { recipient_search_text: [normName(name)], award_type_codes: codes, time_period: [{ start_date: from, end_date: to }] },
        fields: ['Award ID', 'Recipient Name', 'Start Date', 'End Date', 'generated_internal_id'], limit: 100, page, sort: 'Award ID', order: 'asc',
      });
      if (j._error) return { ok: false, list };
      for (const r of j.results ?? []) list.push({ piid: r['Award ID'], generated_id: r.generated_internal_id, recipient: r['Recipient Name'] ?? '', start: r['Start Date'], end: r['End Date'], type });
      if (!j.page_metadata?.hasNext) break;
      if (page === 30) return { ok: false, list }; // capped at 3,000 awards: identification incomplete
    }
  }
  return { ok: true, list };
}

async function main() {
  const gaoCsv = arg('gao-csv');
  if (!gaoCsv) throw new Error('--gao-csv <path> required (GAO5kSplit_0.5Beta_CSV.csv at commit fc0791030c6b)');
  const rows = parseCsv(readFileSync(gaoCsv, 'utf8'));
  const head = rows[0].map((h) => h.replace(/^﻿/, ''));
  const bi = head.indexOf('B-Number'), ti = head.indexOf('Merged Details');
  const text = new Map<string, string>();
  for (const r of rows.slice(1)) if (r[bi]) text.set(r[bi].trim(), (text.get(r[bi].trim()) ?? '') + (r[ti] ?? ''));
  const labels: Record<string, any> = JSON.parse(readFileSync(join(ROOT, 'scripts', 'gao-incumbent-eval', 'labels.json'), 'utf8')).labels;
  const pilot = new Map<string, Record<string, string>>();
  const pilotRows = parseCsv(readFileSync(join(STUDY, 'cases.csv'), 'utf8'));
  for (const r of pilotRows.slice(1)) if (r.length > 5) pilot.set(r[0], Object.fromEntries(pilotRows[0].map((h, i) => [h, r[i]])));

  const out: any[] = [];
  for (const [id, l] of Object.entries(labels)) {
    const t = text.get(String(l.b_number).trim()) ?? '';
    const D = Date.parse(`${l.published_date}T00:00:00Z`);
    const stated = statedFilingDate(t);
    const F = stated && Date.parse(stated) <= D && Date.parse(stated) >= D - 120 * DAY ? Date.parse(stated) : D - 100 * DAY;
    const sols = solicitationNumbers(t);
    const offices = [...new Set(sols.map(officeCode).filter((x): x is string => !!x))];
    const row: any = { id, b_number: l.b_number, protester: l.case_name, outcome: l.outcome, D: iso(D), F: iso(F), F_source: F === D - 100 * DAY ? 'estimated: D - 100 days' : 'stated in decision', solicitations: sols, offices, rule: 'none', award: null, reason: '' };
    if (!t) { row.reason = 'decision text not found in dataset'; out.push(row); continue; }

    // Rule 1: office match.
    let level1: Candidate[] = [];
    let searchOk = true;
    if (offices.length) {
      const c = await candidates(l.case_name, iso(F - 3 * 365 * DAY), iso(D + 365 * DAY));
      searchOk = c.ok;
      level1 = c.list.filter((x) => nameMatches(l.case_name, x.recipient) && offices.some((o) => norm(x.piid).startsWith(o))
        && x.start && Date.parse(x.start) <= F && x.end && Date.parse(x.end) >= F - 30 * DAY);
    }
    const pick = (cs: Candidate[]) => {
      const s = [...cs].sort((a, b) => Date.parse(a.end!) - Date.parse(b.end!));
      const soonest = s.filter((x) => Date.parse(x.end!) >= F);
      const pool = soonest.length ? soonest : s;
      if (pool.length > 1 && Math.abs(Date.parse(pool[1].end!) - Date.parse(pool[0].end!)) <= 30 * DAY && pool[1].piid !== pool[0].piid) return { amb: pool.slice(0, 2) };
      return { one: pool[0] };
    };
    if (level1.length) {
      const p = pick(level1);
      if (p.one) { row.rule = 'office'; row.award = p.one; row.reason = `office code ${offices.join('/')} + name + live at F (${level1.length} candidate(s))`; }
      else { row.rule = 'ambiguous'; row.reason = `ambiguous incumbent: ${p.amb!.map((x) => x.piid).join(', ')}`; }
      out.push(row); continue;
    }
    // Rule 2: pilot verified match.
    const pr = pilot.get(String(l.b_number));
    if (pr && pr.piid && norm(pr.piid).length >= 9 && pr.recipient_on_usaspending && nameMatches(l.case_name, pr.recipient_on_usaspending)) {
      const gid = (pr.source_urls ?? '').match(/award\/(CONT_[A-Z_]+_[^\s,]+)/)?.[1] ?? null;
      row.rule = 'pilot'; row.award = { piid: pr.piid, generated_id: gid, recipient: pr.recipient_on_usaspending, start: pr.pop_start || null, end: pr.current_end || null, type: gid?.startsWith('CONT_IDV') ? 'idv' : 'contract' };
      row.reason = 'pilot verified match (complete PIID + name)';
      out.push(row); continue;
    }
    row.reason = !offices.length ? 'no solicitation number in decision text, and no verified pilot match'
      : !searchOk ? 'recipient search failed or capped, and no verified pilot match'
      : 'no award to the protester under the solicitation office live at F, and no verified pilot match';
    out.push(row);
    process.stdout.write('.');
  }
  writeFileSync(join(STUDY, 'identified-v2.json'), JSON.stringify({ protocol: 'protocol-v2.md', built_at: new Date().toISOString(), rows: out }, null, 1) + '\n');
  const count = (r: string) => out.filter((x) => x.rule === r).length;
  console.log(`\n${out.length} protests: office ${count('office')}, pilot ${count('pilot')}, ambiguous ${count('ambiguous')}, none ${count('none')}`);
}
await main();
