/**
 * Estimate how many sam_opportunities rows were WRONGLY closed as "checked, empty" (2026-11-29).
 *
 * Before #2769, backfill-descriptions stamped description='' + description_checked_at on ANY non-key fetch failure
 * (timeout, 5xx, network), so a transient failure became a permanent empty description. 31,469 rows carry that stamp
 * (22,318 inactive, 9,151 active). A random sample is re-fetched read-only and each row is classified:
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
