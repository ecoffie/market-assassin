/**
 * Public Briefing API
 *
 * Returns a user's latest briefing(s) as JSON.
 * Auth: verified identity only (Mindy session, Supabase session or signed link) + Pro access.
 *
 * GET /api/briefings/latest?email=user@example.com         → latest briefing
 * GET /api/briefings/latest?email=user@example.com&days=7  → last 7 days (max 30)
 */

import { NextResponse, NextRequest } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { hasProAccess } from '@/lib/access/resolve-access';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { shadowEntitlement } from '@/lib/entitlements/shadow';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const email = searchParams.get('email')?.toLowerCase().trim();
  const daysParam = searchParams.get('days');
  const days = daysParam ? Math.min(Math.max(parseInt(daysParam, 10) || 1, 1), 30) : 1;

  if (!email) {
    return NextResponse.json({ error: 'Email required' }, { status: 400 });
  }

  // SECURITY: Verify user owns this email. Strong auth only (Mindy session, Supabase session or a
  // signed link): the plaintext ma_access_email cookie is never evidence of who is reading paid
  // briefings — anyone can set it to any address (R1 migration, 2026-10-03).
  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) {
    return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 });
  }

  // Pro access = paid (KV briefings: + entitlement) OR active trial (MINDY_TRIAL_OPEN).
  const hasAccess = await hasProAccess(auth.email!);
  shadowEntitlement({ route: 'briefings/latest GET', capability: 'briefings.ai', email: auth.email, identityVerified: true, currentAllow: hasAccess });
  if (!hasAccess) {
    return NextResponse.json({ error: 'No briefing access' }, { status: 403 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

  // Filter out future-dated briefings (pursuit briefs are scheduled for Saturday)
  // and show only briefings up to today
  const today = new Date().toISOString().split('T')[0];

  const { data, error } = await getSupabase()
    .from('briefing_log')
    .select('id, briefing_date, briefing_type, briefing_content, items_count, created_at')
    .eq('user_email', auth.email!)
    .lte('briefing_date', today)
    // A skipped weekly row records that nothing was sent. It is for us, not a briefing to open.
    .or('briefing_type.neq.weekly,delivery_status.is.null,delivery_status.neq.skipped')
    .order('briefing_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(days);

  if (error) {
    console.error('[BriefingsAPI] Supabase error:', error);
    return NextResponse.json({ error: 'Failed to fetch briefings' }, { status: 500 });
  }

  if (!data || data.length === 0) {
    return NextResponse.json({
      success: true,
      briefing: null,
      message: 'No briefings found. Briefings are generated daily at 7 AM UTC.',
    });
  }

  if (days === 1) {
    return NextResponse.json({
      success: true,
      id: data[0].id,
      briefing: data[0].briefing_content,
      briefing_date: data[0].briefing_date,
      briefing_type: data[0].briefing_type,
      generated_at: data[0].created_at,
    });
  }

  return NextResponse.json({
    success: true,
    count: data.length,
    briefings: data.map((d: { id?: string; briefing_date: string; briefing_type?: string; created_at: string; items_count: number; briefing_content: unknown }) => ({
      id: d.id,
      briefing_date: d.briefing_date,
      briefing_type: d.briefing_type,
      generated_at: d.created_at,
      items_count: d.items_count,
      content: d.briefing_content,
    })),
  });
}
