/**
 * Estimate how many sam_opportunities rows were WRONGLY closed as "checked, empty" (2026-11-29).
 *
 * Before #2769, backfill-descriptions stamped description='' + description_checked_at on ANY non-key fetch failure
 * (timeout, 5xx, network), so a transient failure became a permanent empty description. About 31.5K rows carried that
 * stamp on 2026-11-29 (22,318 inactive, ~9.15K active); the script counts the live population each run. A random sample is re-fetched read-only and each row is classified:
 *   text          SAM now returns a body → the row was wrongly closed (recoverable)
 *   empty         SAM returns an empty body → correctly closed
 *   permanent     a permanent 4xx (404/410/400/422…) → correctly closed
 *   unknown       timeout / 5xx / network / key problem → cannot tell (never counted as either)
 * The estimate extrapolates the `text` share to the stratum population, with a 95% Wilson interval. No writes.
 */
import { classifyDescriptionFailure } from './notice-description';

export type SampleClass = 'text' | 'empty' | 'permanent' | 'unknown';

export function classifyFetch(outcome: { text?: string; error?: string }): SampleClass {
  if (outcome.error != null) {
    if (/\bnoticedesc\s*(401|403|429)\b/i.test(outcome.error)) return 'unknown';
    return classifyDescriptionFailure(outcome.error) === 'not_found' ? 'permanent' : 'unknown';
  }
  return (outcome.text ?? '').trim() ? 'text' : 'empty';
}

/**
 * Why an `unknown` could not be determined. The split matters: key/quota rejections (401/403/429) say nothing about the
 * notice and mean the run should be repeated on a fresh quota day, while timeouts and 5xx are about SAM itself.
 *   row_read      our own DB read of the sampled row failed (no SAM call was made)
 *   key_401 / key_403 / quota_429   the key was rejected or throttled
 *   timeout       the request timed out (client abort or HTTP 408)
 *   http_5xx      SAM returned a server error
 *   network       the request never got an HTTP response (DNS, reset, "fetch failed")
 *   other         anything else (kept visible rather than folded into a class)
 */
export type UnknownReason = 'row_read' | 'key_401' | 'key_403' | 'quota_429' | 'timeout' | 'http_5xx' | 'network' | 'other';
export const UNKNOWN_REASONS: readonly UnknownReason[] = ['row_read', 'key_401', 'key_403', 'quota_429', 'timeout', 'http_5xx', 'network', 'other'];

/** The reason for an error that classifyFetch called `unknown`. Callers pass `{ rowRead: true }` for a failed DB read. */
export function unknownReason(outcome: { error?: string; errorName?: string; rowRead?: boolean }): UnknownReason {
  if (outcome.rowRead) return 'row_read';
  const msg = String(outcome.error ?? '');
  const status = /\bnoticedesc\s*(\d{3})\b/i.exec(msg)?.[1];
  if (status === '401') return 'key_401';
  if (status === '403') return 'key_403';
  if (status === '429') return 'quota_429';
  if (status === '408') return 'timeout';
  if (status?.startsWith('5')) return 'http_5xx';
  if (outcome.errorName === 'TimeoutError' || outcome.errorName === 'AbortError' || /timeout|timed out|aborted/i.test(msg)) return 'timeout';
  if (!status && /fetch failed|network|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket/i.test(msg)) return 'network';
  return 'other';
}

/** 95% Wilson score interval for k successes in n trials. */
export function wilson(k: number, n: number, z = 1.96): { low: number; high: number } {
  if (n === 0) return { low: 0, high: 1 };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { low: Math.max(0, (c - m) / d), high: Math.min(1, (c + m) / d) };
}

export interface StratumEstimate {
  stratum: string;
  population: number;
  sampled: number;
  counts: Record<SampleClass, number>;
  /** Share of DETERMINED rows (text+empty+permanent) that have text; unknowns are excluded, never guessed. */
  textShare: number | null;
  /**
   * Share of the sample that could not be determined. Unknowns may not be missing at random (a notice that times out may
   * be more likely to have a large body), so read the estimate next to this: a high share weakens it.
   */
  unknownShare: number;
  estimatedWronglyClosed: { point: number; low: number; high: number } | null;
}

export function estimateStratum(stratum: string, population: number, classes: SampleClass[]): StratumEstimate {
  const counts: Record<SampleClass, number> = { text: 0, empty: 0, permanent: 0, unknown: 0 };
  for (const c of classes) counts[c]++;
  const determined = counts.text + counts.empty + counts.permanent;
  const unknownShare = classes.length ? counts.unknown / classes.length : 0;
  if (!determined) return { stratum, population, sampled: classes.length, counts, textShare: null, unknownShare, estimatedWronglyClosed: null };
  const share = counts.text / determined;
  const ci = wilson(counts.text, determined);
  return {
    stratum, population, sampled: classes.length, counts, textShare: share, unknownShare,
    estimatedWronglyClosed: { point: Math.round(share * population), low: Math.round(ci.low * population), high: Math.round(ci.high * population) },
  };
}

/** Above this share of key/quota unknowns (401/403/429) the run measured our quota, not SAM: no estimate is printed. */
export const MAX_KEY_OR_QUOTA_SHARE = 0.5;

export interface StratumReport extends StratumEstimate {
  unknownBy: Record<UnknownReason, number>;
  samCalls: number;
  keyOrQuotaShare: number;
  /** false when keyOrQuotaShare > MAX_KEY_OR_QUOTA_SHARE; estimatedWronglyClosed and textShare are then null. */
  estimateUsable: boolean;
}

/** Attach the unknown breakdown and refuse the estimate when a quota-starved run cannot support it. */
export function withUsability(e: StratumEstimate, unknownBy: Record<UnknownReason, number>, samCalls: number): StratumReport {
  const keyOrQuota = unknownBy.key_401 + unknownBy.key_403 + unknownBy.quota_429;
  const keyOrQuotaShare = e.sampled ? keyOrQuota / e.sampled : 0;
  const estimateUsable = keyOrQuotaShare <= MAX_KEY_OR_QUOTA_SHARE && e.estimatedWronglyClosed != null;
  return {
    ...e,
    ...(keyOrQuotaShare > MAX_KEY_OR_QUOTA_SHARE ? { textShare: null, estimatedWronglyClosed: null } : {}),
    unknownBy, samCalls, keyOrQuotaShare, estimateUsable,
  };
}
