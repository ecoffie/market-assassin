/**
 * saveGeneratedDocument: generated files become doc_class='generated' Vault rows; a revision is a NEW
 * row (version+1, parent_id) and never overwrites; the parent and the source documents must belong to
 * the same acting-scope owner; strict scope; private bucket; blob removed if the row fails.
 */
import { describe, it, expect, vi } from 'vitest';
import { saveGeneratedDocument, type SaveGeneratedInput } from './generated';
import type { ChatActingScope } from '@/lib/chat/chat-acting-scope';

const P1 = '11111111-1111-4111-8111-111111111111';
const SRC_OWN = '22222222-2222-4222-8222-222222222222';
const SRC_OTHER = '33333333-3333-4333-8333-333333333333';
const SID = '0b0b0b0b-1111-4222-8333-444444444444';

type Row = Record<string, unknown>;
function world(
  rows: Row[],
  opts: {
    insertError?: boolean;
    insertFkError?: boolean;
    archiveParentOnInsert?: boolean;
    sessions?: Record<string, string>;
    conflicts?: number;
  } = {},
) {
  let conflicts = opts.conflicts ?? 0;
  const inserts: Row[] = [];
  const updates: Row[] = [];
  const deletes: Array<{ id?: unknown; user_email?: unknown }> = [];
  const blobs: string[] = [];
  const removed: string[][] = [];
  const db = {
    from(table: string) {
      const filters: Array<[string, string, unknown]> = [];
      let isDelete = false;
      const pick = () => {
        if (table === 'mindy_chat_sessions') {
          const id = filters.find(([, k]) => k === 'id')?.[2] as string;
          return opts.sessions?.[id] ? [{ user_email: opts.sessions[id] }] : [];
        }
        return rows.filter((r) => filters.every(([op, k, v]) => (op === 'eq' ? r[k] === v : op === 'is' ? r[k] == null : op === 'in' ? (v as unknown[]).includes(r[k]) : true)));
      };
      const q: Record<string, unknown> = {
        select: () => q,
        delete: () => { isDelete = true; return q; },
        eq: (k: string, v: unknown) => { filters.push(['eq', k, v]); return q; },
        is: (k: string, v: unknown) => { filters.push(['is', k, v]); return q; },
        in: (k: string, v: unknown) => { filters.push(['in', k, v]); return q; },
        update: (r: Row) => { updates.push(r); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => ({ data: pick()[0] ?? null, error: null }),
        then: (resolve: (v: unknown) => void) => {
          if (isDelete) {
            const hit = pick();
            for (const h of hit) rows.splice(rows.indexOf(h), 1);
            deletes.push({
              id: filters.find(([, k]) => k === 'id')?.[2],
              user_email: filters.find(([, k]) => k === 'user_email')?.[2],
            });
            return resolve({ error: null });
          }
          return resolve({ data: pick().sort((a, b) => Number(b.version ?? 0) - Number(a.version ?? 0)), error: null });
        },
        insert: (r: Row) => {
          inserts.push({ ...r });
          if (opts.insertFkError) {
            return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '23503', message: 'violates foreign key constraint' } }) }) };
          }
          if (conflicts > 0) {
            conflicts--;
            // Simulate a concurrent sibling that took this version.
            rows.push({ id: `sib-${conflicts}`, user_email: r.user_email, doc_class: 'generated', parent_id: r.parent_id, version: r.version, archived_at: null });
            return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_boilerplate_parent_version"' } }) }) };
          }
          return {
            select: () => ({
              maybeSingle: async () => {
                if (opts.insertError) return { data: null, error: { message: 'x' } };
                const created = { id: 'new', ...r };
                rows.push(created);
                if (opts.archiveParentOnInsert && r.parent_id) {
                  const p = rows.find((x) => x.id === r.parent_id);
                  if (p) p.archived_at = '2026-01-01T00:00:00.000Z';
                }
                return { data: created, error: null };
              },
            }),
          };
        },
      };
      return q;
    },
  };
  const storage = {
    listBuckets: vi.fn(async () => ({ data: [] as { name: string }[] })),
    createBucket: vi.fn(async () => ({ error: null })),
    from: () => ({
      upload: async (p: string) => { blobs.push(p); return { error: null }; },
      remove: async (p: string[]) => { removed.push(p); return { error: null }; },
    }),
  };
  return { db, storage, inserts, updates, deletes, blobs, removed, rows };
}
const own = async (email: string): Promise<ChatActingScope> => ({ kind: 'own', email });
const headers = (h: Record<string, string> = {}) => ({ headers: { get: (n: string) => h[n] ?? null } });
const input = (over: Partial<SaveGeneratedInput> = {}): SaveGeneratedInput => ({
  callerEmail: 'o@x.com', request: headers(), format: 'docx', filename: 'VetCert Action Plan', bytes: Buffer.from('PK...'),
  docModel: { schema: 'mindy.doc/1', title: 'VetCert Action Plan' }, text: 'Action plan text', ...over,
});

describe('saveGeneratedDocument', () => {
  it('first version: generated row v1, private bucket, model + text stored', async () => {
    const w = world([]);
    const r = await saveGeneratedDocument(input(), { db: w.db, storage: w.storage, resolveScope: own, now: () => 7 });
    expect(r).toMatchObject({ ok: true, version: 1 });
    expect(w.inserts[0]).toMatchObject({ user_email: 'o@x.com', doc_class: 'generated', source: 'ask_mindy', version: 1, parent_id: null, original_filename: 'VetCert Action Plan.docx', extracted_text: 'Action plan text' });
    expect(w.inserts[0].doc_model).toEqual({ schema: 'mindy.doc/1', title: 'VetCert Action Plan' });
    expect(w.blobs).toEqual(['o@x.com/generated/7-v1-VetCert Action Plan.docx']);
    expect(w.storage.createBucket).toHaveBeenCalledWith('vault-assets', { public: false });
  });

  it('revision: NEW row, version+1, parent_id set; the parent is never updated', async () => {
    const w = world([{ id: P1, user_email: 'o@x.com', doc_class: 'generated', version: 2, archived_at: null }]);
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own });
    expect(r).toMatchObject({ ok: true, version: 3 });
    expect(w.inserts[0]).toMatchObject({ parent_id: P1, version: 3 });
    expect(w.updates).toEqual([]);
  });

  it('parent owned by ANOTHER account → 404, nothing stored', async () => {
    const w = world([{ id: P1, user_email: 'someone@else.com', doc_class: 'generated', version: 1, archived_at: null }]);
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own });
    expect(r).toMatchObject({ ok: false, code: 'parent_not_found', status: 404 });
    expect(w.blobs).toEqual([]); expect(w.inserts).toEqual([]);
  });

  it('parent that is not a generated document (an upload) → 404', async () => {
    const w = world([{ id: P1, user_email: 'o@x.com', doc_class: 'reference', version: 1, archived_at: null }]);
    expect(await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own })).toMatchObject({ ok: false, code: 'parent_not_found' });
  });

  it('source documents of another account are dropped, own ones kept', async () => {
    const w = world([{ id: SRC_OWN, user_email: 'o@x.com' }, { id: SRC_OTHER, user_email: 'x@y.com' }]);
    await saveGeneratedDocument(input({ sourceDocIds: [SRC_OWN, SRC_OTHER, 'not-a-uuid'] }), { db: w.db, storage: w.storage, resolveScope: own });
    expect(w.inserts[0].source_doc_ids).toEqual([SRC_OWN]);
  });

  it('conversation link kept only when the conversation is the caller\'s', async () => {
    const mine = world([], { sessions: { [SID]: 'o@x.com' } });
    await saveGeneratedDocument(input({ chatSessionId: SID }), { db: mine.db, storage: mine.storage, resolveScope: own });
    expect(mine.inserts[0].chat_session_id).toBe(SID);
    const theirs = world([], { sessions: { [SID]: 'other@x.com' } });
    await saveGeneratedDocument(input({ chatSessionId: SID }), { db: theirs.db, storage: theirs.storage, resolveScope: own });
    expect(theirs.inserts[0]).not.toHaveProperty('chat_session_id');
  });

  it('strict scope: unauthorized header / resolver error → 409, nothing stored', async () => {
    const w = world([]);
    expect(await saveGeneratedDocument(input({ request: headers({ 'x-active-workspace': 'ws-x' }) }), { db: w.db, storage: w.storage, resolveScope: own })).toMatchObject({ ok: false, status: 409 });
    const unavailable = async (email: string): Promise<ChatActingScope> => ({ kind: 'unavailable', email });
    expect(await saveGeneratedDocument(input({ request: headers({ 'x-active-workspace': 'ws-1' }) }), { db: w.db, storage: w.storage, resolveScope: unavailable })).toMatchObject({ ok: false, status: 409 });
    expect(w.blobs).toEqual([]);
  });

  it('authorized coach → saved in the CLIENT Vault', async () => {
    const client = async (email: string): Promise<ChatActingScope> => ({ kind: 'client', email, workspaceId: 'ws', vaultEmail: 'ws@clients.getmindy.ai' });
    const w = world([]);
    await saveGeneratedDocument(input({ request: headers({ 'x-active-workspace': 'ws' }) }), { db: w.db, storage: w.storage, resolveScope: client });
    expect(w.inserts[0].user_email).toBe('ws@clients.getmindy.ai');
    expect(w.blobs[0].startsWith('ws@clients.getmindy.ai/generated/')).toBe(true);
  });

  it('row insert fails → blob removed', async () => {
    const w = world([], { insertError: true });
    const r = await saveGeneratedDocument(input(), { db: w.db, storage: w.storage, resolveScope: own, now: () => 1 });
    expect(r).toMatchObject({ ok: false, code: 'insert_failed' });
    expect(w.removed).toEqual([['o@x.com/generated/1-v1-VetCert Action Plan.docx']]);
  });

  it('validation: format, empty bytes, missing model', async () => {
    const w = world([]);
    for (const bad of [input({ format: 'html' as never }), input({ bytes: Buffer.alloc(0) }), input({ docModel: null })]) {
      expect((await saveGeneratedDocument(bad, { db: w.db, storage: w.storage, resolveScope: own })).ok).toBe(false);
    }
    expect(w.blobs).toEqual([]);
  });

  it('W4: xlsx and csv save with the right MIME and filename', async () => {
    const w = world([]);
    const x = await saveGeneratedDocument(
      input({ format: 'xlsx', filename: 'Brief.xlsx', bytes: Buffer.from('PK') }),
      { db: w.db, storage: w.storage, resolveScope: own, now: () => 9 },
    );
    expect(x).toMatchObject({ ok: true });
    expect(w.inserts[0]).toMatchObject({
      original_filename: 'Brief.xlsx',
      mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const c = await saveGeneratedDocument(
      input({ format: 'csv', filename: 'Brief.csv', bytes: Buffer.from('a,b\n1,2') }),
      { db: w.db, storage: w.storage, resolveScope: own, now: () => 10 },
    );
    expect(c).toMatchObject({ ok: true });
    expect(w.inserts[1]).toMatchObject({
      original_filename: 'Brief.csv',
      mime_type: 'text/csv; charset=utf-8',
    });
  });

  it('concurrent revision took the version (unique conflict) → re-reads the latest sibling and retries with the next number', async () => {
    const w = world([{ id: P1, user_email: 'o@x.com', doc_class: 'generated', version: 2, archived_at: null }], { conflicts: 1 });
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own });
    expect(r).toMatchObject({ ok: true, version: 4 });
    expect(w.inserts.map((x) => x.version)).toEqual([3, 4]);
    expect(w.removed).toEqual([]); // the blob is kept; only the row number moved
  });

  it('a non-conflict insert error is not retried', async () => {
    const w = world([{ id: P1, user_email: 'o@x.com', doc_class: 'generated', version: 1, archived_at: null }], { insertError: true });
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own });
    expect(r).toMatchObject({ ok: false, code: 'insert_failed' });
    expect(w.inserts).toHaveLength(1);
  });

  it('concurrent parent archive/hard-delete fence between initial check and insert rolls back row + blob and returns 404', async () => {
    const w = world(
      [{ id: P1, user_email: 'o@x.com', doc_class: 'generated', version: 1, archived_at: null }],
      { archiveParentOnInsert: true },
    );
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own, now: () => 11 });
    expect(r).toMatchObject({ ok: false, status: 404, code: 'parent_not_found' });
    expect(w.deletes).toEqual([{ id: 'new', user_email: 'o@x.com' }]);
    expect(w.removed).toEqual([['o@x.com/generated/11-v2-VetCert Action Plan.docx']]);
    expect(w.rows.some((row) => row.id === 'new')).toBe(false);
  });

  it('FK violation (23503) when parent was hard-deleted before insert cleans up blob and returns 404 parent_not_found', async () => {
    const w = world(
      [{ id: P1, user_email: 'o@x.com', doc_class: 'generated', version: 1, archived_at: null }],
      { insertFkError: true },
    );
    const r = await saveGeneratedDocument(input({ parentId: P1 }), { db: w.db, storage: w.storage, resolveScope: own, now: () => 12 });
    expect(r).toMatchObject({ ok: false, status: 404, code: 'parent_not_found' });
    expect(w.removed).toEqual([['o@x.com/generated/12-v2-VetCert Action Plan.docx']]);
  });
});
