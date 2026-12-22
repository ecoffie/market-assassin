import { kv } from '@vercel/kv';
import { createHash } from 'crypto';
import { SupabaseClient } from '@supabase/supabase-js';
import { shouldEnforceAgencyFilter, type AgenciesProvenance } from '@/lib/profile/agencies-provenance';
import { isMissingAgenciesSourceColumn } from '@/lib/profile/agencies-write-guard';

const DEFAULT_PAGE_SIZE = 1000;
const DEFAULT_MAX_AUDIENCE = 20000;
const DEFAULT_COHORT_SIZE = 250;
const DEFAULT_STICKY_DAYS = 14;
const DEFAULT_COOLDOWN_DAYS = 21;
const DEFAULT_MAX_FALLBACK_PERCENT = 15;

const CONFIG_KEY = 'briefings:rollout:config';
const ACTIVE_COHORT_KEY = 'briefings:rollout:active-cohort';

const INTERNAL_BRIEFING_EMAILS = new Set([
  'evankoffdev@gmail.com',
  'kashif6331@gmail.com',
  'usamashraf2@gmail.com',
]);

// Pursuit Brief is RETIRED (2026-10-03). It is not a program type and never gates rotation:
// a retired feature must not block a cohort from completing.
export type BriefingProgramType = 'daily_brief' | 'weekly_deep_dive';

export type BriefingRolloutMode = 'beta_all' | 'rollout';

type AudienceSource = 'notification_settings' | 'smart_profile';

interface NotificationSettingsRow {
  user_email: string | null;
  naics_codes: string[] | null;
  psc_codes: string[] | null;
  keywords: string[] | null;
  agencies: string[] | null;
  agencies_source?: AgenciesProvenance | string | null;
  location_states: string[] | null;
  briefings_enabled?: boolean | null;
  business_type?: string | null;
  business_description?: string | null;
  timezone?: string | null;
  sms_enabled?: boolean | null;
  phone_number?: string | null;
  aggregated_profile?: {
    naics_codes?: string[];
    psc_codes?: string[];
    keywords?: string[];
    agencies?: string[];
  } | null;
}

interface SmartProfileRow {
  email: string | null;
  naics_codes: string[] | null;
  agencies: string[] | null;
  timezone?: string | null;
}

interface BriefingEntitlementRow {
  email: string | null;
  briefings_access?: string | null;
  briefings_expiry?: string | null;
  classification_version?: number | null;
}

export interface BriefingAudienceUser {
  email: string;
  naics_codes: string[];
  psc_codes: string[];
  keywords: string[];
  agencies: string[];
  agencies_source?: AgenciesProvenance | string | null;
  location_states: string[];
  business_type?: string;
  business_description?: string;
  timezone?: string;
  sms_enabled?: boolean;
  phone_number?: string;
  source: 'briefing_profile' | 'alert_settings';
  hasProfileData: boolean;
  usesFallback: boolean;
  hasPaidBriefingAccess?: boolean;
}

export interface BriefingRolloutConfig {
  mode: BriefingRolloutMode;
  cohortSize: number;
  stickyDays: number;
  cooldownDays: number;
  maxFallbackPercent: number;
  includeSmartProfiles: boolean;
  requiredDailyBriefs: number;
  requiredWeeklyDeepDives: number;
  updatedAt: string;
}

export interface BriefingRolloutCohort {
  id: string;
  createdAt: string;
  eligibleToRotateAt: string;
  expiresAt?: string;
  memberEmails: string[];
  profileReadyCount: number;
  fallbackCount: number;
}

export interface BriefingCohortMemberProgress {
  email: string;
  dailyBriefsSent: number;
  weeklyDeepDivesSent: number;
  lastDailyBriefAt?: string;
  lastWeeklyDeepDiveAt?: string;
  complete: boolean;
}

export interface BriefingCohortProgressSummary {
  readyToRotate: boolean;
  eligibleToRotateAt: string;
  minimumDurationMet: boolean;
  membersComplete: number;
  membersRemaining: number;
  requirements: {
    dailyBriefs: number;
    weeklyDeepDives: number;
  };
  remainingByType: {
    dailyBriefs: number;
    weeklyDeepDives: number;
  };
  incompleteMembersSample: BriefingCohortMemberProgress[];
}

export interface BriefingAudienceResolution {
  users: BriefingAudienceUser[];
  config: BriefingRolloutConfig;
  activeCohort: BriefingRolloutCohort | null;
  cohortProgress: BriefingCohortProgressSummary | null;
  audienceSummary: {
    totalCandidates: number;
    profileReadyCandidates: number;
    fallbackCandidates: number;
    selectedUsers: number;
    selectedProfileReady: number;
    selectedFallback: number;
    /** Briefings-enabled users the classification gate dropped (reporting only). */
    droppedByClassification?: number;
  };
}

function toIsoDay(daysFromNow: number): string {
  const date = new Date();
  date.setDate(date.getDate() + daysFromNow);
  return date.toISOString();
}

function getAssignmentKey(email: string): string {
  return `briefings:rollout:last-assigned:${email.toLowerCase()}`;
}

function getProgressKey(cohortId: string, email: string): string {
  return `briefings:rollout:cohort:${cohortId}:member:${email.toLowerCase()}:progress`;
}

function normalizeArray(values: string[] | null | undefined): string[] {
  return Array.isArray(values)
    ? values.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    : [];
}

/**
 * The briefings_access values that actually entitle an account to delivery.
 *
 * Exported because this rule has to be applied in TWO places that must never
 * disagree: the send path (resolveBriefingAudience, below) and the monitor that
 * reports who is entitled-but-silent (briefings/entitlement-gap.ts). When the
 * monitor re-implemented "entitled" without this, it proposed a fix — flip
 * briefings_enabled — that delivered ZERO briefings, because every account it
 * named was blocked by THIS gate instead. Import it; do not re-derive it.
 */
export const BRIEFING_ENTITLED_ACCESS = new Set([
  'lifetime',
  '1_year',
  '6_month',
  'subscription',
  'beta_preview',
]);

/**
 * True when a customer_classifications row currently entitles delivery.
 *
 * NOTE the expiry semantics, which are easy to get backwards: a NULL
 * briefings_expiry means "never expires", NOT "expired". Only a non-null
 * timestamp in the past disqualifies.
 */
export function isBriefingEntitled(
  row: { email?: string | null; briefings_access?: string | null; briefings_expiry?: string | null },
  now: number = Date.now(),
): boolean {
  const email = row.email?.toLowerCase().trim() || '';
  // Internal users stay entitled even when explicitly marked 'excluded'.
  if (row.briefings_access === 'excluded' && email && isInternalBriefingRecipient(email)) return true;
  if (!BRIEFING_ENTITLED_ACCESS.has(row.briefings_access || '')) return false;
  if (row.briefings_expiry && new Date(row.briefings_expiry).getTime() <= now) return false;
  return true;
}

/** Synthetic Coach-Mode workspace addresses ({workspaceId}@clients.getmindy.ai, see
 *  mindy/coach-provision.ts). They key workspace rows; they are never a customer inbox. */
const COACH_WORKSPACE_EMAIL_SUFFIX = '@clients.getmindy.ai';

export function isCoachWorkspaceEmail(email: string): boolean {
  return email.toLowerCase().trim().endsWith(COACH_WORKSPACE_EMAIL_SUFFIX);
}

/** Non-reversible short tag for logs: never put a raw customer email in a log line. */
export function redactEmailForLog(email: string): string {
  // No domain either: a small company's domain alone identifies the customer.
  const normalized = email.toLowerCase().trim();
  return `sha256:${createHash('sha256').update(normalized).digest('hex').slice(0, 10)}`;
}

/**
 * Why a briefings-enabled user was dropped by the classification gate.
 * REPORTING ONLY: this never decides who is sent to. The decision is
 * isBriefingEntitled(); this function calls the same predicate and only
 * explains the "false" answers.
 */
export interface ClassificationDropReport {
  /** Every enabled email the gate dropped, coach workspaces included. */
  droppedByClassification: number;
  /** No customer_classifications row at all. */
  noRow: number;
  /** A row exists but its briefings_access does not entitle delivery, keyed by access value. */
  notEntitling: Record<string, number>;
  /** An entitling briefings_access whose briefings_expiry has passed. */
  expired: number;
  /** Dropped synthetic Coach-Mode workspace addresses, counted apart from the three buckets above. */
  coachWorkspace: number;
  /** Up to `sampleSize` redacted examples per reason (never raw emails). */
  samples: Record<string, string[]>;
}

export function classifyBriefingClassificationDrops(
  enabledEmails: Iterable<string>,
  classificationRows: ReadonlyArray<{ email?: string | null; briefings_access?: string | null; briefings_expiry?: string | null }>,
  now: number = Date.now(),
  sampleSize = 3,
): ClassificationDropReport {
  const rowsByEmail = new Map<string, Array<(typeof classificationRows)[number]>>();
  for (const row of classificationRows) {
    const email = row.email?.toLowerCase().trim();
    if (!email) continue;
    const list = rowsByEmail.get(email) || [];
    list.push(row);
    rowsByEmail.set(email, list);
  }

  const report: ClassificationDropReport = {
    droppedByClassification: 0,
    noRow: 0,
    notEntitling: {},
    expired: 0,
    coachWorkspace: 0,
    samples: {},
  };
  const addSample = (reason: string, email: string) => {
    const list = report.samples[reason] || (report.samples[reason] = []);
    if (list.length < sampleSize) list.push(redactEmailForLog(email));
  };

  const seen = new Set<string>();
  for (const raw of enabledEmails) {
    const email = raw?.toLowerCase().trim();
    if (!email || seen.has(email)) continue;
    seen.add(email);

    const rows = rowsByEmail.get(email) || [];
    // Same predicate, same "any row entitles" rule as fetchBriefingEntitlements.
    if (rows.some(row => isBriefingEntitled(row, now))) continue;

    report.droppedByClassification += 1;
    if (isCoachWorkspaceEmail(email)) {
      report.coachWorkspace += 1;
      addSample('coach_workspace', email);
      continue;
    }
    if (rows.length === 0) {
      report.noRow += 1;
      addSample('no_row', email);
      continue;
    }
    // An entitling access that failed the predicate can only have failed on expiry.
    if (rows.some(row => BRIEFING_ENTITLED_ACCESS.has(row.briefings_access || ''))) {
      report.expired += 1;
      addSample('expired', email);
      continue;
    }
    const access = rows[0].briefings_access || 'null';
    report.notEntitling[access] = (report.notEntitling[access] || 0) + 1;
    addSample(`not_entitling:${access}`, email);
  }

  return report;
}

function isInternalBriefingRecipient(email: string): boolean {
  const domain = email.split('@')[1] || '';
  return domain === 'govcongiants.com'
    || domain === 'govcongiants.com'
    || INTERNAL_BRIEFING_EMAILS.has(email);
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => Promise<T[] | null | undefined>,
  maxRows = DEFAULT_MAX_AUDIENCE
): Promise<T[]> {
  const rows: T[] = [];

  for (let from = 0; from < maxRows; from += DEFAULT_PAGE_SIZE) {
    const page = await fetchPage(from, from + DEFAULT_PAGE_SIZE - 1);
    if (!page || page.length === 0) break;
    rows.push(...page);
    if (page.length < DEFAULT_PAGE_SIZE) break;
  }

  return rows;
}

async function fetchNotificationSettings(supabase: SupabaseClient): Promise<NotificationSettingsRow[]> {
  return fetchAllRows(async (from, to) => {
    // Note: psc_codes column removed from query - column doesn't exist in production yet
    // Users can still get PSC codes via NAICS crosswalk (see psc-crosswalk.ts)
    const { data, error } = await supabase
      .from('user_notification_settings')
      .select('user_email, naics_codes, keywords, agencies, agencies_source, location_states, business_type, timezone, sms_enabled, phone_number, aggregated_profile, briefings_enabled')
      .eq('is_active', true)
      .eq('briefings_enabled', true)
      .order('user_email')
      .range(from, to);

    if (error) {
      // Column-guard: if agencies_source migration has not been applied yet, retry the
      // FULL query without agencies_source (never fall back to the minimal query that
      // omits keywords/agencies).
      if (isMissingAgenciesSourceColumn(error)) {
        const { data: noSourceData, error: noSourceError } = await supabase
          .from('user_notification_settings')
          .select('user_email, naics_codes, keywords, agencies, location_states, business_type, timezone, sms_enabled, phone_number, aggregated_profile, briefings_enabled')
          .eq('is_active', true)
          .eq('briefings_enabled', true)
          .order('user_email')
          .range(from, to);
        if (!noSourceError) return (noSourceData || []) as NotificationSettingsRow[];
        if (!noSourceError.message.includes('does not exist')) throw noSourceError;
      }
      // Handle missing column gracefully
      if (error.message.includes('does not exist')) {
        console.warn('[rollout] Column missing in user_notification_settings, using minimal query');
        const { data: fallbackData, error: fallbackError } = await supabase
          .from('user_notification_settings')
          .select('user_email, naics_codes, business_type, timezone, sms_enabled, phone_number, briefings_enabled')
          .eq('is_active', true)
          .eq('briefings_enabled', true)
          .order('user_email')
          .range(from, to);
        if (fallbackError) throw fallbackError;
        return (fallbackData || []) as NotificationSettingsRow[];
      }
      throw error;
    }
    return (data || []) as NotificationSettingsRow[];
  });
}

// smart_user_profiles was dropped; this always returned empty via the
// missing-table guard. Kept as a no-op so the audience-merge call site is
// unchanged, but no longer issues the (PGRST205-erroring) query.
async function fetchSmartProfiles(_supabase: SupabaseClient): Promise<SmartProfileRow[]> {
  return [];
}

async function fetchBriefingEntitlements(
  supabase: SupabaseClient
): Promise<{ entitled: Set<string>; rows: BriefingEntitlementRow[]; now: number }> {
  const rows = await fetchAllRows(async (from, to) => {
    const { data, error } = await supabase
      .from('customer_classifications')
      .select('email, briefings_access, briefings_expiry, classification_version')
      .order('email')
      .range(from, to);

    if (error) {
      if (error.message.includes('Could not find the table') || error.message.includes('schema cache')) {
        return [];
      }
      throw error;
    }

    return (data || []) as BriefingEntitlementRow[];
  });

  const entitled = new Set<string>();
  const now = Date.now();
  // NOTE: Removed classification_version filtering (May 15, 2026)
  // The version system was causing orphan users when new classification batches ran.
  // Now we trust briefings_access values regardless of which batch set them.
  for (const row of rows) {
    const email = row.email?.toLowerCase().trim();
    if (!email) continue;
    // Single source of truth, shared with the entitlement-gap monitor.
    if (isBriefingEntitled(row, now)) entitled.add(email);
  }

  return { entitled, rows, now };
}

function buildCandidate(
  existing: BriefingAudienceUser | undefined,
  next: {
    email: string;
    naics_codes: string[];
    psc_codes: string[];
    keywords: string[];
    agencies: string[];
    agencies_source?: AgenciesProvenance | string | null;
    location_states: string[];
    timezone?: string;
    sms_enabled?: boolean;
    phone_number?: string;
    business_type?: string;
    business_description?: string;
    source: AudienceSource;
  }
): BriefingAudienceUser {
  const mergedNaics = Array.from(new Set([...(existing?.naics_codes || []), ...next.naics_codes]));
  const mergedPsc = Array.from(new Set([...(existing?.psc_codes || []), ...next.psc_codes]));
  const mergedKeywords = Array.from(new Set([...(existing?.keywords || []), ...next.keywords]));
  const nextIsConfirmed = shouldEnforceAgencyFilter(next.agencies_source);
  const existingIsConfirmed = shouldEnforceAgencyFilter(existing?.agencies_source);
  const mergedAgencies = nextIsConfirmed
    ? Array.from(new Set(next.agencies))
    : existingIsConfirmed
      ? Array.from(new Set(existing?.agencies || []))
      : Array.from(new Set([...(existing?.agencies || []), ...next.agencies]));
  const mergedAgenciesSource = nextIsConfirmed
    ? (next.agencies_source ?? null)
    : existingIsConfirmed
      ? (existing?.agencies_source ?? null)
      : (next.agencies_source ?? existing?.agencies_source ?? null);
  const mergedLocationStates = Array.from(new Set([...(existing?.location_states || []), ...next.location_states]));
  const hasProfileData = mergedNaics.length > 0 || mergedAgencies.length > 0 || mergedPsc.length > 0 || mergedKeywords.length > 0;

  return {
    email: next.email,
    naics_codes: mergedNaics,
    psc_codes: mergedPsc,
    keywords: mergedKeywords,
    agencies: mergedAgencies,
    agencies_source: mergedAgenciesSource,
    location_states: mergedLocationStates,
    business_type: next.business_type || existing?.business_type,
    business_description: next.business_description || existing?.business_description,
    timezone: next.timezone || existing?.timezone,
    sms_enabled: next.sms_enabled ?? existing?.sms_enabled,
    phone_number: next.phone_number ?? existing?.phone_number,
    source: next.source === 'notification_settings' ? 'briefing_profile' : 'alert_settings',
    hasProfileData,
    usesFallback: !hasProfileData,
  };
}

export async function fetchBriefingAudienceCandidates(
  supabase: SupabaseClient,
  options?: { includeSmartProfiles?: boolean }
): Promise<BriefingAudienceUser[]> {
  return (await fetchBriefingAudienceCandidatesWithDrops(supabase, options)).candidates;
}

/**
 * Same audience as fetchBriefingAudienceCandidates, plus an account of who the
 * classification gate dropped. Before this the drop was a bare .filter() with no
 * counter and no log, so "enabled but never sent" was invisible from the sender.
 * The report is computed alongside the filter and never feeds back into it.
 */
export async function fetchBriefingAudienceCandidatesWithDrops(
  supabase: SupabaseClient,
  options?: { includeSmartProfiles?: boolean }
): Promise<{ candidates: BriefingAudienceUser[]; drops: ClassificationDropReport }> {
  const includeSmartProfiles = options?.includeSmartProfiles ?? true;
  const usersByEmail = new Map<string, BriefingAudienceUser>();
  const { entitled: entitledEmails, rows: classificationRows, now } = await fetchBriefingEntitlements(supabase);

  const notificationSettings = await fetchNotificationSettings(supabase);
  for (const row of notificationSettings) {
    const email = row.user_email?.toLowerCase().trim();
    if (!email) continue;

    const aggregatedNaics = normalizeArray(row.aggregated_profile?.naics_codes);
    const aggregatedPsc = normalizeArray(row.aggregated_profile?.psc_codes);
    const aggregatedKeywords = normalizeArray(row.aggregated_profile?.keywords);
    const aggregatedAgencies = normalizeArray(row.aggregated_profile?.agencies);
    const rowAgencies = normalizeArray(row.agencies);
    const isConfirmedAgencies = shouldEnforceAgencyFilter(row.agencies_source);
    const candidate = buildCandidate(usersByEmail.get(email), {
      email,
      naics_codes: Array.from(new Set([...normalizeArray(row.naics_codes), ...aggregatedNaics])),
      psc_codes: Array.from(new Set([...normalizeArray(row.psc_codes), ...aggregatedPsc])),
      keywords: Array.from(new Set([...normalizeArray(row.keywords), ...aggregatedKeywords])),
      // For user_confirmed profiles, never union inferred aggregated_profile.agencies
      // into the hard boundary — e.g. an HHS-only customer must not admit DoD.
      agencies: isConfirmedAgencies
        ? Array.from(new Set(rowAgencies))
        : Array.from(new Set([...rowAgencies, ...aggregatedAgencies])),
      agencies_source: row.agencies_source ?? null,
      location_states: normalizeArray(row.location_states),
      business_type: row.business_type || undefined,
      business_description: row.business_description || undefined,
      timezone: row.timezone || undefined,
      sms_enabled: Boolean(row.sms_enabled),
      phone_number: row.phone_number || undefined,
      source: 'notification_settings',
    });
    usersByEmail.set(email, candidate);
  }

  if (includeSmartProfiles) {
    const smartProfiles = await fetchSmartProfiles(supabase);
    for (const row of smartProfiles) {
      const email = row.email?.toLowerCase().trim();
      if (!email) continue;

      const candidate = buildCandidate(usersByEmail.get(email), {
        email,
        naics_codes: normalizeArray(row.naics_codes),
        psc_codes: [], // Smart profiles don't have PSC codes yet
        keywords: [], // Smart profiles don't have keywords yet
        agencies: normalizeArray(row.agencies),
        location_states: [], // Smart profiles don't have location_states yet
        timezone: row.timezone || undefined,
        source: 'smart_profile',
      });
      usersByEmail.set(email, candidate);
    }
  }

  const candidates = Array.from(usersByEmail.values())
    .filter(user => entitledEmails.has(user.email))
    .map(user => ({
      ...user,
      hasPaidBriefingAccess: true,
    }))
    .sort((a, b) => a.email.localeCompare(b.email));

  const drops = classifyBriefingClassificationDrops(usersByEmail.keys(), classificationRows, now);
  if (drops.droppedByClassification > 0) {
    console.warn(
      `[rollout] droppedByClassification=${drops.droppedByClassification} of ${usersByEmail.size} briefings-enabled ` +
      `(no_row=${drops.noRow}, expired=${drops.expired}, not_entitling=${JSON.stringify(drops.notEntitling)}, ` +
      `coach_workspace=${drops.coachWorkspace}) samples=${JSON.stringify(drops.samples)}`
    );
  }

  return { candidates, drops };
}

export async function getBriefingRolloutConfig(): Promise<BriefingRolloutConfig> {
  const stored = await kv.get<Partial<BriefingRolloutConfig>>(CONFIG_KEY);

  return {
    mode: stored?.mode === 'rollout' ? 'rollout' : 'beta_all',
    cohortSize: clampNumber(stored?.cohortSize || DEFAULT_COHORT_SIZE, 25, 2000),
    stickyDays: clampNumber(stored?.stickyDays || DEFAULT_STICKY_DAYS, 14, 30),
    cooldownDays: clampNumber(stored?.cooldownDays || DEFAULT_COOLDOWN_DAYS, 1, 90),
    maxFallbackPercent: clampNumber(stored?.maxFallbackPercent || DEFAULT_MAX_FALLBACK_PERCENT, 0, 100),
    includeSmartProfiles: stored?.includeSmartProfiles ?? true,
    requiredDailyBriefs: clampNumber(stored?.requiredDailyBriefs || 2, 1, 14),
    requiredWeeklyDeepDives: clampNumber(stored?.requiredWeeklyDeepDives || 2, 1, 8),
    updatedAt: stored?.updatedAt || new Date().toISOString(),
  };
}

export async function saveBriefingRolloutConfig(
  partial: Partial<BriefingRolloutConfig>
): Promise<BriefingRolloutConfig> {
  const current = await getBriefingRolloutConfig();
  // Drop any legacy requiredPursuitBriefs a caller still sends, so it is never re-persisted.
  const { requiredPursuitBriefs: _retired, ...rest } = partial as Partial<BriefingRolloutConfig> & { requiredPursuitBriefs?: unknown };
  void _retired;
  const next: BriefingRolloutConfig = {
    ...current,
    ...rest,
    cohortSize: clampNumber(partial.cohortSize ?? current.cohortSize, 25, 2000),
    stickyDays: clampNumber(partial.stickyDays ?? current.stickyDays, 14, 30),
    cooldownDays: clampNumber(partial.cooldownDays ?? current.cooldownDays, 1, 90),
    maxFallbackPercent: clampNumber(partial.maxFallbackPercent ?? current.maxFallbackPercent, 0, 100),
    requiredDailyBriefs: clampNumber(partial.requiredDailyBriefs ?? current.requiredDailyBriefs, 1, 14),
    requiredWeeklyDeepDives: clampNumber(partial.requiredWeeklyDeepDives ?? current.requiredWeeklyDeepDives, 1, 8),
    updatedAt: new Date().toISOString(),
  };

  await kv.set(CONFIG_KEY, next);
  return next;
}

export async function clearActiveBriefingCohort(): Promise<void> {
  await kv.del(ACTIVE_COHORT_KEY);
}

async function getActiveCohort(): Promise<BriefingRolloutCohort | null> {
  const cohort = await kv.get<BriefingRolloutCohort>(ACTIVE_COHORT_KEY);
  if (!cohort) return null;

  return {
    ...cohort,
    eligibleToRotateAt: cohort.eligibleToRotateAt || cohort.expiresAt || cohort.createdAt,
  };
}

export function isMemberComplete(
  progress: Omit<BriefingCohortMemberProgress, 'email' | 'complete'>,
  config: BriefingRolloutConfig
): boolean {
  return (
    progress.dailyBriefsSent >= config.requiredDailyBriefs &&
    progress.weeklyDeepDivesSent >= config.requiredWeeklyDeepDives
  );
}

async function getCohortProgressSummary(
  cohort: BriefingRolloutCohort | null,
  config: BriefingRolloutConfig
): Promise<BriefingCohortProgressSummary | null> {
  if (!cohort) return null;

  const keys = cohort.memberEmails.map(email => getProgressKey(cohort.id, email));
  const rows = keys.length > 0
    ? await kv.mget<Partial<BriefingCohortMemberProgress>[]>(...keys)
    : [];

  const members: BriefingCohortMemberProgress[] = cohort.memberEmails.map((email, index) => {
    const row = rows[index] || {};
    const base = {
      dailyBriefsSent: typeof row?.dailyBriefsSent === 'number' ? row.dailyBriefsSent : 0,
      weeklyDeepDivesSent: typeof row?.weeklyDeepDivesSent === 'number' ? row.weeklyDeepDivesSent : 0,
      lastDailyBriefAt: row?.lastDailyBriefAt,
      lastWeeklyDeepDiveAt: row?.lastWeeklyDeepDiveAt,
    };

    return {
      email,
      ...base,
      complete: isMemberComplete(base, config),
    };
  });

  const minimumDurationMet = new Date(cohort.eligibleToRotateAt).getTime() <= Date.now();
  const membersComplete = members.filter(member => member.complete).length;
  const remainingByType = members.reduce(
    (acc, member) => {
      if (member.dailyBriefsSent < config.requiredDailyBriefs) acc.dailyBriefs++;
      if (member.weeklyDeepDivesSent < config.requiredWeeklyDeepDives) acc.weeklyDeepDives++;
      return acc;
    },
    { dailyBriefs: 0, weeklyDeepDives: 0 }
  );

  return {
    readyToRotate: minimumDurationMet && membersComplete === cohort.memberEmails.length,
    eligibleToRotateAt: cohort.eligibleToRotateAt,
    minimumDurationMet,
    membersComplete,
    membersRemaining: cohort.memberEmails.length - membersComplete,
    requirements: {
      dailyBriefs: config.requiredDailyBriefs,
      weeklyDeepDives: config.requiredWeeklyDeepDives,
    },
    remainingByType,
    incompleteMembersSample: members.filter(member => !member.complete).slice(0, 25),
  };
}

export async function recordBriefingProgramDelivery(
  cohortId: string | null,
  email: string,
  type: BriefingProgramType
): Promise<void> {
  if (!cohortId) return;

  const key = getProgressKey(cohortId, email);
  const existing = await kv.get<Partial<BriefingCohortMemberProgress>>(key);
  const now = new Date().toISOString();
  const next = {
    dailyBriefsSent: existing?.dailyBriefsSent || 0,
    weeklyDeepDivesSent: existing?.weeklyDeepDivesSent || 0,
    lastDailyBriefAt: existing?.lastDailyBriefAt,
    lastWeeklyDeepDiveAt: existing?.lastWeeklyDeepDiveAt,
  };

  if (type === 'daily_brief') {
    next.dailyBriefsSent += 1;
    next.lastDailyBriefAt = now;
  } else if (type === 'weekly_deep_dive') {
    next.weeklyDeepDivesSent += 1;
    next.lastWeeklyDeepDiveAt = now;
  }

  await kv.set(key, next, { ex: 60 * 60 * 24 * 120 });
}

function scoreCandidate(candidate: BriefingAudienceUser): number {
  let score = candidate.naics_codes.length > 0 ? 200 : 0;
  score += candidate.hasProfileData ? 100 : 0;
  if (candidate.hasPaidBriefingAccess) score += 1000;
  if (candidate.source === 'briefing_profile') score += 25;
  if (!candidate.usesFallback) score += 25;
  return score;
}

async function buildNewCohort(
  candidates: BriefingAudienceUser[],
  config: BriefingRolloutConfig
): Promise<BriefingRolloutCohort> {
  const now = new Date();
  const rolloutCandidates = candidates.filter(candidate => candidate.naics_codes.length > 0);
  const profiled: BriefingAudienceUser[] = [];
  const fallback: BriefingAudienceUser[] = [];
  const assignmentKeys = rolloutCandidates.map(candidate => getAssignmentKey(candidate.email));
  const existingAssignments = assignmentKeys.length > 0
    ? await kv.mget<string[]>(...assignmentKeys)
    : [];
  const recentlyAssigned = new Set<string>();

  for (let index = 0; index < rolloutCandidates.length; index++) {
    if (existingAssignments[index]) {
      recentlyAssigned.add(rolloutCandidates[index].email);
    }
  }

  for (const candidate of rolloutCandidates.sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || a.email.localeCompare(b.email))) {
    if (recentlyAssigned.has(candidate.email)) continue;

    if (candidate.hasProfileData) {
      profiled.push(candidate);
    } else {
      fallback.push(candidate);
    }
  }

  const maxFallback = Math.floor(config.cohortSize * (config.maxFallbackPercent / 100));
  const selected: BriefingAudienceUser[] = [];

  for (const candidate of profiled) {
    if (selected.length >= config.cohortSize) break;
    selected.push(candidate);
  }

  let fallbackIncluded = 0;
  for (const candidate of fallback) {
    if (selected.length >= config.cohortSize) break;
    if (fallbackIncluded >= maxFallback && selected.length >= Math.min(profiled.length, config.cohortSize)) {
      continue;
    }
    selected.push(candidate);
    fallbackIncluded++;
  }

  if (selected.length < config.cohortSize) {
    const remainder = fallback.filter(candidate => !selected.some(selectedCandidate => selectedCandidate.email === candidate.email));
    for (const candidate of remainder) {
      if (selected.length >= config.cohortSize) break;
      selected.push(candidate);
      fallbackIncluded++;
    }
  }

  const cohort: BriefingRolloutCohort = {
    id: `cohort-${now.toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: now.toISOString(),
    eligibleToRotateAt: toIsoDay(config.stickyDays),
    memberEmails: selected.map(candidate => candidate.email),
    profileReadyCount: selected.filter(candidate => candidate.hasProfileData).length,
    fallbackCount: selected.filter(candidate => candidate.usesFallback).length,
  };

  await kv.set(ACTIVE_COHORT_KEY, cohort, { ex: 60 * 60 * 24 * 120 });
  for (const email of cohort.memberEmails) {
    await kv.set(getAssignmentKey(email), now.toISOString(), { ex: config.cooldownDays * 24 * 60 * 60 });
  }

  return cohort;
}

export async function resolveBriefingAudience(
  supabase: SupabaseClient
): Promise<BriefingAudienceResolution> {
  const config = await getBriefingRolloutConfig();
  const { candidates, drops } = await fetchBriefingAudienceCandidatesWithDrops(supabase, {
    includeSmartProfiles: config.includeSmartProfiles,
  });

  const profileReadyCandidates = candidates.filter(candidate => candidate.hasProfileData).length;
  const fallbackCandidates = candidates.length - profileReadyCandidates;

  if (config.mode === 'beta_all') {
    return {
      users: candidates,
      config,
      activeCohort: null,
      cohortProgress: null,
      audienceSummary: {
        totalCandidates: candidates.length,
        profileReadyCandidates,
        fallbackCandidates,
        selectedUsers: candidates.length,
        selectedProfileReady: profileReadyCandidates,
        selectedFallback: fallbackCandidates,
        droppedByClassification: drops.droppedByClassification,
      },
    };
  }

  const activeCohort = await getActiveCohort();
  const cohort = activeCohort || await buildNewCohort(candidates, config);
  const cohortProgress = await getCohortProgressSummary(cohort, config);
  const candidateMap = new Map(candidates.map(candidate => [candidate.email, candidate]));
  const selectedUsers = cohort.memberEmails
    .map(email => candidateMap.get(email))
    .filter((candidate): candidate is BriefingAudienceUser => Boolean(candidate));
  const entitledUsers = candidates.filter(candidate => candidate.hasPaidBriefingAccess);
  const selectedByEmail = new Map(selectedUsers.map(user => [user.email, user]));
  for (const user of entitledUsers) {
    selectedByEmail.set(user.email, user);
  }
  const finalUsers = Array.from(selectedByEmail.values())
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || a.email.localeCompare(b.email));

  return {
    users: finalUsers,
    config,
    activeCohort: cohort,
    cohortProgress,
    audienceSummary: {
      totalCandidates: candidates.length,
      profileReadyCandidates,
      fallbackCandidates,
      selectedUsers: finalUsers.length,
      selectedProfileReady: finalUsers.filter(candidate => candidate.hasProfileData).length,
      selectedFallback: finalUsers.filter(candidate => candidate.usesFallback).length,
      droppedByClassification: drops.droppedByClassification,
    },
  };
}

export async function previewBriefingRollout(
  supabase: SupabaseClient
): Promise<BriefingAudienceResolution & { recommendedCohort: BriefingAudienceUser[] }> {
  const resolution = await resolveBriefingAudience(supabase);
  const candidates = await fetchBriefingAudienceCandidates(supabase, {
    includeSmartProfiles: resolution.config.includeSmartProfiles,
  });

  const activeEmails = new Set(resolution.activeCohort?.memberEmails || []);
  const recommendedCohort = candidates
    .filter(candidate => !activeEmails.has(candidate.email))
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || a.email.localeCompare(b.email))
    .slice(0, resolution.config.cohortSize);

  return {
    ...resolution,
    recommendedCohort,
  };
}
