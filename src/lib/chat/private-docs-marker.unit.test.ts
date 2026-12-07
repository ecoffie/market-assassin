/** The private-docs lookup reads the DB marker, then the KV fallback, and answers TRUE on any failure. */
import { describe, it, expect, vi } from 'vitest';
import { hasPrivateDocsMarker, privateDocsKvKey } from './private-docs-marker';

const deps = (db: boolean | Error, kvVal: unknown | Error) => ({
  dbHasMarker: vi.fn(async () => { if (db instanceof Error) throw db; return db; }),
  kvGet: vi.fn(async () => { if (kvVal instanceof Error) throw kvVal; return kvVal; }),
});

describe('hasPrivateDocsMarker', () => {
  it('DB marker present → true, KV never read', async () => {
    const d = deps(true, null);
    expect(await hasPrivateDocsMarker('s1', d)).toBe(true);
    expect(d.kvGet).not.toHaveBeenCalled();
  });
  it('no DB marker but the KV fallback is set (row write failed) → true', async () => {
    const d = deps(false, '1');
    expect(await hasPrivateDocsMarker('s1', d)).toBe(true);
    expect(d.kvGet).toHaveBeenCalledWith(privateDocsKvKey('s1'));
  });
  it('neither marker → false (web search allowed)', async () => {
    expect(await hasPrivateDocsMarker('s1', deps(false, null))).toBe(false);
  });
  it('a DB error or a KV error → true (fail closed)', async () => {
    expect(await hasPrivateDocsMarker('s1', deps(new Error('db'), null))).toBe(true);
    expect(await hasPrivateDocsMarker('s1', deps(false, new Error('kv')))).toBe(true);
  });
  it('the KV key is case-insensitive like the UUID it names', () => {
    expect(privateDocsKvKey('ABCDEF00-1111-2222-3333-444455556666')).toBe(privateDocsKvKey('abcdef00-1111-2222-3333-444455556666'));
  });
});
