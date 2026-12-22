import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { verifyUserSession } from '@/lib/api-auth';
import { requireMIAuthSession } from '@/lib/two-factor-session';
import { normalizeNAICSForPersist } from '@/lib/utils/naics-expansion';
import { checkAmplification } from '@/lib/data-invariants/amplification';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
import { KEYWORD_MAX_COUNT, validateKeywordSave } from '@/lib/keywords/sanitize';
import { resolveAlertsEnabledWrite } from '@/lib/alerts/alerts-enabled-write';
import {
  mergePrioritiesIntoAggregated,
  prioritiesFromAggregated,
  validateNaicsPrioritiesInput,
} from '@/lib/alerts/naics-priorities';
import {
  alertModeFromAggregated,
  canSelectFocused,
  defaultAlertModeForNewUser,
  mergeAlertModeIntoAggregated,
  parseAlertMode,
} from '@/lib/alerts/alert-mode';
import { validateMarketCodesInput } from '@/lib/codes/validate-market-codes';
import { freeNotificationSettingsInsert } from '@/lib/onboarding/free-notification-defaults';
import { buildBusinessProfileInsert, buildBusinessProfileUpdate } from '@/lib/profile/business-profile-patch';
import { naicsSourceForUserWrite } from '@/lib/profile/naics-provenance';
import { agenciesSourceForUserWrite } from '@/lib/profile/agencies-provenance';
import { isConfirmedMissingOnWrite, writeAutomaticAgencies } from '@/lib/profile/agencies-write-guard';

/**
 * MI Beta Profile API
 * Saves user profile data from onboarding wizard
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      email,
      businessDescription,
      naicsCodes,
      pscCodes,
      keywords,
      setAsides,
      businessType,
      targetAgencies,
      agenciesSource: requestedAgenciesSource,
      locationState,
      locationStates,
      locationZip,
      alertFrequency,
      alertsEnabled,
      onboardingComplete,
      referralCode,
      // precise=true → save the codes EXACTLY as given, no prefix expansion at all.
      // Onboarding's keyword-derived path already returns the tight ~8-code coverage
      // set; expanding even prefixes there bloats it to 31 (Eric QC 2026-06-17:
      // "construction" saved 31 codes + NAICS-title keywords). Tight by default;
      // breadth is an explicit opt-in elsewhere, not an accident here.
      precise,
      naicsPriorities,
      alertMode,
    } = body;

    if (!email) {
      return NextResponse.json({ error: 'Email required' }, { status: 400 });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Auth via the MI session (x-mi-auth-token), matching the rest of /api/app/*
    // and what the client actually sends. The previous verifyUserSession() required
    // an Authorization: Bearer <supabase token> the Market Research save never sent,
    // so every "Save this market to my profile" 401'd with "Missing or invalid
    // authorization header" and nothing persisted (Eric, Jun 22 2026).
    const authSession = requireMIAuthSession(request, normalizedEmail);
    if (!authSession.ok) return authSession.response;

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      console.error('[MI Beta Profile] Supabase not configured');
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const rawNaicsCodes = Array.isArray(naicsCodes)
      ? naicsCodes.map(code => String(code).trim()).filter(Boolean)
      : [];
    // expandFullCodes=false: persist precise 6-digit codes EXACTLY (the keyword-
    // first coverage set the onboarding banner showed — e.g. demolition's 6 codes),
    // never blown out to whole families (562910 → all 562x). Short prefixes a user
    // types ("238") still expand. Keyword search does the broadening now, not NAICS.
    // precise=true: keep codes exactly (no expansion, even prefixes). Otherwise
    // expandFullCodes=false (6-digit stay exact; short prefixes expand to family).
    // normalizeNAICSForPersist: 6-digit codes stay EXACT, and a short prefix maps
    // to its CURATED coverage set instead of its whole family. expandNAICSCodes(_,
    // false) only pinned 6-digit codes, so a preset like Professional Services
    // (codes: ['541']) still persisted all 51 codes of the 541 family — 1,089
    // profiles ended up over 25 codes (max 241) matching alerts far outside their
    // business. Query-time matching still widens; we just stop STORING the blow-out.
    if (rawNaicsCodes.length > 0) {
      const naicsCheck = validateMarketCodesInput(rawNaicsCodes, undefined);
      if (!naicsCheck.ok) {
        return NextResponse.json({ error: naicsCheck.error }, { status: 400 });
      }
    }
    const expandedNaicsCodes = rawNaicsCodes.length === 0
      ? []
      : precise
        ? Array.from(new Set(rawNaicsCodes))
        : normalizeNAICSForPersist(rawNaicsCodes);
    // Ratio guard: one user choice fanning out to dozens of stored values is the
    // fingerprint of the 2026-07 blow-out (1 preset click -> 51 codes). Logs only.
    checkAmplification('naics_codes', rawNaicsCodes, expandedNaicsCodes, {
      route: '/api/app/profile',
      precise,
    });
    const safeSetAsides = Array.isArray(setAsides)
      ? setAsides.map(value => String(value).trim()).filter(Boolean)
      : [];
    const safeAgencies = Array.isArray(targetAgencies)
      ? targetAgencies.map(value => String(value).trim()).filter(Boolean)
      : [];
    const safeStates = Array.isArray(locationStates)
      ? locationStates.map(value => String(value).trim()).filter(Boolean)
      : [];

    // Update user_notification_settings with profile data
    // alerts_enabled is NOT written here: a partial update changes only explicitly
    // submitted fields. It used to be hardcoded to true, so every unrelated save
    // (Market Research "save to profile", the Map settings drawer) turned a user's
    // alerts back ON after they had turned them off. See resolveAlertsEnabledWrite
    // below; a brand-new row still gets the default from freeNotificationSettingsInsert.
    const updateData: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    // The user's OWN words (from the describe-your-business step) are the best
    // search signal — far better than back-deriving keywords from NAICS. Persist
    // them directly so onboarding stops throwing them away (the keyword-empty
    // profile bug). Dedup + lowercase + cap to keep the array sane.
    // The shared normalizer (validateKeywordSave) — the SAME rules as Settings and
    // add-keywords, so one input behaves the same on every surface. An unusable entry
    // or more than KEYWORD_MAX_COUNT keywords rejects the save with nothing written.
    // (This path used its own silent cap of 30 and dropped over-long entries with
    // only a server log.) The onboarding page shows the returned error.
    let safeKeywords: string[] = [];
    if (keywords !== undefined) {
      const checked = validateKeywordSave(keywords);
      if (!checked.ok) {
        return NextResponse.json(
          { error: checked.error, code: checked.code, submitted: checked.submitted, max: KEYWORD_MAX_COUNT },
          { status: 400 },
        );
      }
      safeKeywords = checked.keywords;
    }

    // Only update fields that were provided
    let deriveKw: string[] = [];
    if (safeKeywords.length > 0) {
      updateData.keywords = safeKeywords;
    }
    if (expandedNaicsCodes.length > 0) {
      updateData.naics_codes = expandedNaicsCodes;
      // Auto-derive search keywords from the NAICS so search widens beyond NAICS
      // (Eric's "drone problem"). Applied AFTER the update below, only when the
      // user supplied NO keywords AND has none yet — never clobbers tuned keywords.
      if (safeKeywords.length === 0) {
        try {
          const { deriveKeywordsFromNaics } = await import('@/lib/utils/derive-keywords');
          deriveKw = deriveKeywordsFromNaics(expandedNaicsCodes);
        } catch { /* non-fatal */ }
      }
    }

    // PSC codes — what was actually BOUGHT (the most precise opportunity signal).
    // Written into updateData; if the psc_codes column doesn't exist yet, the
    // write below retries without it (see the column-guard around settingsWrite).
    const safePscCodes = Array.isArray(pscCodes)
      ? Array.from(new Set(pscCodes.map((c: unknown) => String(c).trim().toUpperCase()).filter(Boolean))).slice(0, 30)
      : null;
    if (safePscCodes) {
      const pscCheck = validateMarketCodesInput(undefined, safePscCodes);
      if (!pscCheck.ok) {
        return NextResponse.json({ error: pscCheck.error }, { status: 400 });
      }
      updateData.psc_codes = safePscCodes;
    }

    if (Array.isArray(setAsides)) {
      updateData.set_aside_preferences = safeSetAsides;
    }

    if (businessType !== undefined) {
      updateData.business_type = typeof businessType === 'string' && businessType.trim()
        ? businessType.trim()
        : null;
    }

    if (Array.isArray(targetAgencies)) {
      updateData.agencies = safeAgencies;
    }

    if (Array.isArray(locationStates)) {
      updateData.location_states = safeStates;
      updateData.location_state = safeStates[0] || null;
    } else if (typeof locationState === 'string') {
      updateData.location_state = locationState.trim() || null;
    }

    if (typeof locationZip === 'string') {
      updateData.location_zip = locationZip.trim() || null;
    }

    if (
      alertFrequency === 'daily' ||
      alertFrequency === 'weekdays' ||
      alertFrequency === 'weekends' ||
      alertFrequency === 'weekly' ||
      alertFrequency === 'paused'
    ) {
      updateData.alert_frequency = alertFrequency;
    }

    // Coach Mode: a "save to profile" from Market Research while operating AS a
    // client must persist to the CLIENT's row, not the coach's. rowEmail is the
    // client's synthetic notification email when asClient, else the user's own.
    const { workspaceId, asClient } = await resolveActiveWorkspace(normalizedEmail, request);
    const rowEmail = asClient ? clientNotificationEmail(workspaceId) : normalizedEmail;

    const { data: existingSettings, error: existingSettingsErr } = await supabase
      .from('user_notification_settings')
      .select('user_email, invitation_source, trial_source, agencies, keywords, aggregated_profile, naics_codes, alert_frequency')
      .eq('user_email', rowEmail)
      .maybeSingle();
    if (existingSettingsErr) console.error('[profile] existing settings query error:', existingSettingsErr.message);

    // Provenance for a user-initiated code change. Onboarding, the Map settings drawer and
    // "save research to profile" all land here; none of them recorded naics_source, so a
    // user's own codes and an untouched placeholder were indistinguishable. An unchanged set
    // leaves provenance alone; the exact placeholder is never a choice.
    // A failed read is UNKNOWN, not empty: never claim provenance against a baseline we did not see.
    if (Array.isArray(updateData.naics_codes) && !existingSettingsErr) {
      const naicsSource = naicsSourceForUserWrite(updateData.naics_codes as string[], existingSettings?.naics_codes as string[] | undefined);
      if (naicsSource !== undefined) updateData.naics_source = naicsSource;
    }
    let automaticAgencies: { agencies: string[]; agencies_source?: 'auto_seeded' | null } | null = null;
    if (Array.isArray(targetAgencies)) {
      // Only 'auto_seeded' is accepted from the client (onboarding confirmAuto posts
      // Mindy-derived agencies with no selection controls). The server NEVER accepts
      // 'user_confirmed' from the client body; user-initiated provenance is determined
      // strictly by set-diff against the stored list.
      if (requestedAgenciesSource === 'auto_seeded') {
        if (safeAgencies.length > 0) {
          updateData.agencies_source = 'auto_seeded';
        } else if (!existingSettingsErr && Array.isArray(existingSettings?.agencies) && existingSettings.agencies.length > 0) {
          updateData.agencies_source = null;
        }
        // An automatic list never replaces a confirmed one: on an existing row it is
        // written after the save, with the guard in the write (agencies-write-guard.ts).
        if (existingSettings) {
          automaticAgencies = {
            agencies: safeAgencies,
            ...('agencies_source' in updateData ? { agencies_source: updateData.agencies_source as 'auto_seeded' | null } : {}),
          };
          delete updateData.agencies;
          delete updateData.agencies_source;
        }
      } else if (!existingSettingsErr) {
        const agenciesSource = agenciesSourceForUserWrite(safeAgencies, existingSettings?.agencies as string[] | undefined);
        if (agenciesSource !== undefined) updateData.agencies_source = agenciesSource;
      }
    }

    // Only an explicit instruction changes alerts_enabled: a submitted boolean,
    // choosing Paused (keeps the daily-alerts cron from emailing a user who paused),
    // or moving OFF paused to an active frequency.
    const alertsEnabledWrite = resolveAlertsEnabledWrite({
      alertsEnabled,
      alertFrequency,
      storedFrequency: existingSettings?.alert_frequency ?? null,
    });
    if (alertsEnabledWrite !== undefined) {
      updateData.alerts_enabled = alertsEnabledWrite;
    }

    // SEC-5d: partner trials are granted ONLY by POST /api/app/partner-referral/claim (verified
    // session, one per account ever, never touches alerts). A referralCode sent here is ignored.
    void referralCode;

    // AUTO-SEED target agencies from the profile (Eric 2026-07-02) — the OTHER slurpee
    // save path (this route == /api/mindy/profile). Mirror the keyword-first seed added
    // to /api/alerts/preferences so agencies populate no matter which onboarding branch
    // a new user takes. Seed when the profile has a targeting signal (NAICS or keyword),
    // the caller didn't set agencies, and stored agencies are empty. KEYWORD-FIRST —
    // keyword is more precise + better covered than NAICS. ALL tiers. Best-effort.
    const effectiveKeywords = Array.isArray(updateData.keywords)
      ? (updateData.keywords as string[])
      : (Array.isArray(existingSettings?.keywords) ? (existingSettings!.keywords as string[]) : []);
    const effectiveNaics = Array.isArray(updateData.naics_codes) ? (updateData.naics_codes as string[]) : [];
    const hasSignal = effectiveKeywords.length > 0 || effectiveNaics.length > 0;
    const callerSetAgencies = Array.isArray(targetAgencies);
    const existingAgencies = Array.isArray(existingSettings?.agencies) ? (existingSettings!.agencies as string[]) : [];
    // A failed read is UNKNOWN, not empty: never seed against it.
    if (hasSignal && !callerSetAgencies && existingAgencies.length === 0 && !existingSettingsErr) {
      try {
        const { deriveAgenciesFromProfile } = await import('@/lib/app/derive-agencies-from-naics');
        const base = new URL(request.url).origin;
        const seeded = await deriveAgenciesFromProfile(
          { keywords: effectiveKeywords, naics: effectiveNaics }, base, 10,
        );
        if (seeded.length > 0) {
          if (existingSettings) {
            automaticAgencies = { agencies: seeded, agencies_source: 'auto_seeded' };
          } else {
            updateData.agencies = seeded;
            updateData.agencies_source = 'auto_seeded';
          }
        }
      } catch (e) {
        console.warn('[app/profile] agency auto-seed skipped:', (e as Error).message);
      }
    }

    if (naicsPriorities !== undefined || expandedNaicsCodes.length > 0) {
      const stored = Array.isArray(updateData.naics_codes)
        ? (updateData.naics_codes as string[])
        : expandedNaicsCodes.length > 0
          ? expandedNaicsCodes
          : Array.isArray(existingSettings?.naics_codes)
            ? (existingSettings.naics_codes as string[])
            : [];
      if (naicsPriorities !== undefined) {
        const checked = validateNaicsPrioritiesInput(naicsPriorities, stored);
        if (!checked.ok) {
          return NextResponse.json({ error: checked.error }, { status: 400 });
        }
        updateData.aggregated_profile = mergePrioritiesIntoAggregated(
          existingSettings?.aggregated_profile,
          checked.priorities,
          stored,
        );
      } else {
        updateData.aggregated_profile = mergePrioritiesIntoAggregated(
          existingSettings?.aggregated_profile,
          prioritiesFromAggregated(existingSettings?.aggregated_profile),
          stored,
        );
      }
    }

    const profileKeywords = Array.isArray(updateData.keywords)
      ? (updateData.keywords as string[])
      : Array.isArray(existingSettings?.keywords)
        ? (existingSettings.keywords as string[])
        : [];
    let nextMode = existingSettings
      ? alertModeFromAggregated(existingSettings.aggregated_profile)
      : defaultAlertModeForNewUser(profileKeywords);
    if (alertMode !== undefined) {
      const parsed = parseAlertMode(alertMode);
      if (!parsed) {
        return NextResponse.json({ error: 'alertMode must be market_discovery or focused' }, { status: 400 });
      }
      nextMode = parsed;
    }
    if (nextMode === 'focused') {
      const gate = canSelectFocused(profileKeywords);
      if (!gate.ok) {
        return NextResponse.json({ error: gate.error }, { status: 400 });
      }
    }
    if (alertMode !== undefined || !existingSettings) {
      updateData.aggregated_profile = mergeAlertModeIntoAggregated(
        updateData.aggregated_profile ?? existingSettings?.aggregated_profile,
        nextMode,
      );
    }

    const baseInsert = freeNotificationSettingsInsert(rowEmail);
    const runWrite = (payload: Record<string, unknown>) => existingSettings
      ? supabase.from('user_notification_settings').update(payload).eq('user_email', rowEmail)
      : supabase.from('user_notification_settings').insert({ ...baseInsert, ...payload });

    let writePayload: Record<string, unknown> = updateData;
    let { error: updateError } = await runWrite(writePayload);
    // Column-guard: if psc_codes or agencies_source doesn't exist yet, retry without
    // the missing column(s) so the rest of the profile still saves until migration runs.
    if (updateError && /psc_codes/.test(updateError.message || '')) {
      const { psc_codes: _dropPsc, ...withoutPsc } = writePayload;
      void _dropPsc;
      writePayload = withoutPsc;
      ({ error: updateError } = await runWrite(writePayload));
    }
    // agencies_source is dropped only when Postgres proves the column is absent; a stale
    // schema cache or any other error fails the write (user_confirmed is never dropped).
    if (updateError && 'agencies_source' in writePayload && (await isConfirmedMissingOnWrite(supabase, updateError))) {
      const { agencies_source: _dropSource, ...withoutSource } = writePayload;
      void _dropSource;
      writePayload = withoutSource;
      ({ error: updateError } = await runWrite(writePayload));
    }

    // An automatic agency list on an existing row (onboarding auto-confirm or the
    // auto-seed): guarded in the write, never over a customer-confirmed list.
    if (!updateError && automaticAgencies) {
      const outcome = await writeAutomaticAgencies(supabase, rowEmail, automaticAgencies);
      if (outcome === 'failed') console.error('[app/profile] automatic agencies write failed');
    }

    // Fill auto-derived keywords ONLY if the user has none (never clobber tuned).
    if (!updateError && deriveKw.length > 0) {
      try {
        const { data: cur } = await supabase
          .from('user_notification_settings')
          .select('keywords')
          .eq('user_email', rowEmail)
          .maybeSingle();
        const hasKw = Array.isArray(cur?.keywords) && cur!.keywords.length > 0;
        if (!hasKw) {
          await supabase.from('user_notification_settings')
            .update({ keywords: deriveKw })
            .eq('user_email', rowEmail);
        }
      } catch { /* non-fatal */ }
    }

    if (updateError) {
      console.error('[Mindy Profile] Update error:', updateError);
      // Surface the Supabase error message so the client can show a useful
      // hint instead of just a red "Failed to update profile" banner. The
      // generic copy made it impossible for affected users (and support) to
      // know whether the failure was auth, RLS, schema mismatch, etc.
      return NextResponse.json(
        {
          success: false,
          error: `Could not save profile: ${updateError.message || 'unknown database error'}`,
          code: updateError.code,
          details: updateError.details || undefined,
        },
        { status: 500 }
      );
    }

    // Also update user_business_profiles if it exists. PARTIAL update: a field
    // this caller omitted is left untouched (see business-profile-patch.ts —
    // a codes-only save used to wipe the stored business description).
    const bpInput = {
      businessDescription,
      expandedNaicsCodes,
      setAsides,
      safeSetAsides,
      nowIso: new Date().toISOString(),
    };
    const { data: existingProfile, error: existingProfileErr } = await supabase
      .from('user_business_profiles')
      .select('user_email')
      .eq('user_email', rowEmail)
      .maybeSingle();
    if (existingProfileErr) {
      console.error('[profile] business profile lookup error:', existingProfileErr.message);
    } else if (existingProfile) {
      const bpPatch = buildBusinessProfileUpdate(bpInput);
      if (bpPatch) {
        const { error: bpErr } = await supabase
          .from('user_business_profiles')
          .update(bpPatch)
          .eq('user_email', rowEmail);
        if (bpErr) console.error('[profile] business profile update error:', bpErr.message);
      }
    } else {
      // Create new business profile
      const { error: bpErr } = await supabase.from('user_business_profiles').insert({
        user_email: rowEmail,
        ...buildBusinessProfileInsert(bpInput),
      });
      if (bpErr) console.error('[profile] business profile insert error:', bpErr.message);
    }

    // Auto-seed My Target List from the user's CHOSEN target agencies (add-only,
    // non-blocking). Closes the gap where picked agencies drove filters but never
    // appeared in My Target List. Pro-gated like the rest of Target List. Hybrid:
    // enriched buying offices that match each chosen agency, else a bare row.
    if (safeAgencies.length > 0) {
      try {
        const { verifyMIAccess } = await import('@/lib/api-auth');
        const access = await verifyMIAccess(normalizedEmail);
        if (access.tier !== 'free' || access.isStaff) {
          // Use the user's CURRENT saved codes (this save may be agencies-only).
          const { data: prof, error: profErr } = await supabase
            .from('user_notification_settings')
            .select('naics_codes, location_states')
            .eq('user_email', rowEmail)
            .maybeSingle();
          if (profErr) console.error('[profile] naics reload query error:', profErr.message);
          const { internalBaseUrl } = await import('@/lib/utils/internal-base-url');
          const { seedTargetListFromAgencies } = await import('@/lib/app/seed-target-list');
          const seeded = await seedTargetListFromAgencies({
            supabase,
            base: internalBaseUrl(request),
            rowEmail,
            workspaceId,
            asClient,
            naicsCodes: (prof?.naics_codes || []).map(String).filter(Boolean),
            states: (prof?.location_states || []).map(String).filter(Boolean),
            chosenAgencies: safeAgencies,
          });
          console.log(`[Mindy Profile] Target-list seed for ${rowEmail}:`, seeded);
        }
      } catch (seedErr) {
        console.warn('[Mindy Profile] Target-list seed failed (non-fatal):', seedErr);
      }
    }

    console.log(`[MI Beta Profile] Updated profile for ${normalizedEmail}`, {
      naicsCodes: expandedNaicsCodes.length,
      setAsides: safeSetAsides.length,
      agencies: safeAgencies.length,
      states: safeStates.length,
      hasDescription: !!businessDescription,
      onboardingComplete,
    });

    return NextResponse.json({
      success: true,
      message: 'Profile updated successfully',
    });
  } catch (err) {
    console.error('[MI Beta Profile] Unexpected error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * GET - Fetch user profile
 */
export async function GET(request: NextRequest) {
  try {
    const email = request.nextUrl.searchParams.get('email');

    if (!email) {
      return NextResponse.json({ error: 'Email required' }, { status: 400 });
    }

    const normalizedEmail = email.toLowerCase().trim();

    const auth = await verifyUserSession(request);
    if (!auth.authenticated || auth.email !== normalizedEmail) {
      return NextResponse.json({ error: auth.error || 'Unauthorized' }, { status: 401 });
    }

    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      return NextResponse.json({ error: 'Server configuration error' }, { status: 500 });
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data, error } = await supabase
      .from('user_notification_settings')
      .select('user_email, naics_codes, business_type, set_aside_preferences, agencies, location_state, location_states, alert_frequency, treatment_type')
      .eq('user_email', normalizedEmail)
      .maybeSingle();

    if (error) {
      console.error('[MI Beta Profile] Fetch error:', error.message);
      return NextResponse.json({ error: 'Failed to fetch profile' }, { status: 500 });
    }

    if (!data) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    return NextResponse.json({
      success: true,
      profile: {
        email: data.user_email,
        naicsCodes: data.naics_codes || [],
        businessType: data.business_type || '',
        setAsides: data.set_aside_preferences || [],
        targetAgencies: data.agencies || [],
        locationState: data.location_state || '',
        locationStates: data.location_states || [],
        alertFrequency: data.alert_frequency || 'daily',
        treatmentType: data.treatment_type || 'free',
      },
    });
  } catch (err) {
    console.error('[MI Beta Profile] Unexpected error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
