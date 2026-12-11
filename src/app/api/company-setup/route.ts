/**
 * POST /api/company-setup — the ONE write path for company setup.
 *
 * ⚠️ THE RULE THIS ROUTE ENFORCES: **Skip is not acceptance.** A derived suggestion may
 * not enter the ACTIVE profile because Mindy generated it and the user walked away.
 * Writing `derived_suggestion` on skip would recreate the false-completeness defect that
 * left 7,928 of 9,778 users (81.1%) carrying a placeholder nobody chose.
 *
 * The route does NOT decide provenance. `resolveSetupWrite` (locked, tested) returns the
 * profile patch, and skip returns `{}` — so applying it is a structural no-op rather than
 * something this handler has to remember not to do.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { resolveSetupWrite, type SetupAction } from '@/lib/profile/company-setup-outcome';
import { resolveSetupInput, type CertificationAnswer } from '@/lib/profile/company-setup-input';
import { resolvePostSignupDestination } from '@/lib/mindy/post-signup-destination';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { validateMarketCodesInput } from '@/lib/codes/validate-market-codes';
import { ensureFreeSettingsRow } from '@/lib/onboarding/ensure-free-settings-row';
import { applyLegalName } from '@/lib/vault/legal-name';
import { acquireVaultWriteLease, captureVaultEpoch, vaultFenceRefusal } from '@/lib/vault/write-fence';

const ACTIONS: SetupAction[] = ['confirm', 'accept_all', 'skip'];

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const action = String(body.action || '') as SetupAction;
    if (!ACTIONS.includes(action)) {
      return NextResponse.json({ success: false, error: 'unknown action' }, { status: 400 });
    }

    // Setup writes to the caller's OWN profile only.
    // requireStrongAuth: the weak-auth sweep measured that the default path trusts ANY
    // staff email with no credential. This route writes a user's own profile, so it takes
    // the strong path rather than the permissive default.
    const epoch = await captureVaultEpoch(String(body.email || '').trim());
    const auth = await verifyUserOwnsEmail(request, body.email, { requireStrongAuth: true });
    if (!auth.authenticated || !auth.email) {
      return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
    }
    const email = auth.email;

    // Where they go afterwards NEVER depends on whether they filled the form in.
    const destination = resolvePostSignupDestination({
      next: body.next, intent: body.intent, purchaseNext: body.purchase_next,
    });

    // Screen 1 answers — user-entered, never derived.
    const screen1 = resolveSetupInput({
      companyName: body.companyName,
      description: body.description,
      certifications: (body.certifications ?? null) as CertificationAnswer,
      states: body.states ?? null,
    });

    // Screen 2 outcome — the locked semantics. Skip yields `{}`.
    const outcome = resolveSetupWrite(action, body.selection || {});
    if (outcome.profile.naics_codes || outcome.profile.psc_codes) {
      const codesCheck = validateMarketCodesInput(
        outcome.profile.naics_codes,
        outcome.profile.psc_codes,
      );
      if (!codesCheck.ok) {
        return NextResponse.json({ success: false, error: codesCheck.error, path: destination.path }, { status: 400 });
      }
    }

    const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);

    // ── Screen 1 is written on EVERY action, including skip. Skipping the SUGGESTIONS is
    // not the same as discarding what the user typed about themselves: a name and a
    // description are their own statements, not Mindy's inference.
    const notif: Record<string, unknown> = {};
    // Company name is IDENTITY, not a notification setting (P0-I, option B): it goes to the
    // Vault (user_identity_profile.legal_name) as user_entered, never onto
    // user_notification_settings (that column never existed; writing it 500'd every setup
    // with a name). A SAM-grounded, admin-set or unknown-provenance name is never overwritten.
    if (screen1.set_aside_preferences) notif.set_aside_preferences = screen1.set_aside_preferences;
    if (screen1.location_states) notif.location_states = screen1.location_states;

    // ── Screen 2 patch. For skip this is `{}` and adds nothing.
    Object.assign(notif, outcome.profile);

    // Fence Vault identity reads/writes (applyLegalName -> user_identity_profile) with the
    // shared owner lease before mutating any profile tables, so a concurrent Vault/account
    // delete can never race with setup and leave a Vault row behind.
    const lease = screen1.company_name ? await acquireVaultWriteLease(email, epoch) : null;
    if (lease && !lease.ok) {
      const refusal = vaultFenceRefusal(lease);
      return NextResponse.json({ success: false, error: refusal.error, path: destination.path }, { status: refusal.status });
    }

    try {
      let createdRow = false;
      if (Object.keys(notif).length) {
        // ── A MISSING ROW IS NOT A WRITE (P0-E). A bare `.update()` against a user with no settings
        // row matched zero rows and answered success. The row is established through the ONE
        // canonical helper (P0-H: Free defaults if missing, never touches an existing row, safe
        // under concurrency), then patched with ONLY the keys above via a counted update. A NULL or
        // zero count is a failure, never "done" (INT-005 / Bug Prevention Rule #11).
        const fail = (message: string) => {
          // Surface the write failure — a silent one would look identical to a skip.
          console.error('[company-setup] profile update failed:', message);
          return NextResponse.json({ success: false, error: message, path: destination.path }, { status: 500 });
        };

        const ensured = await ensureFreeSettingsRow(sb, email);
        if (ensured.outcome === 'failed') return fail(ensured.error);
        createdRow = ensured.outcome === 'created';

        const { count: updated, error } = await sb.from('user_notification_settings')
          .update({ ...notif, updated_at: new Date().toISOString() }, { count: 'exact' })
          .eq('user_email', email);
        if (error) return fail(error.message);
        if (updated == null) return fail('settings update count unknown');
        if (updated === 0) return fail('settings row could not be written');
      }

      let companyName: { outcome: string; reason?: string } | null = null;
      if (screen1.company_name) {
        const r = await applyLegalName(sb, email, screen1.company_name, 'onboarding');
        if (r.outcome === 'failed') {
          console.error('[company-setup] company name write failed:', r.error);
          return NextResponse.json({ success: false, error: 'Could not save company name', path: destination.path }, { status: 500 });
        }
        companyName = { outcome: r.outcome, reason: r.reason };
      }

      if (screen1.business_description) {
        const { error } = await sb.from('user_business_profiles')
          .upsert({
            user_email: email,
            business_description: screen1.business_description,
            updated_at: new Date().toISOString(),
          }, { onConflict: 'user_email' });
        if (error) console.error('[company-setup] description upsert failed:', error.message);
      }

      return NextResponse.json({
        success: true,
        path: destination.path,
        wrote: Object.keys(notif),
        created_settings_row: createdRow,
        // 'written' (user_entered) or 'kept' with the reason (protected_sam / protected_admin /
        // protected_unknown / unchanged) — a kept name is reported, never claimed as saved.
        company_name: companyName,
        provenance: outcome.profile.naics_source ?? null,
        reason: outcome.reason,
      });
    } finally {
      if (lease?.ok) await lease.release();
    }
  } catch (err) {
    console.error('[company-setup] failed:', err);
    return NextResponse.json({ success: false, error: 'setup failed' }, { status: 500 });
  }
}
