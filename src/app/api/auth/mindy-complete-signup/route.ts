import { NextRequest, NextResponse } from 'next/server';
import { verifyUserSession, sessionVerifyFailureResponse } from '@/lib/api-auth';
import { ensureMindyFreeProfile } from '@/lib/mindy/free-profile';
import { scheduleAttributionClaim } from '@/lib/attribution/claim-from-request';
import { scheduleRegistrationGrant } from '@/lib/mcp/registration-grant';
import { scheduleAccountVerified } from '@/lib/signup-events';

export async function POST(request: NextRequest) {
  const auth = await verifyUserSession(request);

  if (!auth.authenticated || !auth.email) {
    // Supabase unreachable → 503 retryable, never a 401 that reads as "your link is bad".
    return sessionVerifyFailureResponse(auth, 'Unauthorized');
  }

  try {
    await ensureMindyFreeProfile(auth.email);
    // The email setup-password path verifies here and never mints an MI token, so the
    // share/anonymous acquisition claim has to run here too (mi-session covers the rest).
    scheduleAttributionClaim(request, auth.email, auth.createdAt ?? null);
    // One introductory credit grant per account, at registration (off until the cutover is set).
    scheduleRegistrationGrant(auth.email, auth.createdAt ?? null);
    scheduleAccountVerified(auth.email, auth.createdAt ?? null, 'email_setup');
    return NextResponse.json({ success: true, email: auth.email });
  } catch (error) {
    console.error('[Mindy Complete Signup] Failed to complete signup:', error);
    return NextResponse.json({ success: false, error: 'Unable to complete signup' }, { status: 500 });
  }
}
