/**
 * The DoD announcement checks, time-boxed the same way for the app's /api/app/award-detail and MCP get_award_detail
 * (rule 9). A check that runs past DOD_CHECK_TIMEOUT_MS reads as `unavailable` (callers never cache that), never as
 * "nothing announced" and never as a platform timeout. The box's signal is handed to the source, so the database
 * queries are cancelled when it runs out instead of running on in the background.
 */
import { withTimeout } from '@/lib/usaspending/with-timeout';
import { ANNOUNCED_SOURCE_TAG, resolveAnnouncedForContract, type AnnouncedResolution, type DodAwardsSource } from './lookup';
import { announcementForAward, isDefenseAward, type AwardAnnouncement, type OfficialAwardFields } from './award-fill';

export const DOD_CHECK_TIMEOUT_MS = 2_500;

/** Builds the source for one check; receives the time box's signal. */
export type DodSourceFor = (signal: AbortSignal) => DodAwardsSource | null;

const errText = (err: unknown) => (err as Error)?.message || String(err);

/** resolveAnnouncedForContract within the time box. Never throws: a timeout or error is an `unavailable` resolution. */
export async function timedResolveAnnounced(sourceFor: DodSourceFor, piid: string, ms = DOD_CHECK_TIMEOUT_MS): Promise<AnnouncedResolution> {
  try {
    return await withTimeout(ms, (signal) => resolveAnnouncedForContract(sourceFor(signal), piid));
  } catch (err) {
    return {
      check: 'unavailable', announced: null, related: [], result_state: 'unavailable', unavailable_reason: errText(err),
      incomplete_reason: 'No award record was found, but the announced Defense awards could not be checked.',
    };
  }
}

/**
 * announcementForAward within the time box. Never throws: on a timeout or error, a Defense award (or one that cannot be
 * classified) reports the check `unavailable`; any other award is `not_applicable`.
 */
export async function timedAnnouncementForAward(
  sourceFor: DodSourceFor,
  award: OfficialAwardFields,
  piid: string | null | undefined,
  ms = DOD_CHECK_TIMEOUT_MS,
): Promise<AwardAnnouncement> {
  try {
    return await withTimeout(ms, (signal) => announcementForAward(sourceFor(signal), award, piid));
  } catch (err) {
    console.error('[award-detail] DoD announcement check failed:', errText(err));
    let defense = true;
    try { defense = isDefenseAward(award); } catch { /* unclassifiable: treat as Defense so the failure is shown */ }
    return defense
      ? { check: 'unavailable', matched: null, fields: [], related: [], note: 'The DoD contract announcements could not be checked right now.', source: ANNOUNCED_SOURCE_TAG }
      : { check: 'not_applicable', matched: null, fields: [], related: [], source: ANNOUNCED_SOURCE_TAG };
  }
}
