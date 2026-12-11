import { validateKeywordSave } from '@/lib/keywords/sanitize';
import { NextRequest, NextResponse } from 'next/server';
import { resolveLegalNamePatch } from '@/lib/vault/legal-name';
import { createClient } from '@supabase/supabase-js';
import { acquireVaultWriteLease, captureVaultEpoch, vaultFenceRefusal } from '@/lib/vault/write-fence';
import { isKnownNaicsCode, persistNaicsWrite, validateMarketCodesInput } from '@/lib/codes/validate-market-codes';

/**
 * POST /api/admin/set-user-profile?password=...
 *
 * Support tool: set a single user's alert profile (NAICS + keywords [+ PSC])
 * directly, by email — for unblocking users whose onboarding/save didn't take.
 * Service-role write to user_notification_settings. REPLACES the listed fields.
 *
 * Body: { email, naicsCodes?: string[], keywords?: string[], pscCodes?: string[],
 *         businessType?: string }
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

export async function POST(request: NextRequest) {
  if (request.nextUrl.searchParams.get('password') !== ADMIN_PASSWORD) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ success: false, error: 'Bad JSON' }, { status: 400 }); }

  const email = String(body.email || '').toLowerCase().trim();
  if (!email) return NextResponse.json({ success: false, error: 'email required' }, { status: 400 });

  // Before any other work: an identity restore prepared before an account deletion must not land after it.
  const epoch = await captureVaultEpoch(email);

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const update: Record<string, unknown> = {
    user_email: email,
    alerts_enabled: true,
    updated_at: new Date().toISOString(),
  };

  if (Array.isArray(body.naicsCodes)) {
    // Store the EXACT codes provided — do NOT prefix-expand. Expanding a precise
    // market (demolition's 8 codes) to whole 3-digit families pulls in unrelated
    // industries (332xxx metal mfg, 541xxx consulting) and dilutes the alerts.
    const naicsCodes = body.naicsCodes.map((c) => String(c).trim()).filter(Boolean);
    const { data: existingRow, error: existingErr } = await supabase
      .from('user_notification_settings')
      .select('naics_codes')
      .eq('user_email', email)
      .maybeSingle();
    if (existingErr) {
      return NextResponse.json({ success: false, error: existingErr.message }, { status: 500 });
    }
    const persist = persistNaicsWrite(naicsCodes, existingRow?.naics_codes);
    if (!persist.ok) {
      return NextResponse.json({ success: false, error: persist.error }, { status: 400 });
    }
    update.naics_codes = persist.codes;
  }
  if (Array.isArray(body.keywords)) {
    // The shared normalizer — same rules as every user-facing writer.
    const checked = validateKeywordSave(body.keywords);
    if (!checked.ok) {
      return NextResponse.json({ success: false, error: checked.error, code: checked.code }, { status: 400 });
    }
    update.keywords = checked.keywords;
  }
  // PSC only written when a psc_codes column exists — guarded so a missing column
  // doesn't fail the whole write. Try it; on column error, retry without it.
  let pscCodes: string[] | null = null;
  if (Array.isArray(body.pscCodes)) {
    pscCodes = body.pscCodes.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
    const pscCheck = validateMarketCodesInput(undefined, pscCodes);
    if (!pscCheck.ok) {
      return NextResponse.json({ success: false, error: pscCheck.error }, { status: 400 });
    }
  }
  if (typeof body.businessType === 'string' && body.businessType.trim()) {
    update.business_type = body.businessType.trim();
  }

  // Optional Vault identity write (user_identity_profile) — for restoring a profile
  // from UEI when the auth'd prefill path can't be used (admin restore). Pass
  // { vault: { legal_name, uei, primary_naics, ... } }.
  if (body.vault && typeof body.vault === 'object') {
    const v = body.vault as Record<string, unknown>;
    const vaultRow: Record<string, unknown> = { user_email: email, updated_at: new Date().toISOString() };
    for (const k of ['uei', 'cage_code', 'legal_name', 'dba', 'one_liner', 'elevator_pitch']) {
      if (typeof v[k] === 'string' && v[k]) vaultRow[k] = v[k];
    }
    if (Array.isArray(v.primary_naics)) {
      vaultRow.primary_naics = (v.primary_naics as unknown[])
        .map(String)
        .filter((c) => isKnownNaicsCode(c));
    }
    if (Array.isArray(v.certifications)) vaultRow.certifications = (v.certifications as unknown[]).map(String);
    // The legal-name read and the identity upsert are one owner-scoped write: hold the deletion
    // fence across both, and refuse before anything is written if a deletion is running or has
    // finished since this request began.
    const lease = await acquireVaultWriteLease(email, epoch);
    if (!lease.ok) {
      const refusal = vaultFenceRefusal(lease);
      return NextResponse.json({ success: false, error: refusal.error }, { status: refusal.status });
    }
    try {
      if ('legal_name' in vaultRow) {
        // P0-I: an admin write keeps explicit admin provenance.
        const ln = await resolveLegalNamePatch(supabase, email, vaultRow.legal_name, 'admin');
        delete vaultRow.legal_name;
        if (!('error' in ln)) Object.assign(vaultRow, ln.patch);
      }
      await supabase.from('user_identity_profile').upsert(vaultRow, { onConflict: 'user_email' });
    } finally {
      await lease.release();
    }
  }

  async function writeProfile(withPsc: boolean) {
    const payload = withPsc && pscCodes ? { ...update, psc_codes: pscCodes } : update;
    // Upsert by user_email; if the row exists, update it.
    const { data: existing } = await supabase
      .from('user_notification_settings')
      .select('user_email')
      .eq('user_email', email)
      .maybeSingle();
    if (existing) {
      return supabase.from('user_notification_settings').update(payload).eq('user_email', email);
    }
    return supabase.from('user_notification_settings').insert(payload);
  }

  let res = await writeProfile(Boolean(pscCodes));
  let pscWritten = Boolean(pscCodes);
  if (res.error && /psc_codes/.test(res.error.message)) {
    // No psc_codes column → retry without it, report honestly.
    pscWritten = false;
    res = await writeProfile(false);
  }
  if (res.error) {
    return NextResponse.json({ success: false, error: res.error.message }, { status: 500 });
  }

  // Read back to confirm.
  const { data: after, error: afterErr } = await supabase
    .from('user_notification_settings')
    .select('user_email, naics_codes, keywords, business_type')
    .eq('user_email', email)
    .maybeSingle();
  if (afterErr) {
    return NextResponse.json({ success: false, error: afterErr.message }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    email,
    pscWritten,
    pscSkippedReason: pscCodes && !pscWritten ? 'no psc_codes column in user_notification_settings' : undefined,
    profile: after,
  });
}
