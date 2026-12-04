/**
 * Whether getmindy.ai is serving main. Unknown is not a mismatch. A young main tip that
 * production does not contain yet is a deploy still building, not a mismatch.
 */
export const DEPLOY_GRACE_MS = 20 * 60_000;

export type ServeResult = 'match' | 'mismatch' | 'unknown' | 'deferred' | 'firewall';

export function serveVerdict(servingSha: string | null, containsMain: boolean, mainAgeMs: number, firewall = false): ServeResult {
  if (firewall) return 'firewall';
  if (!servingSha) return 'unknown';
  if (containsMain) return 'match';
  if (Number.isFinite(mainAgeMs) && mainAgeMs >= 0 && mainAgeMs < DEPLOY_GRACE_MS) return 'deferred';
  return 'mismatch';
}
