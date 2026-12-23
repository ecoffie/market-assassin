/**
 * "A newer amendment exists" disclosure for an exact-notice lookup (#3279).
 *
 * #1557: a notice UUID (or its SAM.gov link) typed by the user resolves to THAT exact record — never silently swapped
 * for the current amendment, so pursuits keep their notice_id. But returning an old version alone shows a stale
 * deadline with no hint that anything newer exists. This module adds a DISCLOSURE only: it resolves the record's
 * solicitation_number family (cache-first, our DB — no live SAM call) and reports the newer version alongside.
 *
 * Shared by MCP `lookup_solicitation` (src/lib/sam/lookup-solicitation.ts) and the app's pasted-link search
 * (src/app/api/mi-dashboard/route.ts) so both surfaces say the same thing (rule 9).
 */
import type { NoticeTextStatus } from '@/lib/sam/notice-text-status';
import { resolveCanonicalSolicitation, type CanonicalSolicitation, type SolicitationStatus } from './resolve-solicitation';

export interface NewerVersion {
  notice_id: string;
  posted_date: string | null;
  response_deadline: string | null;
  status: SolicitationStatus;
  latest_amendment: string | null;
  /** Versions of this solicitation number in the family, and whether their deadlines disagree. */
  family_version_count: number;
  family_deadline_conflict: boolean;
  /** What the newer version's own text says, when it withdraws or restricts the solicitation (notice-text-status.ts). */
  notice_text?: NoticeTextStatus;
}

/** The exact record a user looked up: only what the decision needs. */
export interface ExactNotice {
  notice_id: string;
  solicitation_number: string | null;
  posted_date: string | null;
}

/**
 * Pure decision. Returns the newer version when the family's current version is a DIFFERENT notice posted AFTER the
 * exact record. Equal or earlier posting, or an unknown date on either side with the same notice, means no claim.
 * When either posting date is unknown, it still discloses (the family resolver picked it as current truth) — but never
 * when the family's current notice IS the exact record.
 */
export function newerVersionFrom(exact: ExactNotice, family: CanonicalSolicitation | null): NewerVersion | null {
  if (!family) return null;
  if (!exact.solicitation_number || !exact.solicitation_number.trim()) return null;
  if (family.notice.notice_id === exact.notice_id) return null;
  const a = exact.posted_date ? Date.parse(exact.posted_date) : NaN;
  const b = family.notice.posted_date ? Date.parse(family.notice.posted_date) : NaN;
  // The canonical version wins ties on posted_date by notice_id (selectCanonicalVersion), so an equal timestamp with a
  // different notice_id is still the later version and its text decides (Codex round 8 on #3607).
  if (Number.isFinite(a) && Number.isFinite(b) && b < a) return null;
  return {
    notice_id: family.notice.notice_id,
    posted_date: family.notice.posted_date,
    response_deadline: family.response_deadline,
    status: family.status,
    latest_amendment: family.amendment,
    family_version_count: family.version_count,
    family_deadline_conflict: family.deadline_conflict,
    // Always the newest version's own reading: it replaces the older record's, adverse or not (Codex on #3607).
    ...(family.notice_text ? { notice_text: family.notice_text } : {}),
  };
}

/**
 * Resolve the family by solicitation_number and decide, saying whether the read succeeded: a failed family read is
 * "not checked", never "no newer version" (Codex round 9 on #3607). Never throws.
 */
export async function findNewerVersionChecked(
  exact: ExactNotice,
  opts: Parameters<typeof resolveCanonicalSolicitation>[1],
): Promise<{ newer: NewerVersion | null; checked: boolean }> {
  const sol = exact.solicitation_number?.trim();
  if (!sol) return { newer: null, checked: true };
  try {
    return { newer: newerVersionFrom(exact, await resolveCanonicalSolicitation(sol, opts)), checked: true };
  } catch (err) {
    console.warn('[newer-version] family read failed:', err instanceof Error ? err.message : err);
    return { newer: null, checked: false };
  }
}

/** Resolve the family by solicitation_number and decide. Never throws: a failed family read means no disclosure. */
export async function findNewerVersion(
  exact: ExactNotice,
  opts: Parameters<typeof resolveCanonicalSolicitation>[1],
): Promise<NewerVersion | null> {
  return (await findNewerVersionChecked(exact, opts)).newer;
}

/** Plain-English disclosure, the same wording on every surface. */
export function newerVersionNote(v: NewerVersion): string {
  const posted = v.posted_date ? v.posted_date.slice(0, 10) : 'a later date';
  const deadline = v.response_deadline ? `its response deadline is ${v.response_deadline.slice(0, 10)}` : 'its deadline is not stated';
  return `This is an older version of this solicitation. A newer amendment was posted on ${posted}; ${deadline}.`;
}
