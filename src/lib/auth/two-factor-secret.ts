/**
 * The ONE signing secret for Mindy sign-in material: MI session tokens, 2FA code hashes and
 * change-email token hashes. TWO_FACTOR_SECRET only (set in Production + Preview).
 *
 * There is deliberately NO fallback: not ADMIN_PASSWORD (password-grade; users receive the
 * resulting tokens/hashes, so it would be offline-guessable), not SUPABASE_SERVICE_ROLE_KEY,
 * and never a literal such as 'mindy-2fa' / 'mindy-change-email' — a secret written in this
 * public repo lets anyone forge sign-in material (Reviewer B on #3024; Release Bay HIGH task,
 * 2026-12-05). Missing secret ⇒ callers FAIL CLOSED: nothing is issued, everything is rejected.
 */
export function twoFactorSecret(): string | null {
  const s = process.env.TWO_FACTOR_SECRET;
  return s && s.trim() ? s : null;
}

/** Message for a 503 when the secret is missing (no internals leaked). */
export const SIGN_IN_UNAVAILABLE = 'Sign-in is temporarily unavailable. Please try again shortly.';
