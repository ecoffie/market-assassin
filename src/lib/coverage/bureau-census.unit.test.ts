import { describe, it, expect } from 'vitest';
import { countForecastBureaus, CENSUS_PAGE, type PageReader } from './bureau-census';

type Row = { id: string; source_agency: string | null; bureau: string | null };
const reader = (rows: Row[], failAt?: number): PageReader & { calls: Array<string | null> } => {
  const calls: Array<string | null> = [];
  const f = ((after: string | null, limit: number) => {
    calls.push(after);
    if (failAt !== undefined && calls.length === failAt) return Promise.resolve({ data: null, error: { message: 'statement timeout' } });
    const start = after ? rows.findIndex((r) => r.id === after) + 1 : 0;
    return Promise.resolve({ data: rows.slice(start, start + limit), error: null });
  }) as PageReader & { calls: Array<string | null> };
  f.calls = calls;
  return f;
};
const make = (n: number, sa: string, bu: string | null, prefix: string) =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefix}${String(i).padStart(6, '0')}`, source_agency: sa, bureau: bu }));

describe('countForecastBureaus', () => {
  it('pages by keyset under the 1,000-row cap and counts every row by (source_agency, bureau)', async () => {
    const rows = [...make(1500, 'HHS', 'HHS CDC', 'a'), ...make(700, 'HHS', 'HHS FDA', 'b'), ...make(10, 'DOJ', 'FBI-1549', 'c')];
    const r = reader(rows);
    const out = await countForecastBureaus(r);
    expect(CENSUS_PAGE).toBeLessThan(1000);
    expect(out.total).toBe(2210);
    expect(out.rows).toEqual([
      { source_agency: 'DOJ', bureau: 'FBI-1549', rows: 10 },
      { source_agency: 'HHS', bureau: 'HHS CDC', rows: 1500 },
      { source_agency: 'HHS', bureau: 'HHS FDA', rows: 700 },
    ]);
    expect(r.calls[0]).toBeNull();
    expect(r.calls.length).toBe(Math.ceil(2210 / CENSUS_PAGE));
  });

  it('a blank or NULL bureau is counted under "" (never dropped)', async () => {
    const out = await countForecastBureaus(reader([...make(3, 'DOT', null, 'a'), ...make(2, 'DOT', '  ', 'b')]));
    expect(out.rows).toEqual([{ source_agency: 'DOT', bureau: '', rows: 5 }]);
  });

  it('ALL OR NOTHING: a failed page throws, so no partial census can be stored', async () => {
    const rows = make(2000, 'HHS', 'HHS CDC', 'a');
    await expect(countForecastBureaus(reader(rows, 2))).rejects.toThrow(/page 2 failed: statement timeout/);
  });

  it('an empty table is an error, never an empty snapshot', async () => {
    await expect(countForecastBureaus(reader([]))).rejects.toThrow(/0 forecasts/);
  });

  it('a reader that never ends stops at the page cap', async () => {
    const endless: PageReader = (_a, limit) => Promise.resolve({ data: make(limit, 'X', 'Y', `${Math.random()}`), error: null });
    await expect(countForecastBureaus(endless)).rejects.toThrow(/exceeded/);
  });
});
