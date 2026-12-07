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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type VaultDocsDb = { from(table: string): any };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TABLE = 'user_boilerplate_docs';
const MAX_REVISION_HOPS = 100;
const FRONTIER_BATCH_SIZE = 100;
const REVISION_PAGE_SIZE = 500;
const MAX_REVISION_PAGES_PER_BATCH = 500;

export interface DocumentDeleteReceipt {
  documents: number;
  files: number;
  filesAlreadyAbsent: number;
  backupPurge: { markedFiles: number; error?: string };
}

export type DocumentDeleteResult =
  | { ok: true; receipt: DocumentDeleteReceipt }
  | { ok: false; status: number; code: 'not_found' | 'invalid' | 'storage_failed' | 'delete_failed' | 'inconsistent'; message: string; partial?: Omit<Partial<DocumentDeleteReceipt>, 'documents' | 'files'> & { documents?: number | null; files?: number | null } };

type Row = { id: string; storage_path: string | null };

export async function hardDeleteVaultDocument(
  deps: { db: VaultDocsDb; storage: VaultStorageLike; now?: () => Date },
  input: { id: string; ownerEmail: string },
): Promise<DocumentDeleteResult> {
  const { id, ownerEmail } = input;
  if (!UUID_RE.test(id) || !ownerEmail) return { ok: false, status: 400, code: 'invalid', message: 'A valid document id is required.' };

  const { data: doc, error: docErr } = await deps.db.from(TABLE)
    .select('id, storage_path').eq('id', id).eq('user_email', ownerEmail).maybeSingle();
  if (docErr) return { ok: false, status: 500, code: 'delete_failed', message: 'Could not read the document.' };
  if (!doc) return { ok: false, status: 404, code: 'not_found', message: 'The document was not found.' };

  // Traverse the full owner-scoped revision chain (v1 -> v2 -> v3 -> ...) so no descendant survives orphaned.
  // Each frontier batch is paged deterministically to completion (advancing by actual returned length so a
  // lower PostgREST max-rows server cap never truncates siblings) and fails closed on null/missing results.
  const rows: Row[] = [doc as Row];
  const seen = new Set<string>([(doc as Row).id]);
  let frontier: string[] = [(doc as Row).id];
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
        let query = deps.db.from(TABLE)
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
          rows.push(k);
          nextFrontier.push(k.id);
        }
        lastId = pageLastId;
      }
    }
    frontier = nextFrontier;
  }

  const ids = Array.from(seen);
  const paths = Array.from(new Set(rows.map((r) => r.storage_path).filter((p): p is string => !!p)));
  if (paths.some((p) => !isOwnedPath(p, ownerEmail))) {
    return { ok: false, status: 500, code: 'inconsistent', message: 'A stored file is outside this Vault, so nothing was deleted.' };
  }

  // Write-ahead backup purge marker BEFORE removing live files or DB rows (Codex on #2260):
  // if marker upload fails, nothing live is deleted so retry stays complete; if DB delete fails
  // after live files are removed, backup purge intent is already durable and never lost on retry.
  const now = (deps.now ?? (() => new Date()))();
  let markerPath: string | null = null;
  let backupPurge: DocumentDeleteReceipt['backupPurge'] = { markedFiles: 0 };
  if (paths.length) {
    const mark = await markBackupCopiesForPurge(deps.storage, ownerEmail, paths, now);
    if (!mark.ok) {
      return {
        ok: false,
        status: 500,
        code: 'storage_failed',
        message: 'Backup copies could not be scheduled for purge. Nothing was deleted. Try again.',
        partial: { backupPurge: { markedFiles: 0, error: mark.error } },
      };
    }
    markerPath = mark.markerPath;
    backupPurge = { markedFiles: paths.length };
  }

  const files = await removeOwnedFiles(deps.storage, VAULT_STORAGE_BUCKET, ownerEmail, paths);
  if (files.callError) {
    // A remove() call that returned an error may still have committed in Storage (lost receipt).
    // Only narrow/cancel the durable backup marker after an authoritative live re-read confirms
    // which files are actually gone; if the live re-read itself fails (indeterminate), preserve
    // the broad write-ahead marker intact (purgeDueBackupCopies checks live Storage before purging).
    const after = await listAllOwnedFiles(deps.storage, VAULT_STORAGE_BUCKET, ownerEmail);
    const confirmedGone = after.ok ? paths.filter((p) => !after.paths.includes(p)) : null;
    if (confirmedGone) {
      backupPurge = await reconcileBackupPurgeMarker(deps.storage, ownerEmail, markerPath, paths.length, confirmedGone, now);
    }
    return {
      ok: false,
      status: 500,
      code: 'storage_failed',
      message: 'The file could not be deleted. Nothing else was changed. Try again.',
      // On a lost remove receipt, report confirmed-absent count when live re-read succeeded, else null (unknown, never 0).
      partial: { files: confirmedGone ? confirmedGone.length : null, backupPurge },
    };
  }

  // If Storage returned fewer removed paths than requested without an explicit error, verify that the
  // omitted paths are truly absent (retry after prior removal) rather than silently left behind.
  if (files.removed < files.requested) {
    const after = await listAllOwnedFiles(deps.storage, VAULT_STORAGE_BUCKET, ownerEmail);
    const remaining = after.ok ? paths.filter((p) => after.paths.includes(p)) : [];
    if (!after.ok || remaining.length > 0) {
      if (after.ok) {
        const confirmedGone = paths.filter((p) => !after.paths.includes(p));
        backupPurge = await reconcileBackupPurgeMarker(deps.storage, ownerEmail, markerPath, paths.length, confirmedGone, now);
      }
      return {
        ok: false,
        status: 500,
        code: 'storage_failed',
        message: !after.ok
          ? 'Could not confirm the file was deleted. Nothing else was changed. Try again.'
          : `${remaining.length} file(s) could not be deleted. Nothing else was changed. Try again.`,
        partial: { files: files.removed, backupPurge },
      };
    }
  }

  const { count, error: delErr } = await deps.db.from(TABLE)
    .delete({ count: 'exact' }).eq('user_email', ownerEmail).in('id', ids);
  if (delErr || typeof count !== 'number') {
    return {
      ok: false, status: 500, code: 'delete_failed',
      message: 'The file was removed but the document record could not be fully deleted. Try again.',
      // A missing count is UNKNOWN (the delete may have committed), never 0 (Rule #11).
      partial: { files: files.removed, documents: null, backupPurge },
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
        partial: { files: files.removed, documents: count, backupPurge },
      };
    }
  }

  return {
    ok: true,
    receipt: { documents: count, files: files.removed, filesAlreadyAbsent: files.requested - files.removed, backupPurge },
  };
}
