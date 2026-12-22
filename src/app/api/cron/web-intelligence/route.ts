/**
 * Web Intelligence Cron Job
 *
 * Runs after data snapshots to gather web intelligence for all active users.
 * Schedule: 8 AM UTC daily (after other snapshots complete)
 *
 * Process:
 * 1. Get all users with active briefing profiles
 * 2. For each user: generate queries → search → filter → store
 * 3. Store results in briefing_snapshots as tool='web_intelligence'
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import {
  runWebIntelPipeline,
  runRSSOnlyPipeline,
  isSerperConfigured,
  cleanExpiredCache,
  WebIntelUserProfile,
} from '@/lib/briefings/web-intel';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { profileTargetAgencies, shouldEnforceAgencyFilter } from '@/lib/profile/agencies-provenance';
import { isMissingAgenciesSourceColumn } from '@/lib/profile/agencies-write-guard';

const BATCH_SIZE = 10; // Process users in batches
const MAX_USERS_PER_RUN = 100; // Safety limit

export async function GET(request: Request) {
  // Verify cron secret for Vercel
  const authHeader = request.headers.get('authorization');
  if (!hasValidCronSecret(request)) {
    // Allow in development
    if (process.env.NODE_ENV === 'production') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
  }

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

  const startTime = Date.now();
  let usersProcessed = 0;
  let totalSignals = 0;
  const errors: string[] = [];

  console.log('[WebIntel Cron] Starting...');
  console.log(`[WebIntel Cron] Serper configured: ${isSerperConfigured()}`);

  try {
    // Step 1: Clean expired cache entries
    const cleaned = await cleanExpiredCache();
    if (cleaned > 0) {
      console.log(`[WebIntel Cron] Cleaned ${cleaned} expired cache entries`);
    }

    // Step 2: Get active briefing profiles
    // agencies + agencies_source so a customer-confirmed agency list wins over the
    // search-derived agencies in aggregated_profile (#3588). Before the provenance
    // migration the column is missing: re-read without it (unknown = legacy behaviour).
    const readProfiles = (cols: string) => getSupabase()
      .from('user_notification_settings')
      .select(cols)
      .not('aggregated_profile', 'is', null)
      .limit(MAX_USERS_PER_RUN);
    let { data: profiles, error: profileError } = await readProfiles('user_email, aggregated_profile, agencies, agencies_source');
    if (isMissingAgenciesSourceColumn(profileError)) {
      ({ data: profiles, error: profileError } = await readProfiles('user_email, aggregated_profile, agencies'));
    }

    if (profileError) {
      throw new Error(`Failed to fetch profiles: ${profileError.message}`);
    }

    if (!profiles || profiles.length === 0) {
      console.log('[WebIntel Cron] No active profiles found');
      return NextResponse.json({
        success: true,
        message: 'No active profiles',
        usersProcessed: 0,
        totalSignals: 0,
        elapsed: Date.now() - startTime,
      });
    }

    console.log(`[WebIntel Cron] Processing ${profiles.length} profiles`);

    // Step 3: Process users in batches
    for (let i = 0; i < profiles.length; i += BATCH_SIZE) {
      const batch = profiles.slice(i, i + BATCH_SIZE);

      const batchPromises = batch.map(async (profile: WebIntelProfileRow) => {
        try {
          const userProfile = buildWebIntelProfile(profile.aggregated_profile);
          if (shouldEnforceAgencyFilter(typeof profile.agencies_source === 'string' ? profile.agencies_source : null)) {
            userProfile.agencies = profileTargetAgencies(profile);
          }

          // Run appropriate pipeline
          const result = isSerperConfigured()
            ? await runWebIntelPipeline(userProfile)
            : await runRSSOnlyPipeline(userProfile);

          // Store results in briefing_snapshots
          if (result.signals.length > 0) {
            await getSupabase().from('briefing_snapshots').insert({
              user_email: profile.user_email,
              tool: 'web_intelligence',
              data_hash: generateDataHash(result),
              raw_data: result,
              snapshot_date: new Date().toISOString().split('T')[0],
            });

            totalSignals += result.signals.length;
          }

          usersProcessed++;
          console.log(
            `[WebIntel Cron] ${profile.user_email}: ${result.signals.length} signals`
          );
        } catch (err) {
          const errorMsg = `Error processing ${profile.user_email}: ${err}`;
          console.error(`[WebIntel Cron] ${errorMsg}`);
          errors.push(errorMsg);
        }
      });

      await Promise.all(batchPromises);
    }

    const elapsed = Date.now() - startTime;
    console.log(
      `[WebIntel Cron] Complete: ${usersProcessed} users, ${totalSignals} signals, ${elapsed}ms`
    );

    return NextResponse.json({
      success: true,
      usersProcessed,
      totalSignals,
      errors: errors.length > 0 ? errors : undefined,
      serperEnabled: isSerperConfigured(),
      elapsed,
    });
  } catch (error) {
    console.error('[WebIntel Cron] Fatal error:', error);
    return NextResponse.json(
      {
        success: false,
        error: String(error),
        usersProcessed,
        totalSignals,
        elapsed: Date.now() - startTime,
      },
      { status: 500 }
    );
  }
}

type WebIntelProfileRow = {
  user_email: string;
  aggregated_profile: Record<string, unknown>;
  agencies?: unknown;
  agencies_source?: unknown;
};

/**
 * Build WebIntelUserProfile from aggregated profile
 */
function buildWebIntelProfile(
  aggregatedProfile: Record<string, unknown>
): WebIntelUserProfile {
  return {
    naics_codes: extractArray(aggregatedProfile.naics_codes),
    agencies: extractArray(aggregatedProfile.agencies),
    watched_companies: extractArray(aggregatedProfile.watched_companies),
    watched_contracts: extractArray(aggregatedProfile.watched_contracts),
    keywords: extractArray(aggregatedProfile.keywords),
  };
}

/**
 * Extract array from unknown value
 */
function extractArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }
  return [];
}

/**
 * Generate a hash for deduplication
 */
function generateDataHash(data: unknown): string {
  const str = JSON.stringify(data);
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(16);
}
