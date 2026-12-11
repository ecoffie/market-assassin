import { resolvePlan, readCreditBalance } from '@/lib/access/current-plan';
import { isProEmail } from '@/lib/access/require-pro';
import { resolveAccessTriState } from '@/lib/access/resolve-access';
import { resolvePayer } from '@/lib/mcp/payer';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserSession } from '@/lib/api-auth';
import { profileFromAuthUser } from '@/lib/mindy/account-avatar';
import { requireMIAuthSession } from '@/lib/two-factor-session';

/**
 * GET /api/app/me — the signed-in user's display identity for app chrome.
 *
 * Returns { email, name, picture } for the authenticated caller so the
 * Opportunity Map / Today account avatar can show the user's Google profile
 * photo top-right, Zillow-style. Picture comes from the existing Supabase
 * auth user (user_metadata + identities[].identity_data) — never stuffed
 * into the MI HMAC token.
 *
 * Auth: `requireMIAuthSession` (x-mi-auth-token header, the same
 * `mi_beta_auth_token` the map already sends), else a Supabase session. A
 * logged-out request gets 401 and the client falls back to "Log In".
 *
 * HMAC tokens are payload.sig (2 parts). The Maps chip used to treat them as
 * JWTs, send `?email=`, and this route 401'd with "Email required" — leaving
 * a purple "?" on screen. Resolve email from the token first.
 *
 * `picture` is null when the user has no stored photo (Microsoft / password)
 * — the client degrades to initials. Never throws on a missing photo.
 */

export const dynamic = 'force-dynamic';

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

interface MeProfile {
  name: string | null;
  picture: string | null;
}

// Small in-memory cache: the auth-user lookup pages through listUsers, so cache
// the resolved {name,picture} per email for a few minutes. The avatar changes
// rarely; this keeps the per-page-load /me hit from re-scanning every time.
const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; value: MeProfile }>();

async function resolveProfile(email: string): Promise<MeProfile> {
  const cached = cache.get(email);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  const empty: MeProfile = { name: null, picture: null };
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return empty;
  }

  let value: MeProfile = empty;
  try {
    // Find the Supabase auth user by email (mirrors known-accounts.findAuthUserByEmail).
    let page = 1;
    for (;;) {
      const { data: list, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) break; // surface nothing — degrade to initials, don't fabricate
      const users = list?.users || [];
      const match = users.find((u) => (u.email || '').toLowerCase() === email);
      if (match) {
        value = profileFromAuthUser(match);
        break;
      }
      if (users.length < 1000) break;
      page += 1;
      if (page > 20) break;
    }
  } catch {
    value = empty;
  }

  cache.set(email, { at: Date.now(), value });
  return value;
}

async function resolveCallerEmail(request: NextRequest): Promise<string | null | 'unavailable'> {
  // The Maps header used to require ?email=. HMAC tokens are not JWTs, so the
  // client often sent an empty email and this route 401'd. The existing MI
  // session header already carries the email — read it.
  const session = requireMIAuthSession(request);
  if (session.ok && session.session.email) return session.session.email;

  // A Supabase session is the only other proof. Never a ?email= claim, a cookie or a
  // staff address: an expired Mindy session gets 401 and the menu keeps what it painted.
  const supa = await verifyUserSession(request);
  if (supa.authenticated && supa.email) return supa.email;
  // Supabase could not be reached: not proof of anything, but not a refusal either — the
  // caller answers 503 so the header keeps its signed-in paint instead of flipping to signed out.
  if (supa.reason === 'unavailable') return 'unavailable';
  return null;
}

export async function GET(request: NextRequest) {
  const email = await resolveCallerEmail(request);
  if (email === 'unavailable') {
    return NextResponse.json({ error: 'auth_unavailable', retryable: true }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
  if (!email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const [profile, plan, credits, proFeatures, accessTri, teamSeat] = await Promise.all([
    resolveProfile(email),
    resolvePlan(email).catch(() => null),
    readCreditBalance(email),
    isProEmail(email).catch(() => null),
    resolveAccessTriState(email).catch(() => ({ level: 'unknown' as const, source: 'unknown' as const, trialEndsAt: null })),
    resolvePayer(email)
      .then((p) =>
        p.kind === 'pool' || p.kind === 'selection_required' || p.kind === 'pool_unavailable'
          ? true
          : p.kind === 'personal'
            ? false
            : null,
      )
      .catch(() => null),
  ]);

  // Fail-closed eligibility for the repeat-trial guard: true ONLY when every entitlement and trial
  // source (KV, user_profiles, user_notification_settings, pooled Team seats) was read cleanly with
  // zero errors and confirmed Free; false when confirmed paid/trial/team; null when ANY source
  // could not be read (unknown is never "free").
  const isConfirmedPaidOrTrial =
    (plan !== null && plan !== 'free') ||
    proFeatures === true ||
    accessTri.level === 'pro' ||
    teamSeat === true;
  const trialCheckoutEligible: boolean | null = isConfirmedPaidOrTrial
    ? false
    : plan === 'free' && proFeatures === false && accessTri.level === 'free' && teamSeat === false
      ? true
      : null;

  // plan/credits power the signed-in header chip ("1,240 credits · Upgrade") and the pricing
  // page's "current plan". null = could not be read; the client shows nothing rather than 0.
  return NextResponse.json(
    // proFeatures = the SAME verdict the server's requirePro gate uses (Pro, Team, trial, staff), so
    // the map's __proGate lock never disagrees with the endpoint it fronts. null = unknown.
    // trialEndsAt: the per-user (no-card) trial end from resolveAccessTriState, for the menu's plan
    // line. null otherwise; a Stripe card trial's end is read from /api/app/billing/subscriptions.
    // A pooled Team seat or a team/enterprise plan outranks a leftover Pro trial: invited members
    // have no user_profiles.access_team, so the trial row alone would label a paying member "trial".
    { email, name: profile.name, picture: profile.picture, plan, credits, proFeatures, trialCheckoutEligible,
      trialEndsAt:
        accessTri.source === 'trial' && teamSeat !== true && plan !== 'team' && plan !== 'enterprise'
          ? accessTri.trialEndsAt
          : null },
    { headers: { 'cache-control': 'no-store' } }
  );
}
