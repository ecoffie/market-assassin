import { NextRequest, NextResponse } from 'next/server';
import { twoFactorSecret, SIGN_IN_UNAVAILABLE } from '@/lib/auth/two-factor-secret';
import { qualifyReferralFromRequest } from '@/lib/mcp/referrals';
import { verifyUserSession, sessionVerifyFailureResponse } from '@/lib/api-auth';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';
import { scheduleAttributionClaim } from '@/lib/attribution/claim-from-request';
import { scheduleRegistrationGrant } from '@/lib/mcp/registration-grant';
import { scheduleAccountVerified } from '@/lib/signup-events';

export async function POST(request: NextRequest) {
  // Sessions are signed with TWO_FACTOR_SECRET only; fail closed with a clean 503 (not a 500) if it is missing.
  if (!twoFactorSecret()) {
    return NextResponse.json({ success: false, error: SIGN_IN_UNAVAILABLE }, { status: 503 });
  }
  try {
    const auth = await verifyUserSession(request);

    if (!auth.authenticated || !auth.email) {
      // 503 auth_unavailable when Supabase could not be reached (the client keeps the user
      // signed in and retries); 401 only when the Supabase token was actually refused.
      return sessionVerifyFailureResponse(auth, 'Supabase session required');
    }

    // Referral: if this verified user arrived via a ?ref link, credit the referrer (fire-and-forget).
    void qualifyReferralFromRequest(request, auth.email);
    // Share/anonymous acquisition: associate this browser's pre-signup history with the account.
    // This route is where Google, Microsoft, magic-link and /app sessions are minted.
    scheduleAttributionClaim(request, auth.email, auth.createdAt ?? null);
    // One introductory credit grant per account, at registration (off until the cutover is set).
    scheduleRegistrationGrant(auth.email, auth.createdAt ?? null);
    // First verified sign-in of a new account (Google, Microsoft, magic link, /app bootstrap).
    scheduleAccountVerified(auth.email, auth.createdAt ?? null, `session_${auth.provider || auth.method || 'unknown'}`);
    const authenticatedAt = new Date().toISOString();

    return NextResponse.json({
      success: true,
      email: auth.email,
      authenticatedAt,
      sessionToken: createMIAuthSessionToken(auth.email),
    });
  } catch (error) {
    console.error('[MI Session] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create Mindy session' },
      { status: 500 }
    );
  }
}
