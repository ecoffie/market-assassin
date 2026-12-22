/**
 * Pull a SAM.gov notice id out of what a user pasted into an opportunity search box.
 *
 * Accepts the common SAM.gov opportunity link forms
 *   https://sam.gov/opp/<noticeId>/view
 *   https://sam.gov/workspace/contract/opp/<noticeId>/view
 * (with or without scheme / www / query / hash) and a bare notice id. Returns the normalized
 * 32-hex notice id, or null for anything else, so ordinary keyword search is unchanged.
 * Pure string parsing: no network call. Id validation reuses the known-ID resolver's rules.
 */
import { isNoticeUuid, normalizeNoticeUuid } from '@/lib/sam/resolve-solicitation';

const SAM_LINK = /^(?:https?:\/\/)?(?:www\.)?sam\.gov\/(?:[^?#\s]*\/)?opp\/([A-Za-z0-9-]+)(?:[/?#]|$)/i;

export function noticeIdFromSamLink(raw: string | null | undefined): string | null {
  const t = String(raw || '').trim();
  if (!t) return null;
  if (isNoticeUuid(t)) return normalizeNoticeUuid(t);
  const m = SAM_LINK.exec(t);
  if (!m || !isNoticeUuid(m[1])) return null;
  return normalizeNoticeUuid(m[1]);
}
