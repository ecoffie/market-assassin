import { resolveAccess } from '@/lib/access/resolve-access';
import { NextRequest, NextResponse } from 'next/server';
import { emailActionSigningSecret, emailActionVerificationSecrets, emailLinkToken, verifyEmailLinkSignature } from '@/lib/email-action-secret';
import { createClient } from '@supabase/supabase-js';
import { observeVerifyResult } from '@/lib/auth-observability';
import { classifySupabaseAuthFailure, type AuthFailureReason } from '@/lib/auth/supabase-auth-failure';
import {
  getMarketAssassinAccessResilient,
  hasBriefingsAccessResilient,
  hasContentGeneratorAccessResilient,
  hasContractorDbAccessResilient,
  hasOHProAccessResilient,
  hasRecompeteAccessResilient,
} from '@/lib/kv-resilience';

// Legacy imports for backward compatibility (now with try-catch fallback)
import { hasBriefingAccess } from '@/lib/access-codes';

// Lazy Supabase client for auth verification
let _supabaseAuth: ReturnType<typeof createClient> | null = null;
function getSupabaseAuth() {
  if (!_supabaseAuth) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return null;
    _supabaseAuth = createClient(url, key, { auth: { persistSession: false } });
  }
  return _supabaseAuth;
}

export interface AuthResult {
  authenticated: boolean;
  email: string | null;
  error?: string;
  method?: 'session' | 'token' | 'cookie';
  // Populated only on the Supabase-session path (verifyUserSession). Lets a route
  // tell an OAuth login (provider = 'google'|'azure'|'apple') from a password one
  // (provider = 'email'), and read the assurance level. Used by the paid-MFA gate:
  // an OAuth session already satisfied MFA upstream at Google/Microsoft.
  provider?: string | null;   // app_metadata.provider
  aal?: string | null;        // 'aal1' | 'aal2' from the session JWT, if present
  // auth.users.created_at — when the account was created. Session path only. Lets the
  // share-attribution claim tell a brand-new account from an existing one signing in.
  createdAt?: string | null;
  /**
   * Why an unauthenticated result happened (verifyUserSession only). 'rejected' = the
   * credential was refused (missing/invalid/expired token, no such user). 'unavailable'
   * = we could not VERIFY it (Supabase auth down, timeout, 5xx, network, not configured).
   * Unavailable is never access — the caller still fails closed — but a route that mints
   * or clears a session must answer 503, not 401, so the client keeps the user signed in.
   */
  reason?: AuthFailureReason;
}

// The pure classifier lives in a dependency-free module so the /app client can share it.
export { classifySupabaseAuthFailure } from '@/lib/auth/supabase-auth-failure';
export type { AuthFailureReason } from '@/lib/auth/supabase-auth-failure';

export type MIAccessTier = 'free' | 'pro' | 'team' | 'enterprise' | 'none';
export type { MIStaffRole } from '@/lib/access/staff-role';
import type { MIStaffRole } from '@/lib/access/staff-role';

export interface MIAccessSources {
  marketAssassin: boolean;
  marketAssassinPremium: boolean;
  contentReaper: boolean;
  opportunityHunterPro: boolean;
  recompete: boolean;
  contractorDb: boolean;
  briefings: boolean;
}

export interface MIAuthResult {
  tier: MIAccessTier;
  email: string | null;
  isStaff?: boolean;
  staffRole?: MIStaffRole;
  sources?: MIAccessSources;
  error?: string;
}

/**
 * Extract user email from cookie or request body.
 * Checks `ma_access_email` cookie first, then `userEmail` in body.
 */
export const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function getEmailFromRequest(
  request: NextRequest,
  body?: Record<string, unknown>
): string | null {
  // Only an email-shaped value is an identity. The retired shared-password route set this cookie
  // to the literal `authorized-user`, which used to be accepted here as an "email": one shared,
  // anonymous identity (and one shared rate-limit bucket) for everyone holding the password.
  const cookieEmail = request.cookies.get('ma_access_email')?.value;
  if (cookieEmail && EMAIL_SHAPE.test(cookieEmail.trim())) return cookieEmail.trim().toLowerCase();

  // Fall back to request body
  const bodyEmail = body?.userEmail;
  if (typeof bodyEmail === 'string' && EMAIL_SHAPE.test(bodyEmail.trim())) return bodyEmail.trim().toLowerCase();

  return null;
}

/**
 * Verify that an email has Market Assassin access via resilient KV layer.
 * Uses: Local Cache → KV (with circuit breaker) → Supabase fallback
 */
export async function verifyMAAccess(email: string | null): Promise<AuthResult> {
  if (!email) {
    return { authenticated: false, email: null, error: 'Email required for access verification' };
  }

  const hasAccess = !!(await getMarketAssassinAccessResilient(email));
  if (!hasAccess) {
    return { authenticated: false, email, error: 'No Market Assassin access found for this email' };
  }

  return { authenticated: true, email };
}

function parseEmailList(value: string | undefined): Set<string> {
  return new Set(
    (value || '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
}

export { INTERNAL_TEAM_EMAILS, getStaffRole } from '@/lib/access/staff-role';
import { getStaffRole } from '@/lib/access/staff-role';

/**
 * Prototype / case-study demo surfaces (Vehicle Expiry Watch, SMB Market Research,
 * Market Research Report) are gated behind an EXPLICIT allowlist — NOT the broad
 * staff flag. This keeps company accounts (govcongiants.com / getmindy.ai) and demo
 * accounts on the clean Pro-member view by default. Add an email to
 * MINDY_PROTOTYPE_EMAILS (comma-separated) only when you want those tabs visible for it.
 */
export function canSeePrototypeSurfaces(email: string): boolean {
  const normalizedEmail = (email || '').toLowerCase().trim();
  if (!normalizedEmail) return false;
  return parseEmailList(process.env.MINDY_PROTOTYPE_EMAILS).has(normalizedEmail);
}

/**
 * Verify Market Intelligence access level.
 * - 'pro': Has any legacy paid GovCon tool or MI/briefings access.
 * - staff/admin is tracked separately from the customer tier.
 * - 'free': Any email (free MI surface)
 * - 'none': No email provided
 */
export async function verifyMIAccess(
  email: string | null,
  /**
   * Set ONLY when the caller has proved the user owns this email (a verified session or a
   * signed token — see verifyUserOwnsEmail). Defaults to false so every existing caller is
   * safe-by-default: an unproven email can still earn Pro through real entitlements, but can
   * never earn STAFF through its domain.
   */
  identityVerified = false,
): Promise<MIAuthResult> {
  if (!email) {
    return { tier: 'none', email: null, error: 'Email required for access' };
  }

  const normalizedEmail = email.toLowerCase();

  // Use resilient functions with LRU cache + circuit breaker + Supabase fallback
  const [
    marketAssassinAccess,
    hasContentReaper,
    hasOpportunityHunterPro,
    hasRecompete,
    hasContractorDb,
    hasBriefings,
    hasLegacyBriefing,
    hasTeam,
  ] = await Promise.all([
    getMarketAssassinAccessResilient(normalizedEmail),
    hasContentGeneratorAccessResilient(normalizedEmail),
    hasOHProAccessResilient(normalizedEmail),
    hasRecompeteAccessResilient(normalizedEmail),
    hasContractorDbAccessResilient(normalizedEmail),
    hasBriefingsAccessResilient(email),
    hasBriefingAccess(normalizedEmail), // Legacy function still has its own fallback
    // Mindy Team — direct Supabase check against user_profiles.access_team.
    // Returns false on connection failure (graceful degrade — they'd just
    // see Pro features which Team includes anyway).
    hasMindyTeamAccess(normalizedEmail),
  ]);

  // STAFF PRIVILEGE REQUIRES PROOF OF IDENTITY.
  //
  // getStaffRole() decides from the email STRING alone — anything @govcongiants.com,
  // @govconedu.com or @getmindy.ai is 'staff', and every Pro gate reads
  // `if (tier === 'free' && !isStaff)`. Callers that pass a client-supplied ?email= were
  // therefore handing out Pro data to anyone who typed a domain we own.
  //
  // VERIFIED LIVE 2026-08-23 before this fix:
  //   /api/app/pricing-intel?naics=541512&email=nonexistent-probe@getmindy.ai  -> 200 + real
  //   labor-rate intel (136 records, medians, percentiles). That address does not exist in
  //   user_profiles. /api/app/market-dossier was reachable the same way.
  //
  // The email is now trusted for staff ONLY when the caller proved they own it. Paid access
  // is unchanged — the `sources` union below still decides Pro/Team from real entitlements,
  // so no paying customer loses anything. Callers that cannot prove identity simply do not
  // get the staff bypass.
  const staffRole = identityVerified ? getStaffRole(normalizedEmail) : 'none';
  const sources: MIAccessSources = {
    marketAssassin: !!marketAssassinAccess,
    marketAssassinPremium: marketAssassinAccess?.tier === 'premium',
    contentReaper: hasContentReaper,
    opportunityHunterPro: hasOpportunityHunterPro,
    recompete: hasRecompete,
    contractorDb: hasContractorDb,
    briefings: hasBriefings || hasLegacyBriefing,
  };

  // Team gate first — Team is a superset of Pro, so checking it
  // before the Pro union avoids the user getting downgraded to
  // 'pro' display when they actually paid for Team.
  if (hasTeam) {
    return {
      tier: 'team',
      email: normalizedEmail,
      isStaff: staffRole !== 'none',
      staffRole,
      sources,
    };
  }

  const hasUnifiedProAccess = Object.values(sources).some(Boolean) || staffRole !== 'none';

  if (hasUnifiedProAccess) {
    return {
      tier: 'pro',
      email: normalizedEmail,
      isStaff: staffRole !== 'none',
      staffRole,
      sources,
    };
  }

  // An active 14-day trial (trial_ends_at, incl. no-card partner trials) is Pro too. Before
  // 2026-11-13 this function ignored it, so trial users got 402 on every verifyMIAccess route
  // while resolveAccess (/api/access/check) told the UI they were Pro.
  try {
    const access = await resolveAccess(normalizedEmail);
    if (access.level === 'pro' && access.source === 'trial') {
      return {
        tier: 'pro',
        email: normalizedEmail,
        isStaff: staffRole !== 'none',
        staffRole,
        sources,
      };
    }
  } catch (err) {
    console.warn('[verifyMIAccess] trial check failed; treating as free', err);
  }

  // Free tier for any email
  return {
    tier: 'free',
    email: normalizedEmail,
    isStaff: staffRole !== 'none',
    staffRole,
    sources,
  };
}

/**
 * Direct check against user_profiles.access_team for Mindy Team
 * subscribers. Used by verifyMIAccess() to upgrade the dashboard
 * tier label from 'pro' to 'team' for Team buyers.
 *
 * Returns false on any Supabase failure — graceful degrade means
 * the user falls through to 'pro' (which Team includes), losing
 * only the Team-specific UI labels until the next request.
 */
async function hasMindyTeamAccess(email: string): Promise<boolean> {
  const supabase = getSupabaseAuth();
  if (!supabase) return false;
  try {
    const { data } = await supabase
      .from('user_profiles')
      .select('access_team')
      .eq('email', email)
      .maybeSingle();
    return !!(data as { access_team?: boolean } | null)?.access_team;
  } catch {
    return false;
  }
}

// ========================================================================
// USER IDENTITY VERIFICATION
// These functions verify the REQUESTER owns the claimed email address.
// Use these for routes that read/write user-specific data.
// ========================================================================

/**
 * Verify user identity via Supabase Auth session.
 *
 * The client must include the Authorization header with a valid access token:
 * Authorization: Bearer <supabase_access_token>
 *
 * Usage:
 * ```ts
 * const auth = await verifyUserSession(request);
 * if (!auth.authenticated) {
 *   return NextResponse.json({ error: auth.error }, { status: 401 });
 * }
 * // auth.email is the VERIFIED user email
 * ```
 */
export async function verifyUserSession(request: NextRequest): Promise<AuthResult> {
  const authHeader = request.headers.get('authorization');

  if (!authHeader?.startsWith('Bearer ')) {
    return { authenticated: false, email: null, error: 'Missing or invalid authorization header', reason: 'rejected' };
  }

  const token = authHeader.substring(7); // Remove 'Bearer '
  const supabase = getSupabaseAuth();

  if (!supabase) {
    return { authenticated: false, email: null, error: 'Auth service unavailable', reason: 'unavailable' };
  }

  try {
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error) {
      const reason = classifySupabaseAuthFailure(error);
      return reason === 'unavailable'
        ? { authenticated: false, email: null, error: 'Auth service unavailable', reason }
        : { authenticated: false, email: null, error: 'Invalid or expired session', reason };
    }
    if (!user?.email) {
      return { authenticated: false, email: null, error: 'Invalid or expired session', reason: 'rejected' };
    }

    // Surface provider + AAL so the paid-MFA gate can distinguish an OAuth login
    // (MFA already done upstream by Google/Microsoft) from a password login.
    // app_metadata.provider is the primary provider; identities[] would hold all.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const provider = ((user as any).app_metadata?.provider as string | undefined) ?? null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const aal = ((user as any).aal as string | undefined) ?? null;

    const createdAt = (user as { created_at?: string }).created_at ?? null;

    return { authenticated: true, email: user.email.toLowerCase(), method: 'session', provider, aal, createdAt };
  } catch (thrown) {
    // A throw here is the client failing to get an answer (network, runtime) — never a refusal.
    return {
      authenticated: false,
      email: null,
      error: 'Auth verification failed',
      reason: classifySupabaseAuthFailure(thrown),
    };
  }
}

/**
 * The response a session-MINTING route gives when verifyUserSession did not authenticate.
 * 503 + retryable when the auth server could not be reached (the client must keep the user
 * signed in and retry), 401 only when the credential was actually refused.
 */
export function sessionVerifyFailureResponse(auth: AuthResult, rejectedError = 'Supabase session required'): NextResponse {
  if (auth.reason === 'unavailable') {
    return NextResponse.json(
      { success: false, error: 'auth_unavailable', retryable: true },
      { status: 503, headers: { 'Retry-After': '5', 'cache-control': 'no-store' } },
    );
  }
  return NextResponse.json({ success: false, error: auth.error || rejectedError }, { status: 401 });
}

/**
 * Verify email from a signed token (for email action links).
 * Tokens are HMAC-signed with a secret and have a TTL.
 *
 * Usage in email links:
 * /api/actions/add-to-pipeline?email=user@example.com&token=xxx&ts=1234567890
 */
export function verifyEmailToken(
  email: string,
  token: string,
  timestamp: string | number,
  maxAgeSeconds = 86400 // 24 hours default
): AuthResult {
  // Dedicated EMAIL_ACTION_SECRET, plus the legacy ADMIN_PASSWORD during rotation
  // (src/lib/email-action-secret.ts).
  if (emailActionVerificationSecrets().length === 0) {
    console.error('[API Auth] EMAIL_ACTION_SECRET not configured');
    return { authenticated: false, email: null, error: 'Auth not configured' };
  }

  const ts = typeof timestamp === 'string' ? parseInt(timestamp, 10) : timestamp;
  const now = Math.floor(Date.now() / 1000);

  // Check timestamp isn't too old
  if (now - ts > maxAgeSeconds) {
    return { authenticated: false, email: null, error: 'Link expired' };
  }

  // Verify HMAC signature (constant-time, against every accepted secret)
  if (!verifyEmailLinkSignature(email, token, ts)) {
    return { authenticated: false, email: null, error: 'Invalid token' };
  }

  return { authenticated: true, email: email.toLowerCase(), method: 'token' };
}

/**
 * Generate a signed email action token for use in email links.
 */
export function generateEmailToken(email: string): { token: string; ts: number } {
  const ts = Math.floor(Date.now() / 1000);
  return { token: emailLinkToken(emailActionSigningSecret(), email, ts), ts };
}

/**
 * Verify user owns the claimed email address.
 * Tries multiple auth methods:
 * 1. Supabase session (from Authorization header)
 * 2. Signed email token (from URL params - for email action links)
 * 3. Mindy session token (x-mi-auth-token / x-mi-2fa-token)
 *
 * The claimedEmail MUST match the authenticated email. Since R1 there is no weaker
 * fallback: a cookie or a claimed staff address never authenticates.
 */
export interface VerifyOptions {
  /**
   * Since R1 every caller gets strong-only verification; this flag now only changes
   * the error text. Kept so existing call sites (the vault, save-profile, …) compile
   * unchanged and keep stating their intent.
   */
  requireStrongAuth?: boolean;
}

/**
 * R0 observability wrapper (tasks/mindy-entitlement-audit-2026-09-26.md §14).
 *
 * Returns EXACTLY what verifyUserOwnsEmailCore returns — the same object, not a
 * copy. It only records which method authenticated (fire-and-forget, after the
 * response; see src/lib/auth-observability.ts). The core body below is pinned
 * byte-for-byte to its pre-R0 text by auth-observability.unit.test.ts.
 */
export async function verifyUserOwnsEmail(
  request: NextRequest,
  claimedEmail: string,
  options: VerifyOptions = {}
): Promise<AuthResult> {
  const result = await verifyUserOwnsEmailCore(request, claimedEmail, options);
  observeVerifyResult(request, claimedEmail, result as AuthResult & Record<string, unknown>);
  return result;
}

async function verifyUserOwnsEmailCore(
  request: NextRequest,
  claimedEmail: string,
  options: VerifyOptions = {}
): Promise<AuthResult> {
  const normalized = claimedEmail?.toLowerCase();

  if (!normalized) {
    return { authenticated: false, email: null, error: 'Email required' };
  }

  // Method 1: Check Supabase session (strongest)
  const sessionAuth = await verifyUserSession(request);
  if (sessionAuth.authenticated) {
    if (sessionAuth.email !== normalized) {
      return { authenticated: false, email: null, error: 'Email mismatch with session' };
    }
    return sessionAuth;
  }

  // Method 2: Check signed token (for email action links)
  const params = request.nextUrl.searchParams;
  const token = params.get('token');
  const ts = params.get('ts');

  if (token && ts) {
    const tokenAuth = verifyEmailToken(normalized, token, ts);
    if (tokenAuth.authenticated) {
      return tokenAuth;
    }
  }

  // Method 2.5: Check the Mindy 2FA session token (set by /app sign-in flow).
  // This lets OAuth users on getmindy.ai authenticate any route that's still
  // on cookie-auth — without it, the Market Research panel (and similar
  // /app components) get 401s on /api/alerts/preferences and the user
  // sees an empty saved profile even though the DB has their data.
  const miAuthHeader =
    request.headers.get('x-mi-auth-token') ||
    request.headers.get('x-mi-2fa-token');
  if (miAuthHeader) {
    try {
      // Lazy import to avoid a hard dep cycle with two-factor-session,
      // which imports from this file's siblings.
      const { verifyTwoFactorSessionToken } = await import('@/lib/two-factor-session');
      const tfaResult = verifyTwoFactorSessionToken(miAuthHeader, normalized);
      if (tfaResult.valid) {
        return { authenticated: true, email: normalized, method: 'session' };
      }
    } catch {
      // fall through to remaining methods
    }
  }

  // R1: nothing else identifies a caller. The plaintext `ma_access_email` cookie and a
  // claimed staff-domain address used to authenticate here; both are user-settable, so
  // neither is evidence of who is calling. Staff sign in like everyone else.
  if (options.requireStrongAuth) {
    return {
      authenticated: false,
      email: null,
      error: 'Strong authentication required — please sign in',
    };
  }

  return { authenticated: false, email: null, error: 'Unauthorized - please sign in' };
}

/**
 * The identity a request can PROVE, independent of any email it claims.
 *
 * Accepted: the signed Mindy session (x-mi-auth-token / x-mi-2fa-token / Bearer), a
 * Supabase session (Bearer JWT), or a signed email-action link (?token=&ts=), which only
 * proves the email it was signed for. Never a cookie, never a claimed staff address, never
 * a body or query email on its own.
 */
export interface VerifiedIdentity {
  email: string;
  method: 'mi_session' | 'supabase' | 'signed_link';
}

export async function getVerifiedIdentity(
  request: NextRequest,
  claimedEmail?: string | null
): Promise<VerifiedIdentity | null> {
  try {
    const { getTwoFactorTokenFromRequest, verifyTwoFactorSessionToken } = await import('@/lib/two-factor-session');
    const miToken = getTwoFactorTokenFromRequest(request);
    if (miToken) {
      const r = verifyTwoFactorSessionToken(miToken);
      if (r.valid && r.email) return { email: r.email.toLowerCase(), method: 'mi_session' };
    }
  } catch {
    // fall through to the next method
  }

  if (request.headers.get('authorization')?.startsWith('Bearer ')) {
    const session = await verifyUserSession(request);
    if (session.authenticated && session.email) return { email: session.email.toLowerCase(), method: 'supabase' };
  }

  const claimed = claimedEmail?.toLowerCase().trim();
  const token = request.nextUrl.searchParams.get('token');
  const ts = request.nextUrl.searchParams.get('ts');
  if (claimed && token && ts) {
    const link = verifyEmailToken(claimed, token, ts);
    if (link.authenticated && link.email) return { email: link.email, method: 'signed_link' };
  }
  return null;
}

/**
 * Reconcile a claimed email with the proven identity.
 *   verified  — an identity was proven and the claim (if any) matches it. Use `email`.
 *   anonymous — nothing was proven. Callers answer 401 or serve the public/Free result.
 *   mismatch  — an identity was proven for a DIFFERENT address than claimed. Always 401.
 */
export type ClaimedIdentity =
  | { status: 'verified'; email: string; method: VerifiedIdentity['method'] }
  | { status: 'anonymous' }
  | { status: 'mismatch' };

export async function verifyClaimedIdentity(
  request: NextRequest,
  claimedEmail?: string | null
): Promise<ClaimedIdentity> {
  const claimed = claimedEmail?.toLowerCase().trim() || null;
  const identity = await getVerifiedIdentity(request, claimed);
  if (!identity) return { status: 'anonymous' };
  if (claimed && claimed !== identity.email) return { status: 'mismatch' };
  return { status: 'verified', email: identity.email, method: identity.method };
}

/** The standard 401 for an anonymous or mismatched identity on a protected route. */
export function identityFailureResponse(identity: Exclude<ClaimedIdentity, { status: 'verified' }>) {
  return NextResponse.json(
    identity.status === 'mismatch'
      ? { error: 'Email mismatch with session', auth_required: true }
      : { error: 'Sign in required', auth_required: true },
    { status: 401 }
  );
}

/**
 * Require authenticated user for API route.
 * Extracts email from request and verifies ownership.
 *
 * Usage:
 * ```ts
 * const auth = await requireUserAuth(request);
 * if (!auth.authenticated) {
 *   return NextResponse.json({ error: auth.error }, { status: 401 });
 * }
 * // Use auth.email for database queries
 * ```
 */
export async function requireUserAuth(request: NextRequest): Promise<AuthResult> {
  let claimedEmail: string | null = null;

  // Try query param first
  claimedEmail = request.nextUrl.searchParams.get('email');

  // Try body if POST/PATCH/PUT/DELETE
  if (!claimedEmail && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) {
    try {
      const body = await request.clone().json();
      claimedEmail = body.email || body.user_email;
    } catch {
      // Not JSON body, that's okay
    }
  }

  if (!claimedEmail) {
    return { authenticated: false, email: null, error: 'Email required' };
  }

  return verifyUserOwnsEmail(request, claimedEmail);
}
