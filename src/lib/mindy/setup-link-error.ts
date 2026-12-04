/**
 * Read a failed Supabase email-link redirect on /app/setup-password.
 *
 * The setup email links to Supabase `/auth/v1/verify` (an admin `generateLink`, implicit flow).
 * When the one-time token is expired or already spent, Supabase still redirects to our page, but
 * with `#error=access_denied&error_code=otp_expired&error_description=...` instead of
 * `#access_token=...`. The page used to ignore that and show "Loading your setup session"
 * forever (customer report 2026-12-03, Pro trial buyer: "Can't sign in or set up account").
 *
 * A spent token is common, not exotic: each link works ONCE, and corporate mail scanners
 * (e.g. Microsoft Defender Safe Links) open links to check them, which uses the token up before
 * the person clicks. So the copy names that cause and the page offers ways in that do not
 * depend on the old link.
 *
 * Supabase puts the error in the hash (implicit flow) or the query string (PKCE / some
 * redirects), so both are read. Returns null when the URL carries no error.
 */
export const SETUP_LINK_EXPIRED_MESSAGE =
  'This setup link has expired or has already been used. Each link works only once, and some company email systems open links to scan them, which uses them up.';

export const SETUP_SESSION_TIMEOUT_MESSAGE =
  'We could not open your setup session. The link may have expired or already been used.';

function readParams(raw: string, prefix: '#' | '?'): URLSearchParams | null {
  if (!raw || !raw.startsWith(prefix)) return null;
  return new URLSearchParams(raw.slice(1));
}

export function setupLinkErrorFromUrl(hash: string, search: string): string | null {
  for (const params of [readParams(hash, '#'), readParams(search, '?')]) {
    if (!params) continue;
    const error = params.get('error');
    const code = params.get('error_code');
    const description = params.get('error_description');
    if (!error && !code && !description) continue;
    // otp_expired covers both "expired" and "already used" — Supabase does not distinguish.
    if (code === 'otp_expired' || /expired|invalid/i.test(description || '')) {
      return SETUP_LINK_EXPIRED_MESSAGE;
    }
    const detail = (description || error || code || '').replace(/\+/g, ' ').trim();
    return detail
      ? `This setup link did not work (${detail}).`
      : 'This setup link did not work.';
  }
  return null;
}
