/**
 * #3465 test double for USAspending: serves spending_by_award from the captured fixture (public data, read-only
 * capture 2026-12-14) and a minimal award-detail payload. No network.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const FIXTURE = JSON.parse(readFileSync(join(__dirname, 'spending-by-award.json'), 'utf8')) as {
  piids: Record<string, { results: Row[] }>;
};

export const SHARED_A = '75N91026F00001'; // 19 awards
export const SHARED_B = '75N99026F00004'; // 28 awards
export const UNIQUE = 'N0002496F4060'; // 1 award
export const ILLUMINA_ID = 'CONT_AWD_75N91026F00001_7529_75N92020D00022_7529';
export const GM_ID = 'CONT_AWD_75N99026F00004_7529_75N99022A00018_7529';
export const RMF_IDS = ['CONT_AWD_75N99026F00004_7529_75N99026D00019_7529', 'CONT_AWD_75N99026F00004_7529_75N99020D00005_7529'];

export function rowsFor(piid: string): Row[] {
  return FIXTURE.piids[piid]?.results ?? [];
}

export interface FakeOptions {
  /** Rows per page (splits the fixture across pages). Default 100. */
  pageSize?: number;
  /** Every page reports hasNext:true (a search past the cap). */
  alwaysHasNext?: boolean;
  /** Fail this group with HTTP 500 ('contracts' | 'idvs'), or throw. */
  failGroup?: 'contracts' | 'idvs';
  throwGroup?: 'contracts' | 'idvs';
  /** Extra rows returned that do NOT match exactly (must be ignored). */
  noise?: Row[];
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** A fetch double. `calls` records every spending_by_award body; `detailCalls` every award-detail id. */
export function fakeUsaspending(opts: FakeOptions = {}) {
  const calls: Row[] = [];
  const detailCalls: string[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (u.includes('/search/spending_by_award/')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      calls.push(body);
      const codes: string[] = body.filters?.award_type_codes ?? [];
      const group = codes.some((c) => c.startsWith('IDV_')) ? 'idvs' : 'contracts';
      if (opts.throwGroup === group) throw new Error('fetch failed');
      if (opts.failGroup === group) return json(500, {});
      const piid = String(body.filters?.award_ids?.[0] ?? '');
      const all = group === 'contracts' ? [...rowsFor(piid), ...(opts.noise ?? [])] : [];
      const size = opts.pageSize ?? 100;
      const page = Number(body.page ?? 1);
      const slice = opts.alwaysHasNext ? (page === 1 ? all : []) : all.slice((page - 1) * size, page * size);
      const hasNext = opts.alwaysHasNext ? true : page * size < all.length;
      return json(200, { results: slice, page_metadata: { page, hasNext } });
    }
    const m = /\/api\/v2\/awards\/([^/]+)\//.exec(u);
    if (m) {
      const id = decodeURIComponent(m[1]);
      detailCalls.push(id);
      const row = Object.values(FIXTURE.piids).flatMap((p) => p.results).find((r) => r.generated_internal_id === id);
      if (!row) return json(404, {});
      return json(200, {
        piid: row['Award ID'],
        description: row.Description,
        recipient: { recipient_name: row['Recipient Name'], recipient_uei: row['Recipient UEI'], location: {} },
        total_obligation: row['Award Amount'],
        period_of_performance: { start_date: row['Start Date'], end_date: '2031-01-01', potential_end_date: '2031-01-01' },
        awarding_agency: { toptier_agency: { name: row['Awarding Agency'] }, subtier_agency: { name: row['Awarding Sub Agency'] } },
      });
    }
    return json(404, {});
  }) as unknown as typeof fetch;
  return { fetcher, calls, detailCalls };
}
