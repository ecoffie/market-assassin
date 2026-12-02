/**
 * Who may record owner approval from Orbital. The shared admin password and the writer token are never enough:
 * the route rejects those headers before it looks at a session. The session is a Supabase access token whose email
 * is in ORBITAL_OWNER_EMAILS.
 *
 * MFA: Supabase puts `aal` on the access-token JWT (`aal1` until an authenticator factor is completed, then `aal2`).
 * getUser() does not return that claim, so the route reads it from the token payload after getUser has accepted the
 * token. aal2 is required whenever the claim is present. A token with no `aal` claim cannot prove MFA, so it is refused.
 * The app's email-code session (x-mi-session) is a different system and is not accepted here.
 */

export function orbitalOwnerEmails(raw = process.env.ORBITAL_OWNER_EMAILS): Set<string> {
  return new Set((raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

/** `aal` from a Supabase access token payload. The signature is checked by getUser before this is called. */
export function aalFromAccessToken(token: string): string | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { aal?: unknown };
    return typeof json.aal === 'string' ? json.aal : null;
  } catch {
    return null;
  }
}

export function ownerMfaOk(aal: string | null): { ok: true } | { ok: false; reason: string } {
  if (aal === 'aal2') return { ok: true };
  if (aal === 'aal1') return { ok: false, reason: 'This Supabase session is aal1. Owner approval requires MFA (aal2).' };
  return { ok: false, reason: 'This access token has no aal claim, so MFA cannot be confirmed.' };
}
