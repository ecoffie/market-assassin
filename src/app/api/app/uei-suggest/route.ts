/**
 * GET /api/app/uei-suggest?email=[&name=]  → "Is this your company?" suggestion for the signed-in owner.
 *   `name` (optional): a company name the owner typed about THEIR OWN company (chat "we are X"); the caller decides it
 *   was a first-person statement. Used as a user_typed resolver source alongside the profile signals.
 *   { kind: 'suggest', company } | { kind: 'choose', companies } | { kind: 'none' } | { kind: 'has_uei' } | { kind: 'no_signals' }
 *   | { kind: 'unknown' } (a read failed: show nothing, never "we couldn't find you").
 *
 * Read-only. Cache-only resolver (resolveCompanyUei: SAM mirror, no live SAM call; CLAUDE.md rule 6). The client
 * receives only the candidate cards (name, city/state, UEI, active), never POC emails or other people's data.
 * Coach Mode client workspaces are not prompted (v1). Rate-limited: the resolver's name queries are heavy.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getAppSupabase, resolveActiveWorkspace } from '@/lib/app/workspace';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { resolveCompanyUei } from '@/lib/identity/uei-mirror';
import { computeSuggestion, readOwnerIdentity } from '@/lib/identity/uei-confirm-store';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

export async function GET(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim();
  if (!email) return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  const { asClient } = await resolveActiveWorkspace(auth.email!, request);
  if (asClient) return NextResponse.json({ success: true, kind: 'none', as_client: true });

  const rl = await checkRateLimit(`uei-suggest:${auth.email!.toLowerCase()}`, 10, 3600);
  if (!rl.allowed) return rateLimitResponse(rl);

  const identity = await readOwnerIdentity(getAppSupabase(), auth.email!);
  if (!identity.ok) return NextResponse.json({ success: true, kind: 'unknown' });
  const result = await computeSuggestion(identity.value, auth.email!, resolveCompanyUei, request.nextUrl.searchParams.get('name') ?? undefined);
  // The resolver's raw evidence (POC email matches, lookups) stays on the server.
  const { resolution: _omit, ...publicResult } = result as typeof result & { resolution?: unknown };
  void _omit;
  return NextResponse.json({ success: true, ...publicResult, can_confirm: identity.value.confirmColumns });
}
