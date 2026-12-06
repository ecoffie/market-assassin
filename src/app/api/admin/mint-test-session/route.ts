/**
 * Admin-only: mint a real MI session token for QA / screenshot testing.
 *
 * Uses the server-side signing secret (TWO_FACTOR_SECRET) via the canonical
 * createMIAuthSessionToken(), so the returned token verifies on every /app
 * route exactly like a real sign-in. Admin-password gated — never exposed to
 * users. Lets us drive an authed /app session headlessly to verify UI.
 *
 *   GET ?password=<admin>&email=<user> -> { token }
 */
import { NextRequest, NextResponse } from 'next/server';
import { twoFactorSecret, SIGN_IN_UNAVAILABLE } from '@/lib/auth/two-factor-secret';
import { verifyAdminPassword } from '@/lib/admin-auth';
import { createMIAuthSessionToken } from '@/lib/two-factor-session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  // Sessions are signed with TWO_FACTOR_SECRET only; fail closed BEFORE any provisioning if it is missing.
  if (!twoFactorSecret()) {
    return NextResponse.json({ success: false, error: SIGN_IN_UNAVAILABLE }, { status: 503 });
  }
  const password = request.nextUrl.searchParams.get('password');
  if (!verifyAdminPassword(password)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const email = request.nextUrl.searchParams.get('email')?.toLowerCase().trim();
  if (!email) return NextResponse.json({ error: 'email required' }, { status: 400 });

  const token = createMIAuthSessionToken(email);
  return NextResponse.json({ token, email }, { headers: { 'Cache-Control': 'no-store' } });
}
