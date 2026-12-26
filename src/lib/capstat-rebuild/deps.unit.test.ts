/** The rebuild's company row: stored, missing and unreadable are three different answers. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('@/mcp/tools/sam-entity', () => ({ lookupSamEntity: lookup }));
import { samCacheFirst } from './deps';

beforeEach(() => { lookup.mockReset(); });

describe('samCacheFirst', () => {
  it('a stored company is returned', async () => {
    lookup.mockResolvedValue({ entity: { ueiSAM: 'FCJCDUZV7RM3' }, _meta: { lookup_status: 'found' } });
    expect(await samCacheFirst('FCJCDUZV7RM3')).toEqual({ ueiSAM: 'FCJCDUZV7RM3' });
  });
  it('a company the copy does not hold is null', async () => {
    lookup.mockResolvedValue({ entity: null, _meta: { lookup_status: 'not_found' } });
    expect(await samCacheFirst('FCJCDUZV7RM3')).toBeNull();
  });
  it('an unreadable table, or a throw, is unavailable: never "not found"', async () => {
    lookup.mockResolvedValue({ entity: null, _meta: { lookup_status: 'lookup_failed' } });
    expect(await samCacheFirst('FCJCDUZV7RM3')).toBe('unavailable');
    lookup.mockRejectedValue(new Error('down'));
    expect(await samCacheFirst('FCJCDUZV7RM3')).toBe('unavailable');
  });
});
