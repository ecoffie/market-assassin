/**
 * Delete stored quality-sample evidence after EVIDENCE_RETENTION_DAYS (option A, Eric 2026-12-12: 30-day retention).
 * Removes `evidence` and `evidence_basis` from each expired chat trace and stamps `evidence_purged_at`; the rest of the
 * trace (models, tool statuses, notices) is kept as before. Runs from /api/cron/purge-chat-evidence.
 *
 * Never silent: a failed read or write stops the purge and returns ok:false, and a backlog the run could not finish
 * returns `remaining: 'more'`; the route alerts on both. Pages are PostgREST-sized (<= 1,000 rows).
 */
import { EVIDENCE_RETENTION_DAYS } from './evidence-policy';

export type ExpiredRow = { id: string; trace: Record<string, unknown> | null };
export interface PurgeDb {
  /** Messages created before `cutoff` whose trace still carries evidence, oldest first. */
  expired(cutoffIso: string, limit: number): PromiseLike<{ data: ExpiredRow[] | null; error: { message: string } | null }>;
  /** Replace one message's trace. */
  update(id: string, trace: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }>;
}

export type PurgeResult = {
  ok: boolean;
  cutoff: string;
  purged: number;
  /** 'none' = drained; 'more' = the run stopped at its batch limit with expired evidence left; 'unknown' = it failed. */
  remaining: 'none' | 'more' | 'unknown';
  dry_run: boolean;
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
    if (r.error) return { ok: false, cutoff, purged: 0, remaining: 'unknown', dry_run: true, error: `read: ${r.error.message.slice(0, 160)}` };
    const n = (r.data ?? []).length;
    return { ok: true, cutoff, purged: 0, remaining: n === 0 ? 'none' : 'more', dry_run: true, would_purge: n };
  }
  let purged = 0;
  for (let i = 0; i < maxBatches; i++) {
    const r = await db.expired(cutoff, batch);
    if (r.error) return { ok: false, cutoff, purged, remaining: 'unknown', dry_run: false, error: `read: ${r.error.message.slice(0, 160)}` };
    const rows = r.data ?? [];
    for (const row of rows) {
      if (clock() >= deadline) return { ok: true, cutoff, purged, remaining: 'more', dry_run: false };
      const u = await db.update(row.id, withoutEvidence(row.trace ?? {}, at));
      if (u.error) return { ok: false, cutoff, purged, remaining: 'unknown', dry_run: false, error: `write ${row.id}: ${u.error.message.slice(0, 160)}` };
      purged++;
    }
    if (rows.length < batch) return { ok: true, cutoff, purged, remaining: 'none', dry_run: false };
  }
  return { ok: true, cutoff, purged, remaining: 'more', dry_run: false };
}
