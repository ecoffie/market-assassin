/**
 * Map watches for ANONYMOUS visitors — the 96%.
 *
 * `/api/app/saved-searches` requires a verified MI session, which is correct for
 * an account's data. But 8,254 of the 8,583 monthly Opportunity Map users are
 * anonymous, so that endpoint cannot serve the traffic that actually uses the
 * map. This route is the deliberately-narrow anonymous path:
 *
 *   · it accepts a stable `anon:<uuid>` owner, or a verified session email
 *   · an anonymous watch is stored with `alerts_enabled = false` and can never
 *     be emailed (the alert cron filters `.eq('alerts_enabled', true)`)
 *   · it never returns anything but the caller's own rows
 *
 * It does NOT weaken `/api/app/saved-searches`; that route is untouched.
 *
 * ⚠️ Threat model, stated plainly: an anon id is client-supplied, so anyone
 * holding a given uuid can read or write that watch. A watch contains only
 * PUBLIC opportunity filter state (NAICS, agency, viewport) and no PII, and the
 * ids are v4 uuids. That is an accepted trade for letting 96% of the traffic
 * keep something. The moment a real email is attached the row is owned by that
 * email and the anon id no longer resolves it.
 */
import { alertActivationPlan, profileHasNaics } from '@/lib/saved-searches/alert-activation';
import type { SavedSearchMode } from '@/lib/saved-searches/constants';
import type { SavedSearchFilters } from '@/lib/saved-searches/types';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import {
  isAnonId, watchOwner, saveMapWatch, claimAnonWatch,
  checkWatchPayload, countAnonWatches, MAX_ANON_WATCHES,
} from '@/lib/map-watch/anon-watch';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function db() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );
}

/**
 * Resolve the caller. An EMAIL owner must prove a session; an ANON owner needs
 * only a well-formed id. A caller supplying an email without a session is
 * refused rather than silently downgraded to anonymous — a downgrade would
 * write someone's watch into a stranger's key space.
 */
function resolveOwner(request: NextRequest, email: string | null, anonId: string | null) {
  if (email && email.includes('@')) {
    const session = requireMIAuthSession(request, email);
    if (!session.ok) return { owner: null as string | null, refusal: session.response };
    return { owner: email.trim().toLowerCase(), refusal: null };
  }
  const owner = watchOwner(null, anonId);
  return { owner, refusal: null };
}

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'invalid JSON body' }, { status: 400 });
  }

  const email = typeof body.email === 'string' ? body.email : null;
  const anonId = typeof body.anonId === 'string' ? body.anonId : null;

  // ── UPGRADE PATH — requires a VERIFIED session ───────────────────────────
  // ⚠️ This used to accept an arbitrary `email` from the body and enable alerts
  // on it. Any holder of an anon uuid could therefore point Mindy's alert email
  // at a victim's address. The address is now DERIVED from the signed MI session
  // and the body's email is ignored entirely — a caller cannot name the
  // recipient, so there is no address to abuse.
  if (body.action === 'claim') {
    if (!anonId || !isAnonId(anonId)) {
      return NextResponse.json({ success: false, error: 'a well-formed anonId is required' }, { status: 400 });
    }
    const session = requireMIAuthSession(request);
    if (!session.ok) return session.response;
    const verifiedEmail = session.session.email;
    if (!verifiedEmail) {
      return NextResponse.json({ success: false, error: 'session carries no account' }, { status: 401 });
    }
    // Option A: alerts turn on ONLY for an explicit opt-in naming the ONE watch (enableAlerts:true +
    // watchId). A bare claim (sign-in, retry, page load) moves this browser's watches with alerts OFF.
    const enableAlertsFor = body.enableAlerts === true && typeof body.watchId === 'string' ? body.watchId : null;
    const r = await claimAnonWatch(db(), anonId, verifiedEmail, { enableAlertsFor });
    if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: 400 });
    // alertsEnabled is TRUE only when the opted-in watch actually alerts (F3). The counts let the
    // client say what was turned on and why not.
    return NextResponse.json({
      success: true,
      claimed: r.claimed,
      alreadyOnAccount: r.alreadyOnAccount,
      alertsEnabled: r.alertsOn > 0,
      alertsOn: r.alertsOn,
      notEmailable: r.notEmailable,
      comingBackExcluded: r.comingBackExcluded,
      // The opted-in watch stays alerts OFF because its saved filters cannot be honored (unified validator).
      filtersNotHonored: r.filtersNotHonored,
    });
  }

  const { owner, refusal } = resolveOwner(request, email, anonId);
  if (refusal) return refusal;
  if (!owner) {
    return NextResponse.json(
      { success: false, error: 'a verified email or a well-formed anonId is required' },
      { status: 400 },
    );
  }

  // ── Abuse control on an UNAUTHENTICATED write ────────────────────────────
  // Uses the repo's existing KV rate limiter rather than a new mechanism. Both
  // the network origin and the claimed identity are bounded, because an anon id
  // is client-minted and a single client can mint unlimited ones.
  if (isAnonId(owner)) {
    const ip = getClientIP(request);
    const perIp = await checkRateLimit(`mapwatch:ip:${ip}`, 30, 3600);
    if (!perIp.allowed) {
      return NextResponse.json({ success: false, error: 'rate limit exceeded' }, { status: 429 });
    }
    const perAnon = await checkRateLimit(`mapwatch:anon:${owner}`, 10, 3600);
    if (!perAnon.allowed) {
      return NextResponse.json({ success: false, error: 'rate limit exceeded' }, { status: 429 });
    }
    const held = await countAnonWatches(db(), owner);
    // A null count is UNKNOWN — refuse rather than allow an unbounded write.
    if (held == null) {
      return NextResponse.json({ success: false, error: 'could not verify watch count' }, { status: 503 });
    }
    if (held >= MAX_ANON_WATCHES) {
      return NextResponse.json(
        { success: false, error: `an anonymous visitor may hold at most ${MAX_ANON_WATCHES} watches` },
        { status: 429 },
      );
    }
  }

  const shape = checkWatchPayload(body.filters, body.bbox, body.name);
  if (!shape.ok) {
    return NextResponse.json({
      success: false,
      error: shape.error,
      ...(shape.code ? { code: shape.code } : {}),
      ...(shape.reason ? { reason: shape.reason } : {}),
      ...(shape.refusedKeys ? { refused_keys: shape.refusedKeys } : {}),
    }, { status: 400 });
  }

  // A VERIFIED owner's watch alerts the moment it is stored, so it must pass the same activation rule as
  // the signed-in Save path and the claim (alert-activation.ts): emailable horizons, valid filters, and
  // profile NAICS for a profile-scoped watch. Refused, never stored as an alert the cron cannot honor.
  if (!isAnonId(owner)) {
    const plan = alertActivationPlan(
      (body.mode === 'recompete' ? 'recompete' : 'open') as SavedSearchMode,
      ((body.filters as SavedSearchFilters) ?? {}),
    );
    if (!plan.ok || plan.kind !== 'full') {
      const refusalCode = plan.ok ? 'unsupported_alert_scope' : plan.refusal.code;
      return NextResponse.json({
        success: false,
        error: 'These filters cannot be used for email alerts as saved.',
        code: refusalCode,
        ...(!plan.ok && plan.refusal.reason ? { reason: plan.refusal.reason } : {}),
        ...(!plan.ok && plan.refusal.keys ? { refused_keys: plan.refusal.keys } : {}),
      }, { status: 400 });
    }
    if (plan.profileScoped && (await profileHasNaics(db(), owner)) !== true) {
      return NextResponse.json({
        success: false,
        error: 'scope=profile requires at least one NAICS code on the Mindy profile.',
        code: 'profile_scope_unavailable',
      }, { status: 400 });
    }
  }

  const r = await saveMapWatch(db(), {
    owner,
    mode: typeof body.mode === 'string' ? body.mode : undefined,
    filters: (body.filters as Record<string, unknown>) ?? {},
    bbox: (body.bbox as Record<string, number>) ?? null,
    name: typeof body.name === 'string' ? body.name : null,
  });
  if (!r.ok) return NextResponse.json({ success: false, error: r.error }, { status: 500 });

  return NextResponse.json({
    success: true,
    id: r.id,
    name: r.name,
    alertsEnabled: r.alertsEnabled,
    // The honest next step, so the UI never implies alerts it will not send.
    needsEmailForAlerts: !r.alertsEnabled,
  });
}

export async function GET(request: NextRequest) {
  const email = request.nextUrl.searchParams.get('email');
  // The anon id is this browser's ownership proof: prefer the x-mindy-anon-id HEADER so it never lands in
  // a URL (access logs, history, Referer). ?anonId= stays only for older callers.
  const anonId = request.headers.get('x-mindy-anon-id') || request.nextUrl.searchParams.get('anonId');
  const { owner, refusal } = resolveOwner(request, email, anonId);
  if (refusal) return refusal;
  if (!owner) {
    return NextResponse.json({ success: false, error: 'a verified email or a well-formed anonId is required' }, { status: 400 });
  }

  // `id` narrows to ONE watch, still scoped to the owner — a watch id never reaches another owner's row.
  const one = request.nextUrl.searchParams.get('id');
  let q = db()
    .from('saved_searches')
    .select('id,name,mode,filters,bbox,alerts_enabled,created_at')
    .eq('user_email', owner);
  if (one) q = q.eq('id', one);
  const { data, error } = await q
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  return NextResponse.json({
    success: true,
    anonymous: isAnonId(owner),
    watches: data ?? [],
  });
}
