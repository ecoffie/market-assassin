/**
 * Admin: Trigger catch-up briefings for today
 *
 * Calls the send-briefings-fast logic directly to process remaining users.
 * Use when the daily cron window has passed.
 *
 * GET ?password=xxx - Preview mode (show counts)
 * GET ?password=xxx&mode=execute - Execute and send briefings
 * GET ?password=xxx&mode=execute&batch=1 - Run multiple batches (1-5)
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { fetchSamOpportunitiesFromCache } from '@/lib/briefings/pipelines/sam-gov';
import { openSearchFailureReason } from '@/lib/alerts/open-search-failure';
import { generateDailyBriefFromSam, generateSamGreenEmailHtml } from '@/lib/briefings/delivery/sam-green-email-template';
import { resolveBriefingAudience } from '@/lib/briefings/delivery/rollout';
import { sendEmail } from '@/lib/send-email';
import { DEFAULT_NAICS_CODES } from '@/lib/config/defaults';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const BATCH_SIZE = 10; // Reduced to fit within 60s Vercel timeout (~6s/user)

// A weekly skip row (#3684) records why no weekly went out; it is not a delivery and never blocks the daily catch-up.
type LogRow = { user_email: string; delivery_status?: string | null; briefing_type?: string | null };
const countsAsProcessed = (r: LogRow) => !(r.briefing_type === 'weekly' && r.delivery_status === 'skipped');

// Auth: human via ?password=ADMIN_PASSWORD, or the cron dispatcher via
// Bearer CRON_SECRET / x-cron-dispatch header (see /api/cron/dispatch).
function authed(request: NextRequest): boolean {
  const pw = new URL(request.url).searchParams.get('password');
  const bearer = request.headers.get('authorization')?.replace('Bearer ', '');
  const isCron = hasValidCronSecret(request)
    || (!!process.env.CRON_SECRET && bearer === process.env.CRON_SECRET);
  return (!!pw && pw === ADMIN_PASSWORD) || isCron;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const isCron = hasValidCronSecret(request);
  // Dispatcher fires GET → execute so users missed by the main window still get sent.
  const mode = isCron ? 'execute' : (searchParams.get('mode') || 'preview');
  const batches = parseInt(searchParams.get('batch') || '1');

  if (!authed(request)) {
    return NextResponse.json({
      endpoint: '/api/admin/trigger-catchup-briefings',
      description: 'Trigger catch-up briefings when daily cron window has passed',
      usage: '?password=xxx&mode=execute&batch=1',
    }, { status: 401 });
  }

  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );

  const today = new Date().toISOString().split('T')[0];

  // Get counts
  const { data: processedToday, error: processedError } = await supabase
    .from('briefing_log')
    // truncation-ok: scoped to ONE briefing_date — daily sends peak at 164 rows (measured
    // 2026-08-23; briefing_log is 56,685 rows, but the PREDICATE is the population).
    .select('user_email, delivery_status, briefing_type')
    .eq('briefing_date', today)
    .in('delivery_status', ['sent', 'skipped']);
  if (processedError) {
    console.error('[CatchupBriefings] Could not read today’s delivery log:', processedError.message);
    return NextResponse.json({ success: false, error: 'Could not read the delivery log. Try again shortly.' }, { status: 503 });
  }

  // A weekly skip row (it records why no weekly was sent) is not a delivery: it never blocks the daily catch-up.
  // Every other row counts exactly as before, so the set of customers mailed is unchanged.
  const processedRows = ((processedToday || []) as LogRow[]).filter(countsAsProcessed);
  const processedEmails = new Set(processedRows.map(s => s.user_email));
  const sentCount = processedRows.filter(s => s.delivery_status === 'sent').length;
  const skippedCount = processedRows.filter(s => s.delivery_status === 'skipped').length;

  // Get total eligible users
  const audienceResolution = await resolveBriefingAudience(supabase);
  const totalEligible = audienceResolution.users.length;
  const remaining = audienceResolution.users.filter(u => !processedEmails.has(u.email)).length;

  if (mode === 'preview') {
    return NextResponse.json({
      today,
      totalEligible,
      sentToday: sentCount,
      skippedToday: skippedCount,
      remaining,
      batchSize: BATCH_SIZE,
      estimatedBatches: Math.ceil(remaining / BATCH_SIZE),
      instructions: {
        execute: '?password=xxx&mode=execute - Run 1 batch',
        multiple: '?password=xxx&mode=execute&batch=3 - Run 3 batches',
      },
    });
  }

  // Execute mode
  const startTime = Date.now();
  let totalSent = 0;
  let totalSkipped = 0;
  let totalFailed = 0;
  const errors: string[] = [];

  for (let batch = 0; batch < batches; batch++) {
    // Refresh audience to exclude newly processed users
    const freshAudience = await resolveBriefingAudience(supabase);
    const { data: freshProcessed, error: freshProcessedError } = await supabase
      .from('briefing_log')
      // truncation-ok: scoped to ONE briefing_date — daily sends peak at 164 rows (measured
      // 2026-08-23); briefing_log is 56,685 rows but the PREDICATE is the population.
      .select('user_email, delivery_status, briefing_type')
      .eq('briefing_date', today)
      .in('delivery_status', ['sent', 'skipped']);
    if (freshProcessedError) {
      console.error('[CatchupBriefings] Could not refresh the delivery log:', freshProcessedError.message);
      return NextResponse.json({
        success: false,
        error: 'Could not refresh the delivery log. Try again shortly.',
        results: { sent: totalSent, skipped: totalSkipped, failed: totalFailed },
      }, { status: 503 });
    }

    const freshProcessedEmails = new Set(((freshProcessed || []) as LogRow[]).filter(countsAsProcessed).map(s => s.user_email));
    const usersToProcess = freshAudience.users
      .filter(u => !freshProcessedEmails.has(u.email))
      .slice(0, BATCH_SIZE);

    if (usersToProcess.length === 0) {
      console.log(`[CatchupBriefings] Batch ${batch + 1}: No more users to process`);
      break;
    }

    console.log(`[CatchupBriefings] Batch ${batch + 1}: Processing ${usersToProcess.length} users`);

    for (const user of usersToProcess) {
      try {
        const userNaics = user.naics_codes?.length > 0 ? user.naics_codes : DEFAULT_NAICS_CODES;
        const userPsc = user.psc_codes || [];
        const userKeywords = user.keywords || [];

        const samResult = await fetchSamOpportunitiesFromCache({
          naicsCodes: userNaics.slice(0, 10),
          pscCodes: userPsc.slice(0, 10),
          keywords: userKeywords.slice(0, 10),
          limit: 25,
        });
        if (samResult.queryStatus === 'error') {
          throw new Error(openSearchFailureReason(samResult.queryError));
        }

        if (samResult.opportunities.length === 0) {
          await supabase.from('briefing_log').upsert({
            user_email: user.email,
            briefing_date: today,
            briefing_type: 'daily',
            briefing_content: { message: 'No opportunities found', naics: userNaics },
            items_count: 0,
            tools_included: ['catchup', 'no_opportunities'],
            delivery_status: 'skipped',
            created_at: new Date().toISOString(),
          }, { onConflict: 'user_email,briefing_date,briefing_type' });
          totalSkipped++;
          continue;
        }

        const greenBriefing = await generateDailyBriefFromSam(samResult.opportunities);

        await supabase.from('briefing_log').upsert({
          user_email: user.email,
          briefing_date: today,
          briefing_type: 'daily',
          briefing_content: greenBriefing,
          items_count: greenBriefing.opportunities.length,
          tools_included: ['catchup', 'sam_cache_green'],
          delivery_status: 'pending',
          created_at: new Date().toISOString(),
        }, { onConflict: 'user_email,briefing_date,briefing_type' });

        const emailTemplate = generateSamGreenEmailHtml(greenBriefing, user.email);
        await sendEmail({
          to: user.email,
          subject: emailTemplate.subject,
          html: emailTemplate.htmlBody,
          text: emailTemplate.textBody,
        });

        await supabase.from('briefing_log').update({
          delivery_status: 'sent',
          email_sent_at: new Date().toISOString(),
        }).eq('user_email', user.email).eq('briefing_date', today).eq('briefing_type', 'daily'); // never a weekly row

        totalSent++;
        console.log(`[CatchupBriefings] ✅ Sent to ${user.email}`);

      } catch (err) {
        totalFailed++;
        const errorMsg = `${user.email}: ${err instanceof Error ? err.message : String(err)}`;
        errors.push(errorMsg);
        console.error(`[CatchupBriefings] ❌ Failed for ${user.email}:`, err);

        await supabase.from('briefing_log').upsert({
          user_email: user.email,
          briefing_date: today,
          briefing_type: 'daily',
          delivery_status: 'failed',
          error_message: err instanceof Error ? err.message : String(err),
          created_at: new Date().toISOString(),
        }, { onConflict: 'user_email,briefing_date,briefing_type' });
      }
    }
  }

  const elapsed = Date.now() - startTime;

  return NextResponse.json({
    success: true,
    today,
    batchesRun: batches,
    results: {
      sent: totalSent,
      skipped: totalSkipped,
      failed: totalFailed,
    },
    errors: errors.length > 0 ? errors.slice(0, 10) : undefined,
    elapsed,
  });
}
