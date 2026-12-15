/**
 * Delete stored quality-sample evidence after EVIDENCE_RETENTION_DAYS (option A, Eric 2026-12-12: 30-day retention).
 * Removes `evidence` and `evidence_basis` from each expired chat trace and stamps `evidence_purged_at`; the rest of the
 * trace (models, tool statuses, notices) is kept as before. Runs from /api/cron/purge-chat-evidence.
 *
 * Never silent: a failed read or write stops the purge and returns ok:false, and a backlog the run could not finish
 * returns `remaining: 'more'`; the route alerts on both. Pages are PostgREST-sized (<= 1,000 rows).
 *
 * Reviewer notes go with the evidence (data-loop plan W3-1): `ask_mindy_answer_labels.free_text_reason` and
 * `ask_mindy_label_overrides.override_reason` can hold pasted answer text, so for every message whose evidence is purged
 * both are set to NULL (verdict, class, step and calibration columns are kept). The notes are cleared FIRST: a failed
 * note purge stops the run before that page's evidence is removed, so the messages stay expired and are retried, and
 * the run is ok:false (incomplete), never done. A sweep by note age (a label or override older than the retention
 * window is on a message at least that old) also clears notes whose chat message was deleted.
 */
import { EVIDENCE_RETENTION_DAYS } from './evidence-policy';

export type ExpiredRow = { id: string; trace: Record<string, unknown> | null };
export interface PurgeDb {
  /** Messages created before `cutoff` whose trace still carries evidence, oldest first. */
  expired(cutoffIso: string, limit: number): PromiseLike<{ data: ExpiredRow[] | null; error: { message: string } | null }>;
  /** Replace one message's trace. */
  update(id: string, trace: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
  /** Set the reviewer notes of these messages (<= NOTE_CHUNK ids) to NULL on both label tables. */
  clearNotesFor(messageIds: string[]): PromiseLike<{ error: { message: string } | null }>;
  /** Set to NULL every reviewer note written before `cutoff` (labelled_at / created_at). */
  clearNotesOlderThan(cutoffIso: string): PromiseLike<{ error: { message: string } | null }>;
}

/** Message ids per note-clearing call: keeps the PostgREST `in` filter well inside URL limits. */
export const NOTE_CHUNK = 100;

export type PurgeResult = {
  ok: boolean;
  cutoff: string;
  purged: number;
  /** 'none' = drained; 'more' = the run stopped at its batch limit with expired evidence left; 'unknown' = it failed. */
  remaining: 'none' | 'more' | 'unknown';
  dry_run: boolean;
  /** Messages whose reviewer notes were cleared before their evidence was purged. */
  notes_cleared_for: number;
  /** Dry run: expired rows seen on the first page (a lower bound when it is full). */
  would_purge?: number;
  error?: string;
};

/** Wall-clock budget: stop with `remaining: 'more'` well before the route's 300 s maxDuration so the alert still goes out. */
export const PURGE_BUDGET_MS = 240_000;

export function withoutEvidence(trace: Record<string, unknown>, at: string): Record<string, unknown> {
  const { evidence: _e, evidence_basis: _b, ...rest } = trace;
  return { ...rest, evidence_purged_at: at };
}

export async function purgeExpiredEvidence(db: PurgeDb, opts: { now: Date; batch?: number; maxBatches?: number; dryRun?: boolean; budgetMs?: number; clock?: () => number }): Promise<PurgeResult> {
  const batch = Math.min(opts.batch ?? 500, 1000);
  const maxBatches = opts.maxBatches ?? 20;
  const cutoff = new Date(opts.now.getTime() - EVIDENCE_RETENTION_DAYS * 86_400_000).toISOString();
  const at = opts.now.toISOString();
  const clock = opts.clock ?? Date.now;
  const deadline = clock() + (opts.budgetMs ?? PURGE_BUDGET_MS);
  if (opts.dryRun) {
    const r = await db.expired(cutoff, batch);
    if (r.error) return { ok: false, cutoff, purged: 0, notes_cleared_for: 0, remaining: 'unknown', dry_run: true, error: `read: ${r.error.message.slice(0, 160)}` };
    const n = (r.data ?? []).length;
    return { ok: true, cutoff, purged: 0, notes_cleared_for: 0, remaining: n === 0 ? 'none' : 'more', dry_run: true, would_purge: n };
  }
  let purged = 0;
  let notes = 0;
  const fail = (error: string): PurgeResult => ({ ok: false, cutoff, purged, notes_cleared_for: notes, remaining: 'unknown', dry_run: false, error });
  const stale = await db.clearNotesOlderThan(cutoff);
  if (stale.error) return fail(`notes: ${stale.error.message.slice(0, 160)}`);
  for (let i = 0; i < maxBatches; i++) {
    const r = await db.expired(cutoff, batch);
    if (r.error) return fail(`read: ${r.error.message.slice(0, 160)}`);
    const rows = r.data ?? [];
    // Notes first: if this fails, nothing on the page loses its evidence, so the page is retried next run.
    for (let k = 0; k < rows.length; k += NOTE_CHUNK) {
      const ids = rows.slice(k, k + NOTE_CHUNK).map((x) => x.id);
      const c = await db.clearNotesFor(ids);
      if (c.error) return fail(`notes: ${c.error.message.slice(0, 160)}`);
      notes += ids.length;
    }
    for (const row of rows) {
      if (clock() >= deadline) return { ok: true, cutoff, purged, notes_cleared_for: notes, remaining: 'more', dry_run: false };
      const u = await db.update(row.id, withoutEvidence(row.trace ?? {}, at));
      if (u.error) return fail(`write ${row.id}: ${u.error.message.slice(0, 160)}`);
      purged++;
    }
    if (rows.length < batch) return { ok: true, cutoff, purged, notes_cleared_for: notes, remaining: 'none', dry_run: false };
  }
  return { ok: true, cutoff, purged, notes_cleared_for: notes, remaining: 'more', dry_run: false };
}
