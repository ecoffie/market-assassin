/**
 * R1 for the usage routes (Reviewer B follow-up, 2026-12-05): who is asking comes ONLY from a verified
 * session (signed Mindy session token, verified Supabase Bearer, or a signed email link). The plaintext
 * `ma_access_email` cookie and a `?email=` / body `email` are never identity; a claimed email is only
 * checked against the verified one (a mismatch is 401). No verified session is 401: the old "no email →
 * canGenerate true, used 0, limit 50" answer was a fabricated quota, not a real one.
 */
import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { identityFailureResponse, verifyClaimedIdentity } from '@/lib/api-auth';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-mi-auth-token',
};

export async function usageIdentity(
  request: NextRequest,
  claimedEmail: unknown,
): Promise<{ email: string } | { response: NextResponse }> {
  const claimed = typeof claimedEmail === 'string' && claimedEmail.trim() ? claimedEmail : null;
  const identity = await verifyClaimedIdentity(request, claimed);
  if (identity.status !== 'verified') {
    const res = identityFailureResponse(identity);
    for (const [k, v] of Object.entries(corsHeaders)) res.headers.set(k, v);
    return { response: res };
  }
  return { email: identity.email };
}
