/**
 * GET /api/admin/email-engagement?password=…&emailType=lazy_blueprint_replay[&since=ISO]
 *
 * Sends, unique recipients, opens and clicks (by link) for one email stream, from
 * email_provider_sends + the Resend webhook's email_provider_events. Read-only.
 * Opens/clicks exist only if Resend tracking is on: `tracked` says whether any were seen.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { fetchAllPaged } from '@/lib/supabase/paged-read';
import { verifyAdminPassword } from '@/lib/admin-auth';
import { summarizeEngagement, type EngagementEvent } from '@/lib/email/engagement-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (!verifyAdminPassword(sp.get('password'))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  const emailType = (sp.get('emailType') || '').trim();
  if (!emailType) return NextResponse.json({ success: false, message: 'emailType is required' }, { status: 400 });
  const since = sp.get('since') || new Date(Date.now() - 30 * 86400_000).toISOString();

  try {
    const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
    // truncation-ok: both reads go through fetchAllPaged (1,000-row pages, stable order by id), so every row is read.
    const [sends, events] = await Promise.all([
      fetchAllPaged<{ user_email: string | null }>(() =>
        // truncation-ok: paged by fetchAllPaged
        db.from('email_provider_sends').select('user_email, id').eq('email_type', emailType).gte('sent_at', since).order('id')),
      fetchAllPaged<EngagementEvent>(() =>
        // truncation-ok: paged by fetchAllPaged
        db.from('email_provider_events').select('event_type, user_email, metadata, id').eq('email_type', emailType).gte('occurred_at', since).order('id')),
    ]);
    const summary = summarizeEngagement(sends.map((s) => s.user_email), events);
    return NextResponse.json({ success: true, data: { emailType, since, ...summary } });
  } catch (err) {
    return NextResponse.json({ success: false, message: err instanceof Error ? err.message : 'Failed' }, { status: 500 });
  }
}
