/**
 * GET /api/app/uei-check?email=           → { has_uei, as_client } for the inline UEI prompt (src/lib/identity/uei-prompt.ts)
 * GET /api/app/uei-check?email=&uei=XXX   → confirm a UEI before saving: { resolution, legal_name, source, as_of }
 *
 * Read-only. The save goes through the existing Vault write path (PUT /api/app/vault/identity), so Coach Mode,
 * provenance and capability re-embedding behave exactly as in the Vault.
 *
 * Postgres only: the confirmation reads the one company row through lookupSamEntity (`sam_entities`). `not_found` means
 * "not in the copy as of <as_of>", never "not registered"; an unreadable table is `unavailable`.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getAppSupabase, resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { lookupSamEntity } from '@/mcp/tools/sam-entity';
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

  const result = await lookupSamEntity({ uei });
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
  const resolution: UeiCheckResolution = result._meta.lookup_status === 'not_found' ? 'not_found' : 'unavailable';
  return NextResponse.json({ success: true, uei, resolution, legal_name: null, as_of: result._meta.as_of ?? null });
}
