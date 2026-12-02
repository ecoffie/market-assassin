/**
 * OBS-001 (small-business participation) denominator: the ONE definition every OBS-001 consumer imports (2026-11-30).
 *
 * v1.0 counted every row with active = true. Two problems, measured by Release Bay on 2026-11-30:
 *  1. "active" is inflated. Stale cleanup only REPORTS since 2026-11-09 unless SAM_STALE_CLEANUP=apply (an Eric
 *     decision, not flipped here), so notices SAM has closed stay active in our mirror: 54,202 active now vs 36,506 on
 *     2026-09-22.
 *  2. It counted every notice type (sources sought, special notices, award notices…), not just solicitations.
 *
 * v1.1 denominator = active, notice type is a solicitation (Solicitation or Combined Synopsis/Solicitation, the same
 * BIDDABLE set as /api/admin/set-aside-stats), and NOT a row the stale cleanup would deactivate. The stale rule is the
 * cron's own (src/lib/sam/sync-upsert.ts staleCleanupOrFilters): not re-synced for 7 days AND deadline over (or absent)
 * AND archive date over (or absent). This only EXCLUDES those rows from the count; it never deactivates anything.
 */

import { staleRowStillLive } from '@/lib/sam/sync-upsert';

export const OBS001_NOTICE_TYPES = ['Solicitation', 'Combined Synopsis/Solicitation'] as const;
export const STALE_AFTER_DAYS = 7;

/**
 * PostgREST `or` filter that keeps a row unless the stale cleanup would deactivate it. It's the negation of
 * (synced_at < cutoff AND deadline over-or-null AND archive over-or-null):
 * synced_at null or recent, OR a deadline still in the future, OR an archive date still in the future.
 */
export function notStaleOrFilter(now: Date): string {
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - STALE_AFTER_DAYS * 86_400_000).toISOString();
  return `synced_at.is.null,synced_at.gte."${cutoff}",response_deadline.gte."${nowIso}",archive_date.gte."${nowIso}"`;
}

/** Narrow a sam_opportunities query to the OBS-001 v1.1 denominator. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyObs001Denominator<Q extends { eq: any; in: any; or: any }>(q: Q, now: Date): Q {
  return q.eq('active', true).in('notice_type', [...OBS001_NOTICE_TYPES]).or(notStaleOrFilter(now));
}

/** The same rule as a row predicate, for tests and for in-memory checks. */
export function isInObs001Denominator(
  r: { active: boolean | null; notice_type: string | null; synced_at: string | null; response_deadline: string | null; archive_date: string | null },
  now: Date,
): boolean {
  if (r.active !== true) return false;
  if (!(OBS001_NOTICE_TYPES as readonly string[]).includes(String(r.notice_type ?? ''))) return false;
  if (r.synced_at == null || Date.parse(r.synced_at) >= now.getTime() - STALE_AFTER_DAYS * 86_400_000) return true;
  return staleRowStillLive(r, now); // the cron's own "still live" rule
}
