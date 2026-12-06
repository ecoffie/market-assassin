/**
 * Market Dossier — the "one-shot" output (Eric, Jun 2026).
 *
 * The user said what they do once; Mindy already ran the searches. This returns
 * their market as a finished brief: SAM open opportunities (biddable now) +
 * expiring recompetes, matched to their profile, ordered by soonest deadline/
 * expiry. Mega-IDV ceilings + placeholders are filtered, titles tidied, and only
 * real set-asides surface. (Per-opp competition/offers signal deferred — the
 * offer-count data isn't reliably available; see the demo notes.)
 *
 * GET /api/app/market-dossier?email=
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { fetchSamOpportunitiesFromCache } from '@/lib/briefings/pipelines/sam-gov';
import { openSearchFailureReason } from '@/lib/alerts/open-search-failure';
import { getPSCsForNAICS } from '@/lib/utils/psc-crosswalk';
import { verifyMIAccess, verifyClaimedIdentity, identityFailureResponse } from '@/lib/api-auth';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { observeProGateIdentity } from '@/lib/auth-observability';
import { hasPaidProductTier } from '@/lib/access/tier-rank';
import { shadowEntitlement } from '@/lib/entitlements/shadow';

export const dynamic = 'force-dynamic';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

interface DossierOpp {
  id: string;
  kind: 'open' | 'recompete';
  title: string;
  agency: string;
  naics: string;
  value: number;
  deadline: string | null;       // open: response deadline; recompete: contract end
  setAside: string | null;
  offers: number | null;         // competition signal — avg offers in this lane (or contract's own)
  competition: 'low' | 'medium' | 'high' | null;
  url: string;
  incumbent?: string | null;     // recompete only
}

/** Tidy a recompete title: strip a trailing NAICS code (", 5613"), title-case an
 *  all-caps description, cap length. Avoids "COMPUTER SYSTEMS DESIGN SERVICES, 5613". */
function cleanTitle(s: string): string {
  let t = (s || '').replace(/,?\s*\d{4,6}\s*$/, '').trim();
  if (!t) return 'Recompete opportunity';
  if (t === t.toUpperCase()) t = t.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  return t.slice(0, 90);
}

// Mega-IDV ceilings + round-number placeholders ($50B etc.) aren't pursuits for a
// small business — they dwarf real opportunities and read as fake. Cap the dossier.
const MAX_REALISTIC_VALUE = 5_000_000_000; // $5B

/** Only return a set-aside string when it's a REAL carve-out — "No Set Aside Used" /
 *  "Full and Open" mean the opposite, so they must NOT render a 🎯 badge. */
function realSetAside(s: unknown): string | null {
  const t = String(s || '').trim();
  if (!t || /no set[- ]?aside|^none$|^n\/?a$|full and open|not? applicable/i.test(t)) return null;
  return t;
}

export async function GET(request: NextRequest) {
  const email = request.nextUrl.searchParams.get('email')?.toLowerCase().trim();
  // R0 observability (behaviour-neutral): records whether this claimed email carried a verified identity.
  observeProGateIdentity(request, email);
  if (!email) return NextResponse.json({ success: false, error: 'email is required' }, { status: 400 });
  // R1: the tier comes from the VERIFIED identity; the email is only a claim that must match it.
  const identity = await verifyClaimedIdentity(request, email);
  if (identity.status !== 'verified') return identityFailureResponse(identity);
  if (!supabaseUrl || !supabaseKey) return NextResponse.json({ success: false, error: 'not configured' }, { status: 500 });

  const supabase = createClient(supabaseUrl, supabaseKey);

  // Coach Mode: when the logged-in user has switched INTO a client workspace, the
  // client's profile lives under the synthetic workspace email — not the coach's.
  // Mirror /api/app/profile so My Market shows the CLIENT's market, not the coach's.
  // (Tier still comes from the coach below: a paid coach viewing a client = uncapped.)
  const { workspaceId, asClient } = await resolveActiveWorkspace(email, request);
  const profileEmail = asClient ? clientNotificationEmail(workspaceId) : email;

  // 1) Profile — the codes/keywords Mindy watches.
  const { data: prof, error: profErr } = await supabase
    .from('user_notification_settings')
    .select('naics_codes, keywords, business_type, location_states')
    .eq('user_email', profileEmail)
    .maybeSingle();
  if (profErr) console.error('[market-dossier] profile query error:', profErr.message);
  const naicsCodes: string[] = (prof?.naics_codes || []).map(String).filter(Boolean);
  const keywords: string[] = (prof?.keywords || []).map(String).filter(Boolean);
  const businessType: string = prof?.business_type || '';
  const states: string[] = (prof?.location_states || []).map(String).filter(Boolean);
  if (naicsCodes.length === 0 && keywords.length === 0) {
    return NextResponse.json({ success: true, opportunities: [], message: 'No profile yet — set your codes/keywords.' });
  }

  // PSC crosswalk broadens the catch (matches daily-alerts).
  const pscCodes = Array.from(new Set(naicsCodes.slice(0, 3).flatMap((n) => getPSCsForNAICS(n, 3).map((p) => p.pscCode))));

  // 2) Match SAM opps + recompetes + the agency offers map, in parallel.
  const today = new Date().toISOString().split('T')[0];
  const max18 = new Date(); max18.setMonth(max18.getMonth() + 18);
  const recompeteOr = naicsCodes
    .map((c) => (c.length < 6 ? `naics_code.like.${c}%` : `naics_code.eq.${c}`))
    .join(',');

  const [samResult, recompeteRes] = await Promise.all([
    fetchSamOpportunitiesFromCache({ naicsCodes, pscCodes, keywords, limit: 40 }).catch((err: unknown) => {
      console.error('[market-dossier] SAM cache query failed:', openSearchFailureReason({
        message: err instanceof Error ? err.message : String(err),
      }));
      return null;
    }),
    naicsCodes.length
      ? supabase
          .from('recompete_opportunities')
          .select('contract_id, description, naics_description, awarding_agency, naics_code, potential_total_value, period_of_performance_current_end, set_aside_type, number_of_offers, incumbent_name, source_url')
          .gt('period_of_performance_current_end', today)
          .lte('period_of_performance_current_end', max18.toISOString().split('T')[0])
          .is('quality_flag', null)
          .lt('potential_total_value', MAX_REALISTIC_VALUE)   // drop mega-IDV ceilings / placeholders
          .or(recompeteOr)
          .order('period_of_performance_current_end', { ascending: true })  // soonest to expire first
          .limit(18)
      : Promise.resolve({ data: [] as unknown[] }),
  ]);

  if (!samResult || samResult.queryStatus === 'error') {
    if (samResult) console.error('[market-dossier] SAM cache query failed:', openSearchFailureReason(samResult.queryError));
    return NextResponse.json({
      success: false,
      code: 'open_search_unavailable',
      error: 'Open opportunities are temporarily unavailable. Try again shortly.',
    }, { status: 503 });
  }

  const opps: DossierOpp[] = [];

  // A single notice can match on multiple NAICS codes AND a keyword, so the cache
  // returns it more than once — dedupe so the dossier never shows "Custodial…" 3×.
  const seenOpen = new Set<string>();

  // Open SAM opportunities — not awarded yet, so no offer count exists.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const o of (samResult.opportunities || []) as any[]) {
    // fetchSamOpportunitiesFromCache returns camelCase (SAMOpportunity shape).
    const noticeId = String(o.noticeId || '');
    const dedupeKey = noticeId || `${String(o.title || '')}|${o.responseDeadline || ''}`.toLowerCase();
    if (seenOpen.has(dedupeKey)) continue;
    seenOpen.add(dedupeKey);
    opps.push({
      id: noticeId,
      kind: 'open',
      title: String(o.title || 'Untitled'),
      agency: String(o.department || '') || 'Federal',
      naics: String(o.naicsCode || ''),
      value: 0,                                   // open opps aren't awarded — no $ yet
      deadline: o.responseDeadline || null,
      setAside: realSetAside(o.setAsideDescription || o.setAside),
      offers: null,
      competition: null,
      url: o.uiLink || (noticeId ? `https://sam.gov/opp/${noticeId}/view` : '#'),
    });
  }

  // Recompetes — the real offer count comes from the award DETAIL endpoint, fetched
  // for the top set below.
  const recompeteOpps: DossierOpp[] = [];
  const seenRecompete = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  for (const r of ((recompeteRes as any).data || []) as any[]) {
    const cid = String(r.contract_id || '');
    const rKey = cid || `${String(r.naics_description || r.description || '')}|${r.awarding_agency || ''}`.toLowerCase();
    if (seenRecompete.has(rKey)) continue;
    seenRecompete.add(rKey);
    recompeteOpps.push({
      id: String(r.contract_id || ''),
      kind: 'recompete',
      title: cleanTitle(String(r.naics_description || r.description || '')),
      agency: String(r.awarding_agency || ''),
      naics: String(r.naics_code || ''),
      value: num(r.potential_total_value),
      deadline: r.period_of_performance_current_end || null,
      setAside: realSetAside(r.set_aside_type),
      offers: null,
      competition: null,
      url: r.source_url || '#',
      incumbent: r.incumbent_name || null,
    });
  }

  opps.push(...recompeteOpps);

  // 3) Order: open opps first (biddable NOW), then recompetes — both by soonest
  //    deadline/expiry (most actionable first; avoids surfacing giant placeholders).
  opps.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'open' ? -1 : 1;
    return (a.deadline || '9999').localeCompare(b.deadline || '9999');
  });

  // 4) Tier-gated capping. Every onboarded user — including FREE — sees their
  //    assembled market (the demo "aha"), but free gets a PREVIEW: the top few of
  //    each, with the remainder locked behind a Pro upgrade. Counts stay FULL so
  //    the UI can say "5 of 23" and the locked CTA shows the real prize. Pro/Team/
  //    Enterprise get the whole dossier.
  const access = await verifyMIAccess(identity.email).catch(() => null);
  const tier = access?.tier || 'free';
  const isPaid = hasPaidProductTier(tier);
  shadowEntitlement({ route: 'app/market-dossier GET', capability: 'market_research.full', email: identity.email, identityVerified: true, currentAllow: isPaid });

  const FREE_OPEN_CAP = 5;
  const FREE_RECOMPETE_CAP = 3;
  const openAll = opps.filter((o) => o.kind === 'open');
  const recompeteAll = opps.filter((o) => o.kind === 'recompete');
  const shownOpen = isPaid ? openAll.slice(0, 20) : openAll.slice(0, FREE_OPEN_CAP);
  const shownRecompete = isPaid ? recompeteAll.slice(0, 10) : recompeteAll.slice(0, FREE_RECOMPETE_CAP);

  return NextResponse.json(
    {
      success: true,
      tier,
      capped: !isPaid,
      profile: { naicsCodes, keywords, businessType, states },
      counts: { open: openAll.length, recompete: recompeteAll.length },
      locked: {
        open: Math.max(0, openAll.length - shownOpen.length),
        recompete: Math.max(0, recompeteAll.length - shownRecompete.length),
      },
      opportunities: [...shownOpen, ...shownRecompete],
      generatedAt: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'private, max-age=600' } },
  );
}
