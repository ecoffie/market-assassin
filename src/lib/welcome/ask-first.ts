/**
 * The first choice on /welcome (Eric, 2026-12-26): ask Mindy a question, not open the Map. The card goes to Mindy chat
 * with this sentence already in the box, unsent; the customer chooses to send it. The Map stays the next card and
 * company setup stays optional. The post-signup resolver is unchanged: an account with no other destination still
 * arrives at /welcome.
 *
 * The question is a DRAFT handed over in sessionStorage (same tab: /welcome → /app). It fills the composer once and is
 * never sent for the customer. Distinct from `mindy_chat_seed`, which the voice modal uses and which auto-SENDS.
 */

/** The sentence on the card and in the box. */
export const ASK_FIRST_QUESTION = 'What can I bid on right now?';

/** Where the card goes: Mindy chat. */
export const ASK_FIRST_HREF = '/app?panel=chat';

/** sessionStorage key for the composer draft. */
export const CHAT_DRAFT_KEY = 'mindy_chat_draft';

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
