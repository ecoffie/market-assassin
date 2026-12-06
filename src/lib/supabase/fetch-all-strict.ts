/**
 * Read every row of a query, 1,000 rows per page, and THROW on any page error.
 *
 * A failed page must never become a smaller count: the caller gets an exception, not a truncated array.
 * Stops on an empty page or a short page (< 1,000 rows). The query callback receives the inclusive
 * `range(from, to)` bounds; it must apply a stable order so pages do not overlap or skip rows.
 */
export const STRICT_PAGE_SIZE = 1000;

export async function fetchAllStrict<T>(
  label: string,
  q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += STRICT_PAGE_SIZE) {
    const { data, error } = await q(from, from + STRICT_PAGE_SIZE - 1);
    if (error) throw new Error(`${label}: ${error.message}`);
    if (!data || data.length === 0) break;
    out.push(...data);
    if (data.length < STRICT_PAGE_SIZE) break;
  }
  return out;
}
