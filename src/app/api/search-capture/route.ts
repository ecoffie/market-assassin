import { NextRequest, NextResponse } from 'next/server';
import { captureSearchedAgency } from '@/lib/profile/search-capture-agencies';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';

// Lazy-loaded Supabase client to avoid build-time errors
let _supabase: SupabaseClient | null = null;

function getSupabase(): SupabaseClient | null {
  if (_supabase) return _supabase;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  _supabase = createClient(url, key, { auth: { persistSession: false } });
  return _supabase;
}

// Valid tool names
const VALID_TOOLS = [
  'market_assassin',
  'recompete',
  'opportunity_hunter',
  'contractor_db',
  'content_generator',
  'opportunity_map' // Opportunity Map search bar (Zillow-style history dropdown)
] as const;

// Valid search types
const VALID_SEARCH_TYPES = [
  'naics',
  'agency',
  'keyword',
  'company',
  'zip',
  'contract',
  'psc', // Product Service Code
  'set_aside'
] as const;

type Tool = typeof VALID_TOOLS[number];
type SearchType = typeof VALID_SEARCH_TYPES[number];

interface SearchCaptureRequest {
  user_email: string;
  tool: Tool;
  search_type?: SearchType;
  search_value: string;
  search_metadata?: Record<string, unknown>;
}

/**
 * POST /api/search-capture
 *
 * Captures user searches across all tools to auto-build briefing watchlists.
 * This endpoint is non-blocking — fire and forget from the frontend.
 *
 * Body:
 * {
 *   user_email: string (required)
 *   tool: 'market_assassin' | 'recompete' | 'opportunity_hunter' | 'contractor_db' | 'content_generator'
 *   search_type: 'naics' | 'agency' | 'keyword' | 'company' | 'zip' | 'contract' | 'psc' | 'set_aside'
 *   search_value: string (required)
 *   search_metadata?: object (optional - full search params for context)
 * }
 */
export async function POST(request: NextRequest) {
  try {
    const body: SearchCaptureRequest = await request.json();

    // Validate required fields
    if (!body.user_email || !body.tool || !body.search_value) {
      return NextResponse.json(
        { error: 'Missing required fields: user_email, tool, search_value' },
        { status: 400 }
      );
    }

    // Validate email format (basic check)
    if (!body.user_email.includes('@')) {
      return NextResponse.json(
        { error: 'Invalid email format' },
        { status: 400 }
      );
    }

    // SEC-4: only a VERIFIED identity may write its own history and alert targeting.
    // The body email is a claim, never identity; it must match what the request proves
    // (Mindy session token or Supabase session). The plaintext ma_access_email cookie and a
    // bare staff-address claim are refused (requireStrongAuth), as is ?email=.
    const auth = await verifyUserOwnsEmail(request, body.user_email, { requireStrongAuth: true });
    if (!auth.authenticated || !auth.email) {
      return NextResponse.json({ success: false, error: 'Sign in required', auth_required: true }, { status: 401 });
    }
    const verifiedEmail = auth.email.toLowerCase().trim();

    // Validate tool
    if (!VALID_TOOLS.includes(body.tool)) {
      return NextResponse.json(
        { error: `Invalid tool. Must be one of: ${VALID_TOOLS.join(', ')}` },
        { status: 400 }
      );
    }

    // Validate search_type if provided
    if (body.search_type && !VALID_SEARCH_TYPES.includes(body.search_type)) {
      return NextResponse.json(
        { error: `Invalid search_type. Must be one of: ${VALID_SEARCH_TYPES.join(', ')}` },
        { status: 400 }
      );
    }

    // Normalize the search value (trim whitespace, lowercase for consistency)
    const normalizedValue = body.search_value.trim();

    // Skip empty values
    if (!normalizedValue) {
      return NextResponse.json({ success: true, message: 'Empty search value, skipped' });
    }

    // Insert into user_search_history
    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json({ success: false, error: 'Database not configured' });
    }
    const { error: insertError } = await supabase
      .from('user_search_history')
      .insert({
        user_email: verifiedEmail,
        tool: body.tool,
        search_type: body.search_type || 'keyword', // Default to keyword if not specified
        search_value: normalizedValue,
        search_metadata: body.search_metadata || {}
      });

    if (insertError) {
      console.error('Error inserting search history:', insertError);
      // Don't fail the request — this is non-blocking
      return NextResponse.json({
        success: false,
        error: 'Failed to capture search',
        details: insertError.message
      });
    }

    // Real-time profile update: if this user has a briefing profile,
    // immediately add the new search value to it (don't wait for nightly cron).
    // P0-H: the outcome is REPORTED (profile_updated + reason) — with no settings row this used to
    // return "Search captured" having silently skipped the profile. No row is created here: a
    // Free-default row turns alerts ON, and a search is not consent to alert email.
    let profileUpdated = false;
    let profileReason: string | null = null;
    try {
      const email = verifiedEmail;
      const searchType = body.search_type || 'keyword';

      // Map search type to profile column. Columns must exist on
      // user_notification_settings (the REAL table; user_briefing_profile never existed —
      // tasks/smart-profile-dead-table-findings.md). `zip` dropped: no array zip column
      // there (location_zip is a scalar), so a searched zip is not appended.
      const columnMap: Record<string, string> = {
        naics: 'naics_codes',
        agency: 'agencies',
        keyword: 'keywords',
        company: 'watched_companies',
        contract: 'watched_contracts',
        psc: 'keywords',
        set_aside: 'keywords',
      };

      const column = columnMap[searchType];
      if (column === 'agencies') {
        // A searched agency is inferred: never widen a customer-confirmed agency list.
        const outcome = await captureSearchedAgency(supabase, email, normalizedValue);
        profileUpdated = outcome === 'appended' || outcome === 'signal_only_confirmed' || outcome === 'confirmed_during_write';
        if (!profileUpdated) profileReason = outcome;
      } else if (column) {
        const { data: profile, error: captureReadErr } = await supabase
          .from('user_notification_settings')
          .select(`${column}, aggregated_profile`)
          .eq('user_email', email)
          .maybeSingle();
        if (captureReadErr) { console.error('[search-capture] profile read error:', captureReadErr.message); profileReason = 'profile_read_failed'; }
        else if (!profile) profileReason = 'no_settings_row';

        if (profile) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const profileData = profile as any;
          const currentValues: string[] = Array.isArray(profileData[column]) ? profileData[column] : [];
          if (currentValues.includes(normalizedValue)) profileReason = 'already_present';
          if (!currentValues.includes(normalizedValue)) {
            const updatedValues = [...currentValues, normalizedValue];
            // Also update aggregated_profile JSONB to stay in sync
            const currentJsonb = (profileData.aggregated_profile && typeof profileData.aggregated_profile === 'object')
              ? profileData.aggregated_profile as Record<string, unknown>
              : {};
            const updatedJsonb = { ...currentJsonb, [column]: updatedValues };

            const { error: captureUpdateErr } = await supabase
              .from('user_notification_settings')
              .update({ [column]: updatedValues, aggregated_profile: updatedJsonb, updated_at: new Date().toISOString() })
              .eq('user_email', email);
            if (captureUpdateErr) { console.error('[search-capture] profile update error:', captureUpdateErr.message); profileReason = 'profile_update_failed'; }
            else profileUpdated = true;
          }
        }
      } else {
        profileReason = 'search_type_not_profiled';
      }
    } catch (profileErr) {
      // Non-fatal — nightly cron will catch up
      console.error('Profile update error (non-fatal):', profileErr);
      profileReason = 'profile_update_failed';
    }

    return NextResponse.json({
      success: true,
      message: 'Search captured',
      profile_updated: profileUpdated,
      ...(profileReason ? { profile_reason: profileReason } : {}),
    });

  } catch (error) {
    console.error('Search capture error:', error);
    // Don't fail the request — this should be non-blocking
    return NextResponse.json({
      success: false,
      error: 'Internal error'
    });
  }
}

/**
 * GET /api/search-capture?email=user@example.com
 *
 * Returns the VERIFIED caller's own search history (401 for anyone else).
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const email = searchParams.get('email');

    if (!email) {
      return NextResponse.json(
        { error: 'Missing email parameter' },
        { status: 400 }
      );
    }

    // SEC-4: history + the settings row are readable only by the verified owner.
    const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
    if (!auth.authenticated || !auth.email) {
      return NextResponse.json({ error: 'Sign in required', auth_required: true }, { status: 401 });
    }

    const supabase = getSupabase();
    if (!supabase) {
      return NextResponse.json(
        { error: 'Database not configured' },
        { status: 500 }
      );
    }

    const { data, error } = await supabase
      .from('user_search_history')
      .select('*')
      .eq('user_email', auth.email)
      .order('created_at', { ascending: false })
      .limit(100);

    if (error) {
      console.error('Error fetching search history:', error);
      return NextResponse.json(
        { error: 'Failed to fetch search history' },
        { status: 500 }
      );
    }

    // Also get the aggregated profile (real table; user_briefing_profile never existed)
    const { data: profile } = await supabase
      .from('user_notification_settings')
      .select('*')
      .eq('user_email', auth.email)
      .maybeSingle();

    return NextResponse.json({
      email,
      search_count: data?.length || 0,
      recent_searches: data || [],
      briefing_profile: profile || null
    });

  } catch (error) {
    console.error('Search capture GET error:', error);
    return NextResponse.json(
      { error: 'Internal error' },
      { status: 500 }
    );
  }
}
