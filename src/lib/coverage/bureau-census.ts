/**
 * Daily bureau census (Phase 2 of docs/PLAN-data-coverage-loop.md).
 *
 * Counts held forecasts by (source_agency, bureau) and stores the snapshot with its timestamp, so identity-gap anchors and
 * auditedRows are COPIED from a dated measurement instead of relayed by hand through Eric's local session.
 *
 * Contract:
 *   · Read-only over agency_forecasts. Keyset-paged by id, PAGE rows at a time (< PostgREST's 1,000-row response cap —
 *     a full 1,000-row page has silently truncated before).
 *   · ALL OR NOTHING. A failed page means no snapshot is written: a partial census would under-count bureaus and turn
 *     into a false floor violation. The caller reports the failure.
 *   · Bureau NULL / blank is stored as '' (the census primary key cannot hold NULL); it is still counted.
 */
export const CENSUS_PAGE = 900;
export const CENSUS_MAX_PAGES = 400; // 360k rows — far above the ~33k held; a runaway loop stops here

export interface CensusRow { source_agency: string; bureau: string; rows: number }

type PageResult = { data: Array<{ id: string; source_agency: string | null; bureau: string | null }> | null; error: { message: string } | null };
export type PageReader = (afterId: string | null, limit: number) => PromiseLike<PageResult>;

/** Count every held forecast by (source_agency, bureau). Throws on any failed page — never returns a partial count. */
export async function countForecastBureaus(readPage: PageReader): Promise<{ rows: CensusRow[]; total: number; pages: number }> {
  const counts = new Map<string, CensusRow>();
  let after: string | null = null;
  let total = 0;
  let pages = 0;
  for (;;) {
    if (pages >= CENSUS_MAX_PAGES) throw new Error(`census exceeded ${CENSUS_MAX_PAGES} pages — refusing an unbounded read`);
    const { data, error } = await readPage(after, CENSUS_PAGE);
    pages++;
    if (error) throw new Error(`census page ${pages} failed: ${error.message}`);
    const batch = data ?? [];
    for (const r of batch) {
      const sa = (r.source_agency ?? '').trim();
      if (!sa) continue; // a row with no publisher cannot anchor an identity
      const bu = (r.bureau ?? '').trim();
      const k = `${sa}\u0000${bu}`;
      const c = counts.get(k);
      if (c) c.rows++; else counts.set(k, { source_agency: sa, bureau: bu, rows: 1 });
      total++;
    }
    if (batch.length < CENSUS_PAGE) break;
    after = batch[batch.length - 1].id;
  }
  if (total === 0) throw new Error('census counted 0 forecasts — refusing to store an empty snapshot');
  const rows = [...counts.values()].sort((a, b) => a.source_agency.localeCompare(b.source_agency) || b.rows - a.rows);
  return { rows, total, pages };
}
