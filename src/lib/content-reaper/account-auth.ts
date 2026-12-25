/**
 * Account identity for the Content Reaper saved-posts and profile APIs.
 *
 * These routes work on the signed-in Mindy account: the session decides whose posts and profile are used, the
 * same way the AI helper routes (ai-route-auth.ts) and /api/generate already do. An `email` in the query or body
 * is only a cross-check. The page sends it, and a value for another account gets a clear message instead of an
 * empty list.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { getVerifiedIdentity } from '@/lib/api-auth';
import { CONTENT_AI_SIGN_IN_PATH } from './ai-route-auth';

export type ContentAccountAuth =
  | { ok: true; email: string }
  | { ok: false; response: NextResponse };

/** The account this request is signed in to, or the 401 to return. Call it before reading the body. */
export async function authorizeContentAccount(
  request: NextRequest,
  headers: Record<string, string> = {},
): Promise<ContentAccountAuth> {
  const identity = await getVerifiedIdentity(request, null).catch(() => null);
  if (identity) return { ok: true, email: identity.email };
  return {
    ok: false,
    response: NextResponse.json(
      {
        success: false,
        error: 'Sign in to Mindy to use your saved posts and profile',
        code: 'sign_in_required',
        auth_required: true,
        signInUrl: CONTENT_AI_SIGN_IN_PATH,
      },
      { status: 401, headers },
    ),
  };
}

/** The 401 to return when the request names a different account from the signed-in one; otherwise null. */
export function otherAccountResponse(
  signedInEmail: string,
  requestedEmail: unknown,
  headers: Record<string, string> = {},
): NextResponse | null {
  if (requestedEmail === undefined || requestedEmail === null || requestedEmail === '') return null;
  if (typeof requestedEmail === 'string' && requestedEmail.trim().toLowerCase() === signedInEmail) return null;
  return NextResponse.json(
    {
      success: false,
      error: 'You are signed in to Mindy with a different email than the one used here',
      code: 'different_account',
      auth_required: true,
    },
    { status: 401, headers },
  );
}
