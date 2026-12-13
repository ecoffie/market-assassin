/** Study 5 v2: shared public-USAspending helpers (cached POST, name matching). No side effects on import. */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const CACHE = join(resolve(import.meta.dirname, '..', '..'), 'docs', 'research', 'gao-protest-time', 'cache-v2');
mkdirSync(CACHE, { recursive: true });
const API = 'https://api.usaspending.gov/api/v2';

export async function cachedPost(path: string, body: unknown): Promise<any> {
  const key = createHash('md5').update(JSON.stringify([path, body])).digest('hex');
  const fp = join(CACHE, `${key}.json`);
  if (existsSync(fp)) return JSON.parse(readFileSync(fp, 'utf8'));
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) { const j = await r.json(); writeFileSync(fp, JSON.stringify(j)); return j; }
      if (![429, 500, 502, 503, 504].includes(r.status)) return { _error: r.status };
    } catch { /* retry */ }
    await new Promise((s) => setTimeout(s, 3000 * (i + 1)));
  }
  return { _error: 'network' };
}

const SUFFIX = /\b(INCORPORATED|INC|LLC|L L C|LLP|CORPORATION|CORP|COMPANY|CO|LTD|LIMITED|LP|PLLC|PC|THE)\b/g;
export const normName = (s: string) => s.toUpperCase().split(/--|;| D\/B\/A | DBA /)[0].replace(/[.,'&]/g, ' ').replace(SUFFIX, ' ').replace(/\s+/g, ' ').trim();
export const nameMatches = (protester: string, recipient: string) => {
  const a = normName(protester), b = normName(recipient);
  return !!a && !!b && (a === b || b.startsWith(`${a} `) || a.startsWith(`${b} `));
};

export interface Candidate { piid: string; generated_id: string; recipient: string; start: string | null; end: string | null; type: 'contract' | 'idv' }

/** v2 rule 1 recipient search: contracts then IDVs, up to 30 pages each (capped = ok:false). */
export async function candidates(name: string, from: string, to: string): Promise<{ ok: boolean; list: Candidate[] }> {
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

