/**
 * POST /api/app/uei-confirm { email, action: 'yes' | 'not_us', uei, name? }
 *   `name`: the same typed company name the suggestion was made with (chat), so the offered set recomputes identically.
 *
 * The owner's one-tap answer to "Is this your company?". Never silent: this is the ONLY way the flow saves a UEI, and
 * only for a UEI the owner was just shown (the suggestion is recomputed here; a client-supplied UEI that was not
 * offered is refused). "Yes" sets uei with uei_source='user_entered' and the candidate evidence, never overwriting an
 * existing UEI. "Not us" adds the UEI to uei_rejected so it is never offered again.
 * Needs the 20261130_uei_confirmation migration (503 migration_pending until it is applied).
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getAppSupabase, resolveActiveWorkspace } from '@/lib/app/workspace';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { resolveCompanyUei } from '@/lib/identity/uei-mirror';
import { computeSuggestion, readOwnerIdentity, recordAnswer } from '@/lib/identity/uei-confirm-store';
import { captureVaultEpoch, extendVaultEpoch, withVaultMutation } from '@/lib/vault/write-fence';

export const dynamic = 'force-dynamic';
export const maxDuration = 20;

export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { email?: string; action?: string; uei?: string; name?: string } | null;
  const email = String(body?.email || '').trim();
  const action = body?.action === 'yes' || body?.action === 'not_us' ? body.action : null;
  if (!email || !action || !body?.uei) return NextResponse.json({ success: false, error: 'email, action and uei are required' }, { status: 400 });
  const epoch = await captureVaultEpoch(email);
  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  const { asClient } = await resolveActiveWorkspace(auth.email!, request);
  if (asClient) return NextResponse.json({ success: false, error: 'not_available_for_client_workspace' }, { status: 403 });

  const rl = await checkRateLimit(`uei-confirm:${auth.email!.toLowerCase()}`, 20, 3600);
  if (!rl.allowed) return rateLimitResponse(rl);

  const uei = body.uei;
  const typedName = body.name;
  const fence = await extendVaultEpoch(epoch, auth.email!);
  return withVaultMutation(auth.email!, async () => {
    const sb = getAppSupabase();
    const identity = await readOwnerIdentity(sb, auth.email!);
    if (!identity.ok) return NextResponse.json({ success: false, error: 'identity_unavailable' }, { status: 503 });
    const suggestion = await computeSuggestion(identity.value, auth.email!, resolveCompanyUei, typedName);
    const outcome = await recordAnswer(sb, {
      owner: auth.email!, email: auth.email!, action, uei, identity: identity.value, suggestion, nowIso: new Date().toISOString(),
    });
    return outcome.ok
      ? NextResponse.json({ success: true, status: outcome.status })
      : NextResponse.json({ success: false, error: outcome.error }, { status: outcome.status });
  }, fence);
}
