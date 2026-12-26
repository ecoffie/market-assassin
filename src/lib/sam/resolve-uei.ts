/**
 * UEI RESOLUTION from Mindy's copy of SAM.gov (`sam_entities`). Postgres only: no live SAM call on a request.
 *
 *   found       the copy holds the company; `asOf` dates the row (synced_at)
 *   not_found   the copy was read and does not hold it: "not in the copy as of <asOf>", never "not registered".
 *               The UEI is saved for the next ingest.
 *   malformed   the string cannot be a UEI (12 alphanumerics), a CLIENT fact, knowable without asking anyone
 *   unavailable the copy could not be read. NOT "invalid", NOT "not found".
 */
import type { SAMEntity } from './entity-api';
import { lookupLocalEntityByUEI, notInSamCopy, samCopyDate } from './entity-local-fallback';
import { saveMissedKey } from '@/lib/coverage/log-gap';

export type UeiResolution = 'found' | 'not_found' | 'malformed' | 'unavailable';

export interface ResolvedUei {
  resolution: UeiResolution;
  entity: SAMEntity | null;
  /** found: when this row was last loaded. not_found: when the copy was last loaded. Null = unknown. */
  asOf: string | null;
  /** Operator-facing reason. Never rendered as the user's answer. */
  detail: string | null;
}

/** A UEI is exactly 12 alphanumerics. SAM excludes I and O to avoid 1/0 confusion, but we
 *  deliberately do NOT enforce that: rejecting a real UEI is far worse than accepting a
 *  fake one, and existence is settled by lookup, not by our guess at their alphabet. */
export const UEI_PATTERN = /^[A-Za-z0-9]{12}$/;

export function isWellFormedUei(raw: string | null | undefined): boolean {
  return UEI_PATTERN.test(String(raw || '').trim());
}

export async function resolveUei(rawUei: string | null | undefined): Promise<ResolvedUei> {
  const uei = String(rawUei || '').trim().toUpperCase();
  const none = { entity: null, asOf: null };
  if (!uei) return { ...none, resolution: 'malformed', detail: 'no UEI supplied' };
  if (!isWellFormedUei(uei)) {
    return { ...none, resolution: 'malformed', detail: `a UEI is 12 alphanumeric characters; got ${uei.length}` };
  }
  try {
    const looked = await lookupLocalEntityByUEI(uei);
    if (looked.status === 'found') return { resolution: 'found', entity: looked.hit.entity, asOf: looked.hit.asOf, detail: null };
    if (looked.status === 'unavailable') return { ...none, resolution: 'unavailable', detail: looked.detail };
    void saveMissedKey('entity', uei, 'app');
    return { resolution: 'not_found', entity: null, asOf: await samCopyDate(), detail: 'not in sam_entities' };
  } catch (err) {
    const detail = err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160);
    console.error('[resolveUei] sam_entities unreadable', detail);
    return { ...none, resolution: 'unavailable', detail };
  }
}

/** The user-facing sentence. Never says "invalid" or "not registered" for something the copy cannot settle. */
export function ueiMessage(r: ResolvedUei): string {
  switch (r.resolution) {
    case 'found':
      return `Found${r.asOf ? ` (SAM.gov record as of ${r.asOf.slice(0, 10)})` : ''}.`;
    case 'malformed':
      return 'That does not look like a UEI — it should be 12 letters and numbers.';
    case 'not_found':
      return `${notInSamCopy(r.asOf)} A newer registration may not show yet. Check the UEI.`;
    case 'unavailable':
      // The critical wording: our problem, described as ours.
      return 'We could not read our company records just now, so we cannot confirm this UEI yet. This is a problem on our side, not a problem with your registration. Please try again shortly.';
  }
}
