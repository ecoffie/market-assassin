import { NextRequest, NextResponse } from 'next/server';
import { clearUnsubscribeSuppression, frequencyToRestore } from '@/lib/email/unsubscribe-apply';
import { naicsSourceForUserWrite } from '@/lib/profile/naics-provenance';
import { agenciesSourceForUserWrite } from '@/lib/profile/agencies-provenance';
import { isConfirmedMissingOnWrite, writeAutomaticAgencies } from '@/lib/profile/agencies-write-guard';
import { KEYWORD_MAX_COUNT, validateKeywordSave } from '@/lib/keywords/sanitize';
import { createClient } from '@supabase/supabase-js';
import { hashNaicsProfile } from '@/lib/briefings/naics-profile-hash';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import {
  cleanBusinessDescription,
  mayDeriveBusinessDescription,
  resolveBusinessDescriptionWrite,
} from '@/lib/alerts/business-description-patch';
import { resolveActiveWorkspace, clientNotificationEmail } from '@/lib/app/workspace';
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
import { invalidNaicsCodes, invalidPscCodes, persistNaicsWrite, validateMarketCodesInput } from '@/lib/codes/validate-market-codes';

/**
 * Generate MD5 hash of NAICS profile for template matching
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

// Valid timezones for delivery
const VALID_TIMEZONES = [
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Phoenix',
  'Pacific/Honolulu',
  'America/Anchorage',
];

/**
 * GET /api/alerts/preferences?email=xxx
 * Get notification preferences for a user (alerts + briefings)
 */
export async function GET(request: NextRequest) {
  try {
    const email = request.nextUrl.searchParams.get('email');

    if (!email) {
      return NextResponse.json(
        { success: false, error: 'Email is required' },
        { status: 400 }
      );
    }

    // SECURITY: Verify user owns this email
    const auth = await verifyUserOwnsEmail(request, email);
    if (!auth.authenticated) {
      return NextResponse.json(
        { success: false, error: auth.error || 'Unauthorized' },
        { status: 401 }
      );
    }

    // Coach Mode: read the CLIENT's notification row when operating as a client.
    const { workspaceId, asClient } = await resolveActiveWorkspace(email.toLowerCase(), request);
    const rowEmail = asClient ? clientNotificationEmail(workspaceId) : email.toLowerCase();

    const { data, error } = await getSupabase()
      .from('user_notification_settings')
      .select('*')
      .eq('user_email', rowEmail)
      .single();

    if (error || !data) {
      return NextResponse.json({
        success: true,
        data: null,
        message: 'No notification settings found',
      });
    }

    const { data: businessProfile } = await getSupabase()
      .from('user_business_profiles')
      .select('business_description')
      .eq('user_email', rowEmail)
      .maybeSingle();

    const businessDescription =
      typeof data.business_description === 'string' && data.business_description.trim()
        ? data.business_description
        : businessProfile?.business_description || null;

    return NextResponse.json({
      success: true,
      data: {
        email: data.user_email,
        // Search criteria
        businessDescription,
        primaryIndustry: data.primary_industry || null,
        naicsCodes: data.naics_codes || [],
        naicsPriorities: prioritiesFromAggregated(data.aggregated_profile),
        alertMode: alertModeFromAggregated(data.aggregated_profile),
        invalidNaics: invalidNaicsCodes(data.naics_codes || []),
        invalidPsc: invalidPscCodes(data.psc_codes || []),
        keywords: data.keywords || [],
        businessType: data.business_type,
        setAsides: data.set_aside_preferences || (data.business_type ? [data.business_type] : []),
        targetAgencies: data.agencies || [],
        locationState: data.location_state,
        locationStates: data.location_states || (data.location_state ? [data.location_state] : []),
        // Alerts
        alertsEnabled: data.alerts_enabled,
        frequency: data.alert_frequency,
        // Briefings
        briefingsEnabled: data.briefings_enabled,
        briefingFrequency: data.briefing_frequency,
        // Delivery
        timezone: data.timezone || 'America/New_York',
        smsEnabled: data.sms_enabled,
        phoneNumber: data.phone_number,
        alertRecipientEmail: data.alert_recipient_email || null, // Coach Mode: client's alert inbox

        // Status. NOTE: lastBriefingSent / totalBriefingsSent were removed 2026-07-27.
        // Their columns were written NOWHERE in the codebase, so they reported 20 users
        // as having ever received a briefing when the real figure from briefing_log is
        // 1,437 — and this endpoint was their ONLY reader, serialising them into a
        // response the preferences page never destructures. A column that is always
        // wrong is worse than no column: those two produced three bad numbers in one
        // session. "When did this user last get a briefing?" is answerable from
        // briefing_log, which is the authoritative delivery record.
        // The ALERT equivalents below stay — the page actually renders them.
        isActive: data.is_active,
        lastAlertSent: data.last_alert_sent,
        totalAlertsSent: data.total_alerts_sent,
      },
      availableTimezones: [
        { value: 'America/New_York', label: 'Eastern Time (ET)' },
        { value: 'America/Chicago', label: 'Central Time (CT)' },
        { value: 'America/Denver', label: 'Mountain Time (MT)' },
        { value: 'America/Los_Angeles', label: 'Pacific Time (PT)' },
        { value: 'America/Phoenix', label: 'Arizona (no DST)' },
        { value: 'Pacific/Honolulu', label: 'Hawaii Time (HT)' },
        { value: 'America/Anchorage', label: 'Alaska Time (AK)' },
      ],
    });
  } catch (error) {
    console.error('[Notification Preferences] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/alerts/preferences
 * Create or update notification preferences (alerts + briefings)
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      email,
      // Alerts
      frequency,
      alertsEnabled,
      // Briefings
      briefingsEnabled,
      briefingFrequency,
      // Delivery
      timezone,
      smsEnabled,
      phoneNumber,
      alertRecipientEmail, // Coach Mode: route this client's alerts to their real inbox

      // Search criteria
      naicsCodes,
      pscCodes,
      keywords,
      businessDescription,
      businessType,
      setAsides,
      targetAgencies,
      locationState,
      locationStates, // Multi-state support
      // Primary industry
      primaryIndustry,
      naicsPriorities,
      alertMode,
      // Master switch
      isActive,
    } = body;

    if (!email) {
      return NextResponse.json(
        { success: false, error: 'Email is required' },
        { status: 400 }
      );
    }

    // SECURITY: Verify user owns this email
    const auth = await verifyUserOwnsEmail(request, email);
    if (!auth.authenticated) {
      return NextResponse.json(
        { success: false, error: auth.error || 'Unauthorized' },
        { status: 401 }
      );
    }

    const normalizedEmail = auth.email!.toLowerCase();

    // Coach Mode: when operating AS a client, write the CLIENT's notification row
    // (synthetic clientNotificationEmail), not the coach's own. Mirrors target-list.
    const { workspaceId, asClient } = await resolveActiveWorkspace(normalizedEmail, request);
    const rowEmail = asClient ? clientNotificationEmail(workspaceId) : normalizedEmail;

    // Check if user exists. Also read existing agencies so we can auto-seed them
    // from NAICS when they're still empty (the slurpee never populated this field).
    const { data: existing, error: existingErr } = await getSupabase()
      .from('user_notification_settings')
      .select('user_email, agencies, keywords, aggregated_profile, naics_codes, alert_frequency')
      .eq('user_email', rowEmail)
      .maybeSingle();
    if (existingErr) console.error('[alerts/preferences] settings query error:', existingErr.message);

    // Build upsert object
    const record: Record<string, unknown> = {
      user_email: rowEmail,
      updated_at: new Date().toISOString(),
    };

    // Alert frequency:
    //   daily       — every day
    //   weekdays    — Mon-Fri only
    //   weekends    — Sat-Sun only
    //   mwf         — Mon/Wed/Fri ("every other day", BD-friendly)
    //   tth         — Tue/Thu ("twice a week")
    //   weekly      — Sunday-only digest (handled by separate weekly-alerts cron)
    //   paused      — no sends
    if (frequency !== undefined) {
      const valid = ['daily', 'weekdays', 'weekends', 'mwf', 'tth', 'weekly', 'paused'];
      if (!valid.includes(frequency)) {
        return NextResponse.json(
          { success: false, error: `Invalid frequency. Use one of: ${valid.join(', ')}` },
          { status: 400 }
        );
      }
      record.alert_frequency = frequency;
      // Also set alerts_enabled based on frequency
      record.alerts_enabled = frequency !== 'paused';
    }

    if (alertsEnabled !== undefined) {
      record.alerts_enabled = Boolean(alertsEnabled);
      // Turning alerts ON without naming a cadence: a row left at 'paused' (unsubscribe) would stay silent. Restore the
      // cadence stored at unsubscribe time, else the default — never leave alerts "on" but paused.
      if (record.alerts_enabled && frequency === undefined && (existing?.alert_frequency ?? 'paused') === 'paused') {
        record.alert_frequency = await frequencyToRestore(getSupabase(), rowEmail);
      }
    }

    // Briefings
    if (briefingsEnabled !== undefined) {
      record.briefings_enabled = Boolean(briefingsEnabled);
    }

    if (briefingFrequency !== undefined) {
      if (!['daily', 'weekly', 'paused'].includes(briefingFrequency)) {
        return NextResponse.json(
          { success: false, error: 'Invalid briefing frequency' },
          { status: 400 }
        );
      }
      record.briefing_frequency = briefingFrequency;
    }

    // Timezone
    if (timezone !== undefined) {
      if (!VALID_TIMEZONES.includes(timezone)) {
        return NextResponse.json(
          { success: false, error: `Invalid timezone. Valid options: ${VALID_TIMEZONES.join(', ')}` },
          { status: 400 }
        );
      }
      record.timezone = timezone;
    }

    // SMS
    if (smsEnabled !== undefined) {
      record.sms_enabled = Boolean(smsEnabled);
    }

    if (phoneNumber !== undefined) {
      record.phone_number = phoneNumber || null;
    }

    // Master switch
    if (isActive !== undefined) {
      record.is_active = Boolean(isActive);
    }

    // Search criteria
    if (naicsCodes !== undefined) {
      const cleanCodes = Array.isArray(naicsCodes)
        ? naicsCodes.map((c: string) => String(c).trim()).filter((c: string) => /^\d+$/.test(c))
        : [];
      const persist = persistNaicsWrite(cleanCodes, existing?.naics_codes);
      if (!persist.ok) {
        return NextResponse.json({
          success: false,
          error: persist.error,
        }, { status: 400 });
      }
      record.naics_codes = persist.codes;
      // Record who chose these codes when the set actually changes (see naics-provenance.ts):
      // the exact placeholder is never a choice; re-sending the unchanged set says nothing new.
      const naicsSource = naicsSourceForUserWrite(persist.codes, existing?.naics_codes as string[] | undefined);
      // A failed read of the existing row is UNKNOWN, not empty — never claim provenance then.
      if (naicsSource !== undefined && !existingErr) record.naics_source = naicsSource;
      // Store profile hash for template matching
      record.naics_profile_hash = persist.codes.length > 0 ? hashNaicsProfile(persist.codes) : null;
      record.profile_updated_at = new Date().toISOString();
    }

    if (keywords !== undefined) {
      // ONE normalizer for every keyword writer (validateKeywordSave): split real
      // separators, trim, case-insensitive dedupe keeping the first spelling. An
      // unusable entry (over-long blob, bare NAICS code) or more than
      // KEYWORD_MAX_COUNT keywords REJECTS the save before any write, so the
      // previously saved settings stay untouched. This used to be a silent
      // .slice(0, 40) (2026-09-24: 53 saved as 40) and did not split pastes, so a
      // comma blob counted as ONE keyword here and many on the onboarding path.
      const checked = validateKeywordSave(keywords);
      if (!checked.ok) {
        return NextResponse.json({
          success: false,
          error: checked.error,
          code: checked.code,
          submitted: checked.submitted,
          max: KEYWORD_MAX_COUNT,
        }, { status: 400 });
      }
      record.keywords = checked.keywords;
    }

    // NAICS or keywords changed → the capability vector (hidden-match base-wide
    // fallback) is stale. Null the stamp so embed-user-capabilities re-embeds.
    if (naicsCodes !== undefined || keywords !== undefined) {
      record.capability_embedded_at = null;
    }

    // PSC codes — "what was bought" (the precise product axis). Column exists
    // (20260612 migration). Uppercased + deduped; PSCs are alphanumeric (e.g.
    // R425, 1550, P500). Settings now edits these alongside NAICS.
    if (pscCodes !== undefined) {
      const pscCheck = validateMarketCodesInput(undefined, pscCodes);
      if (!pscCheck.ok) {
        return NextResponse.json({ success: false, error: pscCheck.error }, { status: 400 });
      }
      record.psc_codes = Array.isArray(pscCodes)
        ? Array.from(new Set(pscCodes.map((c: unknown) => String(c).trim().toUpperCase()).filter(Boolean))).slice(0, 30)
        : [];
    }

    // Production does not have user_notification_settings.business_description yet.
    // Mirror businessDescription to user_business_profiles after the main settings save.

    if (businessType !== undefined) {
      record.business_type = businessType || null;
    }

    if (setAsides !== undefined) {
      record.set_aside_preferences = Array.isArray(setAsides)
        ? Array.from(new Set(setAsides.map((value: string) => String(value).trim()).filter(Boolean)))
        : [];
    }

    if (targetAgencies !== undefined) {
      const cleanAgencies = Array.isArray(targetAgencies)
        ? targetAgencies.map((a: unknown) => String(a ?? '').trim()).filter(Boolean)
        : [];
      record.agencies = cleanAgencies;
      const agenciesSource = agenciesSourceForUserWrite(cleanAgencies, existing?.agencies as string[] | undefined);
      // A failed read of the existing row is UNKNOWN, not empty — never claim provenance then.
      if (agenciesSource !== undefined && !existingErr) record.agencies_source = agenciesSource;
    }

    // AUTO-SEED target agencies from the profile (Eric 2026-07-02). The slurpee/auto-
    // setup scanned buying agencies but wrote them to user_target_list (Pro), never to
    // notification.agencies — so this field was ALWAYS empty and Decision Makers had
    // nothing to work with. Seed it here, ALL tiers, when the profile has a targeting
    // signal (NAICS or keyword), the caller didn't explicitly set agencies, and stored
    // agencies are empty. KEYWORD-FIRST — keyword is more precise than NAICS and better
    // covered. Best-effort — a scan failure just leaves agencies empty (feature nudges).
    const effectiveKeywords = Array.isArray(record.keywords)
      ? (record.keywords as string[])
      : (Array.isArray(existing?.keywords) ? (existing!.keywords as string[]) : []);
    const effectiveNaics = Array.isArray(record.naics_codes) ? (record.naics_codes as string[]) : [];
    const hasSignal = effectiveKeywords.length > 0 || effectiveNaics.length > 0;
    const callerSetAgencies = targetAgencies !== undefined;
    const existingAgencies = Array.isArray(existing?.agencies) ? (existing!.agencies as string[]) : [];
    let automaticAgencies: { agencies: string[]; agencies_source: 'auto_seeded' } | null = null;
    // A failed read is UNKNOWN, not empty: never seed against it.
    if (hasSignal && !callerSetAgencies && existingAgencies.length === 0 && !existingErr) {
      try {
        const { deriveAgenciesFromProfile } = await import('@/lib/app/derive-agencies-from-naics');
        const base = new URL(request.url).origin;
        const seeded = await deriveAgenciesFromProfile(
          { keywords: effectiveKeywords, naics: effectiveNaics }, base, 10,
        );
        if (seeded.length > 0) {
          if (existing) {
            // Automatic list on an existing row: written after the save, guarded in the
            // write, so a list confirmed meanwhile (the derive call takes seconds) is kept.
            automaticAgencies = { agencies: seeded, agencies_source: 'auto_seeded' };
          } else {
            record.agencies = seeded;
            record.agencies_source = 'auto_seeded';
          }
        }
      } catch (e) {
        console.warn('[preferences] agency auto-seed skipped:', (e as Error).message);
      }
    }

    // Coach Mode: per-client alert recipient. Only included when explicitly provided
    // so normal saves don't touch the column (which requires the alert_recipient_email
    // migration). Empty string clears it → falls back to user_email in the crons.
    if (alertRecipientEmail !== undefined) {
      const trimmed = typeof alertRecipientEmail === 'string' ? alertRecipientEmail.trim() : '';
      record.alert_recipient_email = trimmed || null;
    }

    if (locationState !== undefined) {
      record.location_state = locationState || null;
    }

    if (locationStates !== undefined) {
      record.location_states = Array.isArray(locationStates) ? locationStates : [];
    }

    if (primaryIndustry !== undefined) {
      record.primary_industry = primaryIndustry || null;
    }

    if (naicsPriorities !== undefined || naicsCodes !== undefined) {
      const stored = Array.isArray(record.naics_codes)
        ? (record.naics_codes as string[])
        : Array.isArray(existing?.naics_codes)
          ? (existing!.naics_codes as string[])
          : [];
      if (naicsPriorities !== undefined) {
        const checked = validateNaicsPrioritiesInput(naicsPriorities, stored);
        if (!checked.ok) {
          return NextResponse.json({ success: false, error: checked.error }, { status: 400 });
        }
        record.aggregated_profile = mergePrioritiesIntoAggregated(
          existing?.aggregated_profile,
          checked.priorities,
          stored,
        );
      } else {
        record.aggregated_profile = mergePrioritiesIntoAggregated(
          existing?.aggregated_profile,
          prioritiesFromAggregated(existing?.aggregated_profile),
          stored,
        );
      }
    }

    let nextMode = existing
      ? alertModeFromAggregated(existing.aggregated_profile)
      : defaultAlertModeForNewUser(effectiveKeywords);
    if (alertMode !== undefined) {
      const parsed = parseAlertMode(alertMode);
      if (!parsed) {
        return NextResponse.json(
          { success: false, error: 'alertMode must be market_discovery or focused' },
          { status: 400 },
        );
      }
      nextMode = parsed;
    }
    if (nextMode === 'focused') {
      const gate = canSelectFocused(effectiveKeywords);
      if (!gate.ok) {
        return NextResponse.json({ success: false, error: gate.error }, { status: 400 });
      }
    }
    if (alertMode !== undefined || !existing) {
      record.aggregated_profile = mergeAlertModeIntoAggregated(
        record.aggregated_profile ?? existing?.aggregated_profile,
        nextMode,
      );
    }

    const runPersist = async (payload: Record<string, unknown>) => {
      if (existing) {
        return getSupabase()
          .from('user_notification_settings')
          .update(payload)
          .eq('user_email', rowEmail)
          .select()
          .single();
      }
      return getSupabase()
        .from('user_notification_settings')
        .insert(payload)
        .select()
        .single();
    };

    if (!existing) {
      // Insert new record with defaults
      record.created_at = new Date().toISOString();
      record.alerts_enabled = record.alerts_enabled ?? true;
      record.briefings_enabled = record.briefings_enabled ?? true;
      record.alert_frequency = record.alert_frequency ?? 'daily';
      record.briefing_frequency = record.briefing_frequency ?? 'daily';
      record.timezone = record.timezone ?? 'America/New_York';
      record.is_active = record.is_active ?? true;
    }

    let { data, error } = await runPersist(record);
    // Column-guard: if agencies_source migration has not been applied yet, retry without it.
    if (await isConfirmedMissingOnWrite(getSupabase(), error)) {
      const { agencies_source: _drop, ...withoutAgenciesSource } = record;
      void _drop;
      ({ data, error } = await runPersist(withoutAgenciesSource));
    }

    if (error) {
      console.error('[Notification Preferences] Upsert error:', error);
      return NextResponse.json(
        { success: false, error: 'Failed to save preferences' },
        { status: 500 }
      );
    }

    if (automaticAgencies) {
      // Best-effort, like the seed itself: a failure leaves agencies empty.
      const seedOutcome = await writeAutomaticAgencies(getSupabase(), rowEmail, automaticAgencies);
      if (seedOutcome === 'written' && data && typeof data === 'object') {
        data = { ...data, ...automaticAgencies };
      }
    }

    // Mirror the business description to user_business_profiles — PARTIAL update:
    // an omitted/blank description is untouched, and a keywords-derived one only
    // ever fills an empty (or previously auto-derived) description. It used to run
    // on every keywords save, overwriting the user's own text with
    // "Federal contractor: …" — or NULL on `keywords: []` (the profile reset).
    // Rules: src/lib/alerts/business-description-patch.ts.
    const userWroteDescription = cleanBusinessDescription(businessDescription) !== null;
    if (userWroteDescription || mayDeriveBusinessDescription({ businessDescription, keywords: record.keywords })) {
      try {
        let storedDescription: string | null = null;
        if (!userWroteDescription) {
          // Only a derived fill needs the stored value. A failed read is UNKNOWN,
          // not empty — skip the write rather than risk overwriting user text.
          const { data: storedProfile, error: storedErr } = await getSupabase()
            .from('user_business_profiles')
            .select('business_description')
            .eq('user_email', rowEmail)
            .maybeSingle();
          if (storedErr) throw storedErr;
          storedDescription = storedProfile?.business_description ?? null;
        }
        const nextDescription = resolveBusinessDescriptionWrite({
          businessDescription,
          keywords: record.keywords,
          storedDescription,
          previousKeywords: existing?.keywords,
        });
        if (nextDescription) {
          const nowIso = new Date().toISOString();
          const { error: mirrorErr } = await getSupabase()
            .from('user_business_profiles')
            .upsert({
              user_email: rowEmail,
              business_description: nextDescription,
              business_description_updated_at: nowIso,
              updated_at: nowIso,
            }, { onConflict: 'user_email' });
          if (mirrorErr) throw mirrorErr;
        }
      } catch (businessProfileError) {
        console.warn('[Notification Preferences] Could not mirror business description:', businessProfileError);
      }
    }

    // Re-subscribe (one-click unsubscribe wrote an 'unsubscribe' suppression, which blocks all non-transactional
    // mail): the verified owner turning alerts or briefings back on clears it. Bounce/complaint rows are untouched.
    if (data.alerts_enabled || data.briefings_enabled) {
      const cleared = await clearUnsubscribeSuppression(getSupabase(), String(data.user_email));
      if (!cleared.ok) console.error('[Notification Preferences] could not clear unsubscribe suppression:', cleared.error);
    }

    return NextResponse.json({
      success: true,
      message: existing ? 'Preferences updated' : 'Preferences created',
      data: {
        email: data.user_email,
        alertsEnabled: data.alerts_enabled,
        alertFrequency: data.alert_frequency,
        briefingsEnabled: data.briefings_enabled,
        briefingFrequency: data.briefing_frequency,
        timezone: data.timezone,
        isActive: data.is_active,
      },
    });
  } catch (error) {
    console.error('[Notification Preferences] Error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}
