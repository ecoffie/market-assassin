import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

/**
 * PROXY - ROUTE PROTECTION
 * ========================
 *
 * Protected Routes:
 * 1. /database.html - Federal Contractor Database (requires db_access_email cookie)
 * 2. /contractor-database - Federal Contractor Database page (requires db_access_email cookie)
 * 3. /federal-market-assassin - Market Assassin tool (requires ma_access_email cookie)
 *
 * Access is granted via:
 * - Purchase through Stripe (sets cookie automatically)
 * - Access code validation (sets cookie)
 * - Direct cookie set by admin
 */

// Kept local (not imported from api-auth) so the proxy bundle stays free of KV/Supabase imports.
// Same pattern as EMAIL_SHAPE in src/lib/api-auth.ts.
const MA_COOKIE_EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // No free plan for new users (2026-11-12): /app/signup sends visitors to /pricing to start the
  // 14-day trial. It stays open for people finishing a trial checkout (?paid=1, the Stripe trial
  // links' return URL) and for partner/referral sign-ups (?ref= / ?code=).
  if (pathname === '/app/signup' || pathname === '/signup') {
    const q = request.nextUrl.searchParams;
    if (!q.has('paid') && !q.get('ref') && !q.get('code')) {
      return NextResponse.redirect(new URL('/pricing', request.url));
    }
  }

  // Protect Federal Contractor Database (HTML version)
  if (pathname === '/database.html') {
    const hasAccess = request.cookies.get('db_access_email')?.value;

    if (!hasAccess) {
      return NextResponse.redirect(new URL('/database-locked', request.url));
    }
  }

  // Protect Federal Contractor Database (Next.js page)
  // If user has access, redirect to actual database. If not, redirect to locked page.
  if (pathname === '/contractor-database') {
    const hasAccess = request.cookies.get('db_access_email')?.value;

    if (hasAccess) {
      // User has access - send them to the actual database
      return NextResponse.redirect(new URL('/database.html', request.url));
    } else {
      return NextResponse.redirect(new URL('/database-locked', request.url));
    }
  }

  // Protect Federal Market Assassin. Only an email-shaped cookie passes: every legitimate setter
  // (/api/ma-access/[token], /api/verify-ma-access, /api/verify-ma-tier, access-cookie.ts) writes
  // the buyer's email. The retired shared-password route wrote the literal `authorized-user`,
  // and any non-empty value used to pass. The page's data routes verify access on their own.
  if (pathname === '/federal-market-assassin') {
    const cookie = request.cookies.get('ma_access_email')?.value?.trim() ?? '';
    const hasAccess = MA_COOKIE_EMAIL_SHAPE.test(cookie);

    if (!hasAccess) {
      return NextResponse.redirect(new URL('/market-assassin-locked', request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/database.html', '/contractor-database', '/federal-market-assassin', '/app/signup', '/signup'],
};
