/**
 * Admin: Send Daily + Weekly Briefing Types
 *
 * GET /api/admin/send-all-briefings?password=...&email=eric@govcongiants.com
 *
 * NEW RUBRIC (April 2026):
 * 1. Daily Brief → SAM.gov ACTIVE solicitations (bid NOW, deadlines matter)
 * 2. Weekly Deep Dive → USASpending recompete intel (position BEFORE RFP drops)
 *
 * Pursuit Brief (formerly #3) was retired 2026-09-28 — product decision, no
 * replacement. Its generator/email code was removed; type=pursuit is no longer
 * accepted and type=all sends daily + weekly only.
 */

import { reportedOffers, offersCompetitionLevel } from '@/lib/opportunities/offers';
import { NextRequest, NextResponse } from 'next/server';
import { expandNaicsForBriefing as expandNaicsCodes } from '@/lib/briefings/naics-briefing-expansion';
import Anthropic from '@anthropic-ai/sdk';
import { CLAUDE_QUALITY_MODEL, claudeResponseText, claudeShortCallParams } from '@/lib/llm/claude-models';
import { createClient } from '@supabase/supabase-js';
import { sendEmail } from '@/lib/send-email';
import { fetchSamOpportunities, fetchSamOpportunitiesFromCache, SAMOpportunity } from '@/lib/briefings/pipelines/sam-gov';
import { openSearchFailureReason } from '@/lib/alerts/open-search-failure';
import agencySatData from '@/data/agency-sat-friendliness.json';
import { MINDY_PREFERENCES_URL } from '@/lib/mindy/email-branding';
import { recordLlmUsage } from '@/lib/llm/usage-cost';

// Helper: Get SAT "Easy Entry" badge for an agency
/**
 * Shape of the frozen editorial file. `satPercent`/`microPercent` are the
 * hand-authored THRESHOLD INPUTS that chose each label in 2026-04; they are
 * NOT measurements and are deliberately NOT surfaced by the accessor below,
 * so they cannot reach a customer or a product decision.
 */
interface SatAgencyInfo {
  /** @deprecated editorial threshold input — never render, never treat as measured. */
  satPercent: number;
  /** @deprecated editorial threshold input — never render, never treat as measured. */
  microPercent: number;
  level: string;
  badge: string | null;
}

/** What callers get: a label and whether we have any editorial opinion at all. */
interface SatEditorialSignal {
  /** The label to render, or null when we have no opinion (render NOTHING). */
  badge: string | null;
  level: string;
  /** 'covered' = we hold an editorial opinion; 'uncovered' = no opinion, NOT negative. */
  coverage: 'covered' | 'uncovered';
}

/**
 * SAT-friendliness EDITORIAL SIGNAL (P0 decision, 2026-09-12 — Option B).
 *
 * This is an EDITORIAL / HEURISTIC label, NOT a measured score. The underlying
 * src/data/agency-sat-friendliness.json is a frozen hand-authored set covering
 * 19 agencies of ~250-307; it has no producer and cannot be reproduced. Customer
 * output is therefore LABEL-ONLY ("Easy Entry" / "SAT-Friendly") and no
 * percentage is ever rendered.
 *
 * RULES (docs/data-core-p0-decisions-approved.md):
 *   - never render a percentage to a customer
 *   - never imply the label is statistically derived
 *   - ABSENCE OF A LABEL IS NOT NEGATIVE EVIDENCE: the other ~230+ agencies are
 *     simply uncovered, not "unfriendly". Callers render nothing when badge is null.
 *   - a reproducible derivation exists at reports/generate-all/route.ts:871
 *     (satPercent = satCount/totalCount from live award data); replacing this
 *     frozen set with it is the approved LONG-TERM target, not done here.
 */
function getSatBadgeForAgency(agencyName: string): SatEditorialSignal {
  // `coverage: 'uncovered'` — NOT "low", NOT 0. An agency we have no editorial
  // opinion about must never be reported as unfriendly (Bug Prevention Rule #11:
  // unknown is not zero).
  if (!agencyName) return { badge: null, level: 'unknown', coverage: 'uncovered' };

  const agencies = agencySatData.agencies as Record<string, SatAgencyInfo>;
  const normalizedAgency = agencyName.toUpperCase().trim();

  // Try exact match first
  if (agencies[normalizedAgency]) {
    const data = agencies[normalizedAgency];
    return { badge: data.badge, level: data.level, coverage: 'covered' };
  }

  // Try partial matching for common variations
  for (const [key, data] of Object.entries(agencies)) {
    const keyWords = key.split(/[\s,]+/).filter(w => w.length > 3);
    const agencyWords = normalizedAgency.split(/[\s,]+/).filter(w => w.length > 3);

    // Check if key contains agency name or vice versa
    if (normalizedAgency.includes(key) || key.includes(normalizedAgency)) {
      return { badge: data.badge, level: data.level, coverage: 'covered' };
    }

    // Check for significant word overlap (e.g., "DEFENSE" or "AGRICULTURE")
    // BUG FIXED (P0 repair, 2026-09-12): this previously matched on >= 1 shared
    // word, so ANY agency name containing "DEPARTMENT" inherited the first
    // DEPARTMENT entry's badge — e.g. an uncovered Department of Commerce would
    // render Veterans Affairs' "Easy Entry". That is the inverse of the approved
    // rule: absence of an editorial opinion was rendering as a POSITIVE claim
    // about a different agency. Generic org words are now stopworded and a match
    // requires a DISTINCTIVE shared word.
    const GENERIC = new Set(['DEPARTMENT', 'DEPT', 'OFFICE', 'AGENCY', 'ADMINISTRATION',
      'BUREAU', 'FEDERAL', 'NATIONAL', 'UNITED', 'STATES', 'SERVICE', 'SERVICES',
      'COMMISSION', 'AUTHORITY', 'CENTER', 'CENTRE', 'GENERAL']);
    const distinctiveKeyWords = keyWords.filter(w => !GENERIC.has(w));
    const distinctiveAgencyWords = agencyWords.filter(w => !GENERIC.has(w));
    const matchingWords = distinctiveKeyWords.filter(kw =>
      distinctiveAgencyWords.some(aw => aw.includes(kw) || kw.includes(aw)));
    if (matchingWords.length >= 1 && distinctiveKeyWords.length > 0) {
      return { badge: data.badge, level: data.level, coverage: 'covered' };
    }
  }

  return { badge: null, level: 'unknown', coverage: 'uncovered' };
}

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const getAnthropicBriefingKey = () => process.env.BRIEFING_ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY;

// NAICS query-time expansion is the SHARED curated table now (naics-briefing-expansion.ts).
// This route's private copy was MISSING the no-match fallback → an unmatched code dropped entirely;
// the shared version keeps it (per-code). Aliased so the call sites don't churn.

// Helper: Get date N days ago in MM/dd/yyyy format for SAM.gov
function getDateDaysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}/${day}/${date.getFullYear()}`;
}

// Helper: Calculate days until deadline
function getDaysUntil(dateString: string): number {
  if (!dateString) return 999;
  const target = new Date(dateString);
  const today = new Date();
  return Math.ceil((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

// Helper: Format ISO date to SAM.gov style (Apr 07, 2026 12:00 PM EDT)
function formatSamDate(isoDateString: string): string {
  if (!isoDateString) return 'TBD';
  try {
    const date = new Date(isoDateString);
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = months[date.getMonth()];
    const day = String(date.getDate()).padStart(2, '0');
    const year = date.getFullYear();
    let hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    // Determine timezone abbreviation
    const tzOffset = date.getTimezoneOffset();
    let tz = 'ET';
    if (isoDateString.includes('-04:00') || isoDateString.includes('-0400')) tz = 'EDT';
    else if (isoDateString.includes('-05:00') || isoDateString.includes('-0500')) tz = 'EST';
    else if (isoDateString.includes('Z')) tz = 'UTC';
    return `${month} ${day}, ${year} ${hours}:${minutes} ${ampm} ${tz}`;
  } catch {
    return isoDateString;
  }
}

interface ContractForBriefing {
  contractNumber: string;
  contractName: string;
  agency: string;
  incumbent: string;
  value: number;
  naicsCode: string;
  expirationDate: string;
  daysUntilExpiration: number;
  setAside: string;
  description: string;
  /** null = not reported on the award (never 0). */
  numberOfBids?: number | null;
  competitionLevel?: string;
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const password = searchParams.get('password');
  const toEmail = searchParams.get('email')?.toLowerCase().trim();
  // Optional: filter which briefing type(s) to send
  // type=daily | type=weekly | type=all (default = daily + weekly)
  const briefingType = searchParams.get('type')?.toLowerCase() || 'all';
  const sendDaily = briefingType === 'all' || briefingType === 'daily';
  const sendWeekly = briefingType === 'all' || briefingType === 'weekly';

  if (password !== ADMIN_PASSWORD) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!toEmail) {
    return NextResponse.json({ error: 'Email required (?email=...)' }, { status: 400 });
  }

  const anthropicKey = getAnthropicBriefingKey();
  if (!anthropicKey) {
    return NextResponse.json({ error: 'BRIEFING_ANTHROPIC_API_KEY or ANTHROPIC_API_KEY not configured' }, { status: 500 });
  }

  const anthropic = new Anthropic({ apiKey: anthropicKey });

  // Get user's NAICS codes from settings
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

  const { data: userSettings, error: userSettingsErr } = await getSupabase()
    .from('user_notification_settings')
    .select('naics_codes, agencies, keywords')
    .eq('user_email', toEmail)
    .single();
  // A genuine "no row" (PGRST116) is fine here — we fall back to default NAICS below. But a real
  // query error (e.g. a renamed column) must surface, not silently become the default profile.
  if (userSettingsErr && userSettingsErr.code !== 'PGRST116') {
    console.error('[SendAllBriefings] user_notification_settings query failed:', userSettingsErr);
  }

  const userNaics = userSettings?.naics_codes || ['541512', '541611'];
  const userAgencies = userSettings?.agencies || [];
  const userKeywords = userSettings?.keywords || [];

  console.log(`[SendAllBriefings] User NAICS codes: ${userNaics.join(', ')}`);

  // Expand NAICS codes (3-digit → 6-digit)
  const expandedNaics = expandNaicsCodes(userNaics);
  console.log(`[SendAllBriefings] Expanded NAICS: ${expandedNaics.join(', ')}`);

  // ============ FETCH DATA FOR BOTH BRIEFING TYPES ============

  // 1. SAM.gov Opportunities for Daily Brief (ACTIVE solicitations)
  const SAM_API_KEY = process.env.SAM_API_KEY || '';
  let samOpportunities: SAMOpportunity[] = [];
  let samDebug: { keyPresent: boolean; keyPrefix: string; totalRecords?: number } = {
    keyPresent: !!SAM_API_KEY,
    keyPrefix: SAM_API_KEY ? SAM_API_KEY.substring(0, 15) + '...' : 'NO KEY',
  };

  console.log(`[SendAllBriefings] SAM_API_KEY present: ${SAM_API_KEY ? 'YES (' + SAM_API_KEY.substring(0, 15) + '...)' : 'NO'}`);

  try {
    console.log(`[SendAllBriefings] Fetching SAM.gov opportunities from CACHE for NAICS: ${expandedNaics.slice(0, 5).join(', ')}...`);
    // Use Supabase cache instead of live API (24,468 cached opportunities)
    const samResult = await fetchSamOpportunitiesFromCache({
      naicsCodes: expandedNaics.slice(0, 10),
      limit: 50,
    });
    if (samResult.queryStatus === 'error') {
      return NextResponse.json({ success: false, error: openSearchFailureReason(samResult.queryError) }, { status: 503 });
    }
    samOpportunities = samResult.opportunities;
    samDebug.totalRecords = samResult.totalRecords;
    console.log(`[SendAllBriefings] SAM.gov CACHE: ${samOpportunities.length} active opportunities found (total: ${samResult.totalRecords})`);
  } catch (err) {
    console.error('[SendAllBriefings] SAM.gov cache fetch error:', err);
    return NextResponse.json({
      success: false,
      error: openSearchFailureReason({ message: err instanceof Error ? err.message : String(err) }),
    }, { status: 503 });
  }

  // 2. USASpending for Weekly Deep Dive (RECOMPETE intel)
  const allContracts: ContractForBriefing[] = [];
  for (const naics of expandedNaics.slice(0, 5)) {
    try {
      console.log(`[SendAllBriefings] Fetching USASpending contracts for NAICS ${naics}...`);
      const response = await fetch(`https://api.usaspending.gov/api/v2/search/spending_by_award/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filters: {
            time_period: [{ start_date: '2022-01-01', end_date: '2027-12-31' }],
            award_type_codes: ['A', 'B', 'C', 'D'],
            naics_codes: { require: [naics] },
          },
          fields: [
            'Award ID', 'Recipient Name', 'Start Date', 'End Date',
            'Award Amount', 'Awarding Agency', 'Awarding Sub Agency',
            'generated_internal_id'
          ],
          page: 1,
          limit: 25,
          sort: 'Award Amount',
          order: 'desc',
        }),
      });

      if (!response.ok) continue;

      const data = await response.json();
      const awards = data.results || [];

      for (const award of awards.slice(0, 5)) {
        const awardId = award.generated_internal_id || award['Award ID'];
        try {
          const detailRes = await fetch(`https://api.usaspending.gov/api/v2/awards/${awardId}/`);
          if (detailRes.ok) {
            const detail = await detailRes.json();
            const contractData = detail.latest_transaction_contract_data || {};
            const periodPerf = detail.period_of_performance || {};
            const endDate = periodPerf.end_date || award['End Date'] || '';
            const daysUntil = endDate ? Math.ceil((new Date(endDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)) : 180;

            // Not reported → null + 'unknown' — never "0 bids" / sole source (offers.ts).
            const numberOfBids = reportedOffers(contractData.number_of_offers_received);
            const competitionLevel = offersCompetitionLevel(numberOfBids);

            allContracts.push({
              contractNumber: detail.piid || award['Award ID'],
              contractName: detail.description || `${naics} Contract - ${detail.awarding_agency?.toptier_agency?.name || 'Federal'}`,
              agency: detail.awarding_agency?.toptier_agency?.name || award['Awarding Agency'] || '',
              incumbent: detail.recipient?.recipient_name || award['Recipient Name'] || '',
              value: detail.total_obligation || Number(award['Award Amount']) || 0,
              naicsCode: naics,
              expirationDate: endDate,
              daysUntilExpiration: daysUntil,
              setAside: contractData.type_set_aside_description || 'Not reported',
              description: detail.description || `Federal contract in NAICS ${naics}`,
              numberOfBids,
              competitionLevel,
            });
          }
        } catch (detailErr) {
          console.error(`[SendAllBriefings] Error fetching award detail:`, detailErr);
        }
      }
    } catch (err) {
      console.error(`[SendAllBriefings] Error fetching NAICS ${naics}:`, err);
    }
  }

  allContracts.sort((a, b) => b.value - a.value);
  const topContracts = allContracts.slice(0, 15);

  console.log(`[SendAllBriefings] USASpending: ${allContracts.length} contracts, using top ${topContracts.length}`);

  // Need at least one data source
  if (samOpportunities.length === 0 && topContracts.length === 0) {
    return NextResponse.json({
      success: false,
      error: 'No data found for user NAICS codes',
      naicsCodes: userNaics,
      expandedNaics,
    }, { status: 400 });
  }

  const results = {
    daily: { success: false, error: '' },
    weekly: { success: false, error: '' },
  };

  // 1. Generate and send Daily Brief (NEW: SAM.gov Active Solicitations)
  if (sendDaily) {
    try {
      if (samOpportunities.length > 0) {
        console.log(`[SendAllBriefings] Generating Daily Brief with ${samOpportunities.length} SAM.gov opportunities...`);
        const dailyBriefing = await generateDailyBriefFromSam(anthropic, samOpportunities);
        const dailyHtml = generateDailyEmailHtmlFromSam(dailyBriefing, toEmail);
        const dailyText = generateDailyEmailTextFromSam(dailyBriefing, toEmail);

        const urgentCount = dailyBriefing.opportunities.filter(o => o.daysRemaining <= 14).length;
        await sendEmail({
          to: toEmail,
          subject: `[1/2] DAILY BRIEF: 📋 ${dailyBriefing.opportunities.length} Active Solicitations${urgentCount > 0 ? ` (${urgentCount} due soon!)` : ''} - BID NOW`,
          html: dailyHtml,
          text: dailyText,
        });

        results.daily = { success: true, error: '' };
        console.log(`[SendAllBriefings] Daily Brief (SAM.gov) sent`);
      } else {
        // Fallback to old USASpending-based Daily Brief if no SAM.gov opps
        console.log(`[SendAllBriefings] No SAM.gov opps, using USASpending fallback...`);
        const dailyBriefing = await generateDailyBrief(anthropic, topContracts);
        const dailyHtml = generateDailyEmailHtml(dailyBriefing, toEmail);
        const dailyText = generateDailyEmailText(dailyBriefing, toEmail);

        await sendEmail({
          to: toEmail,
          subject: `[1/2] DAILY BRIEF: 🎯 ${dailyBriefing.opportunities.length} Displacement Opportunities`,
          html: dailyHtml,
          text: dailyText,
        });

        results.daily = { success: true, error: '' };
        console.log(`[SendAllBriefings] Daily Brief (fallback) sent`);
      }
    } catch (err) {
      console.error('[SendAllBriefings] Daily Brief error:', err);
      results.daily = { success: false, error: String(err) };
    }
  } else {
    results.daily = { success: true, error: 'skipped' };
  }

  // 2. Generate and send Weekly Deep Dive (with SAM.gov status enrichment)
  if (sendWeekly) {
    try {
      console.log(`[SendAllBriefings] Generating Weekly Deep Dive with SAM.gov status...`);
      const weeklyBriefing = await generateWeeklyDeepDive(anthropic, topContracts, samOpportunities);
      const weeklyHtml = generateWeeklyEmailHtml(weeklyBriefing);
      const weeklyText = generateWeeklyEmailText(weeklyBriefing);

      await sendEmail({
        to: toEmail,
        subject: `[2/2] WEEKLY DEEP DIVE: ${weeklyBriefing.opportunities.length} Opportunities Analyzed - Week of ${weeklyBriefing.weekOf}`,
        html: weeklyHtml,
        text: weeklyText,
      });

      results.weekly = { success: true, error: '' };
      console.log(`[SendAllBriefings] Weekly Deep Dive sent`);
    } catch (err) {
      console.error('[SendAllBriefings] Weekly error:', err);
      results.weekly = { success: false, error: String(err) };
    }
  } else {
    results.weekly = { success: true, error: 'skipped' };
  }

  const allSuccess = results.daily.success && results.weekly.success;

  // Build message based on which briefings were actually sent
  const sentTypes: string[] = [];
  if (sendDaily && results.daily.error !== 'skipped') sentTypes.push('daily');
  if (sendWeekly && results.weekly.error !== 'skipped') sentTypes.push('weekly');

  const message = sentTypes.length === 0
    ? 'No briefings sent (all skipped)'
    : `${sentTypes.join(', ')} briefing(s) sent to ${toEmail}`;

  return NextResponse.json({
    success: allSuccess,
    toEmail,
    briefingType,
    naicsUsed: userNaics,
    expandedNaics,
    samOpportunities: samOpportunities.length,
    samDebug, // Debug info for SAM.gov API
    usaSpendingContracts: topContracts.length,
    results,
    message,
  });
}

// ============ SAM.gov DAILY BRIEF GENERATOR (NEW) ============

interface SamDailyOpportunity {
  rank: number;
  title: string;
  agency: string;
  naicsCode: string;
  setAside: string | null;
  responseDeadline: string;
  daysRemaining: number;
  noticeType: string;
  solicitationNumber: string;
  samLink: string;
  quickWinAssessment: string;
  postedDate: string;
}

interface SamDailyBriefing {
  date: string;
  opportunities: SamDailyOpportunity[];
  deadlinesThisWeek: { title: string; fullTitle: string; deadline: string; daysRemaining: number; samLink: string; noticeType: string; noticeId: string; agency: string; naicsCode: string; setAside: string }[];
  actionTips: string[];
  noticeSummary: { rfp: number; rfq: number; sourcesSought: number; preSol: number; combined: number; other: number };
}

async function generateDailyBriefFromSam(anthropic: Anthropic, samOpportunities: SAMOpportunity[]): Promise<SamDailyBriefing> {
  // Sort by deadline (soonest first) and filter active
  const sorted = [...samOpportunities]
    .filter(o => o.active && o.responseDeadline)
    .sort((a, b) => new Date(a.responseDeadline).getTime() - new Date(b.responseDeadline).getTime())
    .slice(0, 10);

  // Ask Claude for strategic analysis of each opportunity
  const prompt = `You are a senior GovCon capture strategist. Analyze these ACTIVE SAM.gov solicitations and provide quick win assessments.

ACTIVE SOLICITATIONS (FROM SAM.gov):
${JSON.stringify(sorted.map(o => ({
  title: o.title,
  agency: o.department,
  naics: o.naicsCode,
  setAside: o.setAsideDescription || 'Full & Open',
  deadline: o.responseDeadline,
  type: o.noticeType,
  description: o.description?.slice(0, 300),
})), null, 2)}

For each opportunity, generate a "quickWinAssessment" - ONE sentence explaining:
- WHY this is winnable for a small/mid business
- What makes it actionable NOW
- Key consideration (timeline, teaming, set-aside advantage)

Also provide 3 "actionTips" - brief actionable advice for this batch of opportunities.

Return JSON:
{
  "assessments": [
    { "title": "exact title from input", "quickWinAssessment": "one sentence assessment" }
  ],
  "actionTips": ["tip 1", "tip 2", "tip 3"]
}

Return ONLY valid JSON.`;

  let assessmentsMap: Record<string, string> = {};
  let actionTips: string[] = [];

  try {
    const message = await anthropic.messages.create({
      model: CLAUDE_QUALITY_MODEL,
      ...claudeShortCallParams(CLAUDE_QUALITY_MODEL, 2000),
      messages: [{ role: 'user', content: prompt }],
    });
    // Cost attribution (#2970): this direct Claude call logged nothing.
    void recordLlmUsage({ tool: 'briefing_send', job: 'sam_daily_brief', provider: 'claude', model: CLAUDE_QUALITY_MODEL, usage: message.usage });

    const text = claudeResponseText(message.content);
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const data = JSON.parse(jsonMatch[0]);
      assessmentsMap = Object.fromEntries(
        (data.assessments || []).map((a: any) => [a.title, a.quickWinAssessment])
      );
      actionTips = data.actionTips || [];
    }
  } catch (err) {
    console.error('[DailyBriefSam] Claude analysis error:', err);
  }

  // Build the briefing
  const opportunities: SamDailyOpportunity[] = sorted.slice(0, 5).map((opp, idx) => ({
    rank: idx + 1,
    title: opp.title,
    agency: opp.department || opp.subTier || 'Federal',
    naicsCode: opp.naicsCode,
    setAside: opp.setAsideDescription || opp.setAside,
    responseDeadline: formatSamDate(opp.responseDeadline),
    daysRemaining: getDaysUntil(opp.responseDeadline),
    noticeType: opp.noticeType,
    solicitationNumber: opp.solicitationNumber,
    samLink: opp.uiLink || `https://sam.gov/opp/${opp.noticeId}/view`,
    quickWinAssessment: assessmentsMap[opp.title] || 'Active opportunity matching your NAICS - review requirements and deadline.',
    postedDate: formatSamDate(opp.postedDate),
  }));

  // Deadlines this week
  const weekFromNow = 7;
  const deadlinesThisWeek = sorted
    .filter(o => getDaysUntil(o.responseDeadline) <= weekFromNow && getDaysUntil(o.responseDeadline) >= 0)
    .map(o => ({
      title: o.title.slice(0, 60) + (o.title.length > 60 ? '...' : ''),
      fullTitle: o.title,
      deadline: o.responseDeadline,
      daysRemaining: getDaysUntil(o.responseDeadline),
      samLink: o.uiLink || `https://sam.gov/opp/${o.noticeId}/view`,
      noticeType: o.noticeType || 'Notice',
      noticeId: o.solicitationNumber || o.noticeId || '',
      agency: o.department || o.subTier || '',
      naicsCode: o.naicsCode || '',
      setAside: o.setAside || '',
    }));

  // Count notice types for summary
  const noticeSummary = { rfp: 0, rfq: 0, sourcesSought: 0, preSol: 0, combined: 0, other: 0 };
  for (const opp of sorted) {
    const type = (opp.noticeType || '').toLowerCase();
    if (type.includes('solicitation') || type.includes('rfp')) {
      noticeSummary.rfp++;
    } else if (type.includes('rfq') || type.includes('quote')) {
      noticeSummary.rfq++;
    } else if (type.includes('source') || type.includes('rfi') || type.includes('market research')) {
      noticeSummary.sourcesSought++;
    } else if (type.includes('presol') || type.includes('intent') || type.includes('pre-sol')) {
      noticeSummary.preSol++;
    } else if (type.includes('combined')) {
      noticeSummary.combined++;
    } else {
      noticeSummary.other++;
    }
  }

  return {
    date: new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    opportunities,
    deadlinesThisWeek,
    actionTips: actionTips.length > 0 ? actionTips : [
      'Review solicitation documents within 48 hours of receiving this brief',
      'Identify teaming partners for larger opportunities',
      'Check SAM.gov for amendments and Q&A updates',
    ],
    noticeSummary,
  };
}

// SAM.gov Daily Brief Email HTML
function generateDailyEmailHtmlFromSam(briefing: SamDailyBriefing, userEmail?: string): string {
  const actionBaseUrl = 'https://getmindy.ai/api/actions/add-to-pipeline';
  const getUrgencyColor = (days: number) => {
    if (days <= 3) return '#dc2626'; // Red
    if (days <= 7) return '#f97316'; // Orange
    if (days <= 14) return '#eab308'; // Yellow
    return '#22c55e'; // Green
  };

  const getUrgencyLabel = (days: number) => {
    if (days <= 0) return 'DUE TODAY';
    if (days === 1) return 'DUE TOMORROW';
    if (days <= 3) return 'URGENT';
    if (days <= 7) return 'THIS WEEK';
    return `${days} DAYS`;
  };

  const getNoticeTypeInfo = (noticeType: string): { label: string; cssClass: string } => {
    const type = (noticeType || '').toLowerCase();
    if (type.includes('solicitation') || type.includes('rfp')) {
      return { label: 'RFP', cssClass: 'type-rfp' };
    } else if (type.includes('rfq') || type.includes('quote')) {
      return { label: 'RFQ', cssClass: 'type-rfq' };
    } else if (type.includes('source') || type.includes('rfi') || type.includes('market research')) {
      return { label: 'Sources Sought', cssClass: 'type-sources' };
    } else if (type.includes('presol') || type.includes('intent') || type.includes('pre-sol')) {
      return { label: 'Pre-Sol', cssClass: 'type-presol' };
    } else if (type.includes('combined')) {
      return { label: 'Combined', cssClass: 'type-combined' };
    }
    return { label: 'Notice', cssClass: 'type-other' };
  };

  const getBadgeStyle = (cssClass: string): string => {
    const styles: Record<string, string> = {
      'type-rfp': 'background:#dbeafe;color:#1e40af;',
      'type-rfq': 'background:#fef3c7;color:#92400e;',
      'type-sources': 'background:#d1fae5;color:#065f46;',
      'type-presol': 'background:#f3e8ff;color:#6b21a8;',
      'type-combined': 'background:#fce7f3;color:#9d174d;',
      'type-other': 'background:#f3f4f6;color:#374151;',
    };
    return styles[cssClass] || styles['type-other'];
  };

  const getSatBadgeStyle = (level: string): string => {
    if (level === 'high') return 'background:#dcfce7;color:#166534;';
    if (level === 'moderate') return 'background:#fef9c3;color:#854d0e;';
    return 'background:#f3f4f6;color:#374151;';
  };

  const renderBadge = (label: string, style: string): string => (
    `<span style="display:inline-block;${style}font-size:12px;line-height:16px;font-weight:700;padding:4px 8px;border-radius:6px;margin:0 6px 6px 0;white-space:nowrap;">${escapeHtml(label)}</span>`
  );

  const renderMetaRow = (label: string, value: string): string => `
    <tr>
      <td class="meta-cell-label" style="width:120px;padding:4px 10px 4px 0;color:#6b7280;font-size:12px;line-height:18px;text-transform:uppercase;vertical-align:top;">${label}</td>
      <td class="meta-cell-value" style="padding:4px 0;color:#111827;font-size:14px;line-height:20px;font-weight:700;vertical-align:top;">${escapeHtml(value)}</td>
    </tr>
  `;

  const renderButton = (href: string, label: string, background: string, width = 160): string => `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="display:inline-table;margin:0 8px 8px 0;">
      <tr>
        <td bgcolor="${background}" style="background:${background};border-radius:8px;text-align:center;">
          <a href="${href}" target="_blank" style="display:inline-block;width:${width}px;padding:12px 0;color:#ffffff !important;text-decoration:none !important;font-size:14px;line-height:18px;font-weight:700;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
            <span style="color:#ffffff !important;text-decoration:none !important;">${label}</span>
          </a>
        </td>
      </tr>
    </table>
  `;

  const renderOpportunityCard = (opp: SamDailyOpportunity): string => {
    const oppTypeInfo = getNoticeTypeInfo(opp.noticeType);
    const satInfo = getSatBadgeForAgency(opp.agency);
    const muteHref = `https://getmindy.ai/api/actions/mute-opportunity?email=${encodeURIComponent(userEmail || '')}&title=${encodeURIComponent(opp.title)}&notice_id=${encodeURIComponent(opp.solicitationNumber || '')}`;
    const badges = [
      renderBadge(oppTypeInfo.label, getBadgeStyle(oppTypeInfo.cssClass)),
      satInfo.badge ? renderBadge(satInfo.badge, getSatBadgeStyle(satInfo.level)) : '',
      renderBadge(getUrgencyLabel(opp.daysRemaining), `background:${getUrgencyColor(opp.daysRemaining)};color:#ffffff;`),
    ].join('');

    return `
      <div class="opp-card">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            <td style="width:36px;vertical-align:top;padding:0 10px 10px 0;">
              <div style="width:30px;height:30px;border-radius:18px;background:#059669;color:#ffffff;text-align:center;font-size:14px;line-height:30px;font-weight:700;">${opp.rank}</div>
            </td>
            <td style="vertical-align:top;padding:0 0 10px 0;">
              <h3 style="font-size:18px;line-height:24px;font-weight:800;color:#111827;margin:0 0 10px 0;">${escapeHtml(opp.title)}</h3>
              <div style="line-height:22px;">${badges}</div>
            </td>
          </tr>
        </table>

        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 12px 0;">
          ${renderMetaRow('Agency', opp.agency)}
          ${renderMetaRow('Posted', opp.postedDate)}
          ${renderMetaRow('Response Due', opp.responseDeadline)}
          ${renderMetaRow('NAICS', opp.naicsCode)}
          ${renderMetaRow('Set-Aside', opp.setAside || 'Full & Open')}
        </table>

        <div class="assessment-box">
          <div class="assessment-label">Quick Win Assessment</div>
          <p class="assessment-text">${escapeHtml(opp.quickWinAssessment)}</p>
        </div>

        <div style="margin-top:14px;">
          ${renderButton(opp.samLink, 'View on SAM.gov ->', '#059669', 180)}
          ${userEmail ? renderButton(muteHref, 'Not Interested', '#475569', 150) : ''}
        </div>
      </div>
    `;
  };

  const renderDeadlineItem = (d: SamDailyBriefing['deadlinesThisWeek'][number]): string => {
    const typeInfo = getNoticeTypeInfo(d.noticeType);
    const satInfo = getSatBadgeForAgency(d.agency);
    const muteHref = `https://getmindy.ai/api/actions/mute-opportunity?email=${encodeURIComponent(userEmail || '')}&title=${encodeURIComponent(d.fullTitle)}&notice_id=${encodeURIComponent(d.noticeId)}`;
    const daysLabel = d.daysRemaining === 0 ? 'TODAY' : d.daysRemaining === 1 ? 'TOMORROW' : `${d.daysRemaining} days`;
    const badges = [
      renderBadge(typeInfo.label, getBadgeStyle(typeInfo.cssClass)),
      satInfo.badge ? renderBadge(satInfo.badge, getSatBadgeStyle(satInfo.level)) : '',
    ].join('');

    return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-bottom:1px dashed #fcd34d;">
        <tr>
          <td style="padding:14px 0 8px 0;color:#78350f;font-size:16px;line-height:22px;font-weight:700;">
            ${escapeHtml(d.title)}
          </td>
        </tr>
        <tr>
          <td style="padding:0 0 8px 0;line-height:22px;">
            ${badges}
            <span style="display:inline-block;background:${getUrgencyColor(d.daysRemaining)};color:#ffffff;font-size:13px;line-height:18px;font-weight:800;padding:6px 10px;border-radius:7px;margin:0 6px 6px 0;white-space:nowrap;">${daysLabel}</span>
          </td>
        </tr>
        ${userEmail ? `
        <tr>
          <td style="padding:0 0 14px 0;">
            ${renderButton(d.samLink, 'View ->', '#059669', 96)}
            ${renderButton(muteHref, 'Not Interested', '#475569', 132)}
          </td>
        </tr>
        ` : ''}
      </table>
    `;
  };

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!-- Light-only: stop mobile clients auto-inverting (which buried BUYER/POSTED
       labels + values on dark backgrounds). Mirrors the sam-green template fix. -->
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light only">
  <title>Daily Brief - Active Solicitations</title>
  <style>
    :root { color-scheme: light only; supported-color-schemes: light only; }
    @media (prefers-color-scheme: dark) {
      .container { background: #ffffff !important; }
      .meta-cell-label { color: #6b7280 !important; }
      .meta-cell-value { color: #111827 !important; }
      .opp-title, .opp-meta-value { color: #111827 !important; }
    }
    [data-ogsc] .meta-cell-value, [data-ogsb] .meta-cell-value { color: #111827 !important; }
    [data-ogsc] .meta-cell-label, [data-ogsb] .meta-cell-label { color: #6b7280 !important; }
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f3f4f6; }
    .container { max-width: 680px; margin: 0 auto; background: #ffffff; }
    .header { background: linear-gradient(135deg, #059669 0%, #10b981 100%); color: white; padding: 32px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 26px; font-weight: 700; }
    .header p { margin: 12px 0 0; font-size: 15px; opacity: 0.95; }
    .header-badge { display: inline-block; background: rgba(255,255,255,0.2); padding: 6px 14px; border-radius: 20px; font-size: 13px; margin-top: 12px; }
    .section { padding: 24px; }
    .section-header { margin-bottom: 16px; padding-bottom: 12px; border-bottom: 2px solid #e5e7eb; }
    .section-header h2 { margin: 0; font-size: 16px; color: #059669; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
    .opp-card { background: #f9fafb; border-radius: 10px; padding: 20px; margin-bottom: 16px; border-left: 4px solid #059669; }
    .opp-header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px; flex-wrap: wrap; gap: 8px; }
    .opp-rank { display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px; background: #059669; color: white; border-radius: 50%; font-size: 13px; font-weight: 700; flex-shrink: 0; }
    .opp-title { font-size: 15px; font-weight: 700; color: #111827; margin: 0; flex: 1; padding-left: 10px; }
    .opp-type-badge { display: inline-block; font-size: 10px; font-weight: 600; padding: 3px 8px; border-radius: 4px; white-space: nowrap; }
    .urgency-badge { padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 700; color: white; white-space: nowrap; }
    .opp-meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; margin: 12px 0; font-size: 13px; }
    .opp-meta-item { display: flex; flex-direction: column; }
    .opp-meta-label { color: #6b7280; font-size: 11px; text-transform: uppercase; }
    .opp-meta-value { color: #111827; font-weight: 600; }
    .assessment-box { background: #ecfdf5; border-radius: 6px; padding: 12px; margin: 12px 0; }
    .assessment-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 4px; }
    .assessment-text { font-size: 14px; color: #065f46; margin: 0; line-height: 1.5; }
    .sam-link { display: inline-block; background: #059669; color: white; padding: 10px 20px; border-radius: 6px; font-size: 13px; font-weight: 600; text-decoration: none; margin-top: 12px; }
    .sam-link:hover { background: #047857; }
    .deadline-section { background: #fef3c7; border-radius: 8px; padding: 16px; margin-top: 16px; }
    .deadline-header { font-size: 14px; font-weight: 700; color: #92400e; margin: 0 0 12px; }
    .deadline-item { display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px dashed #fcd34d; }
    .deadline-item:last-child { border-bottom: none; }
    .deadline-title { font-size: 13px; color: #78350f; flex: 1; }
    .deadline-days { font-size: 12px; font-weight: 700; padding: 3px 8px; border-radius: 4px; color: white; }
    .tips-section { background: #eff6ff; border-radius: 8px; padding: 16px; margin-top: 16px; }
    .tips-header { font-size: 14px; font-weight: 700; color: #1e40af; margin: 0 0 12px; }
    .tip-item { font-size: 13px; color: #1e3a8a; padding: 6px 0; padding-left: 20px; position: relative; }
    .tip-item:before { content: "✓"; position: absolute; left: 0; color: #3b82f6; font-weight: bold; }
    .footer { background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb; }
    .footer p { margin: 0 0 8px; font-size: 12px; color: #6b7280; }
    .footer a { color: #059669; text-decoration: none; }
    .source-badge { display: inline-block; background: #d1fae5; color: #065f46; padding: 4px 10px; border-radius: 4px; font-size: 11px; font-weight: 600; margin-top: 8px; }
    .notice-summary { background: #f0f9ff; padding: 16px; margin: 0; border-bottom: 1px solid #bae6fd; }
    .notice-summary-title { font-size: 12px; font-weight: 700; color: #0369a1; margin: 0 0 10px; text-transform: uppercase; letter-spacing: 0.5px; }
    .notice-pills { display: flex; flex-wrap: wrap; gap: 8px; }
    .notice-pill { display: inline-flex; align-items: center; padding: 4px 10px; border-radius: 16px; font-size: 12px; font-weight: 600; }
    .notice-pill-count { margin-right: 4px; }
    .pill-rfp { background: #dbeafe; color: #1e40af; }
    .pill-rfq { background: #fef3c7; color: #92400e; }
    .pill-sources { background: #d1fae5; color: #065f46; }
    .pill-presol { background: #f3e8ff; color: #6b21a8; }
    .pill-combined { background: #fce7f3; color: #9d174d; }
    .pill-other { background: #f3f4f6; color: #374151; }
    .deadline-type { display: inline-block; font-size: 10px; font-weight: 600; padding: 2px 6px; border-radius: 4px; margin-left: 8px; vertical-align: middle; }
    .type-rfp { background: #dbeafe; color: #1e40af; }
    .type-rfq { background: #fef3c7; color: #92400e; }
    .type-sources { background: #d1fae5; color: #065f46; }
    .type-presol { background: #f3e8ff; color: #6b21a8; }
    .type-combined { background: #fce7f3; color: #9d174d; }
    .type-other { background: #f3f4f6; color: #374151; }
    .sat-badge { display: inline-block; font-size: 10px; font-weight: 600; padding: 3px 8px; border-radius: 4px; white-space: nowrap; margin-left: 4px; }
    .sat-high { background: #dcfce7; color: #166534; }
    .sat-moderate { background: #fef9c3; color: #854d0e; }
  </style>
</head>
<body>
  <div class="container">
    <!-- Market Intelligence FREE PREVIEW Banner -->
    <div style="background: linear-gradient(90deg, #dc2626 0%, #ef4444 100%); padding: 12px 20px; text-align: center;">
      <p style="color: white; margin: 0; font-size: 13px; font-weight: 600;">
        🎯 Market Intelligence • FREE PREVIEW during beta • Personalized win analysis + strategic teaming plays
      </p>
    </div>

    <div class="header">
      <h1>📋 Active Solicitations</h1>
      <p>${briefing.date}</p>
      <div class="header-badge">✅ VERIFIED FROM SAM.gov</div>
    </div>

    <div class="notice-summary">
      <div class="notice-summary-title">📊 Notice Type Summary (Top 10 Active)</div>
      <div class="notice-pills">
        ${briefing.noticeSummary.rfp > 0 ? `<span class="notice-pill pill-rfp"><span class="notice-pill-count">${briefing.noticeSummary.rfp}</span> RFP/Solicitation</span>` : ''}
        ${briefing.noticeSummary.rfq > 0 ? `<span class="notice-pill pill-rfq"><span class="notice-pill-count">${briefing.noticeSummary.rfq}</span> RFQ</span>` : ''}
        ${briefing.noticeSummary.sourcesSought > 0 ? `<span class="notice-pill pill-sources"><span class="notice-pill-count">${briefing.noticeSummary.sourcesSought}</span> Sources Sought/RFI</span>` : ''}
        ${briefing.noticeSummary.preSol > 0 ? `<span class="notice-pill pill-presol"><span class="notice-pill-count">${briefing.noticeSummary.preSol}</span> Pre-Sol</span>` : ''}
        ${briefing.noticeSummary.combined > 0 ? `<span class="notice-pill pill-combined"><span class="notice-pill-count">${briefing.noticeSummary.combined}</span> Combined</span>` : ''}
        ${briefing.noticeSummary.other > 0 ? `<span class="notice-pill pill-other"><span class="notice-pill-count">${briefing.noticeSummary.other}</span> Other</span>` : ''}
      </div>
    </div>

    <div class="section">
      <div class="section-header">
        <h2>🎯 TOP ${briefing.opportunities.length} OPPORTUNITIES TO BID</h2>
      </div>
      ${briefing.opportunities.map(renderOpportunityCard).join('')}
    </div>

    ${briefing.deadlinesThisWeek.length > 0 ? `
    <div class="section" style="padding-top: 0;">
      <div class="deadline-section">
        <h3 class="deadline-header">⏰ DEADLINES THIS WEEK</h3>
        ${briefing.deadlinesThisWeek.map(renderDeadlineItem).join('')}
      </div>
    </div>
    ` : ''}

    <div class="section" style="padding-top: 0;">
      <div class="tips-section">
        <h3 class="tips-header">💡 ACTION TIPS</h3>
        ${briefing.actionTips.map(tip => `<div class="tip-item">${escapeHtml(tip)}</div>`).join('')}
      </div>
    </div>

    <div class="footer">
      <p>Generated by <strong>GovCon Giants AI</strong></p>
      <span class="source-badge">Data Source: SAM.gov Opportunities API</span>
      <p style="margin-top: 12px;"><a href="${MINDY_PREFERENCES_URL}">Manage Preferences</a> | <a href="https://shop.govcongiants.com/briefings">View All Briefings</a></p>
    </div>
  </div>
</body>
</html>
`;
}

function generateDailyEmailTextFromSam(briefing: SamDailyBriefing, userEmail?: string): string {
  let text = `📋 ACTIVE SOLICITATIONS - BID NOW\n${briefing.date}\n${'='.repeat(50)}\n\n`;
  text += `✅ Data verified from SAM.gov\n\n`;

  for (const opp of briefing.opportunities) {
    text += `${opp.rank}. ${opp.title}\n`;
    text += `   Agency: ${opp.agency}\n`;
    text += `   NAICS: ${opp.naicsCode} | Set-Aside: ${opp.setAside || 'Full & Open'}\n`;
    text += `   Response Due: ${opp.responseDeadline} (${opp.daysRemaining} days remaining)\n`;
    text += `   Assessment: ${opp.quickWinAssessment}\n`;
    text += `   SAM.gov: ${opp.samLink}\n`;
    if (userEmail) {
      text += `   → Not Interested: https://getmindy.ai/api/actions/mute-opportunity?email=${encodeURIComponent(userEmail)}&title=${encodeURIComponent(opp.title)}&notice_id=${encodeURIComponent(opp.solicitationNumber || '')}\n`;
    }
    text += `\n`;
  }

  if (briefing.deadlinesThisWeek.length > 0) {
    text += `\n⏰ DEADLINES THIS WEEK\n${'─'.repeat(30)}\n`;
    for (const d of briefing.deadlinesThisWeek) {
      text += `• ${d.title} - ${d.daysRemaining === 0 ? 'TODAY' : d.daysRemaining + ' days'}\n`;
      text += `  SAM.gov: ${d.samLink}\n`;
    }
  }

  text += `\n💡 ACTION TIPS\n${'─'.repeat(30)}\n`;
  for (const tip of briefing.actionTips) {
    text += `✓ ${tip}\n`;
  }

  return text;
}

// ============ DAILY BRIEF GENERATOR (LEGACY - USASpending) ============

interface DailyOpportunity {
  rank: number;
  contractName: string;
  agency: string;
  incumbent: string;
  value: number;
  window: string;
  displacementAngle: string;
}

interface DailyTeamingPlay {
  playNumber: number;
  strategyName: string;
  targetPrimes: string[];
  rationale: string;
  suggestedOpener: string;
}

interface DailyBriefing {
  date: string;
  opportunities: DailyOpportunity[];
  teamingPlays: DailyTeamingPlay[];
  mustWatch: string[];
}

async function generateDailyBrief(anthropic: Anthropic, contracts: ContractForBriefing[]): Promise<DailyBriefing> {
  const prompt = `You are a senior GovCon capture strategist. Generate a CONCISE Daily Market Intel Briefing - quick to scan, actionable.

CONTRACT DATA (REAL DATA FROM USASPENDING):
${JSON.stringify(contracts, null, 2)}

Generate JSON with:
1. "opportunities" - Rank TOP 5 ONLY by actionability (not just value). Each needs: rank, contractName, agency, incumbent, value (number), window (timeline string), displacementAngle (1-2 sentence strategic insight - WHY winnable NOW)
2. "teamingPlays" - 2 specific teaming plays. Each needs: playNumber, strategyName, targetPrimes (array of company names), rationale, suggestedOpener (copy-paste ready outreach message)
3. "mustWatch" - 3 key signals/events to monitor this week

KEEP IT CONCISE - this is a 2-minute read. Focus on the BEST opportunities, not all of them.

DISPLACEMENT ANGLES TO IDENTIFY:
- Bridge contracts (vulnerability)
- Multiple extensions (procurement fatigue)
- 8(a) → unrestricted transitions
- M&A integration friction
- Performance issues (low numberOfBids = vulnerable)
- numberOfBids null / competitionLevel "unknown" means the offer count was NOT REPORTED: say "offers not reported", never "0 bids", "sole source" or "1 bidder"
- Contracts with competitionLevel "sole_source" or "low" are high priority

Return ONLY valid JSON with exactly 5 opportunities, 2 teaming plays, and 3 must-watch items.`;

  const message = await anthropic.messages.create({
    model: CLAUDE_QUALITY_MODEL,
    ...claudeShortCallParams(CLAUDE_QUALITY_MODEL, 4000),
    messages: [{ role: 'user', content: prompt }],
  });
  // Cost attribution (#2970): this direct Claude call logged nothing.
  void recordLlmUsage({ tool: 'briefing_send', job: 'daily_brief', provider: 'claude', model: CLAUDE_QUALITY_MODEL, usage: message.usage });

  const text = claudeResponseText(message.content);
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  const data = JSON.parse(jsonMatch?.[0] || '{}');

  return {
    date: new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    opportunities: data.opportunities || [],
    teamingPlays: data.teamingPlays || [],
    mustWatch: data.mustWatch || [],
  };
}

// ============ SAM.gov STATUS CHECKER FOR RECOMPETES ============

interface SamStatusResult {
  status: 'no_activity' | 'sources_sought' | 'presolicitation' | 'active_rfp';
  message: string;
  noticeId?: string;
  deadline?: string;
  samLink?: string;
}

async function checkSamStatusForContract(
  contract: ContractForBriefing,
  samOpportunities: SAMOpportunity[]
): Promise<SamStatusResult> {
  // IMPROVED MATCHING: Score-based system with multiple factors
  // Must reach confidence threshold to be considered a match

  const agencyLower = contract.agency.toLowerCase();
  const incumbentLower = (contract.incumbent || '').toLowerCase();
  const contractNameLower = contract.contractName.toLowerCase();

  // Extract significant words (>4 chars, not common words)
  const stopWords = ['contract', 'service', 'services', 'support', 'program', 'project', 'federal', 'government', 'department', 'agency', 'office', 'center', 'national'];
  const descWords = contractNameLower.split(/\s+/)
    .filter(w => w.length > 4 && !stopWords.includes(w));

  // Contract expiration date for timing check
  const expirationDate = contract.expirationDate ? new Date(contract.expirationDate) : null;

  // Score each SAM.gov opportunity
  const scoredMatches = samOpportunities.map(opp => {
    const oppAgencyLower = (opp.department || '').toLowerCase();
    const oppTitleLower = (opp.title || '').toLowerCase();
    const oppDescLower = (opp.description || '').toLowerCase();
    const oppFullText = `${oppTitleLower} ${oppDescLower}`;

    let score = 0;
    const matchReasons: string[] = [];

    // 1. NAICS match (required baseline)
    const naicsMatch = opp.naicsCode === contract.naicsCode;
    if (!naicsMatch) return { opp, score: 0, reasons: [] }; // NAICS is required
    score += 20;
    matchReasons.push('NAICS');

    // 2. Agency match (partial agency name match)
    const agencyFirstWord = agencyLower.split(' ')[0];
    const oppAgencyFirstWord = oppAgencyLower.split(' ')[0];
    if (oppAgencyLower.includes(agencyFirstWord) || agencyLower.includes(oppAgencyFirstWord)) {
      score += 15;
      matchReasons.push('agency');
    }

    // 3. INCUMBENT NAME CHECK (strong signal!)
    if (incumbentLower && incumbentLower.length > 3) {
      const incumbentWords = incumbentLower.split(/\s+/).filter(w => w.length > 3);
      const incumbentMatch = incumbentWords.some(word => oppFullText.includes(word));
      if (incumbentMatch) {
        score += 30; // Strong signal - incumbent mentioned
        matchReasons.push('incumbent');
      }
    }

    // 4. KEYWORD MATCH (50% threshold instead of just 2 words)
    if (descWords.length > 0) {
      const matchedWords = descWords.filter(word => oppFullText.includes(word));
      const keywordRatio = matchedWords.length / descWords.length;
      if (keywordRatio >= 0.5) {
        score += 25;
        matchReasons.push(`keywords(${Math.round(keywordRatio * 100)}%)`);
      } else if (keywordRatio >= 0.3) {
        score += 10;
        matchReasons.push(`keywords(${Math.round(keywordRatio * 100)}%)`);
      }
    }

    // 5. TIMING ALIGNMENT (SAM.gov opp posted within 18 months of contract expiration)
    // Research shows agencies post Sources Sought 6-12 months before, RFP 2-6 months before
    // Total window: solicitations can appear 6-18 months before contract expires
    if (expirationDate && opp.postedDate) {
      const oppPostedDate = new Date(opp.postedDate);
      const monthsDiff = Math.abs(
        (expirationDate.getTime() - oppPostedDate.getTime()) / (1000 * 60 * 60 * 24 * 30)
      );
      if (monthsDiff <= 12) {
        score += 15;
        matchReasons.push('timing');
      } else if (monthsDiff <= 18) {
        score += 10;
        matchReasons.push('timing-18mo');
      } else if (monthsDiff <= 24) {
        score += 5;
        matchReasons.push('timing-24mo');
      }
    }

    // 6. Contract number reference (check if SAM.gov mentions old contract #)
    const contractNum = contract.contractNumber || '';
    if (contractNum && contractNum.length > 5 && oppFullText.includes(contractNum.toLowerCase())) {
      score += 40; // Very strong signal
      matchReasons.push('contract#');
    }

    return { opp, score, reasons: matchReasons };
  });

  // Filter to matches with minimum confidence score (40 = NAICS + one other strong factor)
  const qualifiedMatches = scoredMatches
    .filter(m => m.score >= 40)
    .sort((a, b) => b.score - a.score);

  // Log for debugging
  if (qualifiedMatches.length > 0) {
    console.log(`[SAM Match] "${contract.contractName.substring(0, 40)}..." → ${qualifiedMatches.length} matches, best: ${qualifiedMatches[0].score} (${qualifiedMatches[0].reasons.join(', ')})`);
  }

  const matches = qualifiedMatches.map(m => m.opp);

  if (matches.length === 0) {
    return {
      status: 'no_activity',
      message: 'No solicitation posted yet - early positioning opportunity'
    };
  }

  // Analyze the best match
  const bestMatch = matches[0];
  const noticeTypeLower = (bestMatch.noticeType || '').toLowerCase();

  if (noticeTypeLower.includes('solicit') || noticeTypeLower.includes('rfp') || noticeTypeLower.includes('rfq')) {
    return {
      status: 'active_rfp',
      message: `Active solicitation found - Response due ${bestMatch.responseDeadline || 'TBD'}`,
      noticeId: bestMatch.noticeId,
      deadline: bestMatch.responseDeadline,
      samLink: bestMatch.uiLink || `https://sam.gov/opp/${bestMatch.noticeId}/view`
    };
  }

  if (noticeTypeLower.includes('source') || noticeTypeLower.includes('rfi') || noticeTypeLower.includes('market research')) {
    return {
      status: 'sources_sought',
      message: 'Sources Sought/RFI posted - Respond to get on radar',
      noticeId: bestMatch.noticeId,
      samLink: bestMatch.uiLink || `https://sam.gov/opp/${bestMatch.noticeId}/view`
    };
  }

  if (noticeTypeLower.includes('presolic') || noticeTypeLower.includes('intent')) {
    return {
      status: 'presolicitation',
      message: 'Pre-solicitation notice posted - RFP coming soon',
      noticeId: bestMatch.noticeId,
      samLink: bestMatch.uiLink || `https://sam.gov/opp/${bestMatch.noticeId}/view`
    };
  }

  // Default for any other match
  return {
    status: 'sources_sought',
    message: `Related notice found: ${bestMatch.noticeType || 'Notice'}`,
    noticeId: bestMatch.noticeId,
    samLink: bestMatch.uiLink || `https://sam.gov/opp/${bestMatch.noticeId}/view`
  };
}

// ============ WEEKLY DEEP DIVE GENERATOR ============

interface WeeklyOpportunity {
  rank: number;
  contractName: string;
  agency: string;
  incumbent: string;
  value: number;
  window: string;
  displacementAngle: string;
  keyDates: { label: string; date: string }[];
  competitiveLandscape: string[];
  recommendedApproach: string;
  samStatus?: {
    status: 'no_activity' | 'sources_sought' | 'presolicitation' | 'active_rfp';
    message: string;
    noticeId?: string;
    deadline?: string;
    samLink?: string;
  };
}

interface WeeklyTeamingPlay {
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
  marketSignals: { headline: string; source: string; implication: string; actionRequired: boolean }[];
  calendar: { date: string; event: string; type: string; priority: string }[];
}

async function generateWeeklyDeepDive(anthropic: Anthropic, contracts: ContractForBriefing[], samOpportunities: SAMOpportunity[] = []): Promise<WeeklyBriefing> {
  const monday = new Date();
  monday.setDate(monday.getDate() - monday.getDay() + 1);

  const prompt = `You are a senior GovCon capture strategist. Generate a COMPREHENSIVE Weekly Deep Dive briefing. This is MORE DETAILED than the daily brief.

CONTRACT DATA (REAL DATA FROM USASPENDING):
${JSON.stringify(contracts, null, 2)}

REQUIRED JSON STRUCTURE - ALL FIELDS ARE MANDATORY:

{
  "opportunities": [
    {
      "rank": 1,
      "contractName": "string",
      "agency": "string",
      "incumbent": "string",
      "value": number,
      "window": "string (e.g. 'Recompete expected Q2 FY26')",
      "displacementAngle": "string - WHY this incumbent is vulnerable",
      "keyDates": [
        {"label": "Contract End", "date": "2026-06-30"},
        {"label": "Expected RFP", "date": "2026-03-15"},
        {"label": "Industry Day (Estimated)", "date": "2026-02-01"}
      ],
      "competitiveLandscape": [
        "Incumbent has held contract for 8 years with minimal competition",
        "Only 2 bidders on last recompete suggests limited awareness",
        "Recent M&A activity may create teaming opportunities",
        "Small business set-aside limits large prime participation"
      ],
      "recommendedApproach": "string - specific capture strategy for this opportunity"
    }
  ],
  "teamingPlays": [
    {
      "playNumber": 1,
      "strategyName": "string",
      "targetCompany": "string - specific company name",
      "whyTarget": ["reason 1", "reason 2", "reason 3"],
      "whoToContact": ["VP of BD", "Capture Manager", "Program Manager"],
      "suggestedOpener": "string - copy-paste outreach message",
      "followUpMessage": "string - follow-up if no response"
    }
  ],
  "marketSignals": [
    {
      "headline": "string - news headline based on contract data",
      "source": "string - publication name",
      "implication": "string - what this means for capture",
      "actionRequired": true/false
    }
  ],
  "calendar": [
    {
      "date": "2026-04-15",
      "event": "string - specific event",
      "type": "deadline|industry_day|rfi_due|award_expected",
      "priority": "high|medium|low"
    }
  ]
}

CRITICAL REQUIREMENTS:
1. EVERY opportunity MUST have keyDates (at least 2-3 dates), competitiveLandscape (at least 3 items), and recommendedApproach
2. Generate EXACTLY 4 marketSignals based on the contract data patterns you see
3. Generate EXACTLY 6 calendar items with specific dates
4. Be specific with company names, dollar amounts, and dates
5. This is for strategic planning - be actionable and detailed

Return ONLY valid JSON with ALL required fields populated.`;

  const message = await anthropic.messages.create({
    model: CLAUDE_QUALITY_MODEL,
    ...claudeShortCallParams(CLAUDE_QUALITY_MODEL, 6000),
    messages: [{ role: 'user', content: prompt }],
  });
  // Cost attribution (#2970): this direct Claude call logged nothing.
  void recordLlmUsage({ tool: 'briefing_send', job: 'weekly_deep_dive', provider: 'claude', model: CLAUDE_QUALITY_MODEL, usage: message.usage });

  const text = claudeResponseText(message.content);
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  const data = JSON.parse(jsonMatch?.[0] || '{}');

  // Enrich opportunities with SAM.gov status
  const enrichedOpportunities: WeeklyOpportunity[] = [];
  const aiOpportunities = data.opportunities || [];

  for (let i = 0; i < Math.min(aiOpportunities.length, contracts.length); i++) {
    const aiOpp = aiOpportunities[i];
    const contract = contracts[i];

    // Check SAM.gov status for this contract
    const samStatus = await checkSamStatusForContract(contract, samOpportunities);

    enrichedOpportunities.push({
      ...aiOpp,
      samStatus,
    });
  }

  return {
    weekOf: monday.toISOString().split('T')[0],
    opportunities: enrichedOpportunities,
    teamingPlays: data.teamingPlays || [],
    marketSignals: data.marketSignals || [],
    calendar: data.calendar || [],
  };
}

// ============ EMAIL HTML GENERATORS ============

const BRAND_COLOR = '#1e3a8a';
const ACCENT_COLOR = '#7c3aed';
const SUCCESS_COLOR = '#10b981';

function formatValue(value: number): string {
  if (value >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(0)}M`;
  return `${(value / 1_000).toFixed(0)}K`;
}

function escapeHtml(text: string): string {
  if (!text) return '';
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Daily Brief Email
function generateDailyEmailHtml(briefing: DailyBriefing, userEmail?: string): string {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Daily Market Intel</title>
  <style>
    body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f3f4f6; }
    .container { max-width: 680px; margin: 0 auto; background: #ffffff; }
    .header { background: linear-gradient(135deg, ${BRAND_COLOR} 0%, ${ACCENT_COLOR} 100%); color: white; padding: 32px 24px; text-align: center; }
    .header h1 { margin: 0; font-size: 28px; font-weight: 700; }
    .header p { margin: 12px 0 0; font-size: 16px; opacity: 0.9; }
    .section { padding: 24px; }
    .section-header { margin-bottom: 20px; padding-bottom: 12px; border-bottom: 2px solid #e5e7eb; }
    .section-header h2 { margin: 0; font-size: 18px; color: ${BRAND_COLOR}; font-weight: 700; }
    .opportunity { background: #f9fafb; border-radius: 8px; padding: 20px; margin-bottom: 16px; border-left: 4px solid ${ACCENT_COLOR}; }
    .opp-rank { display: inline-block; width: 28px; height: 28px; background: ${BRAND_COLOR}; color: white; border-radius: 50%; text-align: center; line-height: 28px; font-size: 14px; font-weight: 700; margin-right: 10px; }
    .opp-title { font-size: 17px; font-weight: 700; color: #111827; margin: 0 0 12px; }
    .opp-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 12px; font-size: 13px; }
    .opp-meta-label { color: #6b7280; }
    .opp-meta-value { color: #111827; font-weight: 600; }
    .displacement-box { background: #fef3c7; border-radius: 6px; padding: 12px; margin-top: 12px; }
    .displacement-label { font-size: 11px; color: #92400e; font-weight: 700; text-transform: uppercase; margin-bottom: 4px; }
    .displacement-text { font-size: 14px; color: #78350f; margin: 0; line-height: 1.5; }
    .teaming-play { background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border-radius: 8px; padding: 20px; margin-bottom: 16px; border-left: 4px solid ${SUCCESS_COLOR}; }
    .play-number { background: ${SUCCESS_COLOR}; color: white; font-size: 12px; padding: 4px 10px; border-radius: 4px; font-weight: 700; }
    .play-name { font-size: 16px; font-weight: 700; color: #065f46; margin: 8px 0; }
    .play-targets { font-size: 13px; color: #047857; margin: 8px 0; }
    .play-rationale { font-size: 14px; color: #064e3b; line-height: 1.5; margin: 8px 0; }
    .play-opener { background: white; border-radius: 6px; padding: 14px; margin-top: 12px; border: 1px dashed #10b981; }
    .play-opener-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 6px; }
    .play-opener-text { font-size: 13px; color: #1f2937; line-height: 1.5; margin: 0; font-style: italic; }
    .must-watch { background: #fff7ed; border-radius: 8px; padding: 16px; margin-bottom: 12px; border-left: 4px solid #f97316; }
    .must-watch-item { font-size: 14px; color: #9a3412; margin: 8px 0; }
    .action-btns { margin-top: 16px; padding-top: 12px; border-top: 1px solid #e5e7eb; text-align: center; }
    .action-btn { display: inline-block; padding: 8px 16px; border-radius: 6px; font-size: 13px; font-weight: 600; text-decoration: none; margin-right: 8px; }
    .btn-track { background: #3b82f6; color: white; }
    .btn-pursue { background: #7c3aed; color: white; }
    .btn-mute { background: #64748b; color: white; }
    .footer { background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb; }
    .footer p { margin: 0 0 8px; font-size: 12px; color: #6b7280; }
    .footer a { color: ${ACCENT_COLOR}; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <div class="header">
      <h1>🎯 Daily Market Intel</h1>
      <p>${briefing.date}</p>
    </div>

    <div class="section">
      <div class="section-header">
        <h2>🎯 TOP 5 RECOMPETE OPPORTUNITIES</h2>
      </div>
      ${briefing.opportunities.map(opp => `
        <div class="opportunity">
          <h3 class="opp-title">
            <span class="opp-rank">${opp.rank}</span>
            ${escapeHtml(opp.contractName)}
          </h3>
          <div class="opp-meta">
            <div><span class="opp-meta-label">Agency:</span> <span class="opp-meta-value">${escapeHtml(opp.agency)}</span></div>
            <div><span class="opp-meta-label">Incumbent:</span> <span class="opp-meta-value">${escapeHtml(opp.incumbent)}</span></div>
            <div><span class="opp-meta-label">Value:</span> <span class="opp-meta-value" style="color: ${SUCCESS_COLOR};">$${formatValue(opp.value)}</span></div>
            <div><span class="opp-meta-label">Window:</span> <span class="opp-meta-value">${escapeHtml(opp.window)}</span></div>
          </div>
          <div class="displacement-box">
            <div class="displacement-label">Displacement Angle</div>
            <p class="displacement-text">${escapeHtml(opp.displacementAngle)}</p>
          </div>
          ${userEmail ? `
          <div class="action-btns">
            <a href="https://getmindy.ai/api/actions/mute-opportunity?email=${encodeURIComponent(userEmail)}&title=${encodeURIComponent(opp.contractName)}" class="action-btn btn-mute">🔇 Not Interested</a>
          </div>
          ` : ''}
        </div>
      `).join('')}
    </div>

    <div class="section" style="background: #f0fdf4;">
      <div class="section-header">
        <h2>🤝 GHOSTING/TEAMING PLAYS</h2>
      </div>
      ${briefing.teamingPlays.map(play => `
        <div class="teaming-play">
          <span class="play-number">PLAY ${play.playNumber}</span>
          <h3 class="play-name">${escapeHtml(play.strategyName)}</h3>
          <p class="play-targets"><strong>Target:</strong> ${play.targetPrimes.map(p => escapeHtml(p)).join(', ')}</p>
          <p class="play-rationale">${escapeHtml(play.rationale)}</p>
          <div class="play-opener">
            <div class="play-opener-label">Suggested Opener (Copy & Paste)</div>
            <p class="play-opener-text">"${escapeHtml(play.suggestedOpener)}"</p>
          </div>
        </div>
      `).join('')}
    </div>

    ${briefing.mustWatch.length > 0 ? `
    <div class="section">
      <div class="section-header">
        <h2>👀 MUST WATCH THIS WEEK</h2>
      </div>
      <div class="must-watch">
        ${briefing.mustWatch.map(item => `<p class="must-watch-item">• ${escapeHtml(item)}</p>`).join('')}
      </div>
    </div>
    ` : ''}

    <div class="footer">
      <p>Generated by <strong>GovCon Giants AI</strong> • ${briefing.opportunities.length} contracts analyzed</p>
      <p><a href="https://shop.govcongiants.com/briefings">View Full Analysis</a> | <a href="https://shop.govcongiants.com/briefings/settings">Manage Preferences</a></p>
    </div>
  </div>
</body>
</html>
`;
}

function generateDailyEmailText(briefing: DailyBriefing, userEmail?: string): string {
  let text = `🎯 DAILY MARKET INTEL\n${briefing.date}\n${'='.repeat(40)}\n\n`;
  text += `TOP ${briefing.opportunities.length} RECOMPETE OPPORTUNITIES\n${'='.repeat(40)}\n\n`;

  for (const opp of briefing.opportunities) {
    text += `${opp.rank}. ${opp.contractName}\n`;
    text += `   Agency: ${opp.agency}\n`;
    text += `   Incumbent: ${opp.incumbent}\n`;
    text += `   Value: $${formatValue(opp.value)}\n`;
    text += `   Window: ${opp.window}\n\n`;
    text += `   DISPLACEMENT ANGLE: ${opp.displacementAngle}\n\n`;
    if (userEmail) {
      text += `   → Not Interested: https://getmindy.ai/api/actions/mute-opportunity?email=${encodeURIComponent(userEmail)}&title=${encodeURIComponent(opp.contractName)}\n`;
    }
    text += `${'─'.repeat(40)}\n\n`;
  }

  text += `🤝 TEAMING PLAYS\n${'='.repeat(40)}\n\n`;

  for (const play of briefing.teamingPlays) {
    text += `PLAY ${play.playNumber}: ${play.strategyName}\n`;
    text += `Target: ${play.targetPrimes.join(', ')}\n`;
    text += `${play.rationale}\n\n`;
    text += `SUGGESTED OPENER:\n"${play.suggestedOpener}"\n\n`;
    text += `${'─'.repeat(40)}\n\n`;
  }

  return text;
}

// Weekly Deep Dive Email
function generateWeeklyEmailHtml(briefing: WeeklyBriefing): string {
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
    .dates-box { background: #fdf4ff; border-radius: 6px; padding: 12px; margin: 12px 0; }
    .dates-label { font-size: 11px; color: #86198f; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; }
    .date-item { font-size: 13px; color: #4a044e; margin: 4px 0; }
    .teaming-play { background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border-radius: 8px; padding: 20px; margin-bottom: 16px; border-left: 4px solid ${SUCCESS_COLOR}; }
    .play-number { background: ${SUCCESS_COLOR}; color: white; font-size: 12px; padding: 4px 10px; border-radius: 4px; font-weight: 700; }
    .play-name { font-size: 16px; font-weight: 700; color: #065f46; margin: 8px 0 0; }
    .play-target { font-size: 14px; color: #047857; margin: 8px 0; }
    .play-why-item { font-size: 13px; color: #064e3b; margin: 4px 0; padding-left: 12px; border-left: 2px solid #10b981; }
    .contacts-box { background: white; border-radius: 6px; padding: 12px; margin: 12px 0; border: 1px solid #d1fae5; }
    .contacts-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; }
    .contact-item { font-size: 13px; color: #1f2937; margin: 4px 0; }
    .opener-box { background: white; border-radius: 6px; padding: 14px; margin: 12px 0; border: 1px dashed #10b981; }
    .opener-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 6px; }
    .opener-text { font-size: 13px; color: #1f2937; line-height: 1.5; margin: 0; font-style: italic; }
    .signal-box { background: #fff7ed; border-radius: 8px; padding: 16px; margin-bottom: 12px; border-left: 4px solid #f97316; }
    .signal-headline { font-size: 15px; font-weight: 700; color: #9a3412; margin: 0 0 8px; }
    .signal-source { font-size: 12px; color: #ea580c; margin-bottom: 8px; }
    .signal-implication { font-size: 14px; color: #7c2d12; margin: 0; }
    .calendar-item { display: flex; padding: 12px; background: #f9fafb; border-radius: 6px; margin-bottom: 8px; align-items: center; }
    .cal-date { font-size: 13px; font-weight: 700; color: ${BRAND_COLOR}; width: 100px; }
    .cal-event { font-size: 13px; color: #111827; flex: 1; }
    .cal-priority { font-size: 11px; padding: 2px 8px; border-radius: 4px; font-weight: 600; }
    .priority-high { background: #fee2e2; color: #991b1b; }
    .priority-medium { background: #fef3c7; color: #92400e; }
    .priority-low { background: #dbeafe; color: #1e40af; }
    .sam-status-box { background: #f0fdf4; border-radius: 6px; padding: 12px; margin: 12px 0; border-left: 4px solid #10b981; }
    .sam-status-label { font-size: 11px; color: #047857; font-weight: 700; text-transform: uppercase; margin-bottom: 6px; }
    .sam-status-badge { display: inline-block; padding: 3px 10px; border-radius: 4px; font-size: 11px; font-weight: 700; margin-bottom: 8px; }
    .sam-status-no_activity { background: #f3f4f6; color: #4b5563; }
    .sam-status-sources_sought { background: #fef3c7; color: #92400e; }
    .sam-status-presolicitation { background: #dbeafe; color: #1e40af; }
    .sam-status-active_rfp { background: #dcfce7; color: #166534; }
    .sam-status-message { font-size: 13px; color: #065f46; margin: 0 0 8px; }
    .sam-link-btn { display: inline-block; background: #10b981; color: white; padding: 6px 12px; border-radius: 4px; font-size: 12px; font-weight: 600; text-decoration: none; }
    .footer { background: #f9fafb; padding: 24px; text-align: center; border-top: 1px solid #e5e7eb; }
    .footer p { margin: 0 0 8px; font-size: 12px; color: #6b7280; }
    .footer a { color: ${ACCENT_COLOR}; text-decoration: none; }
  </style>
</head>
<body>
  <div class="container">
    <!-- Market Intelligence FREE PREVIEW Banner -->
    <div style="background: linear-gradient(90deg, #dc2626 0%, #ef4444 100%); padding: 12px 20px; text-align: center;">
      <p style="color: white; margin: 0; font-size: 13px; font-weight: 600;">
        🎯 Market Intelligence • FREE PREVIEW during beta • Displacement intel + teaming plays
      </p>
    </div>

    <div class="header">
      <h1>📊 Weekly Deep Dive</h1>
      <p>Week of ${briefing.weekOf} • ${briefing.opportunities.length} Opportunities Analyzed</p>
    </div>

    <div class="section">
      <div class="section-header">
        <h2>TOP ${briefing.opportunities.length} OPPORTUNITIES (Full Analysis)</h2>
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
            <div class="opp-meta-row"><span class="opp-meta-label">Window:</span><span class="opp-meta-value">${escapeHtml(opp.window)}</span></div>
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
          ${opp.keyDates?.length > 0 ? `
            <div class="dates-box">
              <div class="dates-label">Key Dates</div>
              ${opp.keyDates.map(d => `<div class="date-item">📅 <strong>${escapeHtml(d.label)}:</strong> ${escapeHtml(d.date)}</div>`).join('')}
            </div>
          ` : ''}
          ${opp.recommendedApproach ? `<div style="font-size: 13px; color: #4b5563; margin-top: 12px;"><strong>Recommended Approach:</strong> ${escapeHtml(opp.recommendedApproach)}</div>` : ''}
          ${opp.samStatus ? `
            <div class="sam-status-box">
              <div class="sam-status-label">📡 SAM.gov Status</div>
              <span class="sam-status-badge sam-status-${opp.samStatus.status}">${
                opp.samStatus.status === 'no_activity' ? '⏳ NO ACTIVITY YET' :
                opp.samStatus.status === 'sources_sought' ? '📋 SOURCES SOUGHT' :
                opp.samStatus.status === 'presolicitation' ? '📢 PRE-SOLICITATION' :
                '🎯 ACTIVE RFP'
              }</span>
              <p class="sam-status-message">${escapeHtml(opp.samStatus.message)}</p>
              ${opp.samStatus.samLink ? `<a href="${opp.samStatus.samLink}" class="sam-link-btn" target="_blank">View on SAM.gov →</a>` : ''}
            </div>
          ` : ''}
        </div>
      `).join('')}
    </div>

    <div class="section" style="background: #f0fdf4;">
      <div class="section-header">
        <h2>🤝 TEAMING PLAYS (with Outreach Templates)</h2>
      </div>
      ${briefing.teamingPlays.map(play => `
        <div class="teaming-play">
          <span class="play-number">PLAY ${play.playNumber}</span>
          <h3 class="play-name">${escapeHtml(play.strategyName)}</h3>
          <p class="play-target"><strong>Target:</strong> ${escapeHtml(play.targetCompany)}</p>
          ${play.whyTarget?.length > 0 ? `
            <div style="margin: 12px 0;">
              <strong style="font-size: 12px; color: #065f46;">Why Target:</strong>
              ${play.whyTarget.map(item => `<div class="play-why-item">${escapeHtml(item)}</div>`).join('')}
            </div>
          ` : ''}
          ${play.whoToContact?.length > 0 ? `
            <div class="contacts-box">
              <div class="contacts-label">Who to Contact</div>
              ${play.whoToContact.map(c => `<div class="contact-item">• ${escapeHtml(c)}</div>`).join('')}
            </div>
          ` : ''}
          <div class="opener-box">
            <div class="opener-label">Suggested Opener</div>
            <p class="opener-text">"${escapeHtml(play.suggestedOpener)}"</p>
          </div>
          ${play.followUpMessage ? `
            <div class="opener-box" style="border-color: #86efac;">
              <div class="opener-label" style="color: #15803d;">Follow-Up Message</div>
              <p class="opener-text">"${escapeHtml(play.followUpMessage)}"</p>
            </div>
          ` : ''}
        </div>
      `).join('')}
    </div>

    ${briefing.marketSignals?.length > 0 ? `
      <div class="section">
        <div class="section-header">
          <h2>📰 MARKET HIGHLIGHTS</h2>
        </div>
        ${briefing.marketSignals.map(signal => `
          <div class="signal-box">
            <h4 class="signal-headline">${signal.actionRequired ? '🔴 ' : ''}${escapeHtml(signal.headline)}</h4>
            <p class="signal-source">Source: ${escapeHtml(signal.source)}</p>
            <p class="signal-implication"><strong>Implication:</strong> ${escapeHtml(signal.implication)}</p>
          </div>
        `).join('')}
      </div>
    ` : ''}

    ${briefing.calendar?.length > 0 ? `
      <div class="section" style="background: #faf5ff;">
        <div class="section-header">
          <h2>📅 KEY DATES (Next 30 Days)</h2>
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
      <p>Generated by <strong>GovCon Giants AI</strong></p>
      <p><a href="https://shop.govcongiants.com/briefings">View Full Analysis</a> | <a href="https://shop.govcongiants.com/briefings/settings">Manage Preferences</a></p>
    </div>
  </div>
</body>
</html>
`;
}

function generateWeeklyEmailText(briefing: WeeklyBriefing): string {
  let text = `📊 WEEKLY DEEP DIVE\nWeek of ${briefing.weekOf}\n${'='.repeat(40)}\n\n`;

  for (const opp of briefing.opportunities) {
    text += `${opp.rank}. ${opp.contractName}\n`;
    text += `   Agency: ${opp.agency}\n`;
    text += `   Incumbent: ${opp.incumbent}\n`;
    text += `   Value: $${formatValue(opp.value)}\n`;
    text += `   Window: ${opp.window}\n\n`;
    text += `   DISPLACEMENT ANGLE: ${opp.displacementAngle}\n\n`;
    if (opp.competitiveLandscape?.length > 0) {
      text += `   COMPETITIVE LANDSCAPE:\n`;
      opp.competitiveLandscape.forEach(c => { text += `   • ${c}\n`; });
    }
    if (opp.samStatus) {
      text += `\n   📡 SAM.gov STATUS: ${opp.samStatus.status === 'no_activity' ? 'No activity yet' :
        opp.samStatus.status === 'sources_sought' ? 'Sources Sought' :
        opp.samStatus.status === 'presolicitation' ? 'Pre-solicitation' :
        'Active RFP'}\n`;
      text += `   ${opp.samStatus.message}\n`;
      if (opp.samStatus.samLink) {
        text += `   Link: ${opp.samStatus.samLink}\n`;
      }
    }
    text += `\n${'─'.repeat(40)}\n\n`;
  }

  return text;
}
