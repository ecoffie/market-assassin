/**
 * "Use a file from My Documents": the server reads only the picked rows of the acting-scope owner's Vault.
 */
import { describe, it, expect } from 'vitest';
import { loadVaultDocumentTextsByIds, parsePickedVaultDocIds, MAX_PICKED_VAULT_DOCS } from './chat-store';

const A = '11111111-2222-4333-8444-555555555551';
const B = '11111111-2222-4333-8444-555555555552';

function fakeDb(rows: Array<Record<string, unknown>>, calls: Array<[string, unknown, unknown?]>) {
  const q: Record<string, unknown> = {};
  q.select = (c: string) => { calls.push(['select', c]); return q; };
  q.eq = (k: string, v: unknown) => { calls.push(['eq', k, v]); return q; };
  q.in = (k: string, v: unknown) => { calls.push(['in', k, v]); return q; };
  q.is = (k: string, v: unknown) => { calls.push(['is', k, v]); return q; };
  q.limit = (n: number) => { calls.push(['limit', n]); return Promise.resolve({ data: rows, error: null }); };
  return { from: (t: string) => { calls.push(['from', t]); return q; } };
}

describe('parsePickedVaultDocIds', () => {
  it('keeps UUIDs only, lowercased, deduplicated, capped', () => {
    expect(parsePickedVaultDocIds([A, A.toUpperCase(), 'x', 7, null, B])).toEqual([A, B]);
    const many = Array.from({ length: 9 }, (_, i) => `11111111-2222-4333-8444-55555555555${i}`);
    expect(parsePickedVaultDocIds(many)).toHaveLength(MAX_PICKED_VAULT_DOCS);
    expect(parsePickedVaultDocIds('nope')).toEqual([]);
  });
});

describe('loadVaultDocumentTextsByIds', () => {
  it('reads only the owner\'s non-archived rows with those ids', async () => {
    const calls: Array<[string, unknown, unknown?]> = [];
    const r = await loadVaultDocumentTextsByIds(fakeDb([{ id: A, original_filename: 'cap.pdf', mime_type: 'application/pdf', size_bytes: 10, page_count: 1, created_at: 't', extracted_text: 'hello' }], calls) as never, { ids: [A, 'junk'], ownerEmail: 'pat@example.com' });
    expect(calls).toContainEqual(['from', 'user_boilerplate_docs']);
    expect(calls).toContainEqual(['eq', 'user_email', 'pat@example.com']);
    expect(calls).toContainEqual(['in', 'id', [A]]);
    expect(calls).toContainEqual(['is', 'archived_at', null]);
    expect(r).toMatchObject({ ok: true, value: [{ id: A, filename: 'cap.pdf', extracted_text: 'hello' }] });
  });

  it('no valid ids: no query at all', async () => {
    const calls: Array<[string, unknown, unknown?]> = [];
    expect(await loadVaultDocumentTextsByIds(fakeDb([], calls) as never, { ids: ['x'], ownerEmail: 'p@e.com' })).toEqual({ ok: true, value: [] });
    expect(calls).toEqual([]);
  });
});
