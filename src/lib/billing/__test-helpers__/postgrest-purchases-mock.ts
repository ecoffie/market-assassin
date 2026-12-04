/**
 * A tiny PostgREST-faithful filter for `purchases` rows, for tests. It matters that `like` / `ilike` behave as
 * PostgREST does (`*` and `%` match any run, `_` one char, backslash escapes) and `eq` / `in` are exact and
 * case-sensitive. Otherwise a test cannot see the wildcard-email bug class.
 */
export function likeToRegExp(pattern: string, caseInsensitive: boolean): RegExp {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\' && i + 1 < pattern.length) { re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
    if (c === '*' || c === '%') re += '.*';
    else if (c === '_') re += '.';
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, caseInsensitive ? 'i' : '');
}

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

/** A thenable query over `rows` supporting select/eq/in/is/like/ilike, resolving { data, error }. */
export function purchasesQuery(rows: Row[]) {
  const filters: Filter[] = [];
  const q: Record<string, unknown> = {};
  Object.assign(q, {
    select: () => q,
    eq: (col: string, val: unknown) => { filters.push((r) => r[col] === val); return q; },
    in: (col: string, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return q; },
    is: (col: string, val: unknown) => { filters.push((r) => (r[col] ?? null) === val); return q; },
    like: (col: string, p: string) => { const re = likeToRegExp(p, false); filters.push((r) => re.test(String(r[col] ?? ''))); return q; },
    ilike: (col: string, p: string) => { const re = likeToRegExp(p, true); filters.push((r) => re.test(String(r[col] ?? ''))); return q; },
    then: (res: (v: unknown) => unknown) => res({ data: rows.filter((r) => filters.every((f) => f(r))), error: null }),
  });
  return q;
}
