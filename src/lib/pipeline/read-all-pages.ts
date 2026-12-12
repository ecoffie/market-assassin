/**
 * Read every row a pipeline query matches, under PostgREST's 1,000-row response cap (#3256; the chat twin is #3246).
 *
 * PostgREST returns at most 1,000 rows per response, with no error and no truncation signal, so an unranged select
 * silently stops at 1,000. This pages with `.range()` in windows well under the cap. The caller's query must be
 * ordered by a total order (… then `id`) so pages neither overlap nor skip; a row that moves between pages while
 * paging is still kept once (deduped by `id`).
 *
 * `complete` is true only when every matching row was read: rows read ≥ the exact count when PostgREST gives one,
 * else a short last page. Callers must not present totals as exact when `complete` is false (Rule 5: unknown is
 * never a floor shown as the total).
 */
export const PIPELINE_READ_PAGE_SIZE = 500;
/** Hard ceiling on rows read for one request. Rows past it leave the result incomplete, never silently truncated. */
export const PIPELINE_READ_CAP = 20_000;

export type PageResult<T> = { data: T[] | null; error: { code?: string; message?: string } | null; count?: number | null };

export type ReadAllResult<T> =
  | { ok: true; rows: T[]; complete: boolean; exactCount: number | null }
  | { ok: false; error: { code?: string; message?: string } };

export async function readAllPipelinePages<T extends { id?: unknown }>(
  page: (from: number, to: number) => PromiseLike<PageResult<T>>,
  opts: { pageSize?: number; cap?: number } = {},
): Promise<ReadAllResult<T>> {
  const pageSize = opts.pageSize ?? PIPELINE_READ_PAGE_SIZE;
  const cap = opts.cap ?? PIPELINE_READ_CAP;
  const rows: T[] = [];
  const seen = new Set<string>();
  let exactCount: number | null = null;
  let shortPage = false;
  for (let from = 0; from < cap; from += pageSize) {
    const { data, error, count } = await page(from, from + pageSize - 1);
    // A failed page fails the read: a partial list is never returned as the list.
    if (error) return { ok: false, error };
    if (typeof count === 'number') exactCount = count;
    const batch = data || [];
    for (const r of batch) {
      const id = r && (typeof r.id === 'string' || typeof r.id === 'number') ? String(r.id) : null;
      if (id !== null) {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      rows.push(r);
    }
    if (batch.length < pageSize || (exactCount !== null && rows.length >= exactCount)) {
      shortPage = true;
      break;
    }
  }
  const complete = exactCount !== null ? rows.length >= exactCount : shortPage;
  return { ok: true, rows, complete, exactCount };
}
