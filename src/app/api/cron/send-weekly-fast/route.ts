/**
 * Send Weekly Deep Dive (Fast) - Uses Pre-computed Templates
 *
 * ENTERPRISE ARCHITECTURE: Matches users to pre-computed weekly templates.
 * Processing time per user: ~100ms (vs 52+ seconds with generation)
 *
 * Schedule: Friday 7 AM UTC (after precompute-weekly-briefings completes)
 */

import { NextRequest, NextResponse } from 'next/server';
import { authorizeCronRequest } from '@/lib/cron/cron-request-auth';
import { createClient } from '@supabase/supabase-js';
import { sendEmail } from '@/lib/send-email';
import {
  recordBriefingProgramDelivery,
  resolveBriefingAudience,
} from '@/lib/briefings/delivery/rollout';
import { isWeeklySettled, WEEKLY_SKIP_REASONS, weeklySkipRow, type WeeklySkipReason } from '@/lib/briefings/weekly-skip-log';
import { logToolError, recordToolSuccess, ToolNames, ErrorTypes } from '@/lib/tool-errors';
import { MINDY_APP_URL } from '@/lib/mindy/email-branding';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';
import { createEmailTrackingToken, generateTrackingPixel } from '@/lib/engagement';
import { sanitizeBriefingCalendar } from '@/lib/briefings/calendar-sanitize';
import { sanitizeWeeklyOpportunities } from '@/lib/briefings/opportunity-sanitize';
import { filterByProfileAgencies } from '@/lib/alerts/agency-match';
import { keepLinkedToOpportunities } from '@/lib/briefings/linked-items';
import { isInternalTestAccount } from '@/lib/mindy/campaign-exclusions';

const BATCH_SIZE = 200; // Increased for better coverage
const BRAND_COLOR = '#1e3a8a';

// Type for briefing templates from Supabase
type BriefingTemplate = { naics_profile_hash: string; naics_profile: string; [key: string]: unknown };

/**
 * Queue a failed briefing for automatic retry (dead letter queue)
 */
async function queueForRetry(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any,
  userEmail: string,
  naicsCodes: string[],
  failureReason: string,
  briefingDate: string
): Promise<void> {
  try {
    await supabase.rpc('queue_briefing_retry', {
      p_user_email: userEmail,
      p_briefing_type: 'weekly',
      p_briefing_date: briefingDate,
      p_naics_codes: JSON.stringify(naicsCodes),
      p_failure_reason: failureReason,
    });
  } catch (err) {
    console.error(`[SendWeeklyFast] Failed to queue retry for ${userEmail}:`, err);
  }
}
const ACCENT_COLOR = '#7c3aed';
const SUCCESS_COLOR = '#10b981';

interface WeeklyOpportunity {
  rank: number;
  sourceId?: string;
  title?: string;
  contractName: string;
  status?: string;
  marketMatchReason?: string;
  agency: string;
  subAgency?: string;
  incumbent: string;
  value: number;
  window: string;
  displacementAngle: string;
  keyDates: { label: string; date: string }[];
  competitiveLandscape: string[];
  recommendedApproach: string;
}

interface WeeklyTeamingPlay {
  /** The opportunity this play is about. Today's templates do not record one. */
  sourceId?: string;
  playNumber: number;
  strategyName: string;
  targetCompany: string;
  whyTarget: string[];
  whoToContact: string[];
  suggestedOpener: string;
  followUpMessage: string;
}

interface WeeklyBriefing {
  weekOf: string;
  opportunities: WeeklyOpportunity[];
  teamingPlays: WeeklyTeamingPlay[];
  /** `sourceId`: as on a play. */
  marketSignals: { sourceId?: string; headline: string; source: string; implication: string; actionRequired: boolean }[];
  calendar: { sourceId?: string; date: string; event: string; type: string; priority: string }[];
}

/**
 * Extract NAICS prefixes for fallback matching.
 */
function extractNaicsPrefixes(naicsCodes: string[]): string[] {
  const prefixes = new Set<string>();
  for (const code of naicsCodes) {
    const clean = code.replace(/\D/g, '');
    if (clean.length >= 6) {
      prefixes.add(clean.slice(0, 6));
      prefixes.add(clean.slice(0, 5));
      prefixes.add(clean.slice(0, 4));
      prefixes.add(clean.slice(0, 3));
    } else if (clean.length >= 3) {
      prefixes.add(clean);
    }
  }
  return Array.from(prefixes);
}

/**
 * Build a prefix-to-templates map for fallback matching.
 */
function buildPrefixMap(templates: Array<{ naics_profile: string; naics_profile_hash: string; [key: string]: unknown }>) {
  const prefixMap = new Map<string, Array<typeof templates[0]>>();
  for (const template of templates) {
    try {
      const naicsCodes = JSON.parse(template.naics_profile) as string[];
      const prefixes = extractNaicsPrefixes(naicsCodes);
      for (const prefix of prefixes) {
        const existing = prefixMap.get(prefix) || [];
        existing.push(template);
        prefixMap.set(prefix, existing);
      }
    } catch { /* skip */ }
  }
  return prefixMap;
}

function scoreTemplateOverlap(userNaics: string[], template: { naics_profile: string }): number {
  try {
    const templateNaics = JSON.parse(template.naics_profile) as string[];
    const userPrefixes = new Set(extractNaicsPrefixes(userNaics));
    const templatePrefixes = new Set(extractNaicsPrefixes(templateNaics));
    let overlap = 0;
    for (const prefix of userPrefixes) {
      if (templatePrefixes.has(prefix)) {
        overlap += prefix.length;
      }
    }
    return overlap;
  } catch {
    return 0;
  }
}

function findBestTemplateMatch(
  userNaics: string[],
  templateMap: Map<string, BriefingTemplate>,
  prefixMap: Map<string, BriefingTemplate[]>
): { template: BriefingTemplate | undefined; matchType: 'exact' | 'prefix' | 'none'; matchedPrefix?: string } {
  const naicsHash = hashNaicsProfile(userNaics);
  const exact = templateMap.get(naicsHash);
  if (exact) {
    return { template: exact, matchType: 'exact' };
  }

  const candidates = new Map<string, BriefingTemplate>();
  let matchedPrefix: string | undefined;

  for (const prefix of extractNaicsPrefixes(userNaics)) {
    const templates = prefixMap.get(prefix) || [];
    if (templates.length > 0 && !matchedPrefix) {
      matchedPrefix = prefix;
    }
    for (const template of templates) {
      candidates.set(template.naics_profile_hash, template);
    }
  }

  if (candidates.size === 0) {
    return { template: undefined, matchType: 'none' };
  }

  const ranked = Array.from(candidates.values())
    .map(template => ({ template, score: scoreTemplateOverlap(userNaics, template) }))
    .sort((a, b) => b.score - a.score);

  return {
    template: ranked[0]?.template,
    matchType: 'prefix',
    matchedPrefix,
  };
}

function getWeekOfDate(): string {
  const now = new Date();
  const dayOfWeek = now.getUTCDay(); // 0=Sunday, 1=Monday, etc.
  const daysToAdd = dayOfWeek === 1 ? 0 : dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() + daysToAdd);
  return monday.toISOString().split('T')[0];
}

function formatValue(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(0)}M`;
  return `${(value / 1_000).toFixed(0)}K`;
}

function escapeHtml(text: string): string {
  if (!text) return '';
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function displaySource(source: string | undefined): string {
  if (!source) return 'SAM.gov';
  return source.replace(/SAM\.gov Cache/gi, 'SAM.gov');
}

export async function GET(request: NextRequest) {
  const testEmail = request.nextUrl.searchParams.get('email');
  const isTest = request.nextUrl.searchParams.get('test') === 'true';


  // AUTH: the CRON_SECRET bearer (sent by /api/cron/dispatch) for any run; ?test=true also
  // accepts verified admin auth. ?email= is only a test FILTER, never authorization, and
  // x-vercel-cron is client-supplied, so it is not trusted. Rejected before any LLM call or send.
  const cronAuth = await authorizeCronRequest(request, { isTest });
  if (!cronAuth.ok) return cronAuth.response;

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

  // DAY-OF-WEEK GUARD: Weekly Deep Dive only sends on Friday (UTC)
  // Can be bypassed with: ?password=xxx&skipDayCheck=true (admin override)
  const today = new Date();
  const dayOfWeek = today.getUTCDay(); // 5 = Friday
  const isTestMode = testEmail && isTest;
  const skipDayCheck = request.nextUrl.searchParams.get('skipDayCheck') === 'true';
  const isCatchup = request.nextUrl.searchParams.get('catchup') === 'true' || request.nextUrl.searchParams.get('force') === 'true';
  const adminPassword = request.nextUrl.searchParams.get('password');
  const isAdminOverride = skipDayCheck && adminPassword === (process.env.ADMIN_PASSWORD);

  if (dayOfWeek !== 5 && !isTestMode && !isAdminOverride && !isCatchup) {
    console.log(`[SendWeeklyFast] Skipped - not Friday (day ${dayOfWeek})`);
    return NextResponse.json({
      success: true,
      message: `Weekly Deep Dive only sends on Friday unless catchup=true or force=true. Today is day ${dayOfWeek}.`,
      skipped: true,
      dayOfWeek,
    });
  }

  if (isAdminOverride || isCatchup) {
    console.log(`[SendWeeklyFast] Bypassing Friday check (day ${dayOfWeek}) via ${isAdminOverride ? 'admin override' : 'catchup'}`);
  }

  const startTime = Date.now();
  const weekOf = getWeekOfDate();
  let briefingsSent = 0;
  let briefingsSkipped = 0;
  let briefingsFailed = 0;
  let noTemplateCount = 0;
  const errors: string[] = [];
  let activeCohortId: string | null = null;

  console.log('[SendWeeklyFast] Starting fast template-based delivery...');

  try {
    // Step 1: Get all pre-computed weekly templates
    const { data: templates, error: templatesError } = await getSupabase()
      .from('briefing_templates')
      // truncation-ok: scoped to ONE (template_date, briefing_type). Templates are per-NAICS-PROFILE,
      // not per-user — measured 2026-08-23 at a peak of 17 rows (table 1,820). Predicate is the population.
      .select('*')
      .eq('template_date', weekOf)
      .eq('briefing_type', 'weekly');

    if (templatesError) {
      throw new Error(`Failed to fetch templates: ${templatesError.message}`);
    }

    if (!templates || templates.length === 0) {
      await logToolError({
        tool: ToolNames.BRIEFINGS,
        errorType: ErrorTypes.VALIDATION,
        errorMessage: `No weekly templates found for ${weekOf}. Run precompute-weekly-briefings first.`,
        requestPath: '/api/cron/send-weekly-fast',
        requestParams: { weekOf, briefingType: 'weekly', catchup: isCatchup },
      }).catch(() => {});

      return NextResponse.json({
        success: false,
        error: 'No weekly templates found. Run precompute-weekly-briefings first.',
        weekOf,
        elapsed: Date.now() - startTime,
      });
    }

    const templateMap = new Map<string, BriefingTemplate>();
    templates.forEach((t: BriefingTemplate) => templateMap.set(t.naics_profile_hash, t));

    // Build prefix fallback map
    const prefixMap = buildPrefixMap(templates);

    console.log(`[SendWeeklyFast] Loaded ${templates.length} weekly templates, ${prefixMap.size} prefix mappings`);

    // Step 2: Get users to process
    const audienceResolution = await resolveBriefingAudience(getSupabase());
    activeCohortId = audienceResolution.activeCohort?.id || null;
    // Internal test accounts never receive a scheduled briefing; an explicit
    // ?email= QA run below can still reach one on purpose.
    let usersToProcess = audienceResolution.users;
    if (!testEmail) usersToProcess = usersToProcess.filter(u => !isInternalTestAccount(u.email));
    if (testEmail) usersToProcess = usersToProcess.filter(u => u.email === testEmail.toLowerCase());
    // Entitled but nothing to match on: logged as 'no NAICS' below, never silently dropped.
    const noNaicsUsers = usersToProcess.filter(u => !(u.naics_codes?.length > 0));
    usersToProcess = usersToProcess.filter(u => u.naics_codes?.length > 0);

    if (testEmail) {
      if (usersToProcess.length === 0 && noNaicsUsers.length === 0) {
        return NextResponse.json({
          success: false,
          error: `No user found with email: ${testEmail}`,
        });
      }
    }

    // Check for already sent this week - FILTER BY briefing_type='weekly'
    // CRITICAL: Filter by briefing_type to avoid collision with daily briefings
    const { data: sentThisWeek, error: sentErr } = await getSupabase()
      .from('briefing_log')
      // for any single predicate (daily 164 / weekly 147 / pursuit 149) vs the 1,000 cap. The table is
      // 56,685 rows, but TABLE SIZE IS NOT THE POPULATION — the predicate is. Revisit if daily sends
      // ever approach ~1,000 users/day.
      // truncation-ok: predicate-bounded (see the note above) — measured, not assumed.
      .select('user_email, delivery_status, tools_included')
      .eq('briefing_date', weekOf)
      .eq('briefing_type', 'weekly')
      .in('delivery_status', ['sent', 'skipped']);

    // FAIL CLOSED on a dedup-query error (silent-failure follow-up, 2026-07-28): if this fails and we
    // swallow it, sentEmails is empty → every already-sent user re-sent a DUPLICATE weekly briefing.
    if (sentErr) {
      console.error('[SendWeeklyFast] dedup query (briefing_log) failed — aborting to avoid duplicate sends:', sentErr.message);
      return NextResponse.json({
        success: false,
        error: 'Dedup query failed; aborted this run to avoid duplicate briefings. Will retry next tick.',
        detail: sentErr.message,
      }, { status: 503 });
    }

    type LogRow = { user_email: string; delivery_status?: string | null; tools_included?: string[] | null };
    const logRows = (sentThisWeek || []) as LogRow[];
    // A retryable skip (no NAICS / no template) is not settled, so a later run this week tries again.
    const sentEmails = new Set(logRows.filter(isWeeklySettled).map(s => s.user_email));
    // A skip row is never written over a delivered briefing.
    const deliveredEmails = new Set(logRows.filter(s => s.delivery_status === 'sent').map(s => s.user_email));
    const skipCounts: Record<WeeklySkipReason, number> = { no_naics: 0, no_template: 0, no_opportunities: 0 };
    const logSkip = async (email: string, reason: WeeklySkipReason, detail?: Record<string, unknown>) => {
      if (deliveredEmails.has(email)) return;
      skipCounts[reason]++;
      // Never throws: one customer's unsaved reason must not stop the send for everyone after them.
      let failure: string | undefined;
      try {
        const { error } = await getSupabase().from('briefing_log')
          .upsert(weeklySkipRow(email, weekOf, reason, detail), { onConflict: 'user_email,briefing_date,briefing_type' });
        failure = error?.message;
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
      if (failure === undefined) return;
      console.error(`[SendWeeklyFast] could not log skip (${reason}) for ${email}:`, failure);
      await logToolError({
        tool: ToolNames.BRIEFINGS,
        errorType: ErrorTypes.INTERNAL,
        errorMessage: `Weekly skip row not written (${WEEKLY_SKIP_REASONS[reason].message}): ${failure}`,
        userEmail: email,
        requestPath: '/api/cron/send-weekly-fast',
      }).catch(() => {});
    };

    for (const u of noNaicsUsers) {
      if (sentEmails.has(u.email)) continue;
      await logSkip(u.email, 'no_naics');
    }

    usersToProcess = usersToProcess
      .filter(u => !sentEmails.has(u.email))
      .slice(0, BATCH_SIZE);

    console.log(`[SendWeeklyFast] Processing ${usersToProcess.length} users`);

    // Step 3: Match users to templates and send
    let prefixMatchCount = 0;

    for (const user of usersToProcess) {
      try {
        const userNaics = user.naics_codes || [];
        const match = findBestTemplateMatch(userNaics, templateMap, prefixMap);
        const template = match.template;
        const matchType = match.matchType;

        if (matchType === 'prefix' && match.matchedPrefix) {
          prefixMatchCount++;
          console.log(`[SendWeeklyFast] Prefix match for ${user.email}: ${match.matchedPrefix}`);
        }

        if (!template) {
          noTemplateCount++;
          await queueForRetry(getSupabase(), user.email, userNaics, 'No matching template (exact or prefix)', weekOf);
          await logSkip(user.email, 'no_template', { naics: userNaics });
          continue;
        }

        const templateBriefing = template.briefing_content as WeeklyBriefing;
        if (!templateBriefing) {
          briefingsSkipped++;
          await logSkip(user.email, 'no_template', { naics: userNaics, template_empty: true });
          continue;
        }
        // Clone per user so agency/sanitization filtering never mutates the shared template map.
        const briefing: WeeklyBriefing = {
          ...templateBriefing,
          opportunities: [...(templateBriefing.opportunities || [])],
          calendar: [...(templateBriefing.calendar || [])],
        };
        const opportunities = sanitizeWeeklyOpportunities(briefing.opportunities || []);
        const agencyFilteredOpps = filterByProfileAgencies(
          opportunities.kept as WeeklyOpportunity[],
          user.agencies || [],
          (opp) => ({ department: opp.agency, subTier: opp.subAgency }),
          {
            agenciesSource: user.agencies_source ?? null,
            logContext: 'weekly-briefing',
            matchSubAgencyToParentWhenSubTierMissing: true,
          },
        );
        briefing.opportunities = agencyFilteredOpps.rows.map((opp, idx) => ({ ...opp, rank: idx + 1 }));
        if (opportunities.dropped.length > 0) {
          console.log(`[SendWeeklyFast] ${user.email}: omitted ${opportunities.dropped.length} ungrounded weekly opportunities`);
        }
        if (agencyFilteredOpps.droppedOffAgency > 0) {
          console.log(`[SendWeeklyFast] ${user.email}: omitted ${agencyFilteredOpps.droppedOffAgency} off-target-agency weekly opportunities`);
        }
        if (briefing.opportunities.length === 0) {
          briefingsSkipped++;
          await logSkip(user.email, 'no_opportunities', {
            template_opportunities: opportunities.kept.length,
            dropped_off_agency: agencyFilteredOpps.droppedOffAgency,
          });
          continue;
        }
        const calendar = sanitizeBriefingCalendar(briefing.calendar || []);
        const keptSourceIds = agencyFilteredOpps.applied
          ? new Set(briefing.opportunities.map((opp) => opp.sourceId).filter(Boolean))
          : null;
        briefing.calendar = keptSourceIds
          ? calendar.kept.filter((item) => !item.sourceId || keptSourceIds.has(item.sourceId))
          : calendar.kept;
        // Plays and signals are written for the whole template, not for this customer. When the customer's agency
        // list is enforced, only one linked to an opportunity that passed it is shown, emailed and logged.
        if (keptSourceIds) {
          const plays = keepLinkedToOpportunities(briefing.teamingPlays, keptSourceIds);
          const signals = keepLinkedToOpportunities(briefing.marketSignals, keptSourceIds);
          briefing.teamingPlays = plays.kept;
          briefing.marketSignals = signals.kept;
          if (plays.dropped + signals.dropped > 0) {
            console.log(`[SendWeeklyFast] ${user.email}: omitted ${plays.dropped} teaming plays and ${signals.dropped} market signals not linked to a kept opportunity`);
          }
        }
        if (calendar.dropped.length > 0) {
          console.log(`[SendWeeklyFast] ${user.email}: omitted ${calendar.dropped.length} ungrounded calendar dates`);
        }

        // Generate email HTML
        // Open/click tracking — see send-briefings-fast for why this was missing.
        const tokenResult = await createEmailTrackingToken(user.email, 'weekly_deep_dive', today.toISOString().split('T')[0]);
        const emailHtml = generateWeeklyEmailHtml(briefing, tokenResult?.token, { hideEmptyPlays: agencyFilteredOpps.applied });
        const emailText = generateWeeklyEmailText(briefing);

        await sendEmail({
          to: user.email,
          subject: `📊 Weekly Deep Dive: ${briefing.opportunities.length} Opportunities - Week of ${briefing.weekOf}`,
          html: emailHtml,
          text: emailText,
        });

        briefingsSent++;
        await recordToolSuccess(ToolNames.BRIEFINGS);

        // Log to database (track match type for analytics)
        await getSupabase().from('briefing_log').upsert({
          user_email: user.email,
          briefing_date: weekOf,
          briefing_type: 'weekly',
          briefing_content: briefing,
          items_count: briefing.opportunities.length,
          tools_included: ['weekly_deep_dive', matchType === 'exact' ? 'pre_computed_template' : 'prefix_fallback_template'],
          delivery_status: 'sent',
          email_sent_at: new Date().toISOString(),
        }, { onConflict: 'user_email,briefing_date,briefing_type' });

        if (!isTest) {
          await recordBriefingProgramDelivery(activeCohortId, user.email, 'weekly_deep_dive');
        }

        console.log(`[SendWeeklyFast] ✅ Sent to ${user.email}`);

      } catch (err) {
        briefingsFailed++;
        const errorMsg = err instanceof Error
          ? err.message
          : (typeof err === 'object' && err !== null && 'message' in err)
            ? String((err as { message: unknown }).message)
            : JSON.stringify(err);
        const errorStack = err instanceof Error ? err.stack : undefined;
        errors.push(`${user.email}: ${errorMsg}`);
        console.error(`[SendWeeklyFast] ❌ Failed for ${user.email}:`, err);

        // Log to tool_errors for dashboard visibility
        await logToolError({
          tool: ToolNames.BRIEFINGS,
          errorType: ErrorTypes.EMAIL_FAILURE,
          errorMessage: errorMsg,
          userEmail: user.email,
          errorStack,
          requestPath: '/api/cron/send-weekly-fast',
        }).catch(() => {}); // Don't let logging failure break the flow

        // Queue for automatic retry
        const userNaics = user.naics_codes || [];
        await queueForRetry(getSupabase(), user.email, userNaics, errorMsg, weekOf);
      }
    }

    const elapsed = Date.now() - startTime;
    console.log(`[SendWeeklyFast] Complete: ${briefingsSent} sent (${prefixMatchCount} prefix), ${noTemplateCount} no template`);

    return NextResponse.json({
      success: true,
      briefingsSent,
      briefingsSkipped,
      briefingsFailed,
      noTemplateCount,
      skipReasons: skipCounts,
      prefixMatchCount,
      templatesAvailable: templates.length,
      prefixMappings: prefixMap.size,
      totalUsersProcessed: usersToProcess.length,
      elapsed,
    });

  } catch (error) {
    console.error('[SendWeeklyFast] Fatal error:', error);
    // Properly serialize errors (handles Supabase errors which are plain objects)
    const errorMessage = error instanceof Error
      ? error.message
      : (typeof error === 'object' && error !== null && 'message' in error)
        ? String((error as { message: unknown }).message)
        : JSON.stringify(error);

    // Log to tool_errors for dashboard visibility
    await logToolError({
      tool: ToolNames.BRIEFINGS,
      errorType: ErrorTypes.INTERNAL,
      errorMessage,
      errorStack: error instanceof Error ? error.stack : undefined,
      requestPath: '/api/cron/send-weekly-fast',
    }).catch(() => {});

    return NextResponse.json({
      success: false,
      error: errorMessage,
      briefingsSent,
      briefingsFailed,
      elapsed: Date.now() - startTime,
    }, { status: 500 });
  }
}

function generateWeeklyEmailHtml(briefing: WeeklyBriefing, trackingToken?: string, { hideEmptyPlays = false } = {}): string {
  const preferencesUrl = MINDY_APP_URL;

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Weekly Deep Dive</title>
  <style>
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f3f4f6; }
    .container { max-width: 700px; margin: 0 auto; background: #ffffff; }
    .header { background: linear-gradient(135deg, ${BRAND_COLOR} 0%, ${ACCENT_COLOR} 100%); color: white; padding: 32px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 26px; font-weight: 700; }
    .header p { margin: 12px 0 0; font-size: 15px; opacity: 0.9; }
    .section { padding: 24px; }
    .section-header { margin-bottom: 20px; padding-bottom: 12px; border-bottom: 2px solid #e5e7eb; }
    .section-header h2 { margin: 0; font-size: 18px; color: ${BRAND_COLOR}; font-weight: 700; }
    .opportunity { background: #f9fafb; border-radius: 8px; padding: 20px; margin-bottom: 20px; border-left: 4px solid ${ACCENT_COLOR}; }
    .opp-rank { display: inline-block; width: 28px; height: 28px; background: ${BRAND_COLOR}; color: white; border-radius: 50%; text-align: center; line-height: 28px; font-size: 14px; font-weight: 700; margin-right: 10px; }
    .opp-title { font-size: 17px; font-weight: 700; color: #111827; margin: 0 0 15px; }
    .opp-meta-row { display: flex; margin-bottom: 6px; font-size: 13px; }
    .opp-meta-label { color: #6b7280; width: 100px; }
    .opp-meta-value { color: #111827; font-weight: 600; }
    .displacement-box { background: #fef3c7; border-radius: 6px; padding: 12px; margin: 12px 0; }
    .displacement-label { font-size: 11px; color: #92400e; font-weight: 700; text-transform: uppercase; margin-bottom: 4px; }
    .displacement-text { font-size: 14px; color: #78350f; margin: 0; line-height: 1.5; }
    .landscape-box { background: #f0f9ff; border-radius: 6px; padding: 12px; margin: 12px 0; }
    .landscape-label { font-size: 11px; color: #0369a1; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; }
    .landscape-item { font-size: 13px; color: #0c4a6e; margin: 4px 0; padding-left: 12px; border-left: 2px solid #0ea5e9; }
    .teaming-play { background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border-radius: 8px; padding: 20px; margin-bottom: 16px; border-left: 4px solid ${SUCCESS_COLOR}; }
    .play-number { background: ${SUCCESS_COLOR}; color: white; font-size: 12px; padding: 4px 10px; border-radius: 4px; font-weight: 700; }
    .play-name { font-size: 16px; font-weight: 700; color: #065f46; margin: 8px 0 0; }
    .opener-box { background: white; border-radius: 6px; padding: 14px; margin: 12px 0; border: 1px dashed #10b981; }
    .opener-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 6px; }
    .opener-text { font-size: 13px; color: #1f2937; line-height: 1.5; margin: 0; font-style: italic; }
    .signal-item { background: #eff6ff; border-radius: 8px; padding: 16px; margin-bottom: 12px; border-left: 4px solid #2563eb; }
    .signal-headline { font-size: 15px; font-weight: 700; color: #1e3a8a; margin: 0 0 6px; }
    .signal-meta { font-size: 11px; color: #1d4ed8; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; }
    .signal-implication { font-size: 13px; color: #1e3a8a; margin: 0; line-height: 1.5; }
    .signal-required { display: inline-block; margin-top: 10px; font-size: 11px; font-weight: 700; color: #92400e; background: #fef3c7; padding: 4px 8px; border-radius: 999px; }
    .calendar-item { display: flex; padding: 12px; background: #f9fafb; border-radius: 6px; margin-bottom: 8px; align-items: center; }
    .cal-date { font-size: 13px; font-weight: 700; color: ${BRAND_COLOR}; width: 100px; }
    .cal-event { font-size: 13px; color: #111827; flex: 1; }
    .cal-priority { font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 600; }
    .priority-high { background: #fee2e2; color: #991b1b; }
    .priority-medium { background: #fef3c7; color: #92400e; }
    .priority-low { background: #dbeafe; color: #1e40af; }
    .footer { background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb; }
    .footer p { margin: 0 0 8px; font-size: 12px; color: #6b7280; }
    .footer a { color: ${ACCENT_COLOR}; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>📊 Weekly Deep Dive</h1>
      <p>Week of ${briefing.weekOf} • ${briefing.opportunities.length} Opportunities Analyzed</p>
    </div>

    <div class="section">
      <div class="section-header">
        <h2>TOP ${briefing.opportunities.length} OPPORTUNITIES</h2>
      </div>
      ${briefing.opportunities.map(opp => `
        <div class="opportunity">
          <h3 class="opp-title">
            <span class="opp-rank">${opp.rank}</span>
            ${escapeHtml(opp.contractName)}
          </h3>
          <div style="margin-bottom: 12px;">
            <div class="opp-meta-row"><span class="opp-meta-label">Agency:</span><span class="opp-meta-value">${escapeHtml(opp.agency)}</span></div>
            <div class="opp-meta-row"><span class="opp-meta-label">Incumbent:</span><span class="opp-meta-value">${escapeHtml(opp.incumbent)}</span></div>
            <div class="opp-meta-row"><span class="opp-meta-label">Value:</span><span class="opp-meta-value" style="color: ${SUCCESS_COLOR};">$${formatValue(opp.value)}</span></div>
            <div class="opp-meta-row"><span class="opp-meta-label">Status:</span><span class="opp-meta-value">${escapeHtml(opp.status || opp.window)}</span></div>
            <div class="opp-meta-row"><span class="opp-meta-label">Why it matched:</span><span class="opp-meta-value">${escapeHtml(opp.marketMatchReason || '')}</span></div>
            <div class="opp-meta-row"><span class="opp-meta-label">Source:</span><span class="opp-meta-value">${escapeHtml(opp.sourceId || '')}</span></div>
          </div>
          <div class="displacement-box">
            <div class="displacement-label">Displacement Angle</div>
            <p class="displacement-text">${escapeHtml(opp.displacementAngle)}</p>
          </div>
          ${opp.competitiveLandscape?.length > 0 ? `
            <div class="landscape-box">
              <div class="landscape-label">Competitive Landscape</div>
              ${opp.competitiveLandscape.map(item => `<div class="landscape-item">${escapeHtml(item)}</div>`).join('')}
            </div>
          ` : ''}
        </div>
      `).join('')}
    </div>

    ${hideEmptyPlays && briefing.teamingPlays.length === 0 ? '' : `<div class="section" style="background: #f0fdf4;">
      <div class="section-header">
        <h2>🤝 TEAMING PLAYS</h2>
      </div>
      ${briefing.teamingPlays.map(play => `
        <div class="teaming-play">
          <span class="play-number">PLAY ${play.playNumber}</span>
          <h3 class="play-name">${escapeHtml(play.strategyName)}</h3>
          <p style="font-size: 14px; color: #047857; margin: 8px 0;"><strong>Target:</strong> ${escapeHtml(play.targetCompany)}</p>
          <div class="opener-box">
            <div class="opener-label">Suggested Opener</div>
            <p class="opener-text">"${escapeHtml(play.suggestedOpener)}"</p>
          </div>
        </div>
      `).join('')}
    </div>`}

    ${briefing.marketSignals?.length > 0 ? `
      <div class="section" style="background: #f8fafc;">
        <div class="section-header">
          <h2>📡 MARKET HIGHLIGHTS</h2>
        </div>
        ${briefing.marketSignals.map(signal => `
          <div class="signal-item">
            <h3 class="signal-headline">${escapeHtml(signal.headline)}</h3>
            <div class="signal-meta">${escapeHtml(displaySource(signal.source))}</div>
            <p class="signal-implication">${escapeHtml(signal.implication)}</p>
            ${signal.actionRequired ? '<span class="signal-required">ACTION REQUIRED</span>' : ''}
          </div>
        `).join('')}
      </div>
    ` : ''}

    ${briefing.calendar?.length > 0 ? `
      <div class="section" style="background: #faf5ff;">
        <div class="section-header">
          <h2>📅 KEY DATES</h2>
        </div>
        ${briefing.calendar.map(item => `
          <div class="calendar-item">
            <span class="cal-date">${escapeHtml(item.date)}</span>
            <span class="cal-event">${escapeHtml(item.event)}</span>
            <span class="cal-priority priority-${item.priority}">${item.priority.toUpperCase()}</span>
          </div>
        `).join('')}
      </div>
    ` : ''}

    <div class="footer">
      <p>Generated by <strong>Mindy</strong></p>
      <p><a href="${preferencesUrl}">Open Mindy Dashboard</a> | <a href="${preferencesUrl}">Manage Preferences</a></p>
      <p style="color: #94a3b8; font-size: 11px;">© ${new Date().getFullYear()} Mindy</p>
    </div>
  </div>
${trackingToken ? generateTrackingPixel(trackingToken) : ''}
</body>
</html>
`;
}

function generateWeeklyEmailText(briefing: WeeklyBriefing): string {
  let text = `📊 WEEKLY DEEP DIVE\nWeek of ${briefing.weekOf}\n${'='.repeat(40)}\n\n`;

  for (const opp of briefing.opportunities) {
    text += `${opp.rank}. ${opp.contractName}\n`;
    text += `   Source: ${opp.sourceId || ''}\n`;
    text += `   Agency: ${opp.agency}\n`;
    text += `   Incumbent: ${opp.incumbent}\n`;
    text += `   Value: $${formatValue(opp.value)}\n`;
    text += `   Status: ${opp.status || opp.window}\n`;
    text += `   Why it matched: ${opp.marketMatchReason || ''}\n`;
    if (opp.displacementAngle) {
      text += `   DISPLACEMENT: ${opp.displacementAngle}\n`;
    }
    text += '\n';
  }

  if (briefing.marketSignals?.length > 0) {
    text += `MARKET HIGHLIGHTS\n${'-'.repeat(20)}\n`;
    for (const signal of briefing.marketSignals) {
      text += `- ${signal.headline}\n`;
      text += `  Source: ${displaySource(signal.source)}\n`;
      text += `  ${signal.implication}\n`;
      if (signal.actionRequired) {
        text += `  ACTION REQUIRED\n`;
      }
      text += '\n';
    }
  }

  return text;
}
