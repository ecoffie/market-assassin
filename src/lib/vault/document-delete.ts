/**
 * Explicit, permanent Delete of ONE Vault document — distinct from Archive.
 *
 *   Archive (unchanged, the default): sets archived_at. Reversible. Never purged automatically.
 *   Delete (this module, VAULT_COMPLETE_DELETION only): removes the stored file, the row (which holds
 *   extracted_text and doc_model), every later version of it (rows whose parent_id is this document),
 *   and marks the backup copies for purge after the recovery window.
 *
 * Owner-scoped on every read and write (user_email = the confirmed acting owner). Files go first, then
 * rows, so a retry after a partial failure is safe (an already-removed file counts as absent, not as an
 * error). Any Storage call failure stops before rows are deleted.
 */
import { VAULT_STORAGE_BUCKET } from './vault-data';
import { isOwnedPath, listAllOwnedFiles, removeOwnedFiles, type VaultStorageLike } from './vault-delete';
import { markBackupCopiesForPurge, reconcileBackupPurgeMarker } from './vault-backup-purge';
import { acquireVaultWriteLease } from './write-fence';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type VaultDocsDb = { from(table: string): any };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE = 'user_boilerplate_docs';
const MAX_REVISION_HOPS = 100;
const FRONTIER_BATCH_SIZE = 100;
const REVISION_PAGE_SIZE = 500;
const MAX_REVISION_PAGES_PER_BATCH = 500;
const MAX_QUIESCE_PASSES = 10;

export interface DocumentDeleteReceipt {
  documents: number;
  files: number;
  filesAlreadyAbsent: number;
  backupPurge: { markedFiles: number; error?: string };
}

export type DocumentDeleteResult =
  | { ok: true; receipt: DocumentDeleteReceipt }
  | { ok: false; status: number; code: 'not_found' | 'invalid' | 'storage_failed' | 'delete_failed' | 'inconsistent' | 'vault_busy'; message: string; partial?: Omit<Partial<DocumentDeleteReceipt>, 'documents' | 'files'> & { documents?: number | null; files?: number | null } };

type Row = { id: string; storage_path: string | null };

type DiscoverResult =
  | { ok: true; added: Row[] }
  | { ok: false; status: 500; code: 'delete_failed' | 'inconsistent'; message: string };

/**
 * Keyset-paginated BFS over owner-scoped children (`parent_id IN frontier`) adding any not-yet-seen
 * descendants to `seen`. Fails closed on null/error responses or non-advancing cursors.
 */
async function discoverNewDescendants(
  db: VaultDocsDb,
  ownerEmail: string,
  initialFrontier: string[],
  seen: Set<string>,
): Promise<DiscoverResult> {
  const added: Row[] = [];
  let frontier = initialFrontier;
  for (let hop = 0; frontier.length > 0; hop++) {
    if (hop >= MAX_REVISION_HOPS) {
      return { ok: false, status: 500, code: 'inconsistent', message: 'Document revision chain exceeded maximum depth; nothing was deleted.' };
    }
    const nextFrontier: string[] = [];
    for (let i = 0; i < frontier.length; i += FRONTIER_BATCH_SIZE) {
      const batch = frontier.slice(i, i + FRONTIER_BATCH_SIZE);
      let lastId: string | null = null;
      let pages = 0;
      while (true) {
        if (pages++ >= MAX_REVISION_PAGES_PER_BATCH) {
          return { ok: false, status: 500, code: 'inconsistent', message: 'Document revision listing exceeded page limit; nothing was deleted.' };
        }
        // Keyset pagination (id > lastId) avoids skipping siblings if an earlier row is concurrently
        // deleted between page reads, and still handles lower PostgREST max-rows server caps.
        let query = db.from(TABLE)
          .select('id, storage_path')
          .in('parent_id', batch)
          .eq('user_email', ownerEmail);
        if (lastId !== null) {
          query = query.gt('id', lastId);
        }
        const { data: kids, error: kidErr } = await query
          .order('id', { ascending: true })
          .range(0, REVISION_PAGE_SIZE - 1);
        if (kidErr || !Array.isArray(kids)) {
          return { ok: false, status: 500, code: 'delete_failed', message: 'Could not read the document versions.' };
        }
        if (kids.length === 0) break;
        const pageLastId = String((kids[kids.length - 1] as Row)?.id ?? '');
        if (!pageLastId || (lastId !== null && pageLastId <= lastId)) {
          return { ok: false, status: 500, code: 'inconsistent', message: 'Document revision cursor did not advance; nothing was deleted.' };
        }
        for (const k of kids as Row[]) {
          if (!k?.id || seen.has(k.id)) continue;
          seen.add(k.id);
          added.push(k);
          nextFrontier.push(k.id);
        }
        lastId = pageLastId;
      }
    }
    frontier = nextFrontier;
  }
  return { ok: true, added };
}

/**
 * Fence target rows by setting `archived_at` (when still null) BEFORE the final child scan and DB
 * delete. Coordinates with `saveGeneratedDocument` (Dekker barrier): any revision committed before
 * our post-fence child scan is discovered and included here; any revision committed after our
 * post-fence scan observes `archived_at != null` (or missing parent) on its post-insert re-check
 * and rolls back its row and blob.
 */
async function fenceTargetRows(
  db: VaultDocsDb,
  ownerEmail: string,
  ids: string[],
  archivedAtIso: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  for (let i = 0; i < ids.length; i += FRONTIER_BATCH_SIZE) {
    const batch = ids.slice(i, i + FRONTIER_BATCH_SIZE);
    const { error } = await db.from(TABLE)
      .update({ archived_at: archivedAtIso })
      .eq('user_email', ownerEmail)
      .in('id', batch)
      .is('archived_at', null);
    if (error) {
      return { ok: false, message: 'Could not lock document versions before deletion. Try again.' };
    }
  }
  return { ok: true };
}

type StorageBatchResult =
  | { ok: true; requested: number; removed: number; markedFiles: number }
  | { ok: false; message: string; partialFiles: number | null; backupPurge: DocumentDeleteReceipt['backupPurge'] };

async function removeStorageBatch(
  storage: VaultStorageLike,
  ownerEmail: string,
  paths: string[],
  now: Date,
): Promise<StorageBatchResult> {
  if (paths.length === 0) return { ok: true, requested: 0, removed: 0, markedFiles: 0 };

  // Write-ahead backup purge marker BEFORE removing live files (Codex on #2260):
  // if marker upload fails, nothing live is deleted so retry stays complete; if DB delete fails
  // after live files are removed, backup purge intent is already durable and never lost on retry.
  const mark = await markBackupCopiesForPurge(storage, ownerEmail, paths, now);
  if (!mark.ok) {
    return {
      ok: false,
      message: 'Backup copies could not be scheduled for purge. Nothing was deleted. Try again.',
      partialFiles: 0,
      backupPurge: { markedFiles: 0, error: mark.error },
    };
  }
  const markerPath = mark.markerPath;
  let backupPurge: DocumentDeleteReceipt['backupPurge'] = { markedFiles: paths.length };

  const files = await removeOwnedFiles(storage, VAULT_STORAGE_BUCKET, ownerEmail, paths);
  if (files.callError) {
    // A remove() call that returned an error may still have committed in Storage (lost receipt).
    // Only narrow/cancel the durable backup marker after an authoritative live re-read confirms
    // which files are actually gone; if the live re-read itself fails (indeterminate), preserve
    // the broad write-ahead marker intact (purgeDueBackupCopies checks live Storage before purging).
    const after = await listAllOwnedFiles(storage, VAULT_STORAGE_BUCKET, ownerEmail);
    const confirmedGone = after.ok ? paths.filter((p) => !after.paths.includes(p)) : null;
    if (confirmedGone) {
      backupPurge = await reconcileBackupPurgeMarker(storage, ownerEmail, markerPath, paths.length, confirmedGone, now);
    }
    return {
      ok: false,
      message: 'The file could not be deleted. Nothing else was changed. Try again.',
      // On a lost remove receipt, report confirmed-absent count when live re-read succeeded, else null (unknown, never 0).
      partialFiles: confirmedGone ? confirmedGone.length : null,
      backupPurge,
    };
  }

  // If Storage returned fewer removed paths than requested without an explicit error, verify that the
  // omitted paths are truly absent (retry after prior removal) rather than silently left behind.
  if (files.removed < files.requested) {
    const after = await listAllOwnedFiles(storage, VAULT_STORAGE_BUCKET, ownerEmail);
    const remaining = after.ok ? paths.filter((p) => after.paths.includes(p)) : [];
    if (!after.ok || remaining.length > 0) {
      if (after.ok) {
        const confirmedGone = paths.filter((p) => !after.paths.includes(p));
        backupPurge = await reconcileBackupPurgeMarker(storage, ownerEmail, markerPath, paths.length, confirmedGone, now);
      }
      return {
        ok: false,
        message: !after.ok
          ? 'Could not confirm the file was deleted. Nothing else was changed. Try again.'
          : `${remaining.length} file(s) could not be deleted. Nothing else was changed. Try again.`,
        partialFiles: files.removed,
        backupPurge,
      };
    }
  }

  return { ok: true, requested: files.requested, removed: files.removed, markedFiles: backupPurge.markedFiles };
}

export async function hardDeleteVaultDocument(
  deps: { db: VaultDocsDb; storage: VaultStorageLike; now?: () => Date },
  input: { id: string; ownerEmail: string },
): Promise<DocumentDeleteResult> {
  const { id, ownerEmail } = input;
  if (!UUID_RE.test(id) || !ownerEmail) return { ok: false, status: 400, code: 'invalid', message: 'A valid document id is required.' };

  const lease = await acquireVaultWriteLease(ownerEmail);
  if (!lease.ok) {
    return lease.busy
      ? { ok: false, status: 409, code: 'vault_busy', message: 'Another Vault operation is in progress. Nothing was deleted. Try again.' }
      : { ok: false, status: 503, code: 'delete_failed', message: 'Vault writes are temporarily unavailable. Nothing was deleted. Try again.' };
  }

  try {
    const { data: doc, error: docErr } = await deps.db.from(TABLE)
      .select('id, storage_path').eq('id', id).eq('user_email', ownerEmail).maybeSingle();
    if (docErr) return { ok: false, status: 500, code: 'delete_failed', message: 'Could not read the document.' };
    if (!doc) return { ok: false, status: 404, code: 'not_found', message: 'The document was not found.' };

    // Traverse the full owner-scoped revision chain (v1 -> v2 -> v3 -> ...) so no descendant survives orphaned.
    const seen = new Set<string>([(doc as Row).id]);
    const initialDiscover = await discoverNewDescendants(deps.db, ownerEmail, [(doc as Row).id], seen);
    if (!initialDiscover.ok) return initialDiscover;
    const initialRows: Row[] = [doc as Row, ...initialDiscover.added];

    const initialPaths = Array.from(new Set(initialRows.map((r) => r.storage_path).filter((p): p is string => !!p)));
    if (initialPaths.some((p) => !isOwnedPath(p, ownerEmail))) {
      return { ok: false, status: 500, code: 'inconsistent', message: 'A stored file is outside this Vault, so nothing was deleted.' };
    }

    const now = (deps.now ?? (() => new Date()))();
    const initialStorage = await removeStorageBatch(deps.storage, ownerEmail, initialPaths, now);
    if (!initialStorage.ok) {
      return {
        ok: false,
        status: 500,
        code: 'storage_failed',
        message: initialStorage.message,
        partial: {
          ...(initialStorage.partialFiles !== 0 || !initialStorage.backupPurge.error ? { files: initialStorage.partialFiles } : {}),
          backupPurge: initialStorage.backupPurge,
        },
      };
    }

    const processedPaths = new Set<string>(initialPaths);
    let totalRequested = initialStorage.requested;
    let totalRemoved = initialStorage.removed;
    let totalMarkedFiles = initialStorage.markedFiles;

    // Coordinate with concurrent revision creation (#2260): fence every discovered row with archived_at,
    // then re-scan for any revision inserted between initial traversal and the fence. Include and
    // clean up any newly discovered children (and fence them too) until quiescent before DB delete.
    const archivedAtIso = now.toISOString();
    const fencedIds = new Set<string>();
    let toFence = Array.from(seen);
    for (let pass = 0; ; pass++) {
      if (pass >= MAX_QUIESCE_PASSES) {
        return {
          ok: false,
          status: 500,
          code: 'inconsistent',
          message: 'New document versions kept arriving during deletion; try again.',
          partial: { files: totalRemoved, documents: 0, backupPurge: { markedFiles: totalMarkedFiles } },
        };
      }
      if (toFence.length > 0) {
        const fenced = await fenceTargetRows(deps.db, ownerEmail, toFence, archivedAtIso);
        if (!fenced.ok) {
          return {
            ok: false,
            status: 500,
            code: 'delete_failed',
            message: fenced.message,
            partial: { files: totalRemoved, documents: 0, backupPurge: { markedFiles: totalMarkedFiles } },
          };
        }
        for (const fid of toFence) fencedIds.add(fid);
      }

      const lateDiscover = await discoverNewDescendants(deps.db, ownerEmail, Array.from(seen), seen);
      if (!lateDiscover.ok) {
        return {
          ok: false,
          status: lateDiscover.status,
          code: lateDiscover.code,
          message: lateDiscover.message,
          partial: { files: totalRemoved, documents: 0, backupPurge: { markedFiles: totalMarkedFiles } },
        };
      }
      if (lateDiscover.added.length === 0) break;

      const newPaths = Array.from(new Set(
        lateDiscover.added
          .map((r) => r.storage_path)
          .filter((p): p is string => !!p && !processedPaths.has(p)),
      ));
      if (newPaths.some((p) => !isOwnedPath(p, ownerEmail))) {
        return {
          ok: false,
          status: 500,
          code: 'inconsistent',
          message: 'A stored file is outside this Vault, so nothing else was deleted.',
          partial: { files: totalRemoved, documents: 0, backupPurge: { markedFiles: totalMarkedFiles } },
        };
      }
      if (newPaths.length > 0) {
        const batchRes = await removeStorageBatch(deps.storage, ownerEmail, newPaths, now);
        if (!batchRes.ok) {
          const combinedFiles = batchRes.partialFiles === null ? null : totalRemoved + batchRes.partialFiles;
          const combinedMarked = totalMarkedFiles + batchRes.backupPurge.markedFiles;
          return {
            ok: false,
            status: 500,
            code: 'storage_failed',
            message: batchRes.message,
            partial: {
              files: combinedFiles,
              documents: 0,
              backupPurge: {
                markedFiles: combinedMarked,
                ...(batchRes.backupPurge.error ? { error: batchRes.backupPurge.error } : {}),
              },
            },
          };
        }
        for (const p of newPaths) processedPaths.add(p);
        totalRequested += batchRes.requested;
        totalRemoved += batchRes.removed;
        totalMarkedFiles += batchRes.markedFiles;
      }
      toFence = lateDiscover.added.map((r) => r.id).filter((nid) => !fencedIds.has(nid));
    }

    const ids = Array.from(seen);
    const backupPurge: DocumentDeleteReceipt['backupPurge'] = { markedFiles: totalMarkedFiles };
    const { count, error: delErr } = await deps.db.from(TABLE)
      .delete({ count: 'exact' }).eq('user_email', ownerEmail).in('id', ids);
    if (delErr || typeof count !== 'number') {
      return {
        ok: false, status: 500, code: 'delete_failed',
        message: 'The file was removed but the document record could not be fully deleted. Try again.',
        // A missing count is UNKNOWN (the delete may have committed), never 0 (Rule #11).
        partial: { files: totalRemoved, documents: null, backupPurge },
      };
    }
    if (count !== ids.length) {
      // A lower count can occur legitimately if an earlier sibling was concurrently deleted after traversal.
      // Verify none of the targeted rows remain before reporting success; fail closed otherwise.
      const { data: leftover, error: leftErr } = await deps.db.from(TABLE)
        .select('id').eq('user_email', ownerEmail).in('id', ids).range(0, 0);
      if (leftErr || !Array.isArray(leftover) || leftover.length > 0) {
        return {
          ok: false, status: 500, code: 'delete_failed',
          message: 'The file was removed but the document record could not be fully deleted. Try again.',
          partial: { files: totalRemoved, documents: count, backupPurge },
        };
      }
    }

    return {
      ok: true,
      receipt: { documents: count, files: totalRemoved, filesAlreadyAbsent: totalRequested - totalRemoved, backupPurge },
    };
  } finally {
    await lease.release();
  }
}
