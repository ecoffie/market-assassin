/**
 * GET /api/app/uei-check?email=           → { has_uei, as_client } for the inline UEI prompt (src/lib/identity/uei-prompt.ts)
 * GET /api/app/uei-check?email=&uei=XXX   → confirm a UEI before saving: { resolution, legal_name, source, as_of }
 *
 * Read-only. The save goes through the existing Vault write path (PUT /api/app/vault/identity), so Coach Mode,
 * provenance and capability re-embedding behave exactly as in the Vault.
 *
 * Cache first (CLAUDE.md rule 6): the confirmation reads the SAM entity mirror through lookupSamEntity({cacheOnly}),
 * and calls live SAM only when the mirror has no row (or cannot be read), at most 20 live checks per account per hour.
 * `not_found` needs both sources to agree; an unreadable source is `unavailable`, never "not registered".
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getAppSupabase, resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { lookupSamEntity } from '@/mcp/tools/sam-entity';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { normalizeUei, ueiFormatError } from '@/lib/identity/uei-prompt';

export const dynamic = 'force-dynamic';
export const maxDuration = 15;

export type UeiCheckResolution = 'found' | 'not_found' | 'malformed' | 'unavailable';

export async function GET(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim();
  if (!email) return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });

  // Same gate as the Vault read/write it feeds.
  const auth = await verifyUserOwnsEmail(request, email, { requireStrongAuth: true });
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  const { workspaceId, asClient } = await resolveActiveWorkspace(auth.email!, request);

  const rawUei = request.nextUrl.searchParams.get('uei');
  if (rawUei == null) {
    const owner = asClient ? clientNotificationEmail(workspaceId) : auth.email!;
    const { data, error } = await getAppSupabase()
      .from('user_identity_profile')
      .select('uei')
      .eq('user_email', owner)
      .maybeSingle();
    // Unknown is never "no UEI": a failed read must not invite an overwrite.
    if (error) return NextResponse.json({ success: false, error: 'identity_unavailable' }, { status: 503 });
    const uei = normalizeUei((data as { uei?: string | null } | null)?.uei);
    return NextResponse.json({ success: true, has_uei: uei.length > 0, as_client: !!asClient });
  }

  const formatError = ueiFormatError(rawUei);
  const uei = normalizeUei(rawUei);
  if (formatError) {
    return NextResponse.json({ success: true, uei, resolution: 'malformed' as UeiCheckResolution, error: formatError });
  }

  let result = await lookupSamEntity({ uei }, { cacheOnly: true });
  const mirrorFailed = result._meta.lookup_status === 'lookup_failed';
  if (!result.entity) {
    // The mirror has no row (or could not be read): one live check, rate-limited (shared SAM key quota).
    const rl = await checkRateLimit(`uei-check:${auth.email!.toLowerCase()}`, 20, 3600);
    if (!rl.allowed) return rateLimitResponse(rl);
    result = await lookupSamEntity({ uei });
  }

  const entity = result.entity;
  if (entity) {
    return NextResponse.json({
      success: true,
      uei,
      resolution: 'found' as UeiCheckResolution,
      legal_name: entity.legalBusinessName || null,
      source: result._meta.source ?? null,
      as_of: result._meta.as_of ?? null,
    });
  }
  // not_found only when BOTH sources answered and agree (src/lib/sam/resolve-uei.ts contract).
  const resolution: UeiCheckResolution =
    mirrorFailed || result._meta.lookup_status === 'lookup_failed' || result._meta.degraded ? 'unavailable' : 'not_found';
  return NextResponse.json({ success: true, uei, resolution, legal_name: null });
}
