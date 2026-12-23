/**
 * Preview-only email sign-in (Eric, 2026-12-23: "run our test cases in Mindy").
 *
 * On a Vercel preview, the emailed sign-in link used to land on getmindy.ai: the link's return address is
 * getMagicLinkRedirectUrl() (production unless an env override is set), and the auth provider sends any return address
 * it does not allow back to its Site URL. So a tester could not sign in to the Ask Mindy screen of a preview.
 *
 * On a preview only, the email instead links to this deployment's own page /app/auth/preview-link with the link's
 * one-time token hash. That page finishes the sign-in in the browser (verifyOtp), so no redirect is involved.
 *
 * The origin comes ONLY from Vercel's own system variables, never from the request's Host header: a forged Host
 * would otherwise put the one-time token in a link to someone else's site. Production (and anything that is not a
 * Vercel preview on vercel.app) gets null, which keeps the existing link unchanged.
 */
type Env = Record<string, string | undefined>;

const VERCEL_HOST = /^[a-z0-9-]+\.vercel\.app$/;

export function previewSignInOrigin(env: Env = process.env): string | null {
  if (env.VERCEL_ENV !== 'preview') return null;
  for (const raw of [env.VERCEL_BRANCH_URL, env.VERCEL_URL]) {
    const host = (raw || '').trim().toLowerCase();
    if (VERCEL_HOST.test(host)) return `https://${host}`;
  }
  return null;
}

export const PREVIEW_SIGNIN_PATH = '/app/auth/preview-link';

export function previewSignInUrl(origin: string, hashedToken: string): string {
  const url = new URL(PREVIEW_SIGNIN_PATH, origin);
  url.searchParams.set('token_hash', hashedToken);
  url.searchParams.set('type', 'magiclink');
  return url.toString();
}

/** The page answers only on a preview. */
export function previewSignInPageEnabled(env: Env = process.env): boolean {
  return env.VERCEL_ENV === 'preview';
}
