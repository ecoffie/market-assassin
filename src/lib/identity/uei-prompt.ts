/**
 * UEI capture at the first useful moment (Agent 4, 2026-11-29; Applied Compute plan, Eric-approved).
 *
 * The outcome loop can say "awarded to someone else" or "cancelled" for any pursuit, but "you won" only when the
 * owner's user_identity_profile.uei is set (81 of 674 pursuit owners had one). UEI is NEVER asked at signup; an
 * inline, dismissible prompt appears where it pays off: after the first Market Map and on a pursuit's outcome.
 *
 * Pure rules shared by the route and the component, so both agree and both are unit-tested.
 */

/** A UEI is 12 alphanumerics (same rule as src/lib/sam/resolve-uei.ts, which deliberately accepts I/O). */
export const UEI_FORMAT = /^[A-Za-z0-9]{12}$/;

export function normalizeUei(raw: unknown): string {
  return String(raw ?? '').replace(/[\s-]/g, '').toUpperCase();
}

export function ueiFormatError(raw: unknown): string | null {
  const u = normalizeUei(raw);
  if (!u) return 'Enter your 12-character UEI.';
  if (!UEI_FORMAT.test(u)) return `A UEI is 12 letters and numbers; that one has ${u.length}.`;
  return null;
}

/** A UEI Mindy's copy does not hold: what was checked, never "not registered". */
export function notInCopy(asOf: string | null | undefined): string {
  return `Not in the copy of SAM.gov as of ${asOf ? asOf.slice(0, 10) : 'an unknown date'}.`;
}

/** Dismissal memory: ask at most twice. After the first dismissal, ask once more after this many days. */
export const UEI_PROMPT_REASK_DAYS = 7;
export const UEI_PROMPT_MAX_DISMISSALS = 2;

export interface UeiPromptMemory {
  dismissals: number;
  lastDismissedAt: number | null;
}

export const EMPTY_MEMORY: UeiPromptMemory = { dismissals: 0, lastDismissedAt: null };

export function memoryKey(email: string): string {
  return `mindy_uei_prompt:${email.toLowerCase().trim()}`;
}

export function parseMemory(raw: string | null): UeiPromptMemory {
  if (!raw) return EMPTY_MEMORY;
  try {
    const j = JSON.parse(raw) as Partial<UeiPromptMemory>;
    const dismissals = Number.isFinite(j.dismissals) ? Math.max(0, Math.floor(Number(j.dismissals))) : 0;
    const lastDismissedAt = Number.isFinite(j.lastDismissedAt) ? Number(j.lastDismissedAt) : null;
    return { dismissals, lastDismissedAt };
  } catch {
    return EMPTY_MEMORY;
  }
}

export function recordDismissal(m: UeiPromptMemory, now: number): UeiPromptMemory {
  return { dismissals: m.dismissals + 1, lastDismissedAt: now };
}

/** Whether the prompt may show, given what the server said and what this browser remembers. */
export function shouldShowUeiPrompt(input: {
  hasUei: boolean | null;
  asClient: boolean;
  memory: UeiPromptMemory;
  now: number;
}): boolean {
  if (input.hasUei !== false) return false; // unknown (still loading / failed) or already set: never ask
  if (input.asClient) return false; // Coach Mode: the save would land on the client's Vault
  const { dismissals, lastDismissedAt } = input.memory;
  if (dismissals <= 0) return true;
  if (dismissals >= UEI_PROMPT_MAX_DISMISSALS) return false;
  if (lastDismissedAt == null) return true;
  return input.now - lastDismissedAt >= UEI_PROMPT_REASK_DAYS * 24 * 60 * 60 * 1000;
}
