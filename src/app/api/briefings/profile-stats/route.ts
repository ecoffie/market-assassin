/**
 * Briefings Profile Stats API
 *
 * Returns stats about how many opportunities matched the user's profile:
 * - Opportunities matching NAICS codes today
 * - Total opportunities this week
 * - Comparison to previous period (trending)
 * - Breakdown by type (solicitations, forecasts, grants)
 *
 * SAM counts are NAICS AND keyword (when the profile has keywords) — a broad
 * NAICS like 236220 alone over-reports work that isn't the contractor's.
 * Forecasts stay NAICS-only (short structured rows; keyword ILIKE would zero them).
 *
 * GET ?email=user@example.com - Get profile match stats
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { verifyClaimedIdentity, identityFailureResponse } from '@/lib/api-auth';
import { ciEmailPattern } from '@/lib/email-ci-pattern';

export const dynamic = 'force-dynamic';

// State code to full name mapping for forecasts filtering
// Forecasts use full state names, user profiles use codes
const STATE_CODE_TO_NAME: Record<string, string> = {
  'AL': 'Alabama', 'AK': 'Alaska', 'AZ': 'Arizona', 'AR': 'Arkansas',
  'CA': 'California', 'CO': 'Colorado', 'CT': 'Connecticut', 'DE': 'Delaware',
  'DC': 'District of Columbia', 'FL': 'Florida', 'GA': 'Georgia', 'HI': 'Hawaii',
  'ID': 'Idaho', 'IL': 'Illinois', 'IN': 'Indiana', 'IA': 'Iowa',
  'KS': 'Kansas', 'KY': 'Kentucky', 'LA': 'Louisiana', 'ME': 'Maine',
  'MD': 'Maryland', 'MA': 'Massachusetts', 'MI': 'Michigan', 'MN': 'Minnesota',
  'MS': 'Mississippi', 'MO': 'Missouri', 'MT': 'Montana', 'NE': 'Nebraska',
  'NV': 'Nevada', 'NH': 'New Hampshire', 'NJ': 'New Jersey', 'NM': 'New Mexico',
  'NY': 'New York', 'NC': 'North Carolina', 'ND': 'North Dakota', 'OH': 'Ohio',
  'OK': 'Oklahoma', 'OR': 'Oregon', 'PA': 'Pennsylvania', 'RI': 'Rhode Island',
  'SC': 'South Carolina', 'SD': 'South Dakota', 'TN': 'Tennessee', 'TX': 'Texas',
  'UT': 'Utah', 'VT': 'Vermont', 'VA': 'Virginia', 'WA': 'Washington',
  'WV': 'West Virginia', 'WI': 'Wisconsin', 'WY': 'Wyoming',
  'PR': 'Puerto Rico', 'VI': 'Virgin Islands', 'GU': 'Guam',
};

export async function GET(request: NextRequest) {
  // Set when any count query FAILED. A failure and a genuinely empty market both produce 0, and the UI renders
  // "0 opportunities match your profile" either way, so the caller has to be told which one it is. Local to this
  // request: a module-level flag was shared by every request on a warm instance, so one request's failure or reset
  // could change another's answer.
  let statsDegraded = false;
  const { searchParams } = new URL(request.url);
  const email = searchParams.get('email')?.toLowerCase().trim();

  if (!email) {
    return NextResponse.json({ error: 'Email required' }, { status: 400 });
  }

  // Profile stats are the signed-in owner's own: the email is only a claim that must match the verified
  // session (Mindy session token, Supabase session or signed link). A missing or mismatched session gets
  // 401 before any profile is read. Coach Mode is checked below against this verified email.
  const identity = await verifyClaimedIdentity(request, email);
  if (identity.status !== 'verified') return identityFailureResponse(identity);

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  // Coach Mode: when acting as a client, the stats bar must reflect the CLIENT's
  // profile (their NAICS/keywords), not the coach's own — else every client shows
  // the coach's "N opportunities match" number. Mirrors mi-dashboard /
  // app/opportunities. The client sends x-active-workspace via getMIApiHeaders.
  // A failed workspace read is "unavailable" (503 JSON), never an unhandled 500 and never the owner's own numbers.
  let workspaceId: string, asClient: boolean;
  try {
    ({ workspaceId, asClient } = await resolveActiveWorkspace(email, request));
  } catch (e) {
    console.error('[ProfileStats] workspace resolution failed:', (e as Error)?.message);
    return NextResponse.json({ success: false, error: 'Profile stats are unavailable right now' }, { status: 503 });
  }
  const profileEmail = asClient ? clientNotificationEmail(workspaceId) : email;

  try {
    // Get user's profile settings: an EXACT, case-insensitive email match (ciEmailPattern escapes the LIKE
    // wildcards; an address with PostgREST's unescapable `*` uses an exact .eq instead).
    const pattern = ciEmailPattern(profileEmail);
    const settings = supabase.from('user_notification_settings').select('naics_codes, keywords, agencies, location_states');
    const { data: profile, error: profileError } = await (pattern === null
      ? settings.eq('user_email', profileEmail)
      : settings.ilike('user_email', pattern)
    ).maybeSingle();

    // A failed read is not "no profile": say the stats are unavailable rather than hiding them as empty.
    if (profileError) {
      return NextResponse.json({ success: false, error: 'Profile stats are unavailable right now' }, { status: 503 });
    }

    if (!profile) {
      return NextResponse.json({
        success: true,
        hasProfile: false,
        message: 'No profile found - set up your NAICS codes to see match stats',
        stats: null,
      });
    }

    const naicsCodes = profile.naics_codes || [];
    const keywords = profile.keywords || [];
    const locationStates = profile.location_states || [];

    // Convert state codes to full names for forecasts filtering
    const stateNames = locationStates
      .map((code: string) => STATE_CODE_TO_NAME[code.toUpperCase()])
      .filter(Boolean);

    if (naicsCodes.length === 0) {
      return NextResponse.json({
        success: true,
        hasProfile: false,
        message: 'Add NAICS codes to your profile to see opportunity matches',
        stats: null,
      });
    }

    // Date ranges
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayStr = today.toISOString().split('T')[0];

    const weekAgo = new Date(today);
    weekAgo.setDate(weekAgo.getDate() - 7);
    const weekAgoStr = weekAgo.toISOString().split('T')[0];

    const twoWeeksAgo = new Date(today);
    twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
    const twoWeeksAgoStr = twoWeeksAgo.toISOString().split('T')[0];

    // Separate short codes (3-4 digit prefixes) from full codes (5-6 digit)
    // Short codes need LIKE prefix matching, full codes use exact matching
    const allCodes = Array.from(new Set((naicsCodes as string[]).map(code => String(code).trim())));
    const prefixCodes = allCodes.filter(code => code.length <= 4);
    const fullCodes = allCodes.filter(code => code.length >= 5);

    // Build OR filter for NAICS matching
    // Combines: exact matches for full codes + prefix matches for short codes
    const buildNaicsFilter = () => {
      const conditions: string[] = [];

      // Full codes use exact match
      if (fullCodes.length > 0) {
        conditions.push(`naics_code.in.(${fullCodes.join(',')})`);
      }

      // Prefix codes use LIKE pattern matching
      for (const prefix of prefixCodes) {
        conditions.push(`naics_code.like.${prefix}%`);
      }

      return conditions.join(',');
    };

    const naicsFilter = buildNaicsFilter();
    const hasNaicsFilter = naicsFilter.length > 0;

    // Keyword precision filter (added Jul 2026). NAICS-only counts over-report:
    // a paving contractor's 236220 (Commercial Building Construction) matches
    // hundreds of hospital/office/barracks RFPs that aren't their work. Keywords
    // are stored on every profile but were never used in the count. Applying them
    // as a SECOND .or() ANDs with the NAICS filter in PostgREST — so an opp must
    // match a profile NAICS AND mention a profile keyword in title/description.
    // Carolina Concrete & Paving: 691 -> 185 (measured). Fallback: if the profile
    // has no usable keywords, skip this filter (NAICS-only) so a keyword-less
    // client never drops to zero.
    const cleanKeywords = Array.from(
      new Set(
        (keywords as string[])
          .map((k) => String(k).trim())
          // Escape PostgREST reserved chars in the ILIKE pattern (commas/parens
          // would break the .or() grammar). Drop 1-char noise tokens.
          .filter((k) => k.length >= 2 && !/[(),]/.test(k)),
      ),
    );
    const keywordFilter = cleanKeywords
      .flatMap((k) => [`title.ilike.%${k}%`, `description.ilike.%${k}%`])
      .join(',');
    const hasKeywordFilter = keywordFilter.length > 0;

    // Apply the keyword AND-filter to a SAM query when the profile has keywords.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const withKeywordFilter = (query: any) =>
      hasKeywordFilter ? query.or(keywordFilter) : query;

    // Query SAM opportunities matching user's NAICS codes AND states (this week)
    // Logic: (NAICS match) AND (state match if specified)
    let samThisWeekCount = 0;
    if (hasNaicsFilter) {
      let query = withKeywordFilter(
        supabase
          .from('sam_opportunities')
          .select('id', { count: 'exact', head: true })
          .or(naicsFilter)
          .gte('posted_date', weekAgoStr)
          .eq('active', true),
      );
      // State filter uses .in() for AND logic (not .or() which would be NAICS OR state)
      if (locationStates.length > 0) {
        query = query.in('pop_state', locationStates);
      }
      const { count, error: countErr } = await query;
      // Bind the error: `count || 0` renders "0 opportunities match your profile"
      // on a query FAILURE, which reads as "your market is empty" and is a lie.
      if (countErr) statsDegraded = true; else samThisWeekCount = count || 0;
    }

    // Last week (for comparison)
    let samLastWeekCount = 0;
    if (hasNaicsFilter) {
      let query = withKeywordFilter(
        supabase
          .from('sam_opportunities')
          .select('id', { count: 'exact', head: true })
          .or(naicsFilter)
          .gte('posted_date', twoWeeksAgoStr)
          .lt('posted_date', weekAgoStr)
          .eq('active', true),
      );
      if (locationStates.length > 0) {
        query = query.in('pop_state', locationStates);
      }
      const { count, error: countErr } = await query;
      // Bind the error: `count || 0` renders "0 opportunities match your profile"
      // on a query FAILURE, which reads as "your market is empty" and is a lie.
      if (countErr) statsDegraded = true; else samLastWeekCount = count || 0;
    }

    // Today
    let samTodayCount = 0;
    if (hasNaicsFilter) {
      let query = withKeywordFilter(
        supabase
          .from('sam_opportunities')
          .select('id', { count: 'exact', head: true })
          .or(naicsFilter)
          .gte('posted_date', todayStr)
          .eq('active', true),
      );
      if (locationStates.length > 0) {
        query = query.in('pop_state', locationStates);
      }
      const { count, error: countErr } = await query;
      // Bind the error: `count || 0` renders "0 opportunities match your profile"
      // on a query FAILURE, which reads as "your market is empty" and is a lie.
      if (countErr) statsDegraded = true; else samTodayCount = count || 0;
    }

    // Query forecasts matching user's NAICS codes AND states
    // Forecasts use full state names (NEW YORK, MASSACHUSETTS) in all caps
    // Logic: (NAICS match) AND (state match if specified)
    let forecastCount = 0;
    if (hasNaicsFilter) {
      // Build the query with NAICS filter first
      let query = supabase
        .from('agency_forecasts')
        .select('id', { count: 'exact', head: true })
        .or(naicsFilter);

      // Add state filter as IN clause (AND logic) if states specified
      // Convert state names to uppercase since forecasts store as "NEW YORK" not "New York"
      if (stateNames.length > 0) {
        const upperStateNames = stateNames.map((s: string) => s.toUpperCase());
        query = query.in('pop_state', upperStateNames);
      }

      const { count, error: countErr } = await query;
      // Bind the error: `count || 0` renders "0 opportunities match your profile"
      // on a query FAILURE, which reads as "your market is empty" and is a lie.
      if (countErr) statsDegraded = true; else forecastCount = count || 0;
    }

    // Calculate trend
    const thisWeek = samThisWeekCount;
    const lastWeek = samLastWeekCount;
    const weeklyChange = lastWeek > 0
      ? Math.round(((thisWeek - lastWeek) / lastWeek) * 100)
      : (thisWeek > 0 ? 100 : 0);

    const trend: 'up' | 'down' | 'neutral' = weeklyChange > 5 ? 'up' : weeklyChange < -5 ? 'down' : 'neutral';

    // Get total active opportunities matching profile (with future deadlines)
    // Logic: (NAICS match) AND (state match if specified)
    let totalActiveMatching = 0;
    if (hasNaicsFilter) {
      let query = withKeywordFilter(
        supabase
          .from('sam_opportunities')
          .select('id', { count: 'exact', head: true })
          .or(naicsFilter)
          .eq('active', true)
          .gt('response_deadline', today.toISOString()),
      );
      // State filter uses .in() for AND logic
      if (locationStates.length > 0) {
        query = query.in('pop_state', locationStates);
      }
      const { count, error: countErr } = await query;
      // Bind the error: `count || 0` renders "0 opportunities match your profile"
      // on a query FAILURE, which reads as "your market is empty" and is a lie.
      if (countErr) statsDegraded = true; else totalActiveMatching = count || 0;
    }

    // Get recent briefings count
    const { count: briefingsThisWeek } = await supabase
      .from('briefing_log')
      .select('id', { count: 'exact', head: true })
      .eq('user_email', email)
      .gte('briefing_date', weekAgoStr);

    return NextResponse.json({
      success: true,
      // A count query failed, so at least one number below is a fallback zero rather than a
      // measurement. The UI must not say "0 opportunities match your profile" on this.
      ...(statsDegraded ? { degraded: true } : {}),
      hasProfile: true,
      profileSummary: {
        naicsCount: naicsCodes.length,
        keywordsCount: keywords.length,
        // Tell UI how matching works (for display purposes)
        matchingMode: prefixCodes.length > 0 ? 'prefix' : 'exact',
      },
      stats: {
        // Main headline stat
        totalActiveMatching,
        // Today's matches
        matchesToday: samTodayCount,
        // This week
        matchesThisWeek: thisWeek,
        // Trend comparison
        weeklyChange,
        trend,
        // Forecasts (future opportunities)
        forecastsMatching: forecastCount,
        // Briefings received
        briefingsThisWeek: briefingsThisWeek || 0,
      },
      message: samTodayCount > 0
        ? `${samTodayCount} new opportunities matched your profile today`
        : totalActiveMatching > 0
          ? `${totalActiveMatching} active opportunities match your profile`
          : 'No new matches today - check back soon',
    });

  } catch (error) {
    console.error('[ProfileStats] Error:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
