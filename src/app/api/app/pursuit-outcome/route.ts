/**
 * GET /api/app/pursuit-outcome?email=&pursuit_id=
 *
 * Outcome Loop step 1 (tasks/PRD-pursuit-outcome-loop.md): what happened to ONE pursuit's solicitation. Called when
 * the customer opens a pursuit. Returns the stored outcome, recomputing it lazily when missing or due (at most weekly;
 * never once the customer confirmed it). There is no list or batch endpoint: one pursuit per request, never a sweep.
 *
 * - Off unless PURSUIT_OUTCOMES=true (404 not_enabled).
 * - Auth: requireMIAuthSession; the pursuit must belong to the caller or their active workspace (as PATCH /api/pipeline).
 * - A failed compute returns the last stored row if any, else not_established / source_unavailable (never no_award_yet).
 */
import { NextRequest, NextResponse } from 'next/server';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { getAppSupabase, resolveActiveWorkspace } from '@/lib/app/workspace';
import { needsRecheck, resolvePursuitOutcome } from '@/lib/outcomes/resolver';
import { loadOwnedPursuit, pursuitOutcomesEnabled, pursuitOutcomesEnabledFor, readOutcome, supabaseResolverDeps, writeOutcome } from '@/lib/outcomes/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  if (!pursuitOutcomesEnabled()) return NextResponse.json({ success: false, error: 'not_enabled' }, { status: 404 });
  const email = (request.nextUrl.searchParams.get('email') || '').toLowerCase().trim();
  const pursuitId = (request.nextUrl.searchParams.get('pursuit_id') || '').trim();
  if (!email || !UUID.test(pursuitId)) return NextResponse.json({ success: false, error: 'email and a pursuit_id are required' }, { status: 400 });
  const auth = requireMIAuthSession(request, email);
  if (!auth.ok) return auth.response;
  // Allowlist is checked on the VERIFIED session email; not listed reads exactly like flag off.
  if (!pursuitOutcomesEnabledFor(email)) return NextResponse.json({ success: false, error: 'not_enabled' }, { status: 404 });

  const db = getAppSupabase();
  let pursuit;
  try {
    // Workspace resolution inside the try: an unknown membership answers 503, never a framework 500.
    const { workspaceId, asClient } = await resolveActiveWorkspace(email, request);
    pursuit = await loadOwnedPursuit(db, pursuitId, email, workspaceId ?? null, undefined, { asClient });
  } catch {
    return NextResponse.json({ success: false, error: 'pursuit_unavailable' }, { status: 503 });
  }
  if (!pursuit) return NextResponse.json({ success: false, error: 'Pursuit not found or access denied' }, { status: 404 });

  let stored = null;
  try { stored = await readOutcome(db, pursuit.id); } catch { stored = null; }
  if (!needsRecheck(stored, new Date())) return NextResponse.json({ success: true, outcome: stored, recomputed: false });

  try {
    const resolved = await resolvePursuitOutcome(pursuit, supabaseResolverDeps(db));
    try { await writeOutcome(db, pursuit.id, resolved); } catch (e) { console.error('[pursuit-outcome] write failed', (e as Error).message); }
    return NextResponse.json({ success: true, outcome: { pursuit_id: pursuit.id, confirmed_by_user: stored?.confirmed_by_user ?? false, ...resolved }, recomputed: true });
  } catch (e) {
    console.error('[pursuit-outcome] resolve failed', (e as Error).message);
    if (stored) return NextResponse.json({ success: true, outcome: stored, recomputed: false, stale: true });
    return NextResponse.json({ success: true, outcome: { pursuit_id: pursuit.id, outcome: 'not_established', evidence_class: 'NONE', reason: 'source_unavailable', awards: [], checked_at: new Date().toISOString() }, recomputed: false });
  }
}
