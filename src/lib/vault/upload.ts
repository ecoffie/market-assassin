import { acquireVaultWriteLease, captureVaultEpoch, extendVaultEpoch, type VaultEpoch } from './write-fence';
/**
 * The ONE place a file enters the Vault (user_boilerplate_docs + private bucket
 * 'vault-assets'). Used by the Vault upload route and the Ask Mindy upload route, so
 * both get the same auth scope, extraction, marking refusal and storage rules.
 *
 * Order matters and is the whole point:
 *   1. size + type check            (cheap, before anything is read)
 *   2. acting scope, STRICT         (whose Vault? refuse if it can't be confirmed)
 *   3. extract text IN MEMORY       (nothing stored yet)
 *   4. classification / CUI check   (refuse → NOTHING stored: no blob, no row)
 *   5. upload blob to the PRIVATE bucket
 *   6. insert row; if that fails, delete the blob so no orphan is left behind
 *
 * The caller authenticates first (strong auth) and passes the VERIFIED email. This
 * helper never trusts an email from the request body.
 *
 * Scope is stricter than resolveActiveWorkspace on purpose. That resolver silently
 * falls back to the caller's own workspace when an x-active-workspace header is not
 * authorized (or when its lookup errors). For a READ that is harmless; for a WRITE it
 * puts a coach's client file into the coach's own Vault. So: header present but not
 * confirmed as an authorized client → refuse. Never write to a different account
 * than the one the user is looking at.
 */
import { resolveChatActingScope, type ChatActingScope } from '@/lib/chat/chat-acting-scope';
import { extractPdf, extractDocx, extractTxt, extractXlsx } from '@/lib/sam/pdf-extract';
import { detectProhibitedMarkings, docxHeaderFooterText, xlsxHeaderFooterText, markingRefusalMessage, type ProhibitedMarkingKind } from './marking-detect';
import type { DocClass } from './doc-class';
import { checkVaultLimit } from './rate-limits';

export const VAULT_BUCKET = 'vault-assets';
export const VAULT_MAX_BYTES = 20 * 1024 * 1024; // 20 MB — unchanged from the Vault route
const MAX_STORED_TEXT = 500_000;

export type VaultUploadExt = 'pdf' | 'docx' | 'txt' | 'xlsx' | 'xls' | 'csv';
type Ext = VaultUploadExt;
const TYPES: Record<Ext, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
};
const SPREADSHEET_EXT = new Set<Ext>(['xlsx', 'xls', 'csv']);

/** Vault panel / documents API — no spreadsheets (xlsx parser stays behind Ask Mindy flag). */
export const VAULT_PANEL_EXTS: readonly VaultUploadExt[] = ['pdf', 'docx', 'txt'];
/** Ask Mindy chat attach — includes spreadsheets when the uploads flag is on for the caller. */
export const ASK_MINDY_UPLOAD_EXTS: readonly VaultUploadExt[] = ['pdf', 'docx', 'txt', 'xlsx', 'xls', 'csv'];

/**
 * Spreadsheet extractors pad short rows with empty CSV fields (`CUI` → `CUI,,`).
 * Banner detectors require a line that IS the marking, so strip leading/trailing
 * empty fields. Only a row that collapses to exactly ONE non-empty cell is kept
 * as a banner candidate — never every cell (a clearance column like
 * `LCAT,Clearance,Rate / Sys Engineer,SECRET,150` must still upload).
 * Does not change stored text — only the marking scan input.
 */
export function spreadsheetMarkingBody(text: string): string {
  const lines: string[] = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const cells = String(raw).split(',').map((c) => c.trim());
    while (cells.length && !cells[0]) cells.shift();
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (!cells.length) continue;
    // Multi-column data rows (including a SECRET/CUI clearance cell) stay as-is.
    if (cells.length > 1) {
      lines.push(cells.join(','));
      continue;
    }
    // Single remaining cell: the padded-banner case (`CUI,,`, `,,SECRET,,`).
    lines.push(cells[0]);
  }
  return lines.join('\n');
}

export function detectUploadType(filename: string): { ext: Ext; mime: string } | null {
  const lower = filename.toLowerCase();
  for (const ext of Object.keys(TYPES) as Ext[]) {
    if (lower.endsWith(`.${ext}`)) return { ext, mime: TYPES[ext] };
  }
  return null;
}

/** Storage key segment: no path separators, no traversal, bounded length. */
export function safeStorageName(filename: string): string {
  const base = filename.split(/[\\/]/).pop() || 'file';
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/g, '_').replace(/\.{2,}/g, '.').trim();
  return (cleaned || 'file').slice(-120);
}

// Structural subsets of the Supabase client, so tests can pass stubs.
export interface VaultStorage {
  listBuckets(): Promise<{ data: { name: string }[] | null; error?: unknown }>;
  createBucket(name: string, opts: { public: boolean }): Promise<{ error?: { message?: string } | null }>;
  from(bucket: string): {
    upload(path: string, body: Buffer, opts: { contentType: string; upsert: boolean }): Promise<{ error: { message?: string } | null }>;
    remove(paths: string[]): Promise<{ error: { message?: string } | null }>;
  };
}
export interface VaultDb {
  from(table: string): {
    insert(row: Record<string, unknown>): {
      select(cols?: string): { maybeSingle(): Promise<{ data: Record<string, unknown> | null; error: { message?: string } | null }> };
    };
  };
}

export interface VaultUploadInput {
  /** Verified email from strong auth. */
  callerEmail: string;
  /** Request headers (x-active-workspace). */
  request: { headers: { get(name: string): string | null } };
  file: { name: string; size: number; buffer: Buffer };
  docClass: DocClass;
  source: 'vault' | 'ask_mindy';
  docType?: string;
  chatSessionId?: string | null;
  noticeId?: string | null;
  /**
   * Which extensions this route may accept. Vault panel stays PDF/Word/TXT so a
   * merge does not open the xlsx parser to every signed-in user. Ask Mindy passes
   * ASK_MINDY_UPLOAD_EXTS (behind VAULT_ASK_MINDY_UPLOADS).
   */
  allowedExts?: readonly VaultUploadExt[];
  /**
   * Deletion epoch captured by the route BEFORE it authenticated the caller and read the body. Without it the
   * epoch is captured here, which cannot see a deletion that finished earlier in the same request.
   */
  epoch?: VaultEpoch;
}

export interface VaultUploadDeps {
  db: VaultDb;
  storage: VaultStorage;
  resolveScope?: (email: string, request: VaultUploadInput['request']) => Promise<ChatActingScope>;
  /**
   * Runs after every check has passed and immediately before the first write (the blob). Lets a
   * caller create what the row depends on (e.g. the conversation row for chat_session_id) only
   * when the file is actually going to be stored. Returning false aborts with storage_failed and
   * stores nothing.
   */
  beforeWrite?: (owner: { ownerEmail: string; workspace: 'own' | 'client' }) => Promise<boolean>;
  /** Per-account upload limit (default: the shared KV limiter + per-instance backstop). */
  limit?: typeof checkVaultLimit;
  now?: () => number;
}

export type VaultUploadResult =
  | { ok: true; document: Record<string, unknown>; ownerEmail: string; workspace: 'own' | 'client' }
  | {
      ok: false;
      status: 400 | 409 | 413 | 415 | 422 | 429 | 500 | 503;
      code:
        | 'too_large' | 'unsupported_type' | 'empty_file' | 'workspace_unconfirmed' | 'rate_limited'
        | 'unreadable' | 'prohibited_marking' | 'storage_failed' | 'insert_failed' | 'vault_busy' | 'vault_deleted';
      message: string;
      markingKind?: ProhibitedMarkingKind;
      retryAfterSeconds?: number;
    };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whose Vault does this write go to? Returns null when it can't be confirmed.
 * Exported for the download/revise/delete paths, which must use the same answer.
 */
export async function resolveVaultWriteOwner(
  callerEmail: string,
  request: VaultUploadInput['request'],
  resolveScope: NonNullable<VaultUploadDeps['resolveScope']> = resolveChatActingScope,
): Promise<{ ownerEmail: string; workspace: 'own' | 'client' } | null> {
  const scope = await resolveScope(callerEmail, request);
  if (scope.kind === 'unavailable') return null;
  if (scope.kind === 'client') return { ownerEmail: scope.vaultEmail, workspace: 'client' };
  // 'own' — but if the user ASKED for a workspace (header present) and it did not
  // resolve to that client, the write would land in the wrong account. Refuse.
  if (request.headers.get('x-active-workspace')) return null;
  return { ownerEmail: scope.email, workspace: 'own' };
}

async function extractText(ext: Ext, buffer: Buffer): Promise<{ text: string; pageCount: number | null }> {
  if (ext === 'pdf') {
    const r = await extractPdf(buffer);
    return { text: r.text || '', pageCount: r.pageCount ?? null };
  }
  if (ext === 'docx') return { text: (await extractDocx(buffer)).text || '', pageCount: null };
  if (SPREADSHEET_EXT.has(ext)) return { text: (await extractXlsx(buffer)).text || '', pageCount: null };
  return { text: extractTxt(buffer).text || '', pageCount: null };
}

export async function saveVaultUpload(input: VaultUploadInput, deps: VaultUploadDeps): Promise<VaultUploadResult> {
  const { file } = input;

  // Taken before anything slow or authoritative, so a deletion that completes while this request
  // is extracting is detected under the lease (the lease alone cannot see it: it is free again).
  let epoch: VaultEpoch = input.epoch ?? await captureVaultEpoch(input.callerEmail);

  // 1) Size + type.
  if (file.size > VAULT_MAX_BYTES || file.buffer.length > VAULT_MAX_BYTES) {
    return { ok: false, status: 413, code: 'too_large', message: `File too large (max ${VAULT_MAX_BYTES / 1024 / 1024} MB).` };
  }
  if (file.buffer.length === 0) {
    return { ok: false, status: 400, code: 'empty_file', message: 'The file is empty.' };
  }
  const type = detectUploadType(file.name);
  // Default restrictive (Vault panel). Ask Mindy must pass ASK_MINDY_UPLOAD_EXTS explicitly.
  const allowed = input.allowedExts ?? VAULT_PANEL_EXTS;
  if (!type || !allowed.includes(type.ext)) {
    const allowsSheets = allowed.some((e) => SPREADSHEET_EXT.has(e));
    return {
      ok: false, status: 415, code: 'unsupported_type',
      message: allowsSheets
        ? 'Upload a PDF, Word (.docx), text (.txt), Excel (.xlsx/.xls), or CSV file. Older .doc files and other formats cannot be read.'
        : 'Upload a PDF, Word (.docx), or text (.txt) file. Older .doc files and other formats cannot be read.',
    };
  }

  // 1b) Per-account limit, keyed on the verified caller (before any extraction work).
  const lim = await (deps.limit ?? checkVaultLimit)('upload', input.callerEmail);
  if (!lim.allowed) {
    return { ok: false, status: 429, code: 'rate_limited', message: lim.message, retryAfterSeconds: lim.retryAfterSeconds };
  }

  // 2) Strict acting scope.
  const owner = await resolveVaultWriteOwner(input.callerEmail, input.request, deps.resolveScope);
  if (!owner) {
    return {
      ok: false, status: 409, code: 'workspace_unconfirmed',
      message: "The workspace you're working in couldn't be confirmed, so nothing was saved. Refresh and try again.",
    };
  }

  epoch = await extendVaultEpoch(epoch, owner.ownerEmail);

  // 3) Extract in memory. A file we cannot read is a file we cannot check for
  //    markings, so it is refused rather than stored unchecked.
  let text = '';
  let pageCount: number | null = null;
  try {
    ({ text, pageCount } = await extractText(type.ext, file.buffer));
  } catch {
    text = '';
  }
  // 4) Classification / CUI — checked even when the body is empty (a banner may sit
  //    only in a DOCX/XLSX print header). Refuse before ANY write. Body extractors
  //    drop those regions, so read them separately (.xls has no zip headers → '').
  const headerFooter = type.ext === 'docx'
    ? await docxHeaderFooterText(file.buffer)
    : type.ext === 'xlsx'
      ? await xlsxHeaderFooterText(file.buffer)
      : '';
  const markingBody = SPREADSHEET_EXT.has(type.ext) ? spreadsheetMarkingBody(text) : text;
  const verdict = detectProhibitedMarkings({ body: markingBody, headerFooter });
  if (verdict.blocked && verdict.kind) {
    console.warn(`[vault/upload] refused ${verdict.kind} marking (source=${input.source}, class=${input.docClass})`);
    return { ok: false, status: 422, code: 'prohibited_marking', markingKind: verdict.kind, message: markingRefusalMessage(verdict.kind) };
  }

  if (text.trim().length === 0) {
    return {
      ok: false, status: 422, code: 'unreadable',
      message: "Mindy couldn't read any text in this file (it may be a scanned image or empty sheet), so it couldn't be checked and wasn't saved. Upload a text-based PDF, Word, text, Excel, or CSV file.",
    };
  }

  const lease = await acquireVaultWriteLease(owner.ownerEmail, epoch);
  if (!lease.ok) {
    if (lease.stale) {
      return { ok: false, status: 409, code: 'vault_deleted', message: 'This Vault was deleted while the upload was in progress. Nothing was saved.' };
    }
    return lease.busy
      ? { ok: false, status: 409, code: 'vault_busy', message: 'Another Vault operation is in progress. Nothing was saved. Try again.' }
      : { ok: false, status: 503, code: 'storage_failed', message: 'Vault writes are temporarily unavailable. Nothing was saved.' };
  }

  try {
    if (deps.beforeWrite && !(await deps.beforeWrite(owner))) {
      return { ok: false, status: 500, code: 'storage_failed', message: 'The file could not be saved. Nothing was stored. Try again.' };
    }

    // 5) Private bucket only.
    const { data: buckets } = await deps.storage.listBuckets();
    if (!buckets?.find((b) => b.name === VAULT_BUCKET)) {
      await deps.storage.createBucket(VAULT_BUCKET, { public: false });
    }
    const now = (deps.now ?? Date.now)();
    const storagePath = `${owner.ownerEmail}/${now}-${safeStorageName(file.name)}`;
    const { error: uploadErr } = await deps.storage.from(VAULT_BUCKET).upload(storagePath, file.buffer, { contentType: type.mime, upsert: false });
    if (uploadErr) {
      return { ok: false, status: 500, code: 'storage_failed', message: 'The file could not be saved. Nothing was stored. Try again.' };
    }

    // 6) Row. The new columns (migration 20261117_vault_doc_class.sql) are written ONLY
    //    for non-company rows: a company upload from the Vault screen must keep working
    //    before that migration is applied, and NULL doc_class already means 'company'.
    const row: Record<string, unknown> = {
      user_email: owner.ownerEmail,
      doc_type: input.docType || 'other',
      original_filename: file.name.slice(0, 255),
      mime_type: type.mime,
      size_bytes: file.buffer.length,
      storage_path: storagePath,
      extracted_text: text.length > MAX_STORED_TEXT ? text.slice(0, MAX_STORED_TEXT) : text,
      page_count: pageCount,
      parse_status: 'parsed',
      parse_error: null,
    };
    if (input.docClass !== 'company' || input.source !== 'vault') {
      row.doc_class = input.docClass;
      row.source = input.source;
      if (input.chatSessionId && UUID_RE.test(input.chatSessionId)) row.chat_session_id = input.chatSessionId;
      if (input.noticeId) row.notice_id = String(input.noticeId).slice(0, 64);
      row.version = 1;
    }
    const { data, error: insertErr } = await deps.db.from('user_boilerplate_docs').insert(row).select().maybeSingle();
    if (insertErr || !data) {
      const { error: rmErr } = await deps.storage.from(VAULT_BUCKET).remove([storagePath]);
      if (rmErr) console.error('[vault/upload] orphan blob left after insert failure:', storagePath, rmErr.message);
      return { ok: false, status: 500, code: 'insert_failed', message: 'The file could not be saved. Nothing was stored. Try again.' };
    }
    return { ok: true, document: data, ownerEmail: owner.ownerEmail, workspace: owner.workspace };
  } finally {
    await lease.release();
  }

}
