import { NextRequest, NextResponse } from 'next/server';
import { readPrivateAccountRegistries } from '@/lib/mindy/private-account-registries';
import { internalTestEmails } from '@/lib/mindy/campaign-exclusions';
import { runWithOneRetry } from '@/lib/health/retry-once';
import { recordCriticalUnknown } from '@/lib/health/critical-unknown';
import { hasValidCronSecret } from '@/lib/cron/cron-request-auth';
import { FEATURES } from '@/app/api/admin/feature-usage/route';
import { checkRelations, checkClassifier } from '@/lib/integrity/runtime';
import { createClient } from '@supabase/supabase-js';
import { sendOpsAlert } from '@/lib/ops-alert';
import { SYNTHETIC_HEALTH_EMAIL_RE, syntheticHealthCheckEmail } from '@/lib/email/reserved-domains';

const BASE_URL = 'https://getmindy.ai';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

// Health-check signup flows send a REAL welcome email. Historically they used
// synthetic `healthcheck-*@test.govcongiants.com` addresses, which don't exist →
// every run generated a delivery_delayed/bounce event (noise in the deliverability
// monitor + a small sending-reputation drag). Point them at a real, MONITORED
// mailbox so the send actually DELIVERS — a genuine end-to-end email-delivery check.
// MUST be a real USER mailbox that receives external mail (NOT an alias/group — a
// seed@ alias HARD-BOUNCED external Resend/SES mail; and NOT plus-addressing on a
// Workspace alias, which Google rejected). eric@getmindy.ai is a confirmed real
// receiver (the DMARC contact). Override via env if it moves.
const HEALTH_CHECK_SEED_EMAIL = process.env.HEALTH_CHECK_SEED_EMAIL || 'eric@getmindy.ai';
function seedEmail(_tag: string): string {
  // Plain address, no +tag: uniqueness isn't needed (each event has its own row id
  // + timestamp), and +tag risks a bounce on mailboxes that don't honor it.
  return HEALTH_CHECK_SEED_EMAIL;
}

/** Delete what a synthetic health-check signup created. Only ever touches the exact synthetic address shape. */
async function cleanupSyntheticSignup(email: string): Promise<void> {
  if (!SYNTHETIC_HEALTH_EMAIL_RE.test(email)) return;
  for (const table of ['user_notification_settings', 'user_business_profiles', 'signup_events']) {
    const { error } = await getSupabase().from(table).delete({ count: 'exact' }).eq('user_email', email);
    if (error) console.warn(`[Health Check] cleanup ${table} failed for synthetic signup: ${error.message}`);
  }
}

/** Stated in every report (Reviewer B S3): a green run does not prove these. */
const COVERAGE_GAPS = [
  'Real email delivery is not exercised: the signup check uses a reserved test domain (example.com) and sends no mail.',
];

// Lazy init Supabase
function getSupabase() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

interface TestResult {
  name: string;
  category: string;
  passed: boolean;
  message: string;
  responseTime?: number;
  details?: string;
  /** Too little data to judge: shown as UNKNOWN, never counted as a failure. */
  unknown?: boolean;
}

interface HealthCheckReport {
  timestamp: string;
  environment: string;
  totalTests: number;
  passed: number;
  failed: number;
  /** Checks with too little data to judge (not passes, not failures). */
  unknown: number;
  /** What this health check does NOT exercise, stated in every report so a green run is not over-read. */
  coverageGaps: string[];
  passRate: string;
  results: TestResult[];
  criticalFailures: TestResult[];
}

function getNextMondayDate(): string {
  const today = new Date();
  const dayOfWeek = today.getUTCDay(); // 0 = Sunday, 1 = Monday
  const daysToMonday = dayOfWeek === 1 ? 0 : dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  today.setUTCDate(today.getUTCDate() + daysToMonday);
  return today.toISOString().split('T')[0];
}

function getNextSaturdayDate(): string {
  const today = new Date();
  const dayOfWeek = today.getUTCDay(); // 0 = Sunday, 6 = Saturday
  const daysToSaturday = dayOfWeek === 6 ? 0 : (6 - dayOfWeek + 7) % 7;
  today.setUTCDate(today.getUTCDate() + daysToSaturday);
  return today.toISOString().split('T')[0];
}

async function runTest(
  name: string,
  category: string,
  testFn: () => Promise<{ passed: boolean; message: string; details?: string; unknown?: boolean }>,
  retry = true,
): Promise<TestResult> {
  const start = Date.now();
  // One retry before a failure pages; checks that send email pass retry=false (see runWithOneRetry).
  const result = await runWithOneRetry(testFn, { retry });
  return {
    name,
    category,
    passed: result.passed,
    message: result.message,
    details: result.details,
    responseTime: Date.now() - start,
    ...(result.unknown ? { unknown: true } : {}),
  };
}

// ============================================================
// TEST DEFINITIONS
// ============================================================

export const tests = [
  // CRITICAL: User-facing signup flows
  {
    name: 'Alerts Signup (Free)',
    category: 'Critical Flows',
    critical: true,
    sendsEmail: true, // creates a profile row per attempt: never retried (the synthetic address gets no mail)
    fn: async () => {
      // A NEW synthetic address each run: a fixed one already has a profile after the first run, so an anonymous
      // signup correctly answers "already has a Mindy profile" and the check failed for the wrong reason. The address
      // is on example.com (RFC 2606): sendEmail refuses reserved domains, so no real mail is sent. The row is
      // deleted afterwards. (End-to-end delivery is no longer exercised by this check.)
      const email = syntheticHealthCheckEmail('signup');
      try {
        const res = await fetch(`${BASE_URL}/api/alerts/save-profile`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, naicsCodes: ['541511'], businessType: 'SDVOSB', source: 'free-signup' }),
        });
        const data = await res.json();
        return {
          passed: data.success === true,
          message: data.success ? 'Alert signup working (synthetic address, no mail sent)' : `Failed: ${data.error}`,
          details: JSON.stringify(data),
        };
      } finally {
        await cleanupSyntheticSignup(email);
      }
    },
  },
  {
    name: 'Profile API (GET)',
    category: 'Critical Flows',
    critical: true,
    fn: async () => {
      // Protected route (requires MI 2FA session). Unauthenticated probe SHOULD get
      // 401 — that's healthy (route exists + enforces auth). A 200 to anonymous would
      // be a security hole; a 5xx would be a real break.
      const res = await fetch(`${BASE_URL}/api/profile?email=test@example.com`);
      const authEnforced = res.status === 401 || res.status === 403;
      return {
        passed: res.ok || authEnforced,
        message: authEnforced
          ? `Auth enforced (${res.status}) — healthy`
          : res.ok ? 'Profile API responding' : `HTTP ${res.status}`,
      };
    },
  },
  {
    // Legacy /profile/setup was retired (301 → /app/onboarding). Check the REAL
    // onboarding page now. tasks/smart-profile-dead-table-findings.md.
    name: 'Onboarding Page',
    category: 'Critical Flows',
    critical: true,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/app/onboarding?email=test@example.com`);
      return {
        passed: res.status === 200,
        message: res.status === 200 ? 'Page loads' : `HTTP ${res.status}`,
      };
    },
  },

  // API Health
  {
    name: 'Homepage',
    category: 'Page Health',
    critical: false,
    fn: async () => {
      const res = await fetch(BASE_URL);
      return {
        passed: res.status === 200,
        message: res.status === 200 ? 'Homepage loads' : `HTTP ${res.status}`,
      };
    },
  },
  {
    name: 'Store Page',
    category: 'Page Health',
    critical: false,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/store`);
      return {
        passed: res.status === 200,
        message: res.status === 200 ? 'Store loads' : `HTTP ${res.status}`,
      };
    },
  },
  {
    name: 'Opportunity Hunter',
    category: 'Page Health',
    critical: false,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/opportunity-hunter`);
      return {
        passed: res.status === 200,
        message: res.status === 200 ? 'OH loads' : `HTTP ${res.status}`,
      };
    },
  },
  {
    name: 'Alerts Signup Page',
    category: 'Page Health',
    critical: true,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/alerts/signup`);
      return {
        passed: res.status === 200,
        message: res.status === 200 ? 'Alerts signup loads' : `HTTP ${res.status}`,
      };
    },
  },

  // Data APIs
  {
    name: 'USASpending API Proxy',
    category: 'Data APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/api/usaspending/find-agencies`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ naicsCode: '541511', limit: 3 }),
      });
      const data = await res.json();
      return {
        passed: res.ok && Array.isArray(data.agencies),
        message: res.ok ? `Found ${data.agencies?.length || 0} agencies` : `HTTP ${res.status}`,
      };
    },
  },
  {
    name: 'Pain Points API',
    category: 'Data APIs',
    critical: false,
    fn: async () => {
      // Protected route (requires MI 2FA session) — moved behind auth as a paid-tier
      // data feature. Unauthenticated probe SHOULD get 401 = healthy. Only a 5xx is
      // a real break.
      const res = await fetch(`${BASE_URL}/api/pain-points?agency=Department%20of%20Defense`);
      const authEnforced = res.status === 401 || res.status === 403;
      if (authEnforced) {
        return { passed: true, message: `Auth enforced (${res.status}) — healthy` };
      }
      const data = await res.json();
      return {
        passed: res.ok && (data.painPoints?.length > 0 || data.priorities?.length > 0),
        message: res.ok ? `${data.painPoints?.length || 0} pain points` : `HTTP ${res.status}`,
      };
    },
  },
  {
    name: 'Contractors API',
    category: 'Data APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/api/contractors?limit=3`);
      const data = await res.json();
      return {
        passed: res.ok && Array.isArray(data.contractors),
        message: res.ok ? `${data.contractors?.length || 0} contractors` : `HTTP ${res.status}`,
      };
    },
  },

  // Access Control
  {
    name: 'Content Generator Access Denied',
    category: 'Access Control',
    critical: false,
    fn: async () => {
      const res = await fetch(`${BASE_URL}/api/verify-content-generator`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'nonexistent-test@example.com' }),
      });
      const data = await res.json();
      return {
        passed: data.hasAccess === false,
        message: data.hasAccess === false ? 'Access correctly denied' : 'Should deny access',
      };
    },
  },

  // Lead Capture
  {
    name: 'Lead Capture API',
    category: 'Lead Capture',
    critical: true,
    sendsEmail: true, // emails a real mailbox: never retried
    fn: async () => {
      const res = await fetch(`${BASE_URL}/api/capture-lead`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: seedEmail('lead'),
          resourceId: 'ai-prompts', // Valid resource ID from FREE_RESOURCES
        }),
      });
      const data = await res.json();
      return {
        passed: data.success === true,
        message: data.success ? 'Lead captured' : data.error || 'Failed',
      };
    },
  },

  // SAM.gov API Health Checks
  {
    name: 'SAM Contract Awards API',
    category: 'SAM.gov APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(
        `${BASE_URL}/api/admin/test-sam-awards?password=${ADMIN_PASSWORD}&naics=541512`
      );
      const data = await res.json();
      return {
        passed: data.success === true,
        message: data.success
          ? `Awards API OK (${data.elapsedMs}ms)`
          : data.error || 'Failed',
        details: data.rateLimits ? `Rate limit: ${JSON.stringify(data.rateLimits)}` : undefined,
      };
    },
  },
  {
    name: 'SAM Entity API',
    category: 'SAM.gov APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(
        `${BASE_URL}/api/admin/test-sam-entity?password=${ADMIN_PASSWORD}&name=Booz`
      );
      const data = await res.json();
      return {
        passed: data.success === true,
        message: data.success
          ? `Entity API OK (${data.elapsedMs}ms)`
          : data.error || 'Failed',
        details: data.rateLimits ? `Rate limit: ${JSON.stringify(data.rateLimits)}` : undefined,
      };
    },
  },
  {
    name: 'SAM Subaward API',
    category: 'SAM.gov APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(
        `${BASE_URL}/api/admin/test-sam-subaward?password=${ADMIN_PASSWORD}&naics=541512`
      );
      const data = await res.json();
      return {
        passed: data.success === true,
        message: data.success
          ? `Subaward API OK (${data.elapsedMs}ms)`
          : data.error || 'Failed',
        details: data.rateLimits ? `Rate limit: ${JSON.stringify(data.rateLimits)}` : undefined,
      };
    },
  },
  {
    name: 'SAM Federal Hierarchy API',
    category: 'SAM.gov APIs',
    critical: false,
    fn: async () => {
      const res = await fetch(
        `${BASE_URL}/api/admin/test-sam-hierarchy?password=${ADMIN_PASSWORD}&mode=departments`
      );
      const data = await res.json();
      return {
        passed: data.success === true,
        message: data.success
          ? `Hierarchy API OK (${data.elapsedMs}ms)`
          : data.error || 'Failed',
        details: data.rateLimits ? `Rate limit: ${JSON.stringify(data.rateLimits)}` : undefined,
      };
    },
  },

  // Cron Job Health - Check if daily alerts ran today
  {
    name: 'Daily Alerts Cron',
    category: 'Cron Health',
    critical: true,
    fn: async () => {
      // Check if any alerts were sent today
      const today = new Date().toISOString().split('T')[0];
      const { data, error } = await getSupabase()
        .from('alert_log')
        .select('id')
        .eq('alert_date', today)
        .limit(1);

      if (error) {
        return {
          passed: false,
          message: `DB error: ${error.message}`,
        };
      }

      // Also check current UTC hour - alerts should run at 11, 12, 14, 16 UTC
      const currentHourUTC = new Date().getUTCHours();
      const alertWindowPassed = currentHourUTC >= 13; // By 1 PM UTC (9 AM ET), morning alerts should have run

      if (!alertWindowPassed) {
        return {
          passed: true,
          message: 'Alert window not yet passed (before 9 AM ET)',
          details: `Current UTC hour: ${currentHourUTC}`,
        };
      }

      const alertsRan = data && data.length > 0;
      return {
        passed: alertsRan,
        message: alertsRan
          ? 'Daily alerts ran today'
          : '⚠️ DAILY ALERTS DID NOT RUN TODAY - Manual trigger needed',
        details: alertsRan ? undefined : 'Run: /api/cron/daily-alerts?password=xxx&skipTimezone=true',
      };
    },
  },

  // Check briefing precompute ran. NOTE: this checks the precompute CRON's status,
  // NOT a live count of `briefing_templates` dated today. Templates are keyed by
  // NAICS profile and rolled forward to the next send date after each send, so the
  // 5–9am send consumes/advances them — counting rows dated "today" false-fired
  // every afternoon on a fully healthy system ("No briefing templates ... precompute
  // may not have run" while precompute had in fact run and succeeded at 2am, and
  // 1,500+ briefings delivered). Actual delivery is covered by the CRITICAL
  // "Daily Briefings Delivery" test below.
  {
    name: 'Briefing Templates',
    category: 'Cron Health',
    critical: false,
    fn: async () => {
      const { data, error } = await getSupabase()
        .from('cron_jobs')
        .select('last_status, last_run_at')
        .eq('job_name', 'precompute-briefings')
        .maybeSingle();

      if (error) {
        return { passed: false, message: `DB error: ${error.message}` };
      }
      if (!data) {
        return { passed: false, message: 'precompute-briefings cron not registered' };
      }

      const ranAt = data.last_run_at ? new Date(data.last_run_at) : null;
      const hoursAgo = ranAt ? (Date.now() - ranAt.getTime()) / 3_600_000 : Infinity;
      // Daily 2am UTC cron; allow up to 26h so a check at any time of day still
      // sees today's run before flagging it stale.
      const ok = data.last_status === 'success' && hoursAgo <= 26;
      return {
        passed: ok,
        message: ok
          ? `Precompute ran ${Math.round(hoursAgo)}h ago (${data.last_status})`
          : `Precompute stale/failed: last_status=${data.last_status ?? 'none'}, last_run=${ranAt ? ranAt.toISOString() : 'never'}`,
      };
    },
  },

  // CRITICAL: Check daily briefings delivery
  {
    name: 'Daily Briefings Delivery',
    category: 'Cron Health',
    critical: true,
    fn: async () => {
      const today = new Date().toISOString().split('T')[0];
      const currentHourUTC = new Date().getUTCHours();

      // Briefings run at 7-8:30 AM UTC (3-4:30 AM ET)
      const briefingWindowPassed = currentHourUTC >= 9; // By 9 AM UTC (5 AM ET), briefings should be done

      if (!briefingWindowPassed) {
        return {
          passed: true,
          message: 'Briefing window not yet passed (before 5 AM ET)',
          details: `Current UTC hour: ${currentHourUTC}`,
        };
      }

      // Check briefing_log for today's deliveries
      const { data: sentBriefings, error } = await getSupabase()
        .from('briefing_log')
        // for any single predicate (daily 164 / weekly 147 / pursuit 149) vs the 1,000 cap. The table is
        // 56,685 rows, but TABLE SIZE IS NOT THE POPULATION — the predicate is. Revisit if daily sends
        // ever approach ~1,000 users/day.
        // truncation-ok: predicate-bounded (see the note above) — measured, not assumed.
        .select('delivery_status')
        .eq('briefing_date', today)
        .eq('briefing_type', 'daily');

      if (error) {
        // briefing_type column may not exist, try without it
        const { data: fallbackData, error: fallbackError } = await getSupabase()
          .from('briefing_log')
          // for any single predicate (daily 164 / weekly 147 / pursuit 149) vs the 1,000 cap. The table is
          // 56,685 rows, but TABLE SIZE IS NOT THE POPULATION — the predicate is. Revisit if daily sends
          // ever approach ~1,000 users/day.
          // truncation-ok: predicate-bounded (see the note above) — measured, not assumed.
          .select('delivery_status')
          .eq('briefing_date', today);

        if (fallbackError) {
          return { passed: false, message: `DB error: ${fallbackError.message}` };
        }

        const sent = (fallbackData || []).filter((b: { delivery_status: string }) => b.delivery_status === 'sent').length;
        const failed = (fallbackData || []).filter((b: { delivery_status: string }) => b.delivery_status === 'failed').length;
        const total = fallbackData?.length || 0;

        if (total === 0) {
          return {
            passed: false,
            message: '⚠️ NO BRIEFINGS SENT TODAY - Check send-briefings-fast cron',
            details: 'Run: /api/admin/trigger-catchup-briefings?password=xxx&mode=execute',
          };
        }

        const passRate = total > 0 ? ((sent / total) * 100).toFixed(1) : '0';
        return {
          passed: failed === 0 && sent > 0,
          message: `${sent} sent, ${failed} failed (${passRate}% success)`,
          details: failed > 0 ? 'Check /api/admin/briefing-dead-letter for retries' : undefined,
        };
      }

      const sent = (sentBriefings || []).filter((b: { delivery_status: string }) => b.delivery_status === 'sent').length;
      const failed = (sentBriefings || []).filter((b: { delivery_status: string }) => b.delivery_status === 'failed').length;
      const total = sentBriefings?.length || 0;

      if (total === 0) {
        return {
          passed: false,
          message: '⚠️ NO BRIEFINGS SENT TODAY - Check send-briefings-fast cron',
          details: 'Run: /api/admin/trigger-catchup-briefings?password=xxx&mode=execute',
        };
      }

      const passRate = total > 0 ? ((sent / total) * 100).toFixed(1) : '0';
      return {
        passed: failed === 0 && sent > 0,
        message: `${sent} sent, ${failed} failed (${passRate}% success)`,
        details: failed > 0 ? 'Check /api/admin/briefing-dead-letter for retries' : undefined,
      };
    },
  },

  // Recompete change-log ("the moat") health. recompete_changes is an append-only
  // record of how tracked fields move over time — but it's EVENT-DRIVEN, so a broken
  // diff/append and a genuinely quiet source both read as "0 new rows". This catches
  // ONLY the broken case, without false-firing on quiet days: it fails only when the
  // sync is DEMONSTRABLY pulling real data (recompete_naics_sync 'ok' + contracts
  // found in the last 26h) AND the change-log has appended nothing for 3+ days. Award
  // data across ~477 NAICS doesn't stay frozen that long, so that combination means
  // diffContracts/upsert silently stopped. NOTE: recompete_opportunities.updated_at
  // is a blind touch (~93% of rows bump daily), so it CAN'T be the signal — the NAICS
  // sync results are.
  {
    name: 'Recompete Change-Log (Moat)',
    category: 'Cron Health',
    critical: false,
    fn: async () => {
      const supabase = getSupabase();
      // 1) Is the sync demonstrably pulling real recompete data recently?
      const { data: syncRows, error: syncErr } = await supabase
        .from('recompete_naics_sync')
        .select('last_attempt_at, last_result, contracts_found')
        .order('last_attempt_at', { ascending: false })
        .limit(200);
      if (syncErr) return { passed: false, message: `DB error: ${syncErr.message}` };
      if (!syncRows || syncRows.length === 0) {
        return { passed: true, message: 'no recompete sync yet (skip)' };
      }
      const cutoff = Date.now() - 26 * 60 * 60 * 1000;
      const pulling = syncRows.some(
        (s: { last_attempt_at: string | null; last_result: string | null; contracts_found: number | null }) =>
          !!s.last_attempt_at &&
          new Date(s.last_attempt_at).getTime() >= cutoff &&
          s.last_result === 'ok' &&
          (s.contracts_found ?? 0) > 0,
      );
      if (!pulling) {
        // The sync itself isn't pulling — a different (upstream) problem; a flat
        // change-log is then EXPECTED, so don't blame the change-log for it.
        return { passed: true, message: 'recompete sync not pulling data in 26h — flat change-log is expected (not a moat break)' };
      }
      // 2) How stale is the newest change-log append?
      const { data: newest, error: chgErr } = await supabase
        .from('recompete_changes')
        .select('observed_at')
        .order('observed_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (chgErr) return { passed: false, message: `DB error: ${chgErr.message}` };
      const last = newest?.observed_at ? new Date(newest.observed_at) : null;
      const days = last ? (Date.now() - last.getTime()) / 86_400_000 : Infinity;
      const STALE_DAYS = 3;
      const broken = days >= STALE_DAYS;
      return {
        passed: !broken,
        message: broken
          ? `Moat NOT accumulating: sync is pulling data but change-log has 0 appends for ${Number.isFinite(days) ? Math.round(days) + 'd' : 'ever'} — diffContracts/append may have stopped`
          : `Change-log fresh — last append ${last ? Math.round(days * 24) + 'h ago' : 'n/a'}`,
      };
    },
  },

  // INT-003 — a relation that DOES NOT EXIST answers count=null / HTTP 204 / error=null. No
  // error at all, so `|| 0` renders it as a measured zero. That is how
  // /api/forecasts?mode=coverage shipped "0 sources / 0.0% coverage / an 80% gap" to an admin
  // while the real table held 11 sources at 94.5%. Two sibling instances shipped the same day.
  //
  // Static analysis cannot catch this — a table name is a string until it meets the database —
  // so it is checked at RUNTIME here, against the relations whose absence would silently
  // fabricate a number rather than raise an error.
  {
    name: 'Relations Exist (INT-003)',
    category: 'Data Integrity',
    critical: true,
    fn: async () => {
      const REQUIRED = [
        'user_notification_settings', 'user_profiles', 'sam_opportunities',
        'recompete_opportunities', 'agency_forecasts', 'forecast_sources',
        'briefing_log', 'alert_log', 'user_pipeline',
      ];
      const bad = await checkRelations(getSupabase(), REQUIRED);
      if (bad.length === 0) {
        return { passed: true, message: `All ${REQUIRED.length} core relations established` };
      }
      const missing = bad.filter((b) => b.state === 'missing').map((b) => b.table);
      const unreadable = bad.filter((b) => b.state === 'unreadable').map((b) => b.table);
      return {
        passed: false,
        message: [
          missing.length ? `MISSING (would render as 0, not an error): ${missing.join(', ')}` : '',
          unreadable.length ? `unreadable: ${unreadable.join(', ')}` : '',
        ].filter(Boolean).join(' · '),
      };
    },
  },

  // INT-004 — a classifier can run perfectly, type-check, return rows, and still describe a
  // product that no longer exists. feature-usage matched legacy URLs ('market-assassin',
  // 'opportunity-hunter') after the app consolidated into ONE /app route with a `panel` param,
  // so every path was literally "/app" and the dashboard reported 0 views for EVERY feature
  // while 7,887 panel views sat in the table.
  //
  // Not statically detectable — the patterns are valid strings either way — so the taxonomy is
  // checked against LIVE data. It reads the exported FEATURES object, not a copy, because a
  // duplicated pattern list would drift in exactly the way this probe exists to catch.
  {
    name: 'Classifier Current (INT-004)',
    category: 'Data Integrity',
    critical: false,
    fn: async () => {
      const { data, error } = await getSupabase()
        .from('user_engagement')
        // truncation-ok: a 400-row behavioural SAMPLE, deliberately bounded — this measures
        // whether the taxonomy still matches live shapes, not a population.
        .select('metadata')
        .eq('event_type', 'page_view')
        .order('created_at', { ascending: false })
        .limit(400);
      // A failed sample read is UNKNOWN, never a pass (the bug this check exists to catch).
      if (error) return { passed: false, unknown: true, message: `sample unavailable: ${error.message}` };

      // the same fields the feature-usage dashboard reads: surface (the map emits only this), path and panel
      const samples = (data || []).map((r) => {
        const md = r.metadata as { path?: unknown; panel?: unknown; surface?: unknown } | null;
        return [String(md?.surface ?? ''), String(md?.path ?? ''), String(md?.panel ?? '')].filter(Boolean).join(' ');
      });
      const patterns = Object.fromEntries(
        Object.entries(FEATURES).map(([id, f]) => [id, (f as { patterns: string[] }).patterns]),
      );
      const h = checkClassifier('feature-usage', samples, patterns);
      return { passed: h.healthy, message: h.detail, unknown: h.unknown }; // no classifiable rows is UNKNOWN too, never a PASS
    },
  },

  // Check for dead letter queue items (failed briefings awaiting retry)
  {
    name: 'Briefing Dead Letter Queue',
    category: 'Cron Health',
    critical: false,
    fn: async () => {
      const { data, error } = await getSupabase()
        .from('briefing_dead_letter')
        // truncation-ok: pending/retrying dead-letter entries — measured 2026-08-23 at 6 rows
        // (table 194). A backlog over 1,000 would be an outage the watchdog reports anyway.
        .select('status')
        .in('status', ['pending', 'retrying']);

      if (error) {
        // A failed read (missing table, timeout, permissions) is UNKNOWN — never "✓ Pass" with a guessed reason.
        return {
          passed: false,
          unknown: true,
          message: `Dead letter queue unreadable: ${error.message}`,
        };
      }

      // No error but no rows array either is UNKNOWN — never "no items" (unknown is never zero).
      if (!Array.isArray(data)) {
        return { passed: false, unknown: true, message: 'Dead letter queue read returned no data (unknown)' };
      }
      const pendingCount = data.length;
      if (pendingCount === 0) {
        return {
          passed: true,
          message: 'No items in dead letter queue',
        };
      }

      return {
        passed: pendingCount < 10, // Warn if more than 10 items
        message: `${pendingCount} items awaiting retry`,
        details: pendingCount >= 10 ? '⚠️ Many failed briefings - check system health' : undefined,
      };
    },
  },
  // #3093 item 6: the private account settings that keep staff, advocate and test accounts out of customer
  // counts, campaigns and billing. Values are never echoed (they hold addresses); only whether each is usable.
  {
    name: 'Private Account Config',
    category: 'Configuration',
    critical: false,
    fn: async () => privateAccountConfigCheck(),
  },
];

/** Exported for tests. Reports only presence/validity, never a value. */
export function privateAccountConfigCheck(): { passed: boolean; message: string; details?: string } {
  const problems: string[] = [];
  const registry = readPrivateAccountRegistries();
  if (!registry.ok) problems.push(`MINDY_PRIVATE_ACCOUNT_REGISTRIES is ${registry.reason}: advocate/comp/canary lookups are UNKNOWN`);
  const tests = [...internalTestEmails()];
  if (tests.length === 0) problems.push('INTERNAL_TEST_EMAILS is empty: the internal test login is not labelled internal/test');
  const malformed = tests.filter((e) => !/^[^\s@.]+(?:\.[^\s@.]+)*@[^\s@.]+(?:\.[^\s@.]+)+$/.test(e)).length;
  if (malformed) problems.push(`INTERNAL_TEST_EMAILS has ${malformed} malformed entr${malformed === 1 ? 'y' : 'ies'} (not shown): those logins are not excluded`);
  return problems.length
    ? { passed: false, message: problems.join('; '), details: 'Set the value in Vercel (Production and Preview), then redeploy.' }
    : { passed: true, message: 'Private account registry and internal test list are set' };
}

// ============================================================
// MAIN HANDLER
// ============================================================

/** A check with too little data is UNKNOWN in every rendering (HTML, alert email/Slack), never a Pass. */
export function statusLabel(r: { passed: boolean; unknown?: boolean }): string {
  return r.unknown ? '? Unknown' : r.passed ? '✓ Pass' : '✗ Fail';
}

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const urlPassword = request.nextUrl.searchParams.get('password');
  const sendEmail = request.nextUrl.searchParams.get('email') === 'true';
  const format = request.nextUrl.searchParams.get('format') || 'json';

  // Verify auth (cron secret or admin password)
  const cronSecret = process.env.CRON_SECRET;
  const isAuthorized =
    authHeader === `Bearer ${cronSecret}` ||
    urlPassword === ADMIN_PASSWORD;

  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const observedAt = Date.now();
  const trackUnknown = sendEmail && hasValidCronSecret(request);
  console.log('[Health Check] Starting automated health check...');

  // Run all tests
  const results: TestResult[] = [];
  for (const test of tests) {
    const result = await runTest(test.name, test.category, test.fn, !('sendsEmail' in test && test.sendsEmail));
    results.push(result);
    console.log(`[Health Check] ${result.unknown ? '?' : result.passed ? '✓' : '✗'} ${test.name}: ${result.message}`);
  }

  if (trackUnknown) {
    const criticalNames = new Set(tests.filter((test) => test.critical).map((test) => test.name));
    await Promise.all(results.filter((result) => criticalNames.has(result.name)).map(async (result) => {
      try {
        await recordCriticalUnknown(result, observedAt);
      } catch (error) {
        console.error(`[Health Check] Could not track unknown streak for ${result.name}:`, error);
      }
    }));
  }

  // Build report
  // UNKNOWN (too little data to judge) is neither a pass nor a failure: counted on its own, out of the pass rate.
  const unknown = results.filter((r) => r.unknown).length;
  const passed = results.filter((r) => r.passed && !r.unknown).length;
  // UNKNOWN is neither a pass nor a failure: it is counted separately and never pages anyone as a failure.
  const failed = results.filter((r) => !r.passed && !r.unknown).length;
  const criticalFailures = results.filter(
    (r) => !r.passed && !r.unknown && tests.find((t) => t.name === r.name)?.critical
  );

  const report: HealthCheckReport = {
    timestamp: new Date().toISOString(),
    environment: process.env.VERCEL_ENV || 'unknown',
    totalTests: results.length,
    passed,
    failed,
    unknown,
    coverageGaps: COVERAGE_GAPS,
    passRate: `${((passed / Math.max(1, results.length - unknown)) * 100).toFixed(1)}%`,
    results,
    criticalFailures,
  };

  // Send email alert if there are failures
  if (sendEmail && failed > 0) {
    try {
      const failedTests = results.filter((r) => !r.passed && !r.unknown);
      const emailHtml = `
        <h2>🚨 GovCon Giants Health Check Alert</h2>
        <p><strong>Time:</strong> ${report.timestamp}</p>
        <p><strong>Pass Rate:</strong> ${report.passRate} (${passed}/${results.length - unknown} judged${unknown ? `, ${unknown} unknown` : ''})</p>
        <p><strong>Not covered:</strong> ${report.coverageGaps.join(' · ')}</p>
        <p><strong>Critical Failures:</strong> ${criticalFailures.length}</p>

        <h3>Failed Tests:</h3>
        <ul>
          ${failedTests.map((t) => `<li><strong>${t.name}</strong> (${t.category}): ${t.message}</li>`).join('')}
        </ul>

        <h3>All Results:</h3>
        <table border="1" cellpadding="8" style="border-collapse: collapse;">
          <tr style="background: #f0f0f0;">
            <th>Test</th>
            <th>Category</th>
            <th>Status</th>
            <th>Message</th>
            <th>Time</th>
          </tr>
          ${results
            .map(
              (r) => `
            <tr style="background: ${r.unknown ? '#fff8e1' : r.passed ? '#e8f5e9' : '#ffebee'};">
              <td>${r.name}</td>
              <td>${r.category}</td>
              <td>${statusLabel(r)}</td>
              <td>${r.message}</td>
              <td>${r.responseTime}ms</td>
            </tr>
          `
            )
            .join('')}
        </table>

        <p style="color: #666; margin-top: 20px;">
          <a href="${BASE_URL}/test-protocol">Run manual test protocol →</a>
        </p>
      `;

      // Ops alert → Slack (moved off email 2026-07-01).
      await sendOpsAlert({
        subject: `Health Check: ${failed} tests failed (${report.passRate} pass rate)`,
        html: emailHtml,
      });

      console.log('[Health Check] Alert sent to Slack');
    } catch (emailError) {
      console.error('[Health Check] Failed to send alert:', emailError);
    }
  }

  // Return response
  if (format === 'html') {
    // Green only when every check was JUDGED and passed: any UNKNOWN keeps the overall status amber.
    const statusColor = criticalFailures.length > 0 ? '#ef4444' : failed > 0 || unknown > 0 ? '#f59e0b' : '#10b981';
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Health Check Report</title>
        <style>
          body { font-family: system-ui, sans-serif; padding: 20px; background: #0f172a; color: #e2e8f0; }
          .header { display: flex; align-items: center; gap: 12px; margin-bottom: 20px; }
          .status { width: 16px; height: 16px; border-radius: 50%; background: ${statusColor}; }
          .stats { display: flex; gap: 20px; margin-bottom: 20px; }
          .stat { background: #1e293b; padding: 16px; border-radius: 8px; }
          .stat-value { font-size: 24px; font-weight: bold; }
          .stat-label { color: #94a3b8; font-size: 14px; }
          table { width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 8px; overflow: hidden; }
          th, td { padding: 12px; text-align: left; border-bottom: 1px solid #334155; }
          th { background: #334155; }
          .pass { color: #10b981; }
          .fail { color: #ef4444; }
          .unknown { color: #b45309; }
        </style>
      </head>
      <body>
        <div class="header">
          <div class="status"></div>
          <h1>Health Check Report</h1>
        </div>
        <p style="color: #94a3b8;">${report.timestamp}</p>

        <div class="stats">
          <div class="stat">
            <div class="stat-value">${report.passRate}</div>
            <div class="stat-label">Pass Rate</div>
          </div>
          <div class="stat">
            <div class="stat-value" style="color: #10b981;">${passed}</div>
            <div class="stat-label">Passed</div>
          </div>
          <div class="stat">
            <div class="stat-value" style="color: ${failed > 0 ? '#ef4444' : '#10b981'};">${failed}</div>
            <div class="stat-label">Failed</div>
          </div>
          <div class="stat">
            <div class="stat-value" style="color: ${unknown > 0 ? '#b45309' : '#10b981'};">${unknown}</div>
            <div class="stat-label">Unknown</div>
          </div>
          <div class="stat">
            <div class="stat-value" style="color: ${criticalFailures.length > 0 ? '#ef4444' : '#10b981'};">${criticalFailures.length}</div>
            <div class="stat-label">Critical</div>
          </div>
        </div>
        <p style="color:#6b7280;font-size:13px">Not covered by this check: ${report.coverageGaps.join(' · ')}</p>

        <table>
          <tr>
            <th>Test</th>
            <th>Category</th>
            <th>Status</th>
            <th>Message</th>
            <th>Time</th>
          </tr>
          ${results
            .map(
              (r) => `
            <tr>
              <td>${r.name}</td>
              <td>${r.category}</td>
              <td class="${r.unknown ? 'unknown' : r.passed ? 'pass' : 'fail'}">${statusLabel(r)}</td>
              <td>${r.message}</td>
              <td>${r.responseTime}ms</td>
            </tr>
          `
            )
            .join('')}
        </table>
      </body>
      </html>
    `;
    return new NextResponse(html, { headers: { 'Content-Type': 'text/html' } });
  }

  return NextResponse.json(report);
}
