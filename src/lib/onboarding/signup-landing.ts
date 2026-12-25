/**
 * Where a finished signup lands (Eric, 2026-12-24): on Mindy chat with one question already in the box, built from
 * the NAICS the customer just saved, not on the homepage and its map-first guide (first-run-guide.ts). An explicit,
 * safe `next` still wins (the onboarding page decides that with safeNext).
 *
 * The question is a DRAFT: it fills the composer and is never sent for the customer. A trial account has Pro, so
 * sending it gets an answer; a free account still meets the chat's own lock, which is correct.
 *
 * Billing is untouched by this path: no plan, price or trial length is read or changed here.
 */

import { safeNext } from '@/lib/mindy/safe-next';

/** The default destination of both onboarding completion paths. */
export const SIGNUP_LANDING_PATH = '/app?panel=chat';

/** sessionStorage key for the composer draft (same tab: onboarding → /app). Distinct from `mindy_chat_seed`, which auto-SENDS. */
export const CHAT_DRAFT_KEY = 'mindy_chat_draft';

/** At most this many codes are named in the question; the rest are counted. */
const MAX_CODES_NAMED = 3;

/** "What can I bid on right now?" built from the NAICS just saved (well-formed 2–6 digit codes only, de-duplicated). */
export function firstQuestion(naics: readonly unknown[] | null | undefined): string {
  const codes = [...new Set((naics ?? [])
    .map((c) => String(c ?? '').trim())
    .filter((c) => /^\d{2,6}$/.test(c)))];
  if (codes.length === 0) return 'What can I bid on right now?';
  const named = codes.slice(0, MAX_CODES_NAMED);
  const rest = codes.length - named.length;
  const list = named.length === 1 ? named[0]
    : `${named.slice(0, -1).join(', ')} and ${named[named.length - 1]}`;
  return `What can I bid on right now under NAICS ${list}${rest > 0 ? ` (and ${rest} more of my codes)` : ''}?`;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Leave the draft for the chat composer. Storage may be unavailable (private mode): then the box is simply empty. */
export function stashChatDraft(storage: StorageLike | null | undefined, text: string): void {
  try { if (text.trim()) storage?.setItem(CHAT_DRAFT_KEY, text.trim()); } catch { /* unavailable */ }
}

/** Read the draft once and remove it, so a reload or a later visit never refills the box. */
export function takeChatDraft(storage: StorageLike | null | undefined): string | null {
  try {
    const v = storage?.getItem(CHAT_DRAFT_KEY) ?? null;
    if (v !== null) storage?.removeItem(CHAT_DRAFT_KEY);
    return v && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Both onboarding completion paths end here. An explicit, safe `next` wins; otherwise the signup lands on Mindy chat
 * with the question built from the NAICS just saved left in the box. The draft is stashed only for that landing, so a
 * signup that goes elsewhere never finds a stale question in chat later.
 */
export function landOnFirstQuestion(rawNext: string | null, savedNaics: readonly unknown[], storage: StorageLike | null | undefined): string {
  const to = safeNext(rawNext, SIGNUP_LANDING_PATH);
  if (to === SIGNUP_LANDING_PATH) stashChatDraft(storage, firstQuestion(savedNaics));
  return to;
}
