/**
 * Smart Profile Service
 *
 * Manages user profiles for personalized briefings:
 * - Get/update profile
 * - Learn from interactions
 * - Calculate engagement scores
 * - Get profile for briefing generation
 */

import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { agenciesSourceForUserWrite, shouldEnforceAgencyFilter } from '@/lib/profile/agencies-provenance';
import {
  SmartUserProfile,
  BriefingUserProfile,
  ProfileUpdatePayload,
  BriefingInteraction,
  ProfileCompletenessBreakdown,
} from './types';
import { isConfirmedMissingOnWrite } from '@/lib/profile/agencies-write-guard';

// Default profile values
const DEFAULT_PROFILE: Partial<SmartUserProfile> = {
  naicsCodes: [],
  targetAgencies: [],
  watchedCompanies: [],
  keywords: [],
  geographicPreference: 'national',
  certifications: [],
  setAsidePreferences: [],
  verifiedCerts: { '8a': false, sdvosb: false, wosb: false, hubzone: false },
  capabilityKeywords: [],
  pastPerformanceAgencies: [],
  contractVehicles: [],
  engagementScore: 50,
  briefingsOpened: 0,
  briefingsClicked: 0,
  clickedNaics: [],
  clickedAgencies: [],
  clickedContractors: [],
  clickedOpportunities: [],
  naicsWeights: {},
  agencyWeights: {},
  companyWeights: {},
  preferredContentTypes: [],
  mutedAgencies: [],
  mutedNaics: [],
  minContractValue: 0,
  profileCompleteness: 10,
  onboardingCompleted: false,
  timezone: 'America/New_York',
  emailFrequency: 'daily',
  preferredDeliveryHour: 7,
};

/**
 * Get Supabase client
 */
function getSupabase(): SupabaseClient | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

type ProfileRead =
  | { status: 'found'; profile: SmartUserProfile }
  | { status: 'absent' }
  | { status: 'error' };

/**
 * Read one profile and say WHY there is none: no row (`absent`) is a different fact from a
 * failed read (`error`). A caller that creates a default row may only do so on `absent` —
 * on `error` the customer's confirmed agencies/NAICS/keywords may well exist (#3596 Neon P1).
 */
async function readProfile(email: string): Promise<ProfileRead> {
  const supabase = getSupabase();
  if (!supabase) return { status: 'error' };

  try {
    // Read from user_notification_settings — the real profile table (the old
    // `user_briefing_profile` never existed). mapDbToProfile reads named fields,
    // so columns this table lacks (weights, click-tracking) just map to defaults.
    const { data, error } = await supabase
      .from('user_notification_settings')
      .select('*')
      .eq('user_email', email)
      .maybeSingle(); // may be empty — returns null instead of a PGRST116 error

    if (error) {
      console.error('[SmartProfile] profile query error:', error.message);
      return { status: 'error' };
    }
    if (!data) return { status: 'absent' };

    // Map database columns to TypeScript interface
    return { status: 'found', profile: mapDbToProfile(data) };
  } catch (error) {
    console.error('[SmartProfile] Error getting profile:', error);
    return { status: 'error' };
  }
}

/**
 * Get full smart profile for a user (null = no row OR an unreadable row; callers that
 * must tell the two apart use readProfile).
 */
export async function getSmartProfile(email: string): Promise<SmartUserProfile | null> {
  const read = await readProfile(email);
  return read.status === 'found' ? read.profile : null;
}

/**
 * Get or create profile (creates default if not exists).
 *
 * Never writes over a row it could not read, and never over a row that appears while it
 * creates: the insert is `ignoreDuplicates` (ON CONFLICT DO NOTHING), so a customer who
 * confirmed agencies/NAICS/keywords concurrently keeps them. The default is returned
 * in memory only when the read failed.
 */
export async function getOrCreateProfile(email: string): Promise<SmartUserProfile> {
  const read = await readProfile(email);
  if (read.status === 'found') return read.profile;
  const inMemoryDefault = { email, ...DEFAULT_PROFILE } as SmartUserProfile;
  if (read.status === 'error') return inMemoryDefault;

  const supabase = getSupabase();
  if (!supabase) return inMemoryDefault;

  try {
    const now = new Date().toISOString();
    // Seed a row in the REAL table (user_notification_settings) with only columns
    // it actually has. upsert + ignoreDuplicates so a concurrent/existing row is a
    // no-op: neither a unique-violation nor an overwrite of what the customer saved.
    const { error } = await supabase
      .from('user_notification_settings')
      .upsert({
        user_email: email,
        naics_codes: [],
        agencies: [],
        watched_companies: [],
        keywords: [],
        timezone: 'America/New_York',
        preferred_delivery_hour: 7,
        updated_at: now,
      }, { onConflict: 'user_email', ignoreDuplicates: true });

    if (error) {
      console.error('[SmartProfile] Error creating profile:', error.message);
      return inMemoryDefault;
    }

    // ignoreDuplicates returns no row on a conflict, so read the winner back.
    const created = await readProfile(email);
    return created.status === 'found' ? created.profile : inMemoryDefault;
  } catch (error) {
    console.error('[SmartProfile] Error creating profile:', error);
    return inMemoryDefault;
  }
}

/**
 * Update profile with new data
 */
export async function updateProfile(
  email: string,
  updates: ProfileUpdatePayload
): Promise<SmartUserProfile | null> {
  const supabase = getSupabase();
  if (!supabase) return null;

  try {
    // Persist to user_notification_settings — the REAL profile table the rest of
    // the app reads (briefings, chat, opportunity feed). The old target
    // `user_briefing_profile` never existed, so this write always 500'd (see
    // tasks/smart-profile-dead-table-findings.md). Only map fields that are real
    // columns on user_notification_settings; unmapped payload fields (cage_code,
    // annual_revenue, contract_vehicles, muted_*, etc.) have no home here and are
    // dropped rather than failing the whole upsert on a bad column.
    const dbUpdates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };

    if (updates.naicsCodes !== undefined) dbUpdates.naics_codes = updates.naicsCodes;
    if (updates.targetAgencies !== undefined) {
      dbUpdates.agencies = updates.targetAgencies;
      const { data: existing, error: existingErr } = await supabase
        .from('user_notification_settings')
        .select('agencies')
        .eq('user_email', email)
        .maybeSingle();
      if (existingErr) {
        // A failed read is UNKNOWN, not empty — never claim provenance against an unread baseline.
        console.error('[SmartProfile] existing agencies query error:', existingErr.message);
      } else {
        const agenciesSource = agenciesSourceForUserWrite(
          updates.targetAgencies,
          existing?.agencies as string[] | undefined,
        );
        if (agenciesSource !== undefined) dbUpdates.agencies_source = agenciesSource;
      }
    }
    if (updates.watchedCompanies !== undefined) dbUpdates.watched_companies = updates.watchedCompanies;
    if (updates.keywords !== undefined) dbUpdates.keywords = updates.keywords;
    if (updates.setAsidePreferences !== undefined) dbUpdates.set_aside_preferences = updates.setAsidePreferences;
    if (updates.timezone !== undefined) dbUpdates.timezone = updates.timezone;
    if (updates.preferredDeliveryHour !== undefined) dbUpdates.preferred_delivery_hour = updates.preferredDeliveryHour;
    if (updates.state !== undefined) dbUpdates.location_state = updates.state;

    // Upsert into the real table.
    let writePayload: Record<string, unknown> = { user_email: email, ...dbUpdates };
    let { data, error } = await supabase
      .from('user_notification_settings')
      .upsert(writePayload, { onConflict: 'user_email' })
      .select()
      .single();

    // Column-guard: if agencies_source migration has not been applied yet, retry without it.
    if ('agencies_source' in writePayload && (await isConfirmedMissingOnWrite(supabase, error))) {
      const { agencies_source: _drop, ...withoutAgenciesSource } = writePayload;
      writePayload = withoutAgenciesSource;
      ({ data, error } = await supabase
        .from('user_notification_settings')
        .upsert(writePayload, { onConflict: 'user_email' })
        .select()
        .single());
    }

    if (error) {
      console.error('[SmartProfile] Error updating profile:', error.message);
      return null;
    }

    // Recalculate completeness
    await calculateProfileCompleteness(email);

    return mapDbToProfile(data);
  } catch (error) {
    console.error('[SmartProfile] Error updating profile:', error);
    return null;
  }
}

/**
 * Get simplified profile for briefing generation
 */
export async function getBriefingProfile(email: string): Promise<BriefingUserProfile | null> {
  const profile = await getSmartProfile(email);
  if (!profile) return null;

  // Get top items by weight
  const topNaics = getTopByWeight(profile.naicsWeights, profile.naicsCodes, 5);
  // A confirmed list is the customer's own choice: click-learned agencies never join it (#3596 Neon P3).
  const topAgencies = shouldEnforceAgencyFilter(profile.agenciesSource ?? null)
    ? profile.targetAgencies.slice(0, 5)
    : getTopByWeight(profile.agencyWeights, profile.targetAgencies, 5);
  const topCompanies = getTopByWeight(profile.companyWeights, profile.watchedCompanies, 5);

  return {
    email: profile.email,
    naicsCodes: profile.naicsCodes,
    targetAgencies: profile.targetAgencies,
    watchedCompanies: profile.watchedCompanies,
    keywords: profile.keywords,
    capabilityKeywords: profile.capabilityKeywords,
    state: profile.state,
    zipCode: profile.zipCode,
    geographicPreference: profile.geographicPreference,
    certifications: profile.certifications,
    setAsidePreferences: profile.setAsidePreferences,
    companySize: profile.companySize,
    maxContractSize: profile.maxContractSize,
    topNaics,
    topAgencies,
    topCompanies,
    mutedAgencies: profile.mutedAgencies,
    mutedNaics: profile.mutedNaics,
    minContractValue: profile.minContractValue,
    engagementScore: profile.engagementScore,
  };
}

/**
 * Record a briefing interaction (open, click, etc.)
 */
export async function recordInteraction(interaction: BriefingInteraction): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;

  try {
    // Insert interaction
    await supabase.from('briefing_interactions').insert({
      user_email: interaction.userEmail,
      briefing_id: interaction.briefingId,
      briefing_date: interaction.briefingDate,
      interaction_type: interaction.interactionType,
      item_type: interaction.itemType,
      item_id: interaction.itemId,
      item_naics: interaction.itemNaics,
      item_agency: interaction.itemAgency,
      item_value: interaction.itemValue,
      section: interaction.section,
      position: interaction.position,
      device_type: interaction.deviceType,
    });

    // If it's a click, learn from it
    if (interaction.interactionType === 'click') {
      await learnFromClick(
        interaction.userEmail,
        interaction.itemType || '',
        interaction.itemNaics,
        interaction.itemAgency,
        interaction.itemId
      );
    }

    // Update engagement score periodically
    if (interaction.interactionType === 'open') {
      await updateEngagementScore(interaction.userEmail);
    }
  } catch (error) {
    console.error('[SmartProfile] Error recording interaction:', error);
  }
}

/**
 * Learn from a click and update profile
 */
async function learnFromClick(
  email: string,
  itemType: string,
  itemNaics?: string,
  itemAgency?: string,
  itemId?: string
): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;

  try {
    // Learning lives on the REAL profile row (user_notification_settings) — the
    // naics_weights/agency_weights JSONB already live there and drive the
    // generators' topNaics/topAgencies weighting; the clicked_* + last_click_at
    // columns were added by 20260711_smart_profile_click_learning.sql.
    const { data: profile, error: profErr } = await supabase
      .from('user_notification_settings')
      .select('clicked_naics, clicked_agencies, clicked_contractors, clicked_opportunities, naics_weights, agency_weights')
      .eq('user_email', email)
      .maybeSingle();

    if (profErr) { console.error('[SmartProfile] learnFromClick read error:', profErr.message); return; }
    if (!profile) return;

    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };

    // Add to clicked arrays (if not already present)
    if (itemNaics && !profile.clicked_naics?.includes(itemNaics)) {
      updates.clicked_naics = [...(profile.clicked_naics || []), itemNaics];
      // Increase NAICS weight
      const weights = profile.naics_weights || {};
      weights[itemNaics] = (weights[itemNaics] || 0) + 1;
      updates.naics_weights = weights;
    }

    if (itemAgency && !profile.clicked_agencies?.includes(itemAgency)) {
      updates.clicked_agencies = [...(profile.clicked_agencies || []), itemAgency];
      // Increase agency weight
      const weights = profile.agency_weights || {};
      weights[itemAgency] = (weights[itemAgency] || 0) + 1;
      updates.agency_weights = weights;
    }

    if (itemType === 'contractor' && itemId && !profile.clicked_contractors?.includes(itemId)) {
      updates.clicked_contractors = [...(profile.clicked_contractors || []), itemId];
    }

    if (itemType === 'opportunity' && itemId && !profile.clicked_opportunities?.includes(itemId)) {
      updates.clicked_opportunities = [...(profile.clicked_opportunities || []), itemId];
    }

    updates.last_click_at = new Date().toISOString();

    const { error: updErr } = await supabase
      .from('user_notification_settings')
      .update(updates)
      .eq('user_email', email);
    if (updErr) console.error('[SmartProfile] learnFromClick write error:', updErr.message);
  } catch (error) {
    console.error('[SmartProfile] Error learning from click:', error);
  }
}

/**
 * Update engagement score based on recent activity
 */
async function updateEngagementScore(email: string): Promise<number> {
  const supabase = getSupabase();
  if (!supabase) return 50;

  try {
    // Get recent opens and clicks (last 30 days)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    const { data: interactions, error: interactionsErr } = await supabase
      .from('briefing_interactions')
      .select('interaction_type, created_at')
      .eq('user_email', email)
      .gte('created_at', thirtyDaysAgo);
    if (interactionsErr) console.error('[SmartProfile] interactions query error:', interactionsErr.message);

    const opens = interactions?.filter(i => i.interaction_type === 'open').length || 0;
    const clicks = interactions?.filter(i => i.interaction_type === 'click').length || 0;

    // Get days since last open
    const { data: lastOpen } = await supabase
      .from('briefing_interactions')
      .select('created_at')
      .eq('user_email', email)
      .eq('interaction_type', 'open')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    let daysSinceLastOpen = 30;
    if (lastOpen) {
      daysSinceLastOpen = Math.floor(
        (Date.now() - new Date(lastOpen.created_at).getTime()) / (24 * 60 * 60 * 1000)
      );
    }

    // Calculate score
    let score = 50; // Base
    score += Math.min(opens * 2, 20); // +2 per open, max +20
    score += Math.min(clicks * 5, 30); // +5 per click, max +30

    if (daysSinceLastOpen > 7) {
      score -= Math.min((daysSinceLastOpen - 7) * 2, 30); // -2 per inactive day after 7
    }

    score = Math.max(0, Math.min(100, score)); // Clamp 0-100

    // Persist the score to the real profile row. (opens/clicks are derived from
    // briefing_interactions on demand, so we don't denormalize them here — only
    // engagement_score, which callers read.)
    const { error: scoreErr } = await supabase
      .from('user_notification_settings')
      .update({
        engagement_score: score,
        updated_at: new Date().toISOString(),
      })
      .eq('user_email', email);
    if (scoreErr) console.error('[SmartProfile] engagement score write error:', scoreErr.message);

    return score;
  } catch (error) {
    console.error('[SmartProfile] Error updating engagement score:', error);
    return 50;
  }
}

/**
 * Calculate profile completeness
 */
export async function calculateProfileCompleteness(email: string): Promise<ProfileCompletenessBreakdown> {
  const profile = await getSmartProfile(email);

  const breakdown = {
    hasNaics: (profile?.naicsCodes?.length || 0) > 0,
    hasAgencies: (profile?.targetAgencies?.length || 0) > 0,
    hasLocation: !!(profile?.state || profile?.zipCode),
    hasCompanyName: !!profile?.companyName,
    hasCertifications: (profile?.certifications?.length || 0) > 0,
    hasCapabilities: (profile?.capabilityKeywords?.length || 0) > 0,
    hasPastPerformance: (profile?.pastPerformanceAgencies?.length || 0) > 0,
    hasWatchedCompanies: (profile?.watchedCompanies?.length || 0) > 0,
    hasCompanySize: !!profile?.companySize,
    hasContractVehicles: (profile?.contractVehicles?.length || 0) > 0,
  };

  const missingFields: string[] = [];
  if (!breakdown.hasNaics) missingFields.push('NAICS codes');
  if (!breakdown.hasAgencies) missingFields.push('Target agencies');
  if (!breakdown.hasLocation) missingFields.push('Location (state/zip)');
  if (!breakdown.hasCompanyName) missingFields.push('Company name');
  if (!breakdown.hasCertifications) missingFields.push('Certifications');
  if (!breakdown.hasCapabilities) missingFields.push('Capabilities');

  let total = 10; // Email exists
  if (breakdown.hasNaics) total += 15;
  if (breakdown.hasAgencies) total += 10;
  if (breakdown.hasLocation) total += 10;
  if (breakdown.hasCompanyName) total += 5;
  if (breakdown.hasCertifications) total += 15;
  if (breakdown.hasCapabilities) total += 10;
  if (breakdown.hasPastPerformance) total += 10;
  if (breakdown.hasWatchedCompanies) total += 5;
  if (breakdown.hasCompanySize) total += 5;
  if (breakdown.hasContractVehicles) total += 5;

  // NOTE: previously persisted `total` to user_briefing_profile.profile_completeness —
  // a dead table AND a column that doesn't exist on the real user_notification_settings.
  // The value is computed fresh on every call and callers use the returned `total`
  // directly; getSmartProfile defaults profileCompleteness to 10 when unset. So the
  // persist was pure dead weight — dropped rather than add a column via migration for a
  // recomputed-on-read value. tasks/smart-profile-dead-table-findings.md.

  return { total, breakdown, missingFields };
}

/**
 * Mark onboarding as complete
 */
export async function completeOnboarding(email: string): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;

  // user_notification_settings has no onboarding_completed flag (and the real
  // onboarding is /app/onboarding); just touch the profile timestamp so the row
  // reflects activity. Kept for API compatibility with the legacy setup flow.
  const { error } = await supabase
    .from('user_notification_settings')
    .update({ updated_at: new Date().toISOString() })
    .eq('user_email', email);
  if (error) console.error('[SmartProfile] completeOnboarding error:', error.message);
}

// Helper: Get top items by weight
function getTopByWeight(
  weights: Record<string, number>,
  items: string[],
  limit: number
): string[] {
  // Combine explicit items with weighted items
  const allItems = new Set([...items, ...Object.keys(weights)]);
  const scored = Array.from(allItems).map(item => ({
    item,
    weight: weights[item] || 0,
    isExplicit: items.includes(item),
  }));

  // Sort by: explicit first, then by weight
  scored.sort((a, b) => {
    if (a.isExplicit && !b.isExplicit) return -1;
    if (!a.isExplicit && b.isExplicit) return 1;
    return b.weight - a.weight;
  });

  return scored.slice(0, limit).map(s => s.item);
}

// Helper: Map database row to TypeScript interface
function mapDbToProfile(data: Record<string, unknown>): SmartUserProfile {
  return {
    email: data.user_email as string,
    naicsCodes: (data.naics_codes as string[]) || [],
    targetAgencies: (data.agencies as string[]) || [],
    agenciesSource: typeof data.agencies_source === 'string' ? data.agencies_source : null,
    watchedCompanies: (data.watched_companies as string[]) || [],
    keywords: (data.keywords as string[]) || [],

    state: data.state as string | null,
    zipCode: data.zip_code as string | null,
    metroArea: data.metro_area as string | null,
    geographicPreference: (data.geographic_preference as 'local' | 'regional' | 'national') || 'national',

    companyName: data.company_name as string | null,
    cageCode: data.cage_code as string | null,
    dunsNumber: data.duns_number as string | null,
    companySize: data.company_size as SmartUserProfile['companySize'],
    annualRevenue: data.annual_revenue as SmartUserProfile['annualRevenue'],
    employeeCount: data.employee_count as SmartUserProfile['employeeCount'],

    certifications: (data.certifications as string[]) || [],
    setAsidePreferences: (data.set_aside_preferences as string[]) || [],
    verifiedCerts: {
      '8a': data.is_verified_8a as boolean || false,
      sdvosb: data.is_verified_sdvosb as boolean || false,
      wosb: data.is_verified_wosb as boolean || false,
      hubzone: data.is_verified_hubzone as boolean || false,
    },

    capabilityKeywords: (data.capability_keywords as string[]) || [],
    pastPerformanceAgencies: (data.past_performance_agencies as string[]) || [],
    contractVehicles: (data.contract_vehicles as string[]) || [],
    maxContractSize: data.max_contract_size as string | null,

    engagementScore: (data.engagement_score as number) || 50,
    briefingsOpened: (data.briefings_opened as number) || 0,
    briefingsClicked: (data.briefings_clicked as number) || 0,
    lastBriefingOpenedAt: data.last_briefing_opened_at as string | null,
    lastClickAt: data.last_click_at as string | null,

    clickedNaics: (data.clicked_naics as string[]) || [],
    clickedAgencies: (data.clicked_agencies as string[]) || [],
    clickedContractors: (data.clicked_contractors as string[]) || [],
    clickedOpportunities: (data.clicked_opportunities as string[]) || [],

    naicsWeights: (data.naics_weights as Record<string, number>) || {},
    agencyWeights: (data.agency_weights as Record<string, number>) || {},
    companyWeights: (data.company_weights as Record<string, number>) || {},

    preferredContentTypes: (data.preferred_content_types as string[]) || [],
    mutedAgencies: (data.muted_agencies as string[]) || [],
    mutedNaics: (data.muted_naics as string[]) || [],
    minContractValue: (data.min_contract_value as number) || 0,
    maxDistanceMiles: data.max_distance_miles as number | null,

    profileCompleteness: (data.profile_completeness as number) || 10,
    onboardingCompleted: (data.onboarding_completed as boolean) || false,
    timezone: (data.timezone as string) || 'America/New_York',
    emailFrequency: (data.email_frequency as 'daily' | 'weekly' | 'none') || 'daily',
    preferredDeliveryHour: (data.preferred_delivery_hour as number) || 7,

    createdAt: data.created_at as string,
    updatedAt: data.updated_at as string,
    lastProfileUpdate: data.last_profile_update as string | null,
  };
}
