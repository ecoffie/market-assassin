import { describe, it, expect } from 'vitest';
import { readAllPipelinePages } from './read-all-pages';

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}` }));

describe('readAllPipelinePages', () => {
  it('pages under the cap until a short page, and knows it is complete', async () => {
    const all = rows(1234);
    const r = await readAllPipelinePages((from, to) => Promise.resolve({ data: all.slice(from, to + 1), error: null, count: 1234 }));
    expect(r.ok && r.rows.length).toBe(1234);
    expect(r.ok && r.complete).toBe(true);
  });
  it('a row seen on two pages is kept once', async () => {
    const r = await readAllPipelinePages((from) => Promise.resolve({ data: from === 0 ? [{ id: 'a' }, { id: 'b' }] : [{ id: 'b' }], error: null, count: null }), { pageSize: 2 });
    expect(r.ok && r.rows.map((x) => x.id)).toEqual(['a', 'b']);
  });
  it('reads fewer than the exact count → incomplete', async () => {
    const r = await readAllPipelinePages(() => Promise.resolve({ data: rows(10), error: null, count: 50 }), { pageSize: 10, cap: 20 });
    expect(r.ok && r.complete).toBe(false);
    expect(r.ok && r.exactCount).toBe(50);
  });
  it('a failed page fails the read (never a partial list)', async () => {
    let n = 0;
    const r = await readAllPipelinePages(() => Promise.resolve(n++ === 0 ? { data: rows(10), error: null } : { data: null, error: { message: 'boom' } }), { pageSize: 10 });
    expect(r.ok).toBe(false);
  });
});
