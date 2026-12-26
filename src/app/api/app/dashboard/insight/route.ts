/**
 * Daily Mindy Insight quote — powers the /app dashboard hero card.
 *
 * GET /api/app/dashboard/insight?email=
 *   Returns one quote for today (cached per-user per-day in
 *   dashboard_insights table). Generates fresh on first call of the
 *   day, returns cached on subsequent calls.
 *
 * Strategy (pulse vs lesson):
 *   1. Check cache — return immediately if today's row exists
 *   2. Build pulse candidate (deterministic stats). The AI quote drawn from the daily briefing template went with
 *      that template (2026-12-22): it read the newest template of any age, so it would have repeated old contracts.
 *   3. (Removed 2026-11-27, Eric: "remove podcast quotes from dashboard insight too".) No podcast-guest lesson is
 *      built, selected or served; a cached or snapshotted podcast insight from before is replaced, never shown.
 *   4. selectPulseOrLesson() with pulse candidates only
 *   5. Last resort: static fallback quote
 *
 * Content Reaper pattern #1 (visual quote cards) applied to in-app
 * surfaces. Browser does the Canvas rendering using the data returned
 * here.
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { saveSnapshot, readSnapshot, freshMeta, degradedMeta, isUpstreamOutage } from '@/lib/resilience/last-good';
import { dateSeed, insightFromAlert, isPodcastSource, isSimilarToRecent, PROFILE_LESS_QUOTES, STATIC_FALLBACK_QUOTE } from '@/lib/dashboard/insight-selection';
import {
  selectPulseOrLesson,
  type DailyInsightSource,
  type LessonCandidate,
} from '@/lib/dashboard/insight-pulse-lesson';

export const dynamic = 'force-dynamic';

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

// Mindy palette themes — single layout, themes cycle by day-of-week.
// Index 0-6 maps Sun-Sat. Frontend uses this to pick gradient + accent.
const TOTAL_THEMES = 4;
const RECENT_DEDUPE_DAYS = 5;
const MAX_GENERATION_ATTEMPTS = 3;

interface InsightResponse {
  quote: string;
  format: string;             // 'stat' | 'question' | 'contrarian' | 'fragment' | 'sentence'
  source: 'ai_briefing' | 'deterministic_data' | 'podcast_guest' | 'fallback';
  attribution?: string;
  themeIndex: number;
  insightDate: string;
  /** pulse = today's market; lesson = podcast guest (when pulse vs lesson runs) */
  mode?: 'pulse' | 'lesson';
  selectionReason?: string;
}

// Graceful-degradation snapshot key: the daily insight is per-user and per
// local-date, so a Supabase outage serves that user's last-good insight (see
// src/lib/resilience/last-good.ts) instead of a dead hero card. Keyed on the
// AUTHENTICATED email + local date; refresh=1 (on-demand new pick) is not
// snapshotted so a forced refresh can't overwrite the stable daily snapshot.
function insightSnapshotKey(userEmail: string, today: string): string {
  return `dashboard-insight:${userEmail}:${today}`;
}

export async function GET(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim();
  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  }

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  // Coach Mode: the Today's-Intel insight card must reflect the ACTIVE CLIENT's
  // profile/briefing, not the coach's. Every read/write + snapshot key below
  // flows from userEmail.
  const { workspaceId, asClient } = await resolveActiveWorkspace(auth.email!, request);
  const userEmail = asClient ? clientNotificationEmail(workspaceId) : auth.email!;
  const supabase = getSupabase();

  // Key the daily insight on the USER's LOCAL date, not UTC. The client
  // passes its local YYYY-MM-DD via ?localDate=; without it the insight
  // flipped at UTC midnight (mid-evening for US users), so it looked
  // "stuck all day" then changed at a weird time. Validate the param
  // (YYYY-MM-DD) and fall back to UTC if absent/malformed.
  const localDateParam = (request.nextUrl.searchParams.get('localDate') || '').trim();
  const today = /^\d{4}-\d{2}-\d{2}$/.test(localDateParam)
    ? localDateParam
    : new Date().toISOString().split('T')[0];
  // Theme rotates by day-of-week; derive it from `today` so it stays
  // consistent with the local date the insight is keyed on.
  const themeIndex = (new Date(`${today}T00:00:00Z`).getUTCDay()) % TOTAL_THEMES;

  // refresh=1 forces a NEW insight on demand (the "Refresh" control on
  // the card). It skips the daily cache read and overwrites the cached
  // row with a fresh pick.
  const forceRefresh = request.nextUrl.searchParams.get('refresh') === '1';
  const refreshSeed = forceRefresh ? (new Date().getUTCMinutes() + 1) : 0;

  const snapshotKey = insightSnapshotKey(userEmail, today);

  try {
  // 1. Check cache (unless forcing a refresh)
  const { data: cached } = forceRefresh
    ? { data: null }
    : await supabase
        .from('dashboard_insights')
        .select('quote, quote_format, source, attribution, theme_index, insight_date')
        .eq('user_email', userEmail)
        .eq('insight_date', today)
        .maybeSingle();

  // A podcast-guest insight cached before podcast quotes were removed is replaced, never served.
  if (cached && !isPodcastSource(cached.source)) {
    const cachedPayload = {
      success: true,
      insight: {
        quote: cached.quote,
        format: cached.quote_format || 'sentence',
        source: cached.source as InsightResponse['source'],
        attribution: cached.attribution || undefined,
        themeIndex: cached.theme_index,
        insightDate: cached.insight_date,
      } satisfies InsightResponse,
      cached: true,
    };
    saveSnapshot(snapshotKey, cachedPayload).catch(() => {});
    return NextResponse.json({ ...cachedPayload, ...freshMeta() });
  }

  const recentQuotes = await loadRecentInsightQuotes(userEmail, today);
  const recentSources = await loadRecentInsightSources(userEmail, today);

  // Refresh must show something else: today's current line counts as already seen.
  if (forceRefresh) {
    const { data: prev } = await supabase
      .from('dashboard_insights')
      .select('quote')
      .eq('user_email', userEmail)
      .eq('insight_date', today)
      .maybeSingle();
    if (prev?.quote) recentQuotes.push(prev.quote);
  }

  // (The profile NAICS/agency read fed only the podcast lesson candidate; removed with it.)

  // No lesson candidate: podcast-guest quotes are no longer selected (Eric, 2026-11-27).
  const lesson: LessonCandidate | null = null;
  let pulse: InsightResponse | null = null;

  for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS && !pulse; attempt++) {
    try {
      const candidate = await deterministicFallback(userEmail, themeIndex, today, refreshSeed + attempt, recentQuotes);
      if (candidate && !isSimilarToRecent(candidate.quote, recentQuotes)) pulse = candidate;
    } catch (err) {
      console.warn('[dashboard/insight] deterministic pulse failed:', err);
    }
  }

  const pick = selectPulseOrLesson({
    pulse,
    lesson,
    briefingHasUrgency: false, // only weighs a pulse against a lesson, and there is no lesson
    podcastEnabled: false,
    recentSources,
  });

  let insight: InsightResponse | null = pick
    ? {
        quote: pick.insight.quote,
        format: pick.insight.format,
        source: pick.insight.source,
        attribution: pick.insight.attribution,
        themeIndex,
        insightDate: today,
        mode: pick.mode,
        selectionReason: pick.reason,
      }
    : null;

  // 4. Static last-resort fallback (every user always sees something). A true, non-numeric line: the old
  // figure it used to show had no source, and a displayed number needs provenance (data-integrity rule).
  if (!insight) {
    insight = {
      quote: STATIC_FALLBACK_QUOTE,
      format: 'sentence',
      source: 'fallback',
      themeIndex,
      insightDate: today,
    };
  }

  // Persist for the day (idempotent — UNIQUE constraint will reject duplicates)
  try {
    await supabase.from('dashboard_insights').upsert({
      user_email: userEmail,
      insight_date: today,
      quote: insight.quote,
      quote_format: insight.format,
      source: insight.source,
      attribution: insight.attribution || null,
      theme_index: insight.themeIndex,
    }, { onConflict: 'user_email,insight_date' });
  } catch {
    // Non-fatal — return the insight anyway
  }

  const freshPayload = { success: true, insight, cached: false };
  // Only snapshot the stable daily pick, not an on-demand forced refresh.
  if (!forceRefresh) {
    saveSnapshot(snapshotKey, freshPayload).catch(() => {});
  }
  return NextResponse.json({ ...freshPayload, ...freshMeta() });

  } catch (error) {
    console.error('[dashboard/insight] error:', error);
    // If Supabase is unreachable (not an app bug), serve the user's last-good
    // insight with an "as of {time}" banner instead of a dead hero card.
    if (isUpstreamOutage(error)) {
      const snap = await readSnapshot<Record<string, unknown>>(snapshotKey);
      // Never serve a podcast-guest insight snapshotted before podcast quotes were removed.
      if (snap && !isPodcastSource((snap.data as { insight?: { source?: unknown } })?.insight?.source)) {
        return NextResponse.json({ ...snap.data, ...degradedMeta(snap.savedAt) });
      }
    }
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}

// ---- Deterministic fallback (no AI) --------------------------------

async function deterministicFallback(
  userEmail: string,
  themeIndex: number,
  today: string,
  // When the user forces a refresh, vary the pick so it doesn't return
  // the same day-indexed quote. Caller passes the current minute so
  // consecutive refreshes differ. Default 0 = the stable daily pick.
  rotateSeed = 0,
  recentQuotes: string[] = [],
): Promise<InsightResponse | null> {
  const supabase = getSupabase();

  // The customer's own latest sent alert: one listing from it that is still open. (This used to count rows in
  // `alert_opportunities_cache`, a table nothing writes, so it never produced a line.)
  const weekAgo = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
  const { data: alert, error: alertErr } = await supabase
    .from('alert_log')
    .select('opportunities_data')
    .eq('user_email', userEmail)
    .eq('delivery_status', 'sent')
    .gte('alert_date', weekAgo)
    .order('alert_date', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (alertErr) console.error('[dashboard/insight] latest alert query error:', alertErr.message);
  const fromAlert = insightFromAlert(alert?.opportunities_data, today, rotateSeed, recentQuotes);
  if (fromAlert) {
    return { ...fromAlert, source: 'deterministic_data', attribution: 'From your latest alert', themeIndex, insightDate: today };
  }

  // No recent alert with an open listing: a NAICS-agnostic line rotating by date (deterministic across users). These are general
  // lines, not the customer's data, so they are labelled 'fallback', and none states a figure (no source behind one).
  const dayIdx = dateSeed(today);
  let pick = PROFILE_LESS_QUOTES[(dayIdx + rotateSeed) % PROFILE_LESS_QUOTES.length];
  for (let offset = 1; offset < PROFILE_LESS_QUOTES.length && isSimilarToRecent(pick.quote, recentQuotes); offset++) {
    pick = PROFILE_LESS_QUOTES[(dayIdx + rotateSeed + offset) % PROFILE_LESS_QUOTES.length];
  }
  return {
    quote: pick.quote,
    format: pick.format,
    source: 'fallback',
    themeIndex,
    insightDate: today,
  };
}

async function loadRecentInsightQuotes(userEmail: string, today: string): Promise<string[]> {
  try {
    const { data } = await getSupabase()
      .from('dashboard_insights')
      .select('quote')
      .eq('user_email', userEmail)
      .lt('insight_date', today)
      .order('insight_date', { ascending: false })
      .limit(RECENT_DEDUPE_DAYS);
    return (data || []).map((row: { quote?: string | null }) => row.quote || '').filter(Boolean);
  } catch {
    return [];
  }
}

async function loadRecentInsightSources(userEmail: string, today: string): Promise<DailyInsightSource[]> {
  try {
    const { data } = await getSupabase()
      .from('dashboard_insights')
      .select('source')
      .eq('user_email', userEmail)
      .lt('insight_date', today)
      .order('insight_date', { ascending: false })
      .limit(RECENT_DEDUPE_DAYS);
    return (data || [])
      .map((row: { source?: string | null }) => row.source as DailyInsightSource)
      .filter(Boolean);
  } catch {
    return [];
  }
}
