import { describe, expect, it, vi } from 'vitest';
import { fetchAllStrict, STRICT_PAGE_SIZE } from './fetch-all-strict';

const rows = (n: number, start = 0) => Array.from({ length: n }, (_, i) => ({ id: start + i }));

describe('fetchAllStrict', () => {
  it('reads a full page, then stops on the empty page that follows', async () => {
    const q = vi.fn()
      .mockResolvedValueOnce({ data: rows(STRICT_PAGE_SIZE), error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    const out = await fetchAllStrict('t', q);
    expect(out).toHaveLength(1000);
    expect(q).toHaveBeenNthCalledWith(1, 0, 999);
    expect(q).toHaveBeenNthCalledWith(2, 1000, 1999);
    expect(q).toHaveBeenCalledTimes(2);
  });

  it('stops after a short page without asking for another', async () => {
    const q = vi.fn()
      .mockResolvedValueOnce({ data: rows(1000), error: null })
      .mockResolvedValueOnce({ data: rows(7, 1000), error: null });
    const out = await fetchAllStrict('t', q);
    expect(out.map((r) => r.id)).toEqual(rows(1007).map((r) => r.id));
    expect(q).toHaveBeenCalledTimes(2);
  });

  it('throws when page 2 fails: a truncated read never becomes a smaller result', async () => {
    const q = vi.fn()
      .mockResolvedValueOnce({ data: rows(1000), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'statement timeout' } });
    await expect(fetchAllStrict('user_pipeline', q)).rejects.toThrow('user_pipeline: statement timeout');
  });

  it('treats a null data page as the end (no error)', async () => {
    const q = vi.fn().mockResolvedValueOnce({ data: null, error: null });
    await expect(fetchAllStrict('t', q)).resolves.toEqual([]);
  });
});
