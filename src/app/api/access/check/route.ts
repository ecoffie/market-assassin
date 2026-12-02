import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyMIAccess, canSeePrototypeSurfaces } from '@/lib/api-auth';
import { resolveAccess } from '@/lib/access/resolve-access';
import { resolveCoachAccess } from '@/lib/mindy/coach-access';
import { requireMIAuthSession } from '@/lib/two-factor-session';

// Has the user finished company setup? Drives the new-user → /welcome gate on /app
// (every login lands here, including password logins that skip OAuth's onboarding
// redirect). On error → true (never force-onboard a real user).
//
// Two signals, either one is enough:
//   - user_notification_settings.naics_codes is non-empty (they kept codes), or
//   - user_business_profiles.business_description is non-blank after trim.
// Skipping the NAICS suggestions on /welcome/company writes that description and no
// codes (company-setup/route.ts). A row alone does not count: sample-opportunities
// and other mirrors insert rows with a blank description. extracted_naics_codes
// defaults to [] and is not read here. Alert targeting still requires codes or
// keywords (hasDailyTargeting, hasNoProfileAtAll); this function is the gate only.
// A failed read of either table is not "no profile" — fail open, same as the catch.
async function hasSavedProfile(email: string): Promise<boolean> {
  try {
    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
    const [settings, business] = await Promise.all([
      sb.from('user_notification_settings').select('naics_codes').eq('user_email', email).maybeSingle(),
      sb.from('user_business_profiles').select('business_description').eq('user_email', email).maybeSingle(),
    ]);
    if (settings.error || business.error) return true;
    const codes = settings.data?.naics_codes;
    const hasNaics = Array.isArray(codes) && (codes as string[]).length > 0;
    if (hasNaics) return true;
    const description = business.data?.business_description;
    return typeof description === 'string' && description.trim().length > 0;
  } catch { return true; }
}

export async function GET(request: NextRequest) {
  try {
    const email = request.nextUrl.searchParams.get('email')?.toLowerCase().trim();

    if (!email) {
      return NextResponse.json(
        { success: false, error: 'Email is required' },
        { status: 400 }
      );
    }

    const authSession = requireMIAuthSession(request, email);
    if (!authSession.ok) return authSession.response;

    const [access, resolved, coachMode, profileExists] = await Promise.all([
      verifyMIAccess(email),
      resolveAccess(email),
      resolveCoachAccess(email),
      hasSavedProfile(email),
    ]);

    // Partner trials (and other per-user trial_ends_at) stamp Pro via
    // resolveAccess — not permanent KV. Team/enterprise stay above trial.
    let tier = access.tier;
    if (
      resolved.level === 'pro'
      && tier !== 'team'
      && tier !== 'enterprise'
    ) {
      tier = 'pro';
    }

    const isPaidMI =
      tier === 'pro'
      || tier === 'team'
      || tier === 'enterprise';

    return NextResponse.json({
      success: true,
      email,
      tier,
      needsOnboarding: !profileExists,
      isStaff: access.isStaff ?? false,
      staffRole: access.staffRole ?? 'none',
      // Prototype demo tabs are gated on their own allowlist, NOT isStaff, so
      // company/demo accounts get the clean Pro-member view by default.
      canSeePrototypes: canSeePrototypeSurfaces(email),
      trialEndsAt: resolved.trialEndsAt,
      accessSource: resolved.source,
      access: {
        mi_free: tier !== 'none',
        mi_pro: isPaidMI,
        briefings: isPaidMI,
        team: tier === 'team',
        enterprise: tier === 'enterprise',
        staff: access.isStaff ?? false,
        admin: access.staffRole === 'admin',
        legacy_sources: access.sources ?? {},
      },
      coachMode: {
        allowed: coachMode.allowed,
        reason: coachMode.reason,
        canAddClients: coachMode.canAddClients,
        maxClients: coachMode.maxClients,
        upgradeRequired: coachMode.upgradeRequired ?? null,
      },
    });
  } catch (error) {
    console.error('[Access Check] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to check access' },
      { status: 500 }
    );
  }
}
