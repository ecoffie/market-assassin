import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deleteAllVaultData, listVaultStorageFiles, VAULT_STORAGE_BUCKET } from './vault-data';
import { listAllOwnedFiles, removeOwnedFiles, isOwnedPath } from './vault-delete';
import { hardDeleteVaultDocument } from './document-delete';
import { saveGeneratedDocument } from './generated';
import { saveVaultUpload, type VaultUploadDeps } from './upload';

vi.mock('@vercel/kv', async () => ({ kv: (await import('@/lib/vault/fake-kv.testing')).fakeKv.kv }));
import { captureVaultEpoch } from './write-fence';
import { fakeKv } from '@/lib/vault/fake-kv.testing';
const leases = fakeKv.leases;
import { markBackupCopiesForPurge, purgeDueBackupCopies, PURGE_PREFIX, BACKUP_RECOVERY_DAYS } from './vault-backup-purge';
import { BACKUP_BUCKET } from './vault-file-backup';

/**
 * Complete and accurate Vault deletion. The fake Storage behaves like Supabase Storage in the ways that
 * matter here:
 *   - list(prefix, {limit, offset}) returns ONE level, paged; a sub-folder is {name, id:null, metadata:null};
 *   - remove(paths) deletes EXACT keys only (a folder path deletes nothing) and returns what it removed.
 */

type Buckets = Map<string, Map<string, string>>;

function fakeStorage(
  seed: Record<string, string[]> = {},
  opts: {
    failRemove?: boolean;
    failRemoveBucket?: string;
    commitThenFailRemoveBucket?: string;
    dropOne?: boolean;
    dropOneBucket?: string;
    failListUnder?: string;
    failUpload?: boolean;
  } = {},
) {
  const buckets: Buckets = new Map();
  for (const [b, keys] of Object.entries(seed)) buckets.set(b, new Map(keys.map((k) => [k, 'x'])));
  const calls = { removed: [] as string[][] };
  const bucket = (b: string) => {
    if (!buckets.has(b)) buckets.set(b, new Map());
    return buckets.get(b)!;
  };
  const storage = {
    listBuckets: async () => ({ data: [{ name: VAULT_STORAGE_BUCKET }] }),
    from: (b: string) => ({
      list: async (prefix: string, o: { limit?: number; offset?: number } = {}) => {
        if (opts.failListUnder && prefix.startsWith(opts.failListUnder)) return { data: null, error: { message: 'list boom' } };
        const base = prefix ? `${prefix}/` : '';
        const files = new Set<string>();
        const folders = new Set<string>();
        for (const k of bucket(b).keys()) {
          if (!k.startsWith(base)) continue;
          const rest = k.slice(base.length);
          const slash = rest.indexOf('/');
          if (slash === -1) files.add(rest);
          else folders.add(rest.slice(0, slash));
        }
        const entries = [
          ...[...folders].map((name) => ({ name, id: null, metadata: null })),
          ...[...files].map((name) => ({ name, id: `id-${name}`, metadata: { size: 1 } })),
        ].sort((a, c) => a.name.localeCompare(c.name));
        const off = o.offset ?? 0;
        return { data: entries.slice(off, off + (o.limit ?? 100)), error: null };
      },
      remove: async (paths: string[]) => {
        calls.removed.push(paths);
        if (opts.commitThenFailRemoveBucket === b) {
          paths.forEach((p) => { bucket(b).delete(p); });
          return { data: null, error: { message: 'lost remove receipt after commit' } };
        }
        if (opts.failRemove || opts.failRemoveBucket === b) return { data: null, error: { message: 'remove boom' } };
        const out: { name: string }[] = [];
        paths.forEach((p, i) => {
          if ((opts.dropOne || opts.dropOneBucket === b) && i === 0) return; // silently not removed
          if (bucket(b).delete(p)) out.push({ name: p });
        });
        return { data: out, error: null };
      },
      upload: async (path: string, body: Buffer | string) => {
        if (opts.failUpload) return { error: { message: 'upload boom' } };
        bucket(b).set(path, String(body));
        return { error: null };
      },
      download: async (path: string) => {
        const v = bucket(b).get(path);
        return v === undefined ? { data: null, error: { message: 'not found' } } : { data: { text: async () => v }, error: null };
      },
    }),
  };
  return { storage, buckets, calls, keys: (b: string) => [...bucket(b).keys()].sort() };
}

/** Supabase-shaped client: tables accept delete().eq() for the 5 vault tables. */
function client(storage: unknown): SupabaseClient {
  const from = () => ({ delete: () => ({ eq: async () => ({ count: 1, error: null }) }) });
  return { from, storage } as unknown as SupabaseClient;
}

const OWNER = 'owner@x.com';
const ownerFiles = [`${OWNER}/1-cap.pdf`, `${OWNER}/generated/2-v1-report.docx`, `${OWNER}/resumes/3-cv.pdf`];
const otherFiles = ['other@x.com/9-secret.pdf', 'owner@x.com.evil/8-trap.pdf', 'xowner@x.com/7.pdf'];

beforeEach(() => {
  fakeKv.reset();
  vi.unstubAllEnvs();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('account / Vault deletion with VAULT_COMPLETE_DELETION on', () => {
  beforeEach(() => vi.stubEnv('VAULT_COMPLETE_DELETION', 'true'));

  it('blocks an upload between the final Storage listing and the Vault row sweep', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const insert = vi.fn(() => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'new-doc' }, error: null }) }) }));
    const upload = () => saveVaultUpload({
      callerEmail: OWNER, request: { headers: { get: () => null } },
      file: { name: 'new.txt', size: 18, buffer: Buffer.from('A sample document.') },
      docClass: 'company', source: 'vault',
    }, {
      db: { from: () => ({ insert }) } as unknown as VaultUploadDeps['db'],
      storage: f.storage as unknown as VaultUploadDeps['storage'],
      resolveScope: async () => ({ kind: 'own', email: OWNER }),
      limit: async () => ({ allowed: true }),
    });
    let during: Awaited<ReturnType<typeof upload>> | undefined;
    let started = false;
    const db = { storage: f.storage, from: () => ({ delete: () => ({ eq: async () => {
      if (!started) { started = true; during = await upload(); }
      return { count: 1, error: null };
    } }) }) } as unknown as SupabaseClient;

    const result = await deleteAllVaultData(db, OWNER);

    expect(result.storage.error).toBeUndefined();
    expect(during).toMatchObject({ ok: false, status: 409, code: 'vault_busy' });
    expect(insert).not.toHaveBeenCalled();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([]);
    expect((await upload()).ok).toBe(true);
  });

  it('reports an unavailable table delete count and total as unknown', async () => {
    const f = fakeStorage();
    const db = { storage: f.storage, from: () => ({ delete: () => ({
      eq: async () => ({ count: null, error: null }),
    }) }) } as unknown as SupabaseClient;
    const result = await deleteAllVaultData(db, OWNER);
    expect(result.tables.every((table) => table.rows === null && table.error)).toBe(true);
    expect(result.totalRowsDeleted).toBeNull();
  });

  it('deletes files in every sub-folder (generated/, resumes/) and counts exactly what was removed', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.error).toBeUndefined();
    expect(res.storage.files).toBe(3);
    expect(res.storage.requested).toBe(3);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([...otherFiles].sort());
  });

  it('pages past 1000 entries per folder', async () => {
    const top = Array.from({ length: 2500 }, (_, i) => `${OWNER}/${String(i).padStart(5, '0')}.pdf`);
    const gen = Array.from({ length: 1200 }, (_, i) => `${OWNER}/generated/${String(i).padStart(5, '0')}.docx`);
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...top, ...gen, ...otherFiles] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage).toMatchObject({ files: 3700, requested: 3700 });
    expect(res.storage.error).toBeUndefined();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([...otherFiles].sort());
  });

  it('never touches another customer, including look-alike prefixes', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    await deleteAllVaultData(client(f.storage), OWNER);
    for (const batch of f.calls.removed) for (const p of batch) expect(isOwnedPath(p, OWNER)).toBe(true);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(expect.arrayContaining(otherFiles));
  });

  it('marks the removed files backup copies for purge after the recovery window', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.backupPurge).toEqual({ markedFiles: 3 });
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect(req.owner).toBe(OWNER);
    expect([...req.paths].sort()).toEqual([...ownerFiles].sort());
  });

  it('a failed remove is an error with 0 counted, never success, and cleans up the write-ahead purge marker', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles }, { failRemoveBucket: VAULT_STORAGE_BUCKET });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.files).toBe(0);
    expect(res.storage.error).toMatch(/remove boom/);
    expect(res.storage.backupPurge).toEqual({ markedFiles: 0 });
    expect(f.keys(BACKUP_BUCKET)).toEqual([]);

    // When backup bucket remove also fails, report the surviving marker truthfully instead of claiming 0.
    const f2 = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles }, { failRemove: true });
    const res2 = await deleteAllVaultData(client(f2.storage), OWNER);
    expect(res2.storage.files).toBe(0);
    expect(res2.storage.backupPurge?.markedFiles).toBe(3);
    expect(res2.storage.backupPurge?.error).toMatch(/could not cancel pending backup purge/);
  });

  it('a failed backup-purge marker upload stops BEFORE removing live files or DB tables so retries preserve purge intent', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles }, { failUpload: true });
    let dbDeleteCalls = 0;
    const trackedClient = {
      from: () => ({ delete: () => ({ eq: async () => { dbDeleteCalls += 1; return { count: 1, error: null }; } }) }),
      storage: f.storage,
    } as unknown as SupabaseClient;
    const first = await deleteAllVaultData(trackedClient, OWNER);
    expect(first.storage.files).toBe(0);
    expect(first.storage.error).toMatch(/backup copies could not be scheduled/);
    expect(first.storage.backupPurge).toMatchObject({ markedFiles: 0 });
    expect(first.totalRowsDeleted).toBe(0);
    expect(dbDeleteCalls).toBe(0);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([...ownerFiles].sort());
    expect(f.calls.removed).toHaveLength(0);
  });

  it('a file Storage did not remove makes the receipt an error and narrows the backup purge marker to only removed files', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles }, { dropOneBucket: VAULT_STORAGE_BUCKET });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.files).toBe(2);
    expect(res.storage.error).toMatch(/1 of 3 file\(s\) were not removed/);
    expect(res.storage.backupPurge).toEqual({ markedFiles: 2 });
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect(req.paths).toHaveLength(2);
    // The surviving live file must NOT be queued for backup purge.
    const survivingLive = f.keys(VAULT_STORAGE_BUCKET)[0];
    expect(req.paths).not.toContain(survivingLive);
  });

  it('discovers and schedules backup-only legacy files even when live Storage is already empty', async () => {
    const legacyBackupOnly = `${OWNER}/legacy-deleted.pdf`;
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [], [BACKUP_BUCKET]: [legacyBackupOnly, ...otherFiles] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.error).toBeUndefined();
    expect(res.storage.files).toBe(0);
    expect(res.storage.backupPurge).toEqual({ markedFiles: 1 });
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect(req.paths).toEqual([legacyBackupOnly]);
  });

  it('a sub-folder that cannot be listed fails the deletion before anything is removed', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles }, { failListUnder: `${OWNER}/resumes` });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.error).toMatch(/sub-folder/);
    expect(res.storage.files).toBe(0);
    expect(f.calls.removed).toHaveLength(0);
  });

  it('the dry-run listing is recursive and lists files only', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    const r = await listVaultStorageFiles(client(f.storage), OWNER);
    expect([...r.paths].sort()).toEqual([...ownerFiles].sort());
  });
});

describe('account / Vault deletion with the flag OFF (legacy sweep, honest receipt)', () => {
  it('removes top-level files only, as before, and reports the sub-folders it left as an error', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    // Folder entries are never counted as removed files.
    expect(res.storage.files).toBe(1);
    expect(res.storage.error).toMatch(/2 sub-folder\(s\)/);
    expect(f.calls.removed).toEqual([[`${OWNER}/1-cap.pdf`]]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(expect.arrayContaining([`${OWNER}/generated/2-v1-report.docx`, `${OWNER}/resumes/3-cv.pdf`]));
    expect(f.keys(BACKUP_BUCKET)).toEqual([]);
  });

  it('a flat Vault still deletes cleanly with no error', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [`${OWNER}/a.pdf`, `${OWNER}/b.pdf`] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage).toEqual({ files: 2, requested: 2 });
  });

  it('says when the top-level listing was cut off at 1000', async () => {
    const top = Array.from({ length: 1001 }, (_, i) => `${OWNER}/${String(i).padStart(5, '0')}.pdf`);
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: top });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.files).toBe(1000);
    expect(res.storage.error).toMatch(/more than 1000/);
  });
});

describe('path guards', () => {
  it('refuses to remove any path outside the owner prefix', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    const r = await removeOwnedFiles(f.storage, VAULT_STORAGE_BUCKET, OWNER, [ownerFiles[0], otherFiles[0]]);
    expect(r.removed).toBe(0);
    expect(r.callError).toMatch(/outside this vault/);
    expect(f.calls.removed).toHaveLength(0);
  });

  it('rejects owners that could escape their folder', () => {
    expect(isOwnedPath('a@x.com/../b@x.com/f.pdf', 'a@x.com')).toBe(false);
    expect(isOwnedPath('a@x.com/', 'a@x.com')).toBe(false);
    expect(() => isOwnedPath('x/y', 'a/b')).toThrow();
  });

  it('listing is rooted at the exact owner folder', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [...ownerFiles, ...otherFiles] });
    const r = await listAllOwnedFiles(f.storage, VAULT_STORAGE_BUCKET, OWNER);
    expect(r.ok && [...r.paths].sort()).toEqual([...ownerFiles].sort());
  });
});

// ── single-document Delete ────────────────────────────────────────────────────────────────────

type DocRow = {
  id: string;
  user_email: string;
  storage_path: string | null;
  parent_id: string | null;
  archived_at?: string | null;
  doc_class?: string | null;
  version?: number | null;
};

function fakeDb(
  rows: DocRow[],
  opts: {
    failDelete?: boolean;
    failFence?: boolean;
    nullCount?: boolean;
    maxRowsCap?: number;
    nullKids?: boolean;
    onParentPageRead?: (pageNum: number, rows: DocRow[]) => void;
    onBeforeDelete?: (idsToDelete: string[], rows: DocRow[]) => void | Promise<void>;
    onAfterFence?: (fencedIds: string[], rows: DocRow[]) => void | Promise<void>;
  } = {},
) {
  const deletes: string[][] = [];
  let parentPagesRead = 0;
  let nextInsertId = 1;
  const db = {
    from: () => {
      const filters: Array<(r: DocRow) => boolean> = [];
      let mode: 'select' | 'delete' | 'update' = 'select';
      let updatePatch: Partial<DocRow> | null = null;
      let orderCol: keyof DocRow | null = null;
      let orderAsc = true;
      let rangeBounds: [number, number] | null = null;
      let isParentQuery = false;
      const q = {
        select: () => q,
        delete: () => { mode = 'delete'; return q; },
        update: (patch: Partial<DocRow>) => { mode = 'update'; updatePatch = patch; return q; },
        eq: (col: keyof DocRow, val: unknown) => { filters.push((r) => r[col] === val); return q; },
        is: (col: keyof DocRow, val: unknown) => {
          filters.push((r) => (val === null ? r[col] == null : r[col] === val));
          return q;
        },
        gt: (col: keyof DocRow, val: unknown) => { filters.push((r) => String(r[col] ?? '') > String(val)); return q; },
        in: (col: keyof DocRow, vals: unknown[]) => {
          if (col === 'parent_id') isParentQuery = true;
          filters.push((r) => vals.includes(r[col]));
          return q;
        },
        order: (col: keyof DocRow, o?: { ascending?: boolean }) => { orderCol = col; orderAsc = o?.ascending !== false; return q; },
        range: (from: number, to: number) => { rangeBounds = [from, to]; return q; },
        limit: (n: number) => { rangeBounds = [0, n - 1]; return q; },
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            maybeSingle: async () => {
              const parentId = (row.parent_id as string | null) ?? null;
              // Simulate PostgreSQL FK user_boilerplate_docs_parent_fk
              if (parentId && !rows.some((r) => r.id === parentId)) {
                return { data: null, error: { code: '23503', message: 'violates foreign key constraint "user_boilerplate_docs_parent_fk"' } };
              }
              const created: DocRow = {
                id: String(row.id ?? `99999999-9999-4999-8999-${String(nextInsertId++).padStart(12, '0')}`),
                user_email: String(row.user_email),
                storage_path: (row.storage_path as string | null) ?? null,
                parent_id: parentId,
                archived_at: (row.archived_at as string | null) ?? null,
                doc_class: (row.doc_class as string | null) ?? null,
                version: typeof row.version === 'number' ? row.version : null,
              };
              rows.push(created);
              return { data: created, error: null };
            },
          }),
        }),
        maybeSingle: async () => ({ data: rows.find((r) => filters.every((f) => f(r))) ?? null, error: null }),
        then: (resolve: (v: unknown) => void) => {
          const run = async () => {
            if (mode === 'update') {
              if (opts.failFence) return { error: { message: 'fence boom' } };
              const hit = rows.filter((r) => filters.every((f) => f(r)));
              for (const h of hit) Object.assign(h, updatePatch);
              if (opts.onAfterFence && hit.length > 0) {
                await opts.onAfterFence(hit.map((h) => h.id), rows);
              }
              return { error: null };
            }
            if (mode === 'delete') {
              if (opts.failDelete) return { count: null, error: { message: 'db boom' } };
              const preHit = rows.filter((r) => filters.every((f) => f(r)));
              if (opts.onBeforeDelete) {
                await opts.onBeforeDelete(preHit.map((r) => r.id), rows);
              }
              const hit = rows.filter((r) => filters.every((f) => f(r)));
              const deletedIds = new Set(hit.map((r) => r.id));
              deletes.push([...deletedIds]);
              for (const h of hit) rows.splice(rows.indexOf(h), 1);
              // Simulate PostgreSQL FK ON DELETE SET NULL on surviving children:
              for (const surviving of rows) {
                if (surviving.parent_id && deletedIds.has(surviving.parent_id)) {
                  surviving.parent_id = null;
                }
              }
              return { count: opts.nullCount ? null : hit.length, error: null };
            }
            let hit = rows.filter((r) => filters.every((f) => f(r)));
            if (isParentQuery && opts.nullKids) {
              return { data: null, error: null };
            }
            if (orderCol) {
              hit = [...hit].sort((a, b) => {
                const av = String(a[orderCol!] ?? '');
                const bv = String(b[orderCol!] ?? '');
                return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
              });
            }
            if (rangeBounds) {
              const [from, to] = rangeBounds;
              const requested = to - from + 1;
              const capped = opts.maxRowsCap ? Math.min(requested, opts.maxRowsCap) : requested;
              hit = hit.slice(from, from + capped);
            } else if (opts.maxRowsCap) {
              hit = hit.slice(0, opts.maxRowsCap);
            }
            if (isParentQuery && opts.onParentPageRead) {
              parentPagesRead++;
              opts.onParentPageRead(parentPagesRead, rows);
            }
            return { data: hit, error: null };
          };
          void run().then(resolve);
        },
      };
      return q;
    },
  };
  return { db, rows, deletes };
}

const DOC = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const FOREIGN = '33333333-3333-4333-8333-333333333333';

function docFixture() {
  const rows: DocRow[] = [
    { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/1-v1-r.docx`, parent_id: null },
    { id: V2, user_email: OWNER, storage_path: `${OWNER}/generated/2-v2-r.docx`, parent_id: DOC },
    { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null },
  ];
  const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [rows[0].storage_path!, rows[1].storage_path!, rows[2].storage_path!] });
  return { rows, f };
}

describe('single-document Delete (distinct from Archive)', () => {
  it('removes the file, the record and its entire multi-hop revision chain (v1 -> v2 -> v3), and marks all backups for purge', async () => {
    const V3 = '44444444-4444-4444-8444-444444444444';
    const { rows } = docFixture();
    rows.push({ id: V3, user_email: OWNER, storage_path: `${OWNER}/generated/3-v3-r.docx`, parent_id: V2 });
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) });
    const { db } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toEqual({ ok: true, receipt: { documents: 3, files: 3, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 3 } } });
    expect(rows.map((x) => x.id)).toEqual([FOREIGN]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect([...req.paths].sort()).toEqual([`${OWNER}/generated/1-v1-r.docx`, `${OWNER}/generated/2-v2-r.docx`, `${OWNER}/generated/3-v3-r.docx`]);
  });

  it('a failed backup-purge marker upload stops BEFORE deleting live files or rows', async () => {
    const { rows } = docFixture();
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) }, { failUpload: true });
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'storage_failed' });
    expect(deletes).toHaveLength(0);
    expect(rows).toHaveLength(3);
    expect(f.calls.removed).toHaveLength(0);
  });

  it("another customer's document id is not found and nothing is touched", async () => {
    const { rows, f } = docFixture();
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: FOREIGN, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 404, code: 'not_found' });
    expect(deletes).toHaveLength(0);
    expect(f.calls.removed).toHaveLength(0);
  });

  it('a Storage failure deletes no records', async () => {
    const { rows } = docFixture();
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) }, { failRemove: true });
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, code: 'storage_failed' });
    expect(deletes).toHaveLength(0);
    expect(rows).toHaveLength(3);
  });

  it('a record delete failure is an error, never success (retry-safe), and backup purge intent is already durable', async () => {
    const { rows, f } = docFixture();
    const { db } = fakeDb(rows, { failDelete: true });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, code: 'delete_failed' });
    expect(f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`))).toHaveLength(1);
  });

  it('a delete whose exact count is unavailable reports documents as UNKNOWN (null), never 0', async () => {
    const { rows, f } = docFixture();
    const { db } = fakeDb(rows, { nullCount: true });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, code: 'delete_failed' });
    if (r.ok) throw new Error('expected failure');
    expect(r.partial?.documents).toBeNull();
  });

  it('a file that is already gone is reported as absent, and the record is still removed', async () => {
    const { rows } = docFixture();
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [rows[0].storage_path!] });
    const { db } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: true, receipt: { documents: 2, files: 1, filesAlreadyAbsent: 1 } });
  });

  it('a file silently omitted by remove() that is still present in live Storage fails closed before deleting DB rows', async () => {
    const { rows } = docFixture();
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) }, { dropOneBucket: VAULT_STORAGE_BUCKET });
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'storage_failed' });
    expect(deletes).toHaveLength(0);
    expect(rows).toHaveLength(3);
    // Marker narrowed to only the file actually removed (never the surviving live file).
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect(req.paths).toEqual([rows[1].storage_path!]);
  });

  it('a stored path outside the owner folder stops everything', async () => {
    const rows: DocRow[] = [{ id: DOC, user_email: OWNER, storage_path: 'other@x.com/9-secret.pdf', parent_id: null }];
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ['other@x.com/9-secret.pdf'] });
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, code: 'inconsistent' });
    expect(deletes).toHaveLength(0);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
  });

  // Reviewer B on #2260 item 1: remove() may commit in Storage and still return an error (lost receipt).
  it('preserves backup purge intent when remove() commits in Storage but returns an error (lost receipt)', async () => {
    const { rows } = docFixture();
    const f = fakeStorage(
      { [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) },
      { commitThenFailRemoveBucket: VAULT_STORAGE_BUCKET },
    );
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'storage_failed' });
    if (r.ok) throw new Error('expected failure');
    expect(r.partial?.files).toBe(2);
    expect(deletes).toHaveLength(0);
    // Live files actually disappeared; authoritative re-read keeps the durable backup purge marker intact!
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect([...req.paths].sort()).toEqual([`${OWNER}/generated/1-v1-r.docx`, `${OWNER}/generated/2-v2-r.docx`]);
  });

  it('preserves the broad backup purge marker when remove() errors and live re-read also fails (indeterminate)', async () => {
    const { rows } = docFixture();
    const f = fakeStorage(
      { [VAULT_STORAGE_BUCKET]: rows.map((x) => x.storage_path!) },
      { commitThenFailRemoveBucket: VAULT_STORAGE_BUCKET, failListUnder: OWNER },
    );
    const { db, deletes } = fakeDb(rows);
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'storage_failed' });
    if (r.ok) throw new Error('expected failure');
    expect(r.partial?.files).toBeNull();
    expect(deletes).toHaveLength(0);
    // Indeterminate: live re-read failed, so the broad write-ahead marker MUST remain intact.
    const markers = f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`));
    expect(markers).toHaveLength(1);
    const req = JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(markers[0])!);
    expect([...req.paths].sort()).toEqual([`${OWNER}/generated/1-v1-r.docx`, `${OWNER}/generated/2-v2-r.docx`]);
  });

  it('listAllOwnedFiles fails closed when Storage list() returns null data without an error', async () => {
    const nullListStorage = {
      from: () => ({
        list: async () => ({ data: null, error: null }),
        remove: async () => ({ data: [], error: null }),
        upload: async () => ({ error: null }),
        download: async () => ({ data: null, error: { message: 'none' } }),
      }),
    };
    const res = await listAllOwnedFiles(nullListStorage, VAULT_STORAGE_BUCKET, OWNER);
    expect(res.ok).toBe(false);
  });

  // Reviewer B on #2260 item 2: sibling results split across a lower PostgREST server cap must all be deleted,
  // and null data from the child query must fail closed without deleting the parent.
  it('pages sibling revisions across a lower server row cap so no child is orphaned', async () => {
    const siblings: DocRow[] = [
      { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/0-root.docx`, parent_id: null },
      { id: '22222222-2222-4222-8222-000000000001', user_email: OWNER, storage_path: `${OWNER}/generated/1-c1.docx`, parent_id: DOC },
      { id: '22222222-2222-4222-8222-000000000002', user_email: OWNER, storage_path: `${OWNER}/generated/2-c2.docx`, parent_id: DOC },
      { id: '22222222-2222-4222-8222-000000000003', user_email: OWNER, storage_path: `${OWNER}/generated/3-c3.docx`, parent_id: DOC },
      { id: '22222222-2222-4222-8222-000000000004', user_email: OWNER, storage_path: `${OWNER}/generated/4-c4.docx`, parent_id: DOC },
      { id: '22222222-2222-4222-8222-000000000005', user_email: OWNER, storage_path: `${OWNER}/generated/5-c5.docx`, parent_id: DOC },
      { id: '33333333-3333-4333-8333-000000000001', user_email: OWNER, storage_path: `${OWNER}/generated/6-gc1.docx`, parent_id: '22222222-2222-4222-8222-000000000005' },
      { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null },
    ];
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: siblings.map((x) => x.storage_path!) });
    // Server caps every response to 2 rows (far below REVISION_PAGE_SIZE = 500).
    const { db } = fakeDb(siblings, { maxRowsCap: 2 });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toEqual({ ok: true, receipt: { documents: 7, files: 7, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 7 } } });
    expect(siblings.map((x) => x.id)).toEqual([FOREIGN]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
  });

  it('fails closed when child revision traversal returns null data instead of deleting the parent', async () => {
    const { rows, f } = docFixture();
    const { db, deletes } = fakeDb(rows, { nullKids: true });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'delete_failed' });
    expect(deletes).toHaveLength(0);
    expect(rows).toHaveLength(3);
    expect(f.calls.removed).toHaveLength(0);
  });

  // Reviewer B on #2260 (@bb9b731e): offset paging skips rows if an earlier sibling is deleted between pages.
  it('uses a stable keyset cursor so deleting an earlier sibling between pages never skips or orphans later revisions', async () => {
    const c1 = '22222222-2222-4222-8222-000000000001';
    const c2 = '22222222-2222-4222-8222-000000000002';
    const c3 = '22222222-2222-4222-8222-000000000003';
    const c4 = '22222222-2222-4222-8222-000000000004';
    const c5 = '22222222-2222-4222-8222-000000000005';
    const siblings: DocRow[] = [
      { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/0-root.docx`, parent_id: null },
      { id: c1, user_email: OWNER, storage_path: `${OWNER}/generated/1-c1.docx`, parent_id: DOC },
      { id: c2, user_email: OWNER, storage_path: `${OWNER}/generated/2-c2.docx`, parent_id: DOC },
      { id: c3, user_email: OWNER, storage_path: `${OWNER}/generated/3-c3.docx`, parent_id: DOC },
      { id: c4, user_email: OWNER, storage_path: `${OWNER}/generated/4-c4.docx`, parent_id: DOC },
      { id: c5, user_email: OWNER, storage_path: `${OWNER}/generated/5-c5.docx`, parent_id: DOC },
      { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null },
    ];
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: siblings.map((x) => x.storage_path!) });
    // After page 1 returns [c1, c2], simulate a concurrent delete removing c1 from the live table.
    // With offset paging, c3 would shift to index 1 (behind offset=2) and be skipped/orphaned!
    const { db } = fakeDb(siblings, {
      maxRowsCap: 2,
      onParentPageRead: (pageNum, liveRows) => {
        if (pageNum === 1) {
          const idx = liveRows.findIndex((r) => r.id === c1);
          if (idx >= 0) liveRows.splice(idx, 1);
        }
      },
    });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    // c1 was concurrently removed from DB before our final delete (5 surviving DB rows deleted),
    // and every later sibling (c2, c3, c4, c5) MUST be traversed and deleted — zero orphans!
    expect(r).toMatchObject({ ok: true, receipt: { documents: 5, files: 6 } });
    expect(siblings.map((x) => x.id)).toEqual([FOREIGN]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
  });

  // Reviewer B on #2260 (@0df5f50a): revision created after traversal but before hard delete must
  // NEVER survive orphaned with parent_id=null while the route reports complete deletion.
  it('catches and deletes a revision (and its file + backup) inserted between traversal and deletion', async () => {
    const V3 = '44444444-4444-4444-8444-444444444444';
    const V4 = '55555555-5555-4555-8555-555555555555';
    const v3Path = `${OWNER}/generated/3-v3-late.docx`;
    const v4Path = `${OWNER}/generated/4-v4-grandchild.docx`;
    const { rows, f } = docFixture();
    let injectedV3 = false;
    let injectedV4 = false;
    const { db } = fakeDb(rows, {
      onParentPageRead: (pageNum, liveRows) => {
        // After the last child page of initial traversal completes (before Storage remove / DB delete),
        // insert a new revision V3 (parent_id = DOC) + upload its file to Storage.
        if (pageNum === 2 && !injectedV3) {
          injectedV3 = true;
          liveRows.push({ id: V3, user_email: OWNER, storage_path: v3Path, parent_id: DOC, doc_class: 'generated', version: 3, archived_at: null });
          f.buckets.get(VAULT_STORAGE_BUCKET)!.set(v3Path, 'late-v3-bytes');
        }
      },
      onAfterFence: (fencedIds, liveRows) => {
        // While V3 is being fenced on pass 2, simulate a grandchild V4 arriving on V3 before V3's fence scan.
        if (fencedIds.includes(V3) && !injectedV4) {
          injectedV4 = true;
          liveRows.push({ id: V4, user_email: OWNER, storage_path: v4Path, parent_id: V3, doc_class: 'generated', version: 4, archived_at: null });
          f.buckets.get(VAULT_STORAGE_BUCKET)!.set(v4Path, 'late-v4-bytes');
        }
      },
    });

    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toEqual({
      ok: true,
      receipt: { documents: 4, files: 4, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 4 } },
    });
    // ZERO surviving owner rows (no orphaned V3/V4 with parent_id = null) and ZERO surviving owner files.
    expect(rows.map((x) => x.id)).toEqual([FOREIGN]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
    const markedPaths = f.keys(BACKUP_BUCKET)
      .filter((k) => k.startsWith(`${PURGE_PREFIX}/`))
      .flatMap((m) => (JSON.parse(f.buckets.get(BACKUP_BUCKET)!.get(m)!) as { paths: string[] }).paths)
      .sort();
    expect(markedPaths).toEqual([
      `${OWNER}/generated/1-v1-r.docx`,
      `${OWNER}/generated/2-v2-r.docx`,
      v3Path,
      v4Path,
    ].sort());
  });

  it('coordinates saveGeneratedDocument with hardDeleteVaultDocument: rejects/rolls back a revision that races the post-fence delete window', async () => {
    const rows: DocRow[] = [
      { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/1-v1-r.docx`, parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
      { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
    ];
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [rows[0].storage_path!, rows[1].storage_path!] });

    // Gate saveGeneratedDocument's blob upload so it passes the initial parent read (archived_at IS NULL),
    // pauses while hardDeleteVaultDocument fences DOC and completes its quiescent scan, and then inserts
    // its revision row RIGHT BEFORE hardDeleteVaultDocument executes the DB DELETE!
    let releaseUpload!: () => void;
    let uploadStarted!: () => void;
    const uploadStartedPromise = new Promise<void>((res) => { uploadStarted = res; });
    const uploadGatePromise = new Promise<void>((res) => { releaseUpload = res; });

    const genStorage = {
      listBuckets: async () => ({ data: [{ name: VAULT_STORAGE_BUCKET }] }),
      createBucket: async () => ({ error: null }),
      from: (b: string) => ({
        upload: async (path: string, body: Buffer) => {
          uploadStarted();
          await uploadGatePromise;
          f.buckets.get(b)!.set(path, body.toString());
          return { error: null };
        },
        remove: async (paths: string[]) => {
          for (const p of paths) f.buckets.get(b)!.delete(p);
          return { error: null };
        },
      }),
    };

    let revisionPromise!: Promise<Awaited<ReturnType<typeof saveGeneratedDocument>>>;
    let triggeredRace = false;
    const { db } = fakeDb(rows, {
      onBeforeDelete: async (idsToDelete) => {
        if (triggeredRace || !idsToDelete.includes(DOC)) return;
        triggeredRace = true;
        // Right before hardDeleteVaultDocument deletes DOC (after DOC is fenced and quiescent scan returned 0),
        // release the paused saveGeneratedDocument so it uploads & inserts its revision row NOW.
        releaseUpload();
        const revResult = await revisionPromise;
        // Post-insert parent re-check sees DOC.archived_at != null and MUST roll back row + blob!
        expect(revResult).toMatchObject({ ok: false, status: 404, code: 'parent_not_found' });
      },
    });

    // Start concurrent revision BEFORE hardDeleteVaultDocument begins so it passes R1 (archived_at IS NULL).
    revisionPromise = saveGeneratedDocument(
      {
        callerEmail: OWNER,
        request: { headers: { get: () => null } },
        format: 'docx',
        filename: 'Late Revision',
        bytes: Buffer.from('PK-late'),
        docModel: { schema: 'mindy.doc/1', title: 'Late Revision' },
        text: 'Revised text',
        parentId: DOC,
      },
      { db, storage: genStorage, resolveScope: async (email) => ({ kind: 'own', email }), now: () => 42 },
    );
    await uploadStartedPromise;

    const delResult = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(delResult).toEqual({
      ok: true,
      receipt: { documents: 1, files: 1, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 1 } },
    });
    // Neither DOC nor the racing revision row or its uploaded file may survive!
    expect(rows.map((x) => x.id)).toEqual([FOREIGN]);
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
  });

  it('fails closed before deleting DB rows if fencing target rows fails', async () => {
    const { rows, f } = docFixture();
    const { db, deletes } = fakeDb(rows, { failFence: true });
    const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
    expect(r).toMatchObject({ ok: false, status: 500, code: 'delete_failed' });
    expect(deletes).toHaveLength(0);
    expect(rows).toHaveLength(3);
  });

  describe('owner write fence (VAULT_COMPLETE_DELETION on)', () => {
    beforeEach(() => vi.stubEnv('VAULT_COMPLETE_DELETION', 'true'));

    it('blocks hardDeleteVaultDocument with 409 vault_busy while saveGeneratedDocument holds the owner lease, then succeeds once released', async () => {
      const rows: DocRow[] = [
        { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/1-v1-r.docx`, parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
        { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
      ];
      const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [rows[0].storage_path!, rows[1].storage_path!] });
      const { db, deletes } = fakeDb(rows);

      let releaseUpload!: () => void;
      let uploadStarted!: () => void;
      const uploadStartedPromise = new Promise<void>((res) => { uploadStarted = res; });
      const uploadGatePromise = new Promise<void>((res) => { releaseUpload = res; });

      const genStorage = {
        listBuckets: async () => ({ data: [{ name: VAULT_STORAGE_BUCKET }] }),
        createBucket: async () => ({ error: null }),
        from: (b: string) => ({
          upload: async (path: string, body: Buffer) => {
            uploadStarted();
            await uploadGatePromise;
            f.buckets.get(b)!.set(path, body.toString());
            return { error: null };
          },
          remove: async (paths: string[]) => {
            for (const p of paths) f.buckets.get(b)!.delete(p);
            return { error: null };
          },
        }),
      };

      const revisionPromise = saveGeneratedDocument(
        {
          callerEmail: OWNER,
          request: { headers: { get: () => null } },
          format: 'docx',
          filename: 'Concurrent Revision',
          bytes: Buffer.from('PK-rev'),
          docModel: { schema: 'mindy.doc/1', title: 'Concurrent Revision' },
          text: 'Revised text',
          parentId: DOC,
        },
        { db, storage: genStorage, resolveScope: async (email) => ({ kind: 'own', email }), now: () => 42 },
      );
      await uploadStartedPromise;

      // While saveGeneratedDocument holds the lease, permanent delete must refuse with 409 vault_busy
      // and touch neither Storage nor DB rows.
      const blocked = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
      expect(blocked).toMatchObject({ ok: false, status: 409, code: 'vault_busy' });
      expect(deletes).toHaveLength(0);
      expect(f.calls.removed).toHaveLength(0);

      releaseUpload();
      const revResult = await revisionPromise;
      expect(revResult.ok).toBe(true);

      // Once the lease is released, hardDeleteVaultDocument deletes BOTH v1 and the newly saved v2.
      const delResult = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
      expect(delResult).toEqual({
        ok: true,
        receipt: { documents: 2, files: 2, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 2 } },
      });
      expect(rows.map((x) => x.id)).toEqual([FOREIGN]);
      expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
    });

    it('blocks a concurrent saveGeneratedDocument revision while hardDeleteVaultDocument holds the owner lease and releases the lease afterward', async () => {
      const rows: DocRow[] = [
        { id: DOC, user_email: OWNER, storage_path: `${OWNER}/generated/1-v1-r.docx`, parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
        { id: FOREIGN, user_email: 'other@x.com', storage_path: 'other@x.com/9-secret.pdf', parent_id: null, doc_class: 'generated', version: 1, archived_at: null },
      ];
      const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [rows[0].storage_path!, rows[1].storage_path!] });
      const uploadSpy = vi.fn(async (path: string, body: Buffer) => {
        f.buckets.get(VAULT_STORAGE_BUCKET)!.set(path, body.toString());
        return { error: null };
      });
      const genStorage = {
        listBuckets: async () => ({ data: [{ name: VAULT_STORAGE_BUCKET }] }),
        createBucket: async () => ({ error: null }),
        from: () => ({
          upload: uploadSpy,
          remove: async () => ({ error: { message: 'rollback remove failed' } }),
        }),
      };

      let duringRev: Awaited<ReturnType<typeof saveGeneratedDocument>> | undefined;
      const { db } = fakeDb(rows, {
        onBeforeDelete: async () => {
          duringRev = await saveGeneratedDocument(
            {
              callerEmail: OWNER,
              request: { headers: { get: () => null } },
              format: 'docx',
              filename: 'Late Revision',
              bytes: Buffer.from('PK-late'),
              docModel: { schema: 'mindy.doc/1', title: 'Late Revision' },
              text: 'Revised text',
              parentId: DOC,
            },
            { db, storage: genStorage, resolveScope: async (email) => ({ kind: 'own', email }), now: () => 42 },
          );
        },
      });

      const delResult = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
      expect(delResult).toEqual({
        ok: true,
        receipt: { documents: 1, files: 1, filesAlreadyAbsent: 0, backupPurge: { markedFiles: 1 } },
      });
      expect(duringRev).toMatchObject({ ok: false, status: 409, code: 'vault_busy' });
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(rows.map((x) => x.id)).toEqual([FOREIGN]);
      expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual(['other@x.com/9-secret.pdf']);
      expect(leases.size).toBe(0);
    });

    it('fails closed with 503 when the write fence store is unavailable', async () => {
      fakeKv.failLease = true;
      const { rows, f } = docFixture();
      const { db, deletes } = fakeDb(rows);
      const r = await hardDeleteVaultDocument({ db, storage: f.storage }, { id: DOC, ownerEmail: OWNER });
      expect(r).toMatchObject({ ok: false, status: 503, code: 'delete_failed' });
      expect(deletes).toHaveLength(0);
      expect(f.calls.removed).toHaveLength(0);
      expect(rows).toHaveLength(3);
    });
  });
});

describe('deletion epoch: writers authorized before a deletion cannot land after it (VAULT_COMPLETE_DELETION on)', () => {
  beforeEach(() => vi.stubEnv('VAULT_COMPLETE_DELETION', 'true'));

  const pausedUpload = (f: ReturnType<typeof fakeStorage>, insert: ReturnType<typeof vi.fn>) => {
    let authorize!: () => void;
    const authorized = new Promise<void>((res) => { authorize = res; });
    let atScope!: () => void;
    const reachedScope = new Promise<void>((res) => { atScope = res; });
    const run = saveVaultUpload({
      callerEmail: OWNER, request: { headers: { get: () => null } },
      file: { name: 'late.txt', size: 18, buffer: Buffer.from('A sample document.') },
      docClass: 'company', source: 'vault',
    }, {
      db: { from: () => ({ insert }) } as unknown as VaultUploadDeps['db'],
      storage: f.storage as unknown as VaultUploadDeps['storage'],
      // The caller was authorized here; the request then sits in extraction while an admin deletes.
      resolveScope: async () => { atScope(); await authorized; return { kind: 'own', email: OWNER }; },
      limit: async () => ({ allowed: true }),
    });
    return { run, authorize, reachedScope };
  };
  const insertSpy = () => vi.fn(() => ({ select: () => ({ maybeSingle: async () => ({ data: { id: 'late-doc' }, error: null }) }) }));

  it('refuses an upload that was authorized before an account deletion finished, and stores nothing', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const insert = insertSpy();
    const upload = pausedUpload(f, insert);
    await upload.reachedScope;

    // Full admin account teardown (sweep + afterSweep teardown) completes and releases the lease.
    let teardownRan = false;
    const res = await deleteAllVaultData(client(f.storage), OWNER, async () => { teardownRan = true; });
    expect(teardownRan).toBe(true);
    expect(res.storage.error).toBeUndefined();
    expect(leases.size).toBe(0);

    upload.authorize();
    const late = await upload.run;
    expect(late).toMatchObject({ ok: false, status: 409, code: 'vault_deleted' });
    expect(insert).not.toHaveBeenCalled();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([]);
    expect(leases.size).toBe(0);
  });

  it('an epoch the route captured before authentication (VaultUploadInput.epoch) refuses the upload even when scope resolution is instant', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const insert = insertSpy();
    const epoch = await captureVaultEpoch(OWNER);
    await deleteAllVaultData(client(f.storage), OWNER);
    const late = await saveVaultUpload({
      callerEmail: OWNER, request: { headers: { get: () => null } },
      file: { name: 'late.txt', size: 18, buffer: Buffer.from('A sample document.') },
      docClass: 'company', source: 'vault', epoch,
    }, {
      db: { from: () => ({ insert }) } as unknown as VaultUploadDeps['db'],
      storage: f.storage as unknown as VaultUploadDeps['storage'],
      resolveScope: async () => ({ kind: 'own', email: OWNER }),
      limit: async () => ({ allowed: true }),
    });
    expect(late).toMatchObject({ ok: false, status: 409, code: 'vault_deleted' });
    expect(insert).not.toHaveBeenCalled();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([]);
  });

  it('each deletion writes a fresh random epoch with no TTL (a counter reset after KV eviction could collide with an old capture)', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const set = vi.spyOn(fakeKv.kv, 'set');
    await deleteAllVaultData(client(f.storage), OWNER);
    const first = [...fakeKv.epochs.values()][0];
    fakeKv.epochs.clear(); // eviction
    await deleteAllVaultData(client(f.storage), OWNER);
    const second = [...fakeKv.epochs.values()][0];
    const epochWrites = set.mock.calls.filter(([k]) => String(k).startsWith('vault:delete-epoch:'));
    set.mockRestore();
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
    expect(epochWrites.length).toBeGreaterThanOrEqual(2);
    for (const call of epochWrites) expect(call).toHaveLength(2); // key, value: no { ex } option
  });

  it('control: an upload that begins after the deletion finished is a new request and is allowed', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    await deleteAllVaultData(client(f.storage), OWNER);
    const insert = insertSpy();
    const upload = pausedUpload(f, insert);
    upload.authorize();
    expect((await upload.run).ok).toBe(true);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it('an upload authorized while the deletion is still running is also refused once it ends', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const insert = insertSpy();
    let late: ReturnType<typeof pausedUpload> | undefined;
    await deleteAllVaultData(client(f.storage), OWNER, async () => {
      late = pausedUpload(f, insert);
      await late.reachedScope;
    });
    late!.authorize();
    expect(await late!.run).toMatchObject({ ok: false, status: 409, code: 'vault_deleted' });
    expect(insert).not.toHaveBeenCalled();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([]);
  });

  it('refuses a generated document rendered before the deletion finished', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    const epoch = await captureVaultEpoch(OWNER);
    await deleteAllVaultData(client(f.storage), OWNER);
    const insert = insertSpy();
    const r = await saveGeneratedDocument(
      { callerEmail: OWNER, request: { headers: { get: () => null } }, format: 'docx', filename: 'Late', bytes: Buffer.from('PK'), docModel: { schema: 'mindy.doc/1' }, epoch },
      { db: { from: () => ({ insert }) } as never, storage: f.storage as never, resolveScope: async (email) => ({ kind: 'own', email }) },
    );
    expect(r).toMatchObject({ ok: false, status: 409, code: 'vault_deleted' });
    expect(insert).not.toHaveBeenCalled();
    expect(f.keys(VAULT_STORAGE_BUCKET)).toEqual([]);
  });

  it('fails closed (503) when the epoch cannot be read, never as "no deletion"', async () => {
    const f = fakeStorage();
    const insert = insertSpy();
    const upload = pausedUpload(f, insert);
    await upload.reachedScope;
    fakeKv.failEpochRead = true;
    upload.authorize();
    expect(await upload.run).toMatchObject({ ok: false, status: 503 });
    expect(insert).not.toHaveBeenCalled();
    expect(leases.size).toBe(0);
  });

  it('does not report a clean deletion when in-flight writers could not be invalidated', async () => {
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: ownerFiles });
    fakeKv.failEpochWrite = true;
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.error).toMatch(/could not invalidate in-flight Vault writes/);
    expect(leases.size).toBe(0);
  });

  it('flag off: no epoch is read or written', async () => {
    vi.stubEnv('VAULT_COMPLETE_DELETION', '');
    fakeKv.failEpochRead = true;
    fakeKv.failEpochWrite = true;
    const f = fakeStorage({ [VAULT_STORAGE_BUCKET]: [`${OWNER}/1-cap.pdf`] });
    const res = await deleteAllVaultData(client(f.storage), OWNER);
    expect(res.storage.error).toBeUndefined();
    const insert = insertSpy();
    const upload = pausedUpload(f, insert);
    upload.authorize();
    expect((await upload.run).ok).toBe(true);
  });
});

describe('backup purge after the recovery window', () => {
  const T0 = new Date('2026-11-21T12:00:00Z');
  const after = (days: number) => new Date(T0.getTime() + days * 86_400_000);

  it('keeps the backup copy for the recovery window, then removes it and the request', async () => {
    const f = fakeStorage({ [BACKUP_BUCKET]: [...ownerFiles, ...otherFiles] });
    const mark = await markBackupCopiesForPurge(f.storage, OWNER, ownerFiles, T0);
    expect(mark.ok).toBe(true);

    const early = await purgeDueBackupCopies(f.storage, after(BACKUP_RECOVERY_DAYS - 1));
    expect(early).toMatchObject({ requestsProcessed: 0, copiesRemoved: 0, errors: [] });
    expect(f.keys(BACKUP_BUCKET)).toEqual(expect.arrayContaining(ownerFiles));

    const due = await purgeDueBackupCopies(f.storage, after(BACKUP_RECOVERY_DAYS + 1));
    expect(due).toMatchObject({ requestsProcessed: 1, copiesRemoved: 3, alreadyAbsent: 0, errors: [] });
    expect(f.keys(BACKUP_BUCKET)).toEqual([...otherFiles].sort());
  });

  it('never purges the backup copy of a file that is still present in live Storage', async () => {
    const stillLive = ownerFiles[0];
    const f = fakeStorage({
      [VAULT_STORAGE_BUCKET]: [stillLive],
      [BACKUP_BUCKET]: [...ownerFiles, ...otherFiles],
    });
    const mark = await markBackupCopiesForPurge(f.storage, OWNER, ownerFiles, T0);
    expect(mark.ok).toBe(true);

    const due = await purgeDueBackupCopies(f.storage, after(BACKUP_RECOVERY_DAYS + 1));
    expect(due.requestsProcessed).toBe(0);
    expect(due.copiesRemoved).toBe(2);
    expect(due.errors[0]).toMatch(/still present in live storage/);
    // The still-live file's backup copy and the purge marker both remain intact.
    expect(f.keys(BACKUP_BUCKET)).toContain(stillLive);
    expect(f.keys(BACKUP_BUCKET).filter((k) => k.startsWith(`${PURGE_PREFIX}/`))).toHaveLength(1);
  });

  it('refuses to record or act on a path outside the owner folder', async () => {
    const f = fakeStorage({ [BACKUP_BUCKET]: otherFiles });
    expect(await markBackupCopiesForPurge(f.storage, OWNER, [otherFiles[0]], T0)).toMatchObject({ ok: false });
    // A tampered request naming another customer's copy is refused and nothing is removed.
    const bad = { owner: OWNER, paths: [otherFiles[0]], requestedAt: T0.toISOString(), purgeAfter: T0.toISOString() };
    await f.storage.from(BACKUP_BUCKET).upload(`${PURGE_PREFIX}/2026-11-21/bad.json`, JSON.stringify(bad));
    const run = await purgeDueBackupCopies(f.storage, after(1));
    expect(run.copiesRemoved).toBe(0);
    expect(run.errors[0]).toMatch(/outside its vault/);
    expect(f.keys(BACKUP_BUCKET)).toEqual(expect.arrayContaining(otherFiles));
  });
});
