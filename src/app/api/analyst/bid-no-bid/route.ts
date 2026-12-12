/**
 * AI Analyst — bid/no-bid recommendation per opportunity.
 *
 * PRD-ai-bd-department.md Agent #2 (the "Analyst"). Given a SAM.gov
 * notice ID + the authenticated user, returns a structured AI
 * recommendation (PURSUE / WATCH / SKIP) with reasoning. Pro-tier
 * gated. Cached per (notice_id, user_email) in
 * analyst_bid_no_bid_cache so repeat opens are instant.
 *
 * POST /api/analyst/bid-no-bid
 *   Body: { noticeId: string, email?: string, force?: boolean }
 *
 * Response shape:
 *   {
 *     success: true,
 *     cached: boolean,           // hit the DB cache vs fresh LLM
 *     analysis: {
 *       recommendation: 'pursue' | 'watch' | 'skip',
 *       score: number,           // 0-100
 *       why_pursue: string[],
 *       concerns: string[],
 *       competitors_likely: string[],
 *       effort_estimate: string,
 *       next_step: string,
 *     },
 *     generated_at: string,
 *     model: string,
 *   }
 *
 * Pro-gated: free tier gets 402 with a teaser shape so the UI can
 * render an "Upgrade to see the Analyst" card without revealing
 * the analysis. Internal staff bypass via INTERNAL_TEAM_EMAILS.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyMIAccess } from '@/lib/api-auth';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { logToolError, recordToolSuccess, ToolNames, classifyError, AIProviders } from '@/lib/tool-errors';
import { safeParseJSON } from '@/lib/utils/safe-parse-json';
import { fiscalYearTimePeriod } from '@/lib/utils/fiscal-year';
import { callLLM } from '@/lib/llm/call-llm';
import { GROQ_LARGE_MODEL } from '@/lib/llm/groq-models';
import { findPredecessorAward, summarizePredecessor } from '@/lib/usaspending/find-predecessor';
import { hasPaidProductTier } from '@/lib/access/tier-rank';
import { shadowEntitlement } from '@/lib/entitlements/shadow';
import { CALL_SITE_SLOTS, resolveSlot } from '@/lib/llm/model-table';
import { buildBidNoBidPrompt as buildPrompt, parseAnalystJson, type AnalystOutput } from '@/lib/analyst/bid-no-bid-prompt';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

// Error-log label only: the model that answers comes from callLLM's reasoning chain (result.model).
const GROQ_MODEL = GROQ_LARGE_MODEL;


function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
/** Real top primes for a NAICS from USASpending (Eric: ground competitors). */
async function getRealPrimesForNaics(naicsCode?: string): Promise<string[]> {
  if (!naicsCode) return [];
  try {
    const res = await fetch('https://api.usaspending.gov/api/v2/search/spending_by_category/recipient/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filters: { naics_codes: [naicsCode], time_period: [fiscalYearTimePeriod()], award_type_codes: ['A', 'B', 'C', 'D'] },
        limit: 6,
      }),
    });
    if (!res.ok) return [];
    const j = await res.json();
    return (j.results || []).filter((r: { name?: string }) => r.name).map((r: { name: string }) => r.name);
  } catch { return []; }
}


export async function POST(request: NextRequest) {
  let body: { noticeId?: string; email?: string; force?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const noticeId = typeof body.noticeId === 'string' ? body.noticeId.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const force = body.force === true;

  if (!noticeId) return NextResponse.json({ success: false, error: 'noticeId required' }, { status: 400 });
  if (!email) return NextResponse.json({ success: false, error: 'email required' }, { status: 400 });

  // Auth gate: must be a real session for this email.
  const authSession = requireMIAuthSession(request, email);
  if (!authSession.ok) return authSession.response;

  // Tier gate: only Pro and staff get the Analyst. Free tier gets a
  // teaser (no LLM call, no DB write). UI uses this to render an
  // "Upgrade to unlock Mindy Analyst" block.
  const access = await verifyMIAccess(email);
  // Pro OR ABOVE: Team and Enterprise inherit every Pro capability.
  const isPro = hasPaidProductTier(access.tier) || access.isStaff === true;
  shadowEntitlement({ route: 'analyst/bid-no-bid POST', capability: 'bid_decision.ai', email, identityVerified: true, currentAllow: isPro });
  if (!isPro) {
    return NextResponse.json(
      {
        success: false,
        teaser: true,
        error: 'Mindy Analyst is a Mindy Pro feature',
        upgrade_url: '/market-intelligence',
      },
      { status: 402 }
    );
  }

  const supabase = getSupabase();

  // Coach Mode: personalize + cache the analysis for the ACTIVE CLIENT, not the
  // coach — else the bid/no-bid recommendation uses the coach's NAICS/set-asides
  // and the cached verdict is misfiled under the coach.
  const { workspaceId, asClient } = await resolveActiveWorkspace(email, request);
  const scopedEmail = asClient ? clientNotificationEmail(workspaceId) : email;

  // Cache hit (unless force=true).
  if (!force) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: cached } = await (supabase
      .from('analyst_bid_no_bid_cache')
      .select('*') as any)
      .eq('notice_id', noticeId)
      .eq('user_email', scopedEmail)
      .maybeSingle();

    if (cached?.recommendation) {
      return NextResponse.json({
        success: true,
        cached: true,
        analysis: cached.recommendation,
        generated_at: cached.generated_at,
        model: cached.model_used,
      });
    }
  }

  // Pull the opportunity row.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: opp, error: oppError } = await (supabase
    .from('sam_opportunities')
    .select('*') as any)
    .eq('notice_id', noticeId)
    .maybeSingle();

  if (oppError || !opp) {
    return NextResponse.json(
      { success: false, error: `Opportunity not found: ${noticeId}` },
      { status: 404 }
    );
  }

  // Pull the user profile so the analysis is personalized.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // `target_agencies` is NOT a column here (the real one is `agencies`) — it made
  // PostgREST fail the whole query, so the bid/no-bid analysis silently ran
  // un-personalized. Dropped it; surface the error instead of swallowing it.
  const { data: profile, error: profileErr } = await (supabase
    .from('user_notification_settings')
    .select('naics_codes, business_type, set_aside_preferences, agencies') as any)
    .eq('user_email', scopedEmail)
    .maybeSingle();
  if (profileErr) console.error('[bid-no-bid] profile query error:', profileErr.message);

  // callLLM (job:'reasoning') picks from openai/groq/claude — just need one key.
  if (!process.env.OPENAI_API_KEY && !process.env.GROQ_API_KEY && !process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json(
      { success: false, error: 'AI service not configured' },
      { status: 500 }
    );
  }

  // GROUND the competitors (Eric: was an LLM guess of incumbent names). Pull the
  // REAL top primes for this NAICS from USASpending and pass them in, so
  // competitors_likely is award-backed, not invented.
  // GROUND the recompete intel (#52): find the likely INCUMBENT award (real
  // ceiling, expiry, parent vehicle) so the analyst reasons about THIS contract,
  // not a generic market. Best-match inference, labeled as "likely."
  const [realCompetitors, predecessor] = await Promise.all([
    getRealPrimesForNaics(opp.naics_code),
    findPredecessorAward({ naicsCode: opp.naics_code, agencyName: opp.department, keyword: opp.title }),
  ]);
  const predecessorBlock = predecessor ? summarizePredecessor(predecessor) : '';
  const prompt = buildPrompt(opp, profile || {}, realCompetitors, predecessorBlock);

  // job:'reasoning' = gpt-4o-mini first (Eric: go/no-go judgment — gpt-mini is
  // BOTH cheaper than Groq 70B AND better at this; the audit's clear win). Groq
  // is the fallback; the chain handles 429/failure.
  let content: string | undefined;
  let usage: { prompt_tokens?: number; completion_tokens?: number } | undefined;
  let modelUsed: string | null = null;
  try {
    const result = await callLLM({
      system: 'You are a federal contracting BD analyst. You return only valid JSON in the exact shape requested — no markdown, no prose, no code fences.',
      user: prompt,
      json: true,
      maxTokens: 1200,
      temperature: 0.2,
      job: 'reasoning',
      // Low volume (per pursuit), high stakes (a wrong call misleads a bid
      // decision) → opt up to gpt-4o. Groq stays the cheap fallback.
      openaiModel: resolveSlot(CALL_SITE_SLOTS.bidNoBid),
      // callLLM logs every successful call itself (#2970); a second recordLlmUsage here counted each run twice.
      tool: 'bid_no_bid',
      userEmail: email,
    });
    content = result.text;
    usage = result.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
    modelUsed = result.model ?? null;
  } catch (err) {
    await logToolError({
      tool: ToolNames.ANALYST,
      errorType: classifyError(err instanceof Error ? err : new Error(String(err))),
      errorMessage: err instanceof Error ? err.message : String(err),
      requestPath: '/api/analyst/bid-no-bid',
      aiProvider: AIProviders.GROQ,
      aiModel: GROQ_MODEL,
    }).catch(() => {});
    return NextResponse.json({ success: false, error: 'Could not reach AI service' }, { status: 502 });
  }

  if (!content) {
    await logToolError({
      tool: ToolNames.ANALYST,
      errorType: 'api_error',
      errorMessage: 'Groq returned empty content',
      requestPath: '/api/analyst/bid-no-bid',
      aiProvider: AIProviders.GROQ,
      aiModel: GROQ_MODEL,
    }).catch(() => {});
    return NextResponse.json({ success: false, error: 'Empty AI response' }, { status: 502 });
  }

  const analysis = parseAnalystJson(content);
  if (!analysis) {
    await logToolError({
      tool: ToolNames.ANALYST,
      errorType: 'validation',
      errorMessage: `Could not parse JSON from Groq output: ${content.slice(0, 300)}`,
      requestPath: '/api/analyst/bid-no-bid',
      aiProvider: AIProviders.GROQ,
      aiModel: GROQ_MODEL,
    }).catch(() => {});
    return NextResponse.json(
      { success: false, error: 'AI returned malformed output' },
      { status: 502 }
    );
  }

  // Clamp score to [0, 100] in case the model returned out-of-range.
  const score = Math.max(0, Math.min(100, Math.round(analysis.score)));
  analysis.score = score;

  // Cache (upsert so force=true overwrites).
  const cacheRow = {
    notice_id: noticeId,
    user_email: scopedEmail,
    recommendation: analysis,
    score,
    recommendation_label: analysis.recommendation,
    model_used: modelUsed,
    prompt_tokens: usage?.prompt_tokens ?? null,
    completion_tokens: usage?.completion_tokens ?? null,
    generated_at: new Date().toISOString(),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: cacheError } = await (supabase
    .from('analyst_bid_no_bid_cache')
    .upsert(cacheRow, { onConflict: 'notice_id,user_email' }) as any);

  if (cacheError) {
    // Non-fatal — return the analysis even if the cache write failed.
    // Future requests will just re-run Groq.
    console.warn('[analyst] cache write failed:', cacheError.message);
  }

  recordToolSuccess(ToolNames.ANALYST).catch(() => {});

  return NextResponse.json({
    success: true,
    cached: false,
    analysis,
    generated_at: cacheRow.generated_at,
    model: modelUsed,
  });
}
