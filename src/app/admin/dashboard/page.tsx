'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import MetricTrends from '@/components/admin/MetricTrends';

interface DashboardData {
  timestamp: string;
  displayDate: string;  // Shows yesterday's data (most recent completed day)
  emailOperations: {
    date: string;
    alerts: { sent: number; failed: number; skipped: number; successRate: string };
    briefings: {
      sent: number; failed: number; skipped: number; pending: number; successRate: string;
      byType?: { daily: number; weekly: number; pursuit: number };
    };
  };
  userHealth: {
    totalUsers: number;
    naicsConfigured: number;      // RAW: custom NAICS (not defaults) — breakdown line
    profileConfigured?: number;   // Custom NAICS OR keywords OR agencies (real profile)
    naicsPercent: string;
    defaultNaicsOnly?: number;    // Has NAICS but only defaults
    noNaics?: number;             // No NAICS at all
    businessTypeSet: number;
    businessTypePercent: string;
    alertsEnabledTotal: number;
    dailyFrequencyConfigured: number;
    weeklyFrequencyConfigured: number;
    postBetaPaidDailyEligible: number;
    postBetaFreeWeeklyFallback: number | null;
    briefingsProfileIncomplete: number;
    briefingsProfileIncompleteEmails: string[];
    briefingsEnabled: number;
    briefingsEntitled: number;
    briefingsCronEligible: number;
    briefingsExpired: number;
    internalExcluded: number;
    unconfiguredEmails: string[];
  };
  weeklyAlerts: {
    cycleDate: string;
    scheduledAtUtc: string;
    nextScheduledAtUtc: string;
    eligibleTotal: number;
    eligibleWithNaics: number;
    explicitWeeklyUsers: number;
    freeFallbackUsers: number | null;
    processedFreeFallback: number;
    eligibleWithCustomNaics: number;
    eligibleWithDefaultNaicsOnly: number;
    eligibleNoNaics: number;
    processedExplicitWeekly: number;
    sent: number;
    failed: number;
    skipped: number;
    processed: number;
    remaining: number;
    successRate: string;
    lastSentAt: string | null;
  };
  betaHealth: {
    weeklyActiveUsers: number;
    dailyActiveUsers: number;
    dauWauRatio: string;
    activeBetaUsers: number;
    queueSize: number;
    activationRate7d: string;
    profileCompletionRate: string;
    firstClickUsers7d: number;
    returnCurve?: Array<{ date: string; activeUsers: number }>;
  };
  providerEmailHealth: {
    sends7d: number;
    delivered7d: number;
    opened7d: number;
    clicked7d: number;
    bounced7d: number;
    complained7d: number;
    failed7d: number;
    deliveryRate: string;
    clickRate: string;
    complaintRate: string;
    topLinks: Array<{ label: string; count: number }>;
  };
  miGrowth?: {
    periodDays: number;
    acquisition: {
      signups: TrendMetric;
      profilesCompletedOrUpdated: TrendMetric;
    };
    audience: {
      totalUsers: number;
      activeAlerts: number;
      dailyAlerts: number;
      weeklyAlerts: number;
      customProfiles: number;
      defaultProfilesOnly: number;
      noProfile: number;
      profileCompletionRate: string;
      briefingsEntitled: number;
      briefingsEligible: number;
      briefingsProfileIncomplete: number;
    };
    email: {
      sent7d: number;
      delivered7d: number;
      opened7d: number;
      clicked7d: number;
      openRate: string;
      clickRate: string;
      topLinks: Array<{ label: string; count: number }>;
    };
    app: {
      activeUsers: TrendMetric;
      activeToday: number;
      totalEvents7d: number;
      totalMinutes7d: number;
      avgMinutesPerActiveUser: number;
      topAreas: Array<{ area: string; minutes: number; events: number; users: number }>;
      trackingNote: string;
    };
    levers: Array<{ priority: 'high' | 'medium' | 'low'; label: string; detail: string }>;
    definitions: string[];
  };
  outcomeMetrics?: {
    periodDays: number;
    findContracts: {
      opportunityClicks: number;
      uniqueClickers: number;
      savedOpportunities: number;
      savers: number;
      pursuitBriefsRequested: number;
      pursuitBriefsSent: number;
      topClicked: Array<{ label: string; count: number }>;
      topAgenciesSaved: Array<{ agency: string; count: number }>;
    };
    winContracts: {
      pipelineItemsCreated: number;
      pipelineUsers: number;
      pursuing: number;
      bidding: number;
      submitted: number;
      won: number;
      lost: number;
      dueSoon: number;
      totalPipelineValue: number;
      whiteGloveHelpRequests: number;
      nextActionBreakdown: Array<{ action: string; count: number }>;
      stageBreakdown: Array<{ stage: string; count: number }>;
    };
    experience: {
      helpfulRate: string;
      helpful: number;
      notHelpful: number;
      zeroAlertUsers7d: number;
      highVolumeUsers7d: number;
    };
    verdicts: {
      findContracts: string;
      winContracts: string;
    };
    levers: Array<{ priority: 'high' | 'medium' | 'low'; label: string; detail: string }>;
  };
  matchingQuality: {
    totalFeedback: number;
    helpful: number;
    notHelpful: number;
    helpfulRate: string;
    last7Days: { total: number; helpful: number; notHelpful: number; helpfulRate: string };
    byType: {
      daily: { helpful: number; notHelpful: number; helpfulRate: string };
      weekly: { helpful: number; notHelpful: number; helpfulRate: string };
      pursuit: { helpful: number; notHelpful: number; helpfulRate: string };
    };
    usersNeedingAttention: number;
    repeatNegative: Array<{ email: string; count: number }>;
    zeroAlertUsers7d: number;
    highVolumeUsers7d: number;
  };
  trends: {
    alerts: Array<{ date: string; sent: number; failed: number; skipped: number }>;
    briefings: Array<{
      date: string;
      sent: number;
      failed: number;
      skipped: number;
      byType?: { daily: number; weekly: number; pursuit: number };
    }>;
  };
  deadLetter: {
    total: number;
    pending: number;
    exhausted: number;
    resolved: number;
    oldestPending: string | null;
  };
  dataHealth: {
    totalForecasts: number;
    byAgency: Record<string, number>;
    samCacheCount: number;
    samCacheLastUpdate: string | null;
  };
  sowCatalog?: {
    hasSow: number;
    checked: number;
    remaining: number;
    total: number;
    pctComplete: number;
    recompeteRemaining: number;
    byType: Record<string, number>;
    complete: boolean;
  };
  revenue: {
    available: boolean;
    thirtyDay?: {
      total: number;
      count: number;
      avgOrder: number;
      byProduct: Record<string, { count: number; revenue: number }>;
    };
    sevenDay?: {
      total: number;
      count: number;
    };
    recentPurchases?: Array<{
      email: string;
      product: string;
      amount: number;
      date: string;
      type?: string;
    }>;
  };
  bootcampRollout?: {
    /** null = the private attendee list is unavailable (never shown as 0). */
    attendeeList?: 'available' | 'unavailable';
    totalAttendees?: number | null;
    totalBootcampUsers: number;
    invitationsSent: number;
    invitationsRemaining: number | null;
    profilesCompleted: number;
    profileCompletionRate: string;
    readyForAlerts: number;
    conversionRate: string;
    lastInvitationSent: string | null;
    treatmentAlerts?: number;
    treatmentBriefings?: number;
    treatmentNeedsSetup?: number;
    treatmentActivated?: number;
    configuredReal?: number;
    needsSetupReal?: number;
    labelStale?: number;
  };
  systemAlerts: Array<{ level: 'critical' | 'warning' | 'info'; message: string }>;
  profileReminderLastRun?: ProfileReminderRun | null;
}

interface TrendMetric {
  current: number;
  previous: number;
  delta: number;
  direction: 'up' | 'down' | 'flat' | string;
}

interface ProfileReminderRun {
  action: string;
  mode: 'preview' | 'execute' | string;
  summary: {
    totalBriefingsUsers: number;
    usersWithEmptyProfiles: number;
    reminderCooldownDays?: number;
    skippedRecentlyReminded?: number;
    eligibleToSend?: number;
    cursorSkipped?: number;
    sendLimit?: number;
    remainingAfterSend?: number;
    wouldSendNow?: Array<{ email: string; createdAt?: string | null; updatedAt?: string | null }>;
    processed?: number;
    sent?: number;
    failed?: number;
    remaining?: number;
  };
  results?: Array<{ email: string; status: string; error?: string }>;
  completedAt: string;
}

interface ToolAccessSummary {
  marketAssassin: number;
  opportunityHunterPro: number;
  contentReaper: number;
  recompete: number;
  contractorDb: number;
  uniqueEmails: number;
}

interface MIAccountSetupSummary {
  entitledCandidates: number;
  existingAuthAccounts: number;
  needsSetup: number;
  needsProfile?: number;
  needsAttention?: number;
  ready?: number;
  setupEmailsSent?: number;
  internalUsers?: number;
  authDirectorySize: number;
  warnings: number;
}

type PreviewRecipient = string | { email: string; createdAt?: string | null; updatedAt?: string | null };

function getPreviewEmail(user: PreviewRecipient): string {
  return typeof user === 'string' ? user : user.email;
}

function formatSignedDelta(value: number) {
  if (value > 0) return `+${value}`;
  return `${value}`;
}

function trendClass(metric: TrendMetric) {
  if (metric.direction === 'up') return 'text-green-400';
  if (metric.direction === 'down') return 'text-red-400';
  return 'text-gray-400';
}

function formatCurrencyCompact(value: number) {
  if (!value) return '$0';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
    notation: value >= 1000000 ? 'compact' : 'standard',
  }).format(value);
}

function formatMinutes(value: number | undefined) {
  if (!value) return '0m';
  if (value >= 60) {
    const hours = value / 60;
    return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10}h`;
  }
  return `${Math.round(value * 10) / 10}m`;
}

function formatNextAction(action: string) {
  return action
    .split('_')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

const loadingMessages = [
  'Checking email delivery health',
  'Reading MI engagement signals',
  'Calculating profile and alert gaps',
  'Pulling customer outcome metrics',
  'Preparing action levers',
];

function DashboardLoadingVisual({ messageIndex = 0 }: { messageIndex?: number }) {
  return (
    <div className="mt-5 rounded-lg border border-purple-500/30 bg-gray-900/70 p-4">
      <style>{`
        @keyframes admin-loading-slide {
          0% { transform: translateX(-110%); }
          55% { transform: translateX(35%); }
          100% { transform: translateX(210%); }
        }
        @keyframes admin-loading-dot {
          0%, 80%, 100% { opacity: 0.35; transform: translateY(0); }
          40% { opacity: 1; transform: translateY(-3px); }
        }
      `}</style>

      <div className="flex items-center justify-between gap-4 mb-3">
        <p className="text-sm font-semibold text-white">Loading dashboard data</p>
        <div className="flex gap-1" aria-hidden="true">
          {[0, 1, 2].map((dot) => (
            <span
              key={dot}
              className="h-2 w-2 rounded-full bg-purple-300"
              style={{
                animation: 'admin-loading-dot 1s infinite ease-in-out',
                animationDelay: `${dot * 140}ms`,
              }}
            />
          ))}
        </div>
      </div>

      <div className="relative h-2 overflow-hidden rounded-full bg-gray-700">
        <div
          className="absolute inset-y-0 w-1/2 rounded-full bg-gradient-to-r from-purple-500 via-fuchsia-300 to-emerald-300"
          style={{ animation: 'admin-loading-slide 1.45s infinite ease-in-out' }}
        />
      </div>

      <p className="mt-3 text-xs text-gray-400">
        {loadingMessages[messageIndex % loadingMessages.length]}
      </p>
    </div>
  );
}

function getSystemAlertAction(alert: DashboardData['systemAlerts'][number]) {
  const message = alert.message.toLowerCase();

  if (alert.level === 'info') {
    return {
      href: '#ops-checklist',
      label: 'View checklist',
      note: 'No blocking alerts are open. Review the checklist below for the daily operating snapshot.',
    };
  }

  if (message.includes('Weekly digest')) {
    return {
      href: '#weekly-digest',
      label: 'Review digest',
      note: 'Check remaining users, sent count, failures, and the next scheduled run.',
    };
  }

  if (message.includes('naics')) {
    return {
      href: '#profile-reminder-agent',
      label: 'Fix profiles',
      note: 'Preview or send the next profile-completion batch so matching quality improves.',
    };
  }

  if (message.includes('dead letter')) {
    return {
      href: '#dead-letter-queue',
      label: 'Review queue',
      note: 'Inspect pending and exhausted retries before processing the queue.',
    };
  }

  if (message.includes('delivery') || message.includes('resend') || message.includes('email')) {
    return {
      href: '/admin/emails',
      label: 'Open email history',
      note: 'Review provider events and recent delivery failures.',
    };
  }

  if (message.includes('feedback') || message.includes('matching')) {
    return {
      href: '/admin/feedback',
      label: 'Open feedback',
      note: 'Review not-helpful responses and matching-quality signals.',
    };
  }

  return {
    href: '#quick-actions',
    label: 'Review actions',
    note: 'Use the admin actions below to investigate or resolve this item.',
  };
}

// Admin navigation tabs
const adminTabs = [
  { href: '/admin/dashboard', label: 'Operations', icon: '📊' },
  { href: '/admin/map-funnel', label: 'Mission Control', icon: '🧭' },
  { href: '/admin', label: 'Access Control', icon: '🔐' },
  { href: '/admin/mi-accounts', label: 'MI Accounts', icon: '👥' },
  { href: '/admin/purchases', label: 'Purchases', icon: '💳' },
  { href: '/admin/emails', label: 'Email History', icon: '📧' },
  { href: '/admin/feedback', label: 'Feedback', icon: '💬' },
];

export default function AdminDashboard() {
  const [password, setPassword] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionResult, setActionResult] = useState<string | null>(null);
  const [profileReminderRun, setProfileReminderRun] = useState<ProfileReminderRun | null>(null);
  const [toolAccessSummary, setToolAccessSummary] = useState<ToolAccessSummary | null>(null);
  const [miAccountSummary, setMiAccountSummary] = useState<MIAccountSetupSummary | null>(null);
  const [testEmail, setTestEmail] = useState('eric@govcongiants.com');
  const [profileReminderLimit, setProfileReminderLimit] = useState(25);
  const [loadingStep, setLoadingStep] = useState(0);
  const restoredSession = useRef(false);
  const [dailyBrief, setDailyBrief] = useState<{
    headline: string;
    healthScore: number;
    healthLabel: string;
    answers: Array<{ question: string; answer: string; status: string }>;
    levers: Array<{ priority: string; signal: string; action: string; owner: string; metric?: string }>;
    topPriority: string;
    slackSummary: string;
    generatedAt: string;
  } | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [qualifiedCustomers, setQualifiedCustomers] = useState<{
    summary: {
      totalScored: number;
      bySegment: Record<string, number>;
    };
    lists: {
      founderCalls: Array<{ email: string; score: number; why: string; action: string }>;
      salesOutreach: Array<{ email: string; segment: string; score: number; why: string; action: string }>;
      upgradeTargets: Array<{ email: string; score: number; why: string }>;
      rescueCandidates: Array<{ email: string; totalSpent: number; products: string[]; issue: string }>;
    };
    generatedAt: string;
  } | null>(null);
  const [qualifyLoading, setQualifyLoading] = useState(false);

  const fetchDashboard = useCallback(async (passwordOverride?: string) => {
    const adminPassword = passwordOverride || password;
    if (!adminPassword) return;

    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/dashboard?password=${encodeURIComponent(adminPassword)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        if (res.status === 401) {
          setAuthenticated(false);
          sessionStorage.removeItem('adminAuth');
          sessionStorage.removeItem('adminPassword');
          setError('Invalid password');
          return;
        }
        if (res.status === 503) {
          // Metrics unavailable (e.g. the private account registry can't be read): show UNKNOWN, never stale or 0.
          const body = await res.json().catch(() => ({} as { message?: string }));
          setData(null);
          setError(body.message || 'Metrics unavailable right now.');
          return;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      const json = await res.json();
      setData(json);
      if (json.profileReminderLastRun) {
        setProfileReminderRun(json.profileReminderLastRun);
      }
      try {
        const accessRes = await fetch('/api/admin/list-access', {
          headers: { 'x-admin-password': adminPassword },
          cache: 'no-store',
        });
        if (accessRes.ok) {
          const access = await accessRes.json();
          const uniqueEmails = new Set<string>();
          const addEmails = (records: Array<{ email?: string }> = []) => {
            records.forEach((record) => {
              if (record.email) uniqueEmails.add(record.email.toLowerCase());
            });
          };
          addEmails(access.marketAssassin);
          addEmails(access.opportunityScoutPro);
          addEmails(access.contentGenerator);
          addEmails(access.recompete);
          addEmails(access.database);
          setToolAccessSummary({
            marketAssassin: access.marketAssassin?.length || 0,
            opportunityHunterPro: access.opportunityScoutPro?.length || 0,
            contentReaper: access.contentGenerator?.length || 0,
            recompete: access.recompete?.length || 0,
            contractorDb: access.database?.length || 0,
            uniqueEmails: uniqueEmails.size,
          });
        }
      } catch {
        setToolAccessSummary(null);
      }
      try {
        const accountRes = await fetch(`/api/admin/mi-account-setup?password=${encodeURIComponent(adminPassword)}&limit=1`, {
          cache: 'no-store',
        });
        if (accountRes.ok) {
          const accountData = await accountRes.json();
          if (accountData.success && accountData.summary) {
            setMiAccountSummary(accountData.summary);
          }
        }
      } catch {
        setMiAccountSummary(null);
      }
      setPassword(adminPassword);
      sessionStorage.setItem('adminAuth', 'true');
      sessionStorage.setItem('adminPassword', adminPassword);
      setAuthenticated(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [password]);

  useEffect(() => {
    if (restoredSession.current) return;
    restoredSession.current = true;

    const storedPassword = sessionStorage.getItem('adminPassword');
    if (storedPassword) {
      setPassword(storedPassword);
      fetchDashboard(storedPassword);
    }
  }, [fetchDashboard]);

  useEffect(() => {
    // Auto-refresh every 60 seconds if authenticated
    if (authenticated) {
      const interval = setInterval(fetchDashboard, 60000);
      return () => clearInterval(interval);
    }
  }, [authenticated, fetchDashboard]);

  useEffect(() => {
    if (!loading) {
      setLoadingStep(0);
      return;
    }

    const interval = setInterval(() => {
      setLoadingStep((step) => step + 1);
    }, 1400);

    return () => clearInterval(interval);
  }, [loading]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    fetchDashboard(password);
  };

  const handleAction = async (action: string, extraBody: Record<string, unknown> = {}) => {
    setActionResult(null);
    try {
      const res = await fetch(`/api/admin/dashboard?password=${password}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, email: testEmail, ...extraBody })
      });
      const json = await res.json();
      setActionResult(`${action}: ${JSON.stringify(json, null, 2)}`);
      if (
        (action === 'preview-profile-reminders' || action === 'send-profile-reminders') &&
        json?.result?.summary
      ) {
        setProfileReminderRun({
          action,
          mode: json.result.mode || action,
          summary: json.result.summary,
          results: json.result.results || [],
          completedAt: new Date().toISOString(),
        });
      }
      // Refresh data after action
      setTimeout(fetchDashboard, 2000);
    } catch (e) {
      setActionResult(`Error: ${e}`);
    }
  };

  if (!authenticated) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center p-4">
        <div className="bg-gray-800 rounded-lg p-8 max-w-md w-full">
          <h1 className="text-2xl font-bold text-white mb-6">Admin Dashboard</h1>
          <form onSubmit={handleLogin}>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter admin password"
              className="w-full px-4 py-3 rounded bg-gray-700 text-white border border-gray-600 focus:border-purple-500 focus:outline-none mb-4"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-purple-600 hover:bg-purple-700 text-white font-semibold rounded transition-colors"
            >
              {loading ? 'Loading...' : 'Login'}
            </button>
          </form>
          {loading && <DashboardLoadingVisual messageIndex={loadingStep} />}
          {error && <p className="mt-4 text-red-400">{error}</p>}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="w-full max-w-lg rounded-lg bg-gray-800 p-8 shadow-xl">
          <h1 className="text-2xl font-bold text-white">Admin Dashboard</h1>
          <p className="mt-2 text-sm text-gray-400">
            The admin view is gathering live delivery, engagement, and customer result metrics.
          </p>
          <DashboardLoadingVisual messageIndex={loadingStep} />
        </div>
      </div>
    );
  }

  const profileReminderMath = profileReminderRun
    ? {
        total: profileReminderRun.summary.usersWithEmptyProfiles,
        recentlyReminded: profileReminderRun.summary.skippedRecentlyReminded || 0,
        alreadyPassed: profileReminderRun.summary.cursorSkipped || 0,
        processed: profileReminderRun.summary.processed || 0,
        remaining: profileReminderRun.summary.remaining || 0,
      }
    : null;
  const profileReminderMathAddsUp = profileReminderMath
    ? profileReminderMath.total ===
      profileReminderMath.recentlyReminded +
      profileReminderMath.alreadyPassed +
      profileReminderMath.processed +
      profileReminderMath.remaining
    : true;
  const samCacheAgeHours = data.dataHealth.samCacheLastUpdate
    ? Math.round((Date.now() - new Date(data.dataHealth.samCacheLastUpdate).getTime()) / (1000 * 60 * 60))
    : null;
  const alertAttempts = data.emailOperations.alerts.sent + data.emailOperations.alerts.failed;
  const alertProcessed = alertAttempts + data.emailOperations.alerts.skipped;
  const alertAudience = data.miGrowth?.audience.activeAlerts || data.userHealth.alertsEnabledTotal;
  const briefingAttempts = data.emailOperations.briefings.sent + data.emailOperations.briefings.failed;
  const briefingProcessed = briefingAttempts + data.emailOperations.briefings.skipped + data.emailOperations.briefings.pending;
  const briefingAudience = data.miGrowth?.audience.briefingsEligible || data.userHealth.briefingsCronEligible;
  const profileReminderRemaining = profileReminderRun?.summary?.remaining;
  const opsChecks = [
    {
      label: 'Daily alerts',
      value: `${data.emailOperations.alerts.sent} sent`,
      detail: `${data.emailOperations.alerts.failed} failed, ${data.emailOperations.alerts.skipped} skipped`,
      ok: data.emailOperations.alerts.sent > 0 && data.emailOperations.alerts.failed === 0,
      href: '#daily-alerts-delivery',
    },
    {
      label: 'Briefings',
      value: `${data.emailOperations.briefings.sent} sent`,
      detail: `${data.emailOperations.briefings.failed} failed, ${data.emailOperations.briefings.pending} pending`,
      ok: data.emailOperations.briefings.sent > 0 && data.emailOperations.briefings.failed === 0 && data.emailOperations.briefings.pending === 0,
      href: '#briefings-delivery',
    },
    {
      label: 'Weekly digest',
      value: `${data.weeklyAlerts.remaining} remaining`,
      detail: `Cycle ${data.weeklyAlerts.cycleDate}`,
      ok: data.weeklyAlerts.remaining === 0,
      href: '#weekly-digest',
    },
    {
      label: 'Dead letter',
      value: `${data.deadLetter.pending} pending`,
      detail: `${data.deadLetter.exhausted} exhausted`,
      ok: data.deadLetter.pending === 0,
      href: '#dead-letter-queue',
    },
    {
      label: 'Profile reminders',
      value: typeof profileReminderRemaining === 'number' ? `${profileReminderRemaining} reminder queue` : `${data.userHealth.briefingsProfileIncomplete} incomplete`,
      detail: `${data.userHealth.briefingsProfileIncomplete} profiles still incomplete`,
      ok: typeof profileReminderRemaining === 'number' ? profileReminderRemaining === 0 : data.userHealth.briefingsProfileIncomplete === 0,
      href: '#profile-reminder-agent',
    },
    {
      label: 'SAM cache',
      value: samCacheAgeHours === null ? 'unknown' : `${samCacheAgeHours}h old`,
      detail: `${data.dataHealth.samCacheCount.toLocaleString()} cached opportunities`,
      ok: samCacheAgeHours !== null && samCacheAgeHours <= 36,
      href: '#data-health',
    },
  ];
  const commandLevers = [
    ...(data.miGrowth?.levers || []),
    ...(data.outcomeMetrics?.levers || []),
  ].slice(0, 4);
  const activationProfileGap = data.miGrowth
    ? data.miGrowth.audience.defaultProfilesOnly + data.miGrowth.audience.noProfile
    : (data.userHealth.defaultNaicsOnly || 0) + (data.userHealth.noNaics || 0);
  const profileCompletionRate = data.miGrowth?.audience.profileCompletionRate || data.userHealth.naicsPercent;
  const profilesCompletedCurrent = data.miGrowth?.acquisition.profilesCompletedOrUpdated.current || 0;
  const appActiveUsers = data.miGrowth?.app.activeUsers.current || data.betaHealth.weeklyActiveUsers;
  const appMinutes = data.miGrowth?.app.totalMinutes7d || 0;
  const emailClickRate = data.miGrowth?.email.clickRate || data.providerEmailHealth.clickRate;
  const opportunitiesClicked = data.outcomeMetrics?.findContracts.opportunityClicks || 0;
  const opportunitiesSaved = data.outcomeMetrics?.findContracts.savedOpportunities || 0;
  const pipelineAdds = data.outcomeMetrics?.winContracts.pipelineItemsCreated || 0;
  const whiteGloveSignals = data.outcomeMetrics?.winContracts.whiteGloveHelpRequests || 0;
  const briefingTrend = data.trends.briefings || [];
  const latestBriefingDay = briefingTrend[briefingTrend.length - 1];
  const latestBriefingByType = latestBriefingDay?.byType || { daily: 0, weekly: 0, pursuit: 0 };
  const baselineBriefingDays = briefingTrend
    .slice(0, Math.min(4, Math.max(briefingTrend.length - 1, 0)))
    .filter(day => ((day.byType?.daily || day.sent) > 0));
  const baselineDailyAverage = baselineBriefingDays.length > 0
    ? Math.round(
        baselineBriefingDays.reduce((sum, day) => sum + (day.byType?.daily || day.sent), 0) /
        baselineBriefingDays.length
      )
    : 0;
  const latestDailyBriefings = latestBriefingByType.daily || latestBriefingDay?.sent || 0;
  const estimatedNewEligibleBriefings = baselineDailyAverage > 0
    ? Math.max(latestDailyBriefings - baselineDailyAverage, 0)
    : 0;
  const briefingEnabledNotEligible = Math.max(data.userHealth.briefingsEnabled - briefingAudience, 0);
  const briefingMovement = [
    {
      label: 'Current eligible',
      value: briefingAudience.toLocaleString(),
      detail: 'active, enabled, unexpired entitlement',
      tone: 'text-green-300',
    },
    {
      label: 'New eligible estimate',
      value: `+${estimatedNewEligibleBriefings.toLocaleString()}`,
      detail: baselineDailyAverage > 0 ? `vs ${baselineDailyAverage.toLocaleString()} baseline` : 'needs more history',
      tone: 'text-purple-300',
    },
    {
      label: 'Profile incomplete',
      value: data.userHealth.briefingsProfileIncomplete.toLocaleString(),
      detail: 'eligible users who still need setup',
      tone: 'text-orange-300',
    },
    {
      label: 'Expired',
      value: data.userHealth.briefingsExpired.toLocaleString(),
      detail: 'entitlement expired',
      tone: 'text-yellow-300',
    },
    {
      label: 'Enabled not eligible',
      value: briefingEnabledNotEligible.toLocaleString(),
      detail: 'enabled, but blocked by access/status',
      tone: 'text-gray-300',
    },
    {
      label: 'Pursuit sends',
      value: latestBriefingByType.pursuit.toLocaleString(),
      detail: latestBriefingDay ? `on ${latestBriefingDay.date}` : 'latest day',
      tone: 'text-amber-300',
    },
    {
      label: 'Failed/skipped',
      value: `${(latestBriefingDay?.failed || 0).toLocaleString()} / ${(latestBriefingDay?.skipped || 0).toLocaleString()}`,
      detail: latestBriefingDay ? `failed / skipped on ${latestBriefingDay.date}` : 'latest day',
      tone: 'text-red-300',
    },
  ];

  return (
    <div className="min-h-screen bg-gray-900 p-6">
      <div className="max-w-7xl mx-auto">
        {/* Navigation Tabs */}
        <div className="bg-gray-800 rounded-lg mb-6">
          <div className="flex items-center gap-1 p-2">
            <span className="text-gray-500 text-sm mr-4">Admin:</span>
            {adminTabs.map((tab) => {
              const isActive = tab.href === '/admin/dashboard';
              return (
                <a
                  key={tab.href}
                  href={tab.href}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-purple-600 text-white'
                      : 'text-gray-400 hover:bg-gray-700 hover:text-white'
                  }`}
                >
                  {tab.icon} {tab.label}
                </a>
              );
            })}
          </div>
        </div>

        {/* Header */}
        <div className="flex justify-between items-center mb-8">
          <div>
            <h1 className="text-3xl font-bold text-white">Mindy Admin</h1>
            <p className="text-gray-400">Last updated: {new Date(data.timestamp).toLocaleString()}</p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={async () => {
                setBriefLoading(true);
                try {
                  const res = await fetch(`/api/admin/generate-daily-brief?password=${encodeURIComponent(password)}`);
                  if (res.ok) {
                    const json = await res.json();
                    if (json.success && json.brief) {
                      setDailyBrief(json.brief);
                    }
                  }
                } catch (e) {
                  console.error('Failed to generate brief:', e);
                } finally {
                  setBriefLoading(false);
                }
              }}
              disabled={briefLoading}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded transition-colors flex items-center gap-2"
            >
              {briefLoading ? (
                <>
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  Generating...
                </>
              ) : (
                <>
                  <span>📋</span>
                  Generate Daily Brief
                </>
              )}
            </button>
            <button
              onClick={async () => {
                setQualifyLoading(true);
                try {
                  const res = await fetch(`/api/admin/qualify-customers?password=${encodeURIComponent(password)}`);
                  if (res.ok) {
                    const json = await res.json();
                    if (json.success) {
                      setQualifiedCustomers({
                        summary: json.summary,
                        lists: json.lists,
                        generatedAt: json.generatedAt,
                      });
                    }
                  }
                } catch (e) {
                  console.error('Failed to qualify customers:', e);
                } finally {
                  setQualifyLoading(false);
                }
              }}
              disabled={qualifyLoading}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded transition-colors flex items-center gap-2"
            >
              {qualifyLoading ? (
                <>
                  <svg className="animate-spin h-4 w-4" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  Qualifying...
                </>
              ) : (
                <>
                  <span>👥</span>
                  Qualify Customers
                </>
              )}
            </button>
            <button
              onClick={() => fetchDashboard()}
              disabled={loading}
              className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded transition-colors"
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Daily Brief Panel */}
        {dailyBrief && (
          <div id="daily-brief" className="mb-6 bg-gradient-to-br from-emerald-950/40 to-gray-800 rounded-lg border border-emerald-700/50 p-6">
            <div className="flex justify-between items-start mb-4">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <span>📋</span> MI Daily Brief
                </h2>
                <p className="text-gray-400 text-sm">Generated {new Date(dailyBrief.generatedAt).toLocaleString()}</p>
              </div>
              <div className="flex items-center gap-3">
                <div className={`px-3 py-1 rounded-full text-sm font-semibold ${
                  dailyBrief.healthScore >= 80 ? 'bg-emerald-600/30 text-emerald-300' :
                  dailyBrief.healthScore >= 60 ? 'bg-yellow-600/30 text-yellow-300' :
                  dailyBrief.healthScore >= 40 ? 'bg-orange-600/30 text-orange-300' :
                  'bg-red-600/30 text-red-300'
                }`}>
                  {dailyBrief.healthLabel} ({dailyBrief.healthScore}/100)
                </div>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(dailyBrief.slackSummary);
                    setActionResult('Copied to clipboard!');
                    setTimeout(() => setActionResult(null), 2000);
                  }}
                  className="px-3 py-1 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded transition-colors"
                >
                  Copy for Slack
                </button>
                <button
                  onClick={() => setDailyBrief(null)}
                  className="text-gray-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Decision Levers */}
            {dailyBrief.levers.length > 0 && (
              <div className="mb-6 p-4 bg-gray-900/50 rounded-lg border border-gray-700">
                <h3 className="text-sm font-semibold text-gray-300 uppercase tracking-wide mb-3">Decision Levers</h3>
                <div className="space-y-2">
                  {dailyBrief.levers.map((lever, i) => (
                    <div key={i} className={`flex items-start gap-3 p-3 rounded-lg ${
                      lever.priority === 'critical' ? 'bg-red-950/50 border border-red-800/50' :
                      lever.priority === 'high' ? 'bg-orange-950/50 border border-orange-800/50' :
                      lever.priority === 'medium' ? 'bg-yellow-950/50 border border-yellow-800/50' :
                      'bg-gray-800/50 border border-gray-700/50'
                    }`}>
                      <span className={`px-2 py-0.5 rounded text-xs font-semibold uppercase ${
                        lever.priority === 'critical' ? 'bg-red-700 text-red-100' :
                        lever.priority === 'high' ? 'bg-orange-700 text-orange-100' :
                        lever.priority === 'medium' ? 'bg-yellow-700 text-yellow-100' :
                        'bg-gray-600 text-gray-200'
                      }`}>
                        {lever.priority}
                      </span>
                      <div className="flex-1">
                        <p className="text-white font-medium">{lever.action}</p>
                        <p className="text-gray-400 text-sm">{lever.signal}</p>
                        {lever.metric && <p className="text-gray-500 text-xs mt-1">{lever.metric}</p>}
                      </div>
                      <span className="text-gray-500 text-sm">{lever.owner}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* 10 Questions */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {dailyBrief.answers.map((item, i) => (
                <div key={i} className={`p-3 rounded-lg border ${
                  item.status === 'good' ? 'bg-emerald-950/30 border-emerald-700/30' :
                  item.status === 'warning' ? 'bg-yellow-950/30 border-yellow-700/30' :
                  item.status === 'critical' ? 'bg-red-950/30 border-red-700/30' :
                  'bg-gray-800/50 border-gray-700/30'
                }`}>
                  <p className="text-gray-400 text-xs font-medium mb-1">{item.question}</p>
                  <p className={`text-sm ${
                    item.status === 'good' ? 'text-emerald-200' :
                    item.status === 'warning' ? 'text-yellow-200' :
                    item.status === 'critical' ? 'text-red-200' :
                    'text-gray-200'
                  }`}>{item.answer}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Qualified Customers Panel */}
        {qualifiedCustomers && (
          <div id="qualified-customers" className="mb-6 bg-gradient-to-br from-amber-950/40 to-gray-800 rounded-lg border border-amber-700/50 p-6">
            <div className="flex justify-between items-start mb-4">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <span>👥</span> Customer Qualification Agent
                </h2>
                <p className="text-gray-400 text-sm">Generated {new Date(qualifiedCustomers.generatedAt).toLocaleString()}</p>
              </div>
              <div className="flex items-center gap-3">
                <div className="px-3 py-1 rounded-full text-sm font-semibold bg-amber-600/30 text-amber-300">
                  {qualifiedCustomers.summary.totalScored} customers scored
                </div>
                <a
                  href={`/api/admin/qualify-customers?password=${encodeURIComponent(password)}&format=csv`}
                  className="px-3 py-1 bg-gray-700 hover:bg-gray-600 text-white text-sm rounded transition-colors"
                >
                  Export CSV
                </a>
                <button
                  onClick={() => setQualifiedCustomers(null)}
                  className="text-gray-400 hover:text-white"
                >
                  ✕
                </button>
              </div>
            </div>

            {/* Segment Summary */}
            <div className="mb-6 p-4 bg-gray-900/50 rounded-lg border border-gray-700">
              <h3 className="text-sm font-semibold text-gray-300 uppercase tracking-wide mb-3">Segment Distribution</h3>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
                {Object.entries(qualifiedCustomers.summary.bySegment).map(([segment, count]) => (
                  <div key={segment} className={`p-3 rounded-lg text-center ${
                    segment === '10-10 Candidate' ? 'bg-emerald-950/50 border border-emerald-800/50' :
                    segment === 'White-glove Candidate' ? 'bg-purple-950/50 border border-purple-800/50' :
                    segment === 'MI Pro Upgrade' ? 'bg-blue-950/50 border border-blue-800/50' :
                    segment === 'Rescue Candidate' ? 'bg-orange-950/50 border border-orange-800/50' :
                    segment === 'Activation Candidate' ? 'bg-yellow-950/50 border border-yellow-800/50' :
                    'bg-gray-800/50 border border-gray-700/50'
                  }`}>
                    <p className="text-2xl font-bold text-white">{count}</p>
                    <p className="text-xs text-gray-400">{segment}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Outreach Lists */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Founder Calls */}
              <div className="bg-emerald-950/30 rounded-lg border border-emerald-800/30 p-4">
                <h3 className="text-sm font-semibold text-emerald-300 uppercase tracking-wide mb-3">
                  Top 10 for Founder Calls
                </h3>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {qualifiedCustomers.lists.founderCalls.length === 0 ? (
                    <p className="text-gray-500 text-sm">No 10-10 candidates found</p>
                  ) : (
                    qualifiedCustomers.lists.founderCalls.map((c, i) => (
                      <div key={i} className="flex items-start gap-2 p-2 bg-gray-900/50 rounded">
                        <span className="text-emerald-400 font-bold text-sm">{i + 1}.</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-white text-sm truncate">{c.email}</p>
                          <p className="text-gray-500 text-xs truncate">{c.why}</p>
                        </div>
                        <span className="text-emerald-300 text-xs font-mono">{c.score}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Sales Outreach */}
              <div className="bg-purple-950/30 rounded-lg border border-purple-800/30 p-4">
                <h3 className="text-sm font-semibold text-purple-300 uppercase tracking-wide mb-3">
                  Top 25 for Sales Outreach
                </h3>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {qualifiedCustomers.lists.salesOutreach.length === 0 ? (
                    <p className="text-gray-500 text-sm">No sales outreach candidates found</p>
                  ) : (
                    qualifiedCustomers.lists.salesOutreach.slice(0, 10).map((c, i) => (
                      <div key={i} className="flex items-start gap-2 p-2 bg-gray-900/50 rounded">
                        <span className="text-purple-400 font-bold text-sm">{i + 1}.</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-white text-sm truncate">{c.email}</p>
                          <p className="text-gray-500 text-xs">{c.segment}</p>
                        </div>
                        <span className="text-purple-300 text-xs font-mono">{c.score}</span>
                      </div>
                    ))
                  )}
                  {qualifiedCustomers.lists.salesOutreach.length > 10 && (
                    <p className="text-gray-500 text-xs text-center pt-2">
                      +{qualifiedCustomers.lists.salesOutreach.length - 10} more in CSV export
                    </p>
                  )}
                </div>
              </div>

              {/* MI Pro Upgrades */}
              <div className="bg-blue-950/30 rounded-lg border border-blue-800/30 p-4">
                <h3 className="text-sm font-semibold text-blue-300 uppercase tracking-wide mb-3">
                  Mindy Pro Upgrade Targets
                </h3>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {qualifiedCustomers.lists.upgradeTargets.length === 0 ? (
                    <p className="text-gray-500 text-sm">No upgrade candidates found</p>
                  ) : (
                    qualifiedCustomers.lists.upgradeTargets.slice(0, 10).map((c, i) => (
                      <div key={i} className="flex items-start gap-2 p-2 bg-gray-900/50 rounded">
                        <span className="text-blue-400 font-bold text-sm">{i + 1}.</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-white text-sm truncate">{c.email}</p>
                          <p className="text-gray-500 text-xs truncate">{c.why}</p>
                        </div>
                        <span className="text-blue-300 text-xs font-mono">{c.score}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              {/* Rescue Candidates */}
              <div className="bg-orange-950/30 rounded-lg border border-orange-800/30 p-4">
                <h3 className="text-sm font-semibold text-orange-300 uppercase tracking-wide mb-3">
                  Rescue Candidates (Paid but Inactive)
                </h3>
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {qualifiedCustomers.lists.rescueCandidates.length === 0 ? (
                    <p className="text-gray-500 text-sm">No rescue candidates found</p>
                  ) : (
                    qualifiedCustomers.lists.rescueCandidates.slice(0, 10).map((c, i) => (
                      <div key={i} className="flex items-start gap-2 p-2 bg-gray-900/50 rounded">
                        <span className="text-orange-400 font-bold text-sm">{i + 1}.</span>
                        <div className="flex-1 min-w-0">
                          <p className="text-white text-sm truncate">{c.email}</p>
                          <p className="text-gray-500 text-xs">${c.totalSpent.toFixed(0)} spent • {c.issue}</p>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* System Alerts */}
        {data.systemAlerts.length > 0 && (
          <div className="mb-6 space-y-2">
            {data.systemAlerts.map((alert, i) => {
              const action = getSystemAlertAction(alert);
              const tone =
                alert.level === 'critical'
                  ? {
                      card: 'bg-red-950/60 border-red-700 text-red-100',
                      pill: 'bg-red-800/70 text-red-50 hover:bg-red-700',
                      note: 'text-red-200/80',
                    }
                  : alert.level === 'warning'
                    ? {
                        card: 'bg-yellow-950/50 border-yellow-700 text-yellow-100',
                        pill: 'bg-yellow-600/30 text-yellow-50 hover:bg-yellow-600/45',
                        note: 'text-yellow-100/75',
                      }
                    : {
                        card: 'bg-blue-950/50 border-blue-700 text-blue-100',
                        pill: 'bg-blue-700/50 text-blue-50 hover:bg-blue-600/60',
                        note: 'text-blue-100/75',
                      };

              return (
                <div
                  key={i}
                  className={`rounded-lg border px-4 py-3 ${tone.card}`}
                >
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div>
                      <p className="font-medium">{alert.message}</p>
                      <p className={`mt-1 text-sm ${tone.note}`}>{action.note}</p>
                    </div>
                    <a
                      href={action.href}
                      className={`shrink-0 rounded px-3 py-2 text-sm font-semibold transition-colors ${tone.pill}`}
                    >
                      {action.label}
                    </a>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* MI Command Center */}
        <div className="bg-gray-800 rounded-lg p-6 mb-8 border border-purple-900/40">
          <div className="flex flex-col gap-3 mb-5 lg:flex-row lg:items-start lg:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-purple-300">Market Intelligence Command Center</p>
              <h2 className="mt-1 text-2xl font-bold text-white">Are customers moving toward federal contract wins?</h2>
              <p className="mt-1 text-sm text-gray-400">
                Business-health readout first: activation, engagement, and movement from discovery into pursuit.
              </p>
            </div>
            <span className="shrink-0 rounded bg-gray-700 px-3 py-2 text-xs text-gray-300">
              Last {data.miGrowth?.periodDays || data.outcomeMetrics?.periodDays || 7} days
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
            <div className="rounded-lg border border-emerald-800/40 bg-emerald-950/15 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-white">1. Activation</h3>
                  <p className="mt-1 text-sm text-emerald-100/70">Are new users getting configured?</p>
                </div>
                <span className="rounded bg-emerald-900/60 px-2 py-1 text-xs font-semibold text-emerald-100">
                  Setup
                </span>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">New/imported</p>
                  <p className="text-2xl font-bold text-white">{(data.miGrowth?.acquisition.signups.current || 0).toLocaleString()}</p>
                  {data.miGrowth && (
                    <p className={`mt-1 text-xs ${trendClass(data.miGrowth.acquisition.signups)}`}>
                      {formatSignedDelta(data.miGrowth.acquisition.signups.delta)}
                    </p>
                  )}
                </div>
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">Profiles done</p>
                  <p className="text-2xl font-bold text-emerald-300">{profilesCompletedCurrent.toLocaleString()}</p>
                  <p className="mt-1 text-xs text-gray-500">{profileCompletionRate} total</p>
                </div>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Active alert audience</span>
                  <span className="font-mono text-white">{alertAudience.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Need custom profile</span>
                  <span className="font-mono text-yellow-300">{activationProfileGap.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Briefings eligible</span>
                  <span className="font-mono text-white">{briefingAudience.toLocaleString()}</span>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-purple-800/40 bg-purple-950/15 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-white">2. Engagement</h3>
                  <p className="mt-1 text-sm text-purple-100/70">Are they spending time in MI?</p>
                </div>
                <span className="rounded bg-purple-900/60 px-2 py-1 text-xs font-semibold text-purple-100">
                  Usage
                </span>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">App active users</p>
                  <p className="text-2xl font-bold text-purple-300">{appActiveUsers.toLocaleString()}</p>
                  <p className="mt-1 text-xs text-gray-500">{data.miGrowth?.app.activeToday || data.betaHealth.dailyActiveUsers} active today</p>
                </div>
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">Time in MI</p>
                  <p className="text-2xl font-bold text-white">{formatMinutes(appMinutes)}</p>
                  <p className="mt-1 text-xs text-gray-500">{formatMinutes(data.miGrowth?.app.avgMinutesPerActiveUser || 0)}/user</p>
                </div>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Email click rate</span>
                  <span className="font-mono text-blue-300">{emailClickRate}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Email opened/clicked</span>
                  <span className="font-mono text-white">{data.betaHealth.weeklyActiveUsers.toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Top panel</span>
                  <span className="max-w-[9rem] truncate text-right font-mono text-white">
                    {data.miGrowth?.app.topAreas[0]?.area || 'Not tracked yet'}
                  </span>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-blue-800/40 bg-blue-950/15 p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-semibold text-white">3. Outcomes</h3>
                  <p className="mt-1 text-sm text-blue-100/70">Are they moving from find to pursue?</p>
                </div>
                <span className="rounded bg-blue-900/60 px-2 py-1 text-xs font-semibold text-blue-100">
                  Results
                </span>
              </div>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">Opp clicks</p>
                  <p className="text-2xl font-bold text-white">{opportunitiesClicked.toLocaleString()}</p>
                  <p className="mt-1 text-xs text-gray-500">{opportunitiesSaved.toLocaleString()} saved</p>
                </div>
                <div className="rounded bg-gray-900/60 p-3">
                  <p className="text-xs text-gray-500">Pipeline adds</p>
                  <p className="text-2xl font-bold text-blue-300">{pipelineAdds.toLocaleString()}</p>
                  <p className="mt-1 text-xs text-yellow-300">{whiteGloveSignals.toLocaleString()} GCG help</p>
                </div>
              </div>
              <div className="mt-4 space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Pursuit briefs</span>
                  <span className="font-mono text-purple-300">{(data.outcomeMetrics?.findContracts.pursuitBriefsSent || 0).toLocaleString()}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Submitted/Won</span>
                  <span className="font-mono text-emerald-300">
                    {((data.outcomeMetrics?.winContracts.submitted || 0) + (data.outcomeMetrics?.winContracts.won || 0)).toLocaleString()}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-gray-300">Current read</span>
                  <span className="max-w-[10rem] truncate text-right text-white">
                    {data.outcomeMetrics?.verdicts.winContracts || 'Needs data'}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {commandLevers.length > 0 && (
            <div className="mt-5 rounded-lg border border-hairline bg-ground-deep/40 p-4">
              <h3 className="text-sm font-semibold text-white mb-3">What To Do Next</h3>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-4">
                {commandLevers.map((lever) => (
                  <div key={`${lever.priority}-${lever.label}`} className="rounded bg-gray-900/70 p-3">
                    <span className={`text-xs font-semibold uppercase ${
                      lever.priority === 'high' ? 'text-red-300' : lever.priority === 'medium' ? 'text-yellow-300' : 'text-gray-400'
                    }`}>
                      {lever.priority}
                    </span>
                    <p className="mt-1 text-sm font-semibold text-white">{lever.label}</p>
                    <p className="mt-1 text-xs leading-5 text-gray-400">{lever.detail}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Daily Ops Checklist */}
        <div id="ops-checklist" className="scroll-mt-6 bg-gray-800 rounded-lg p-6 mb-8">
          <div className="flex flex-col gap-2 mb-5 md:flex-row md:items-start md:justify-between">
            <div>
              <h2 className="text-xl font-semibold text-white">System Health Checklist</h2>
              <p className="text-sm text-gray-400">
                Delivery, queues, reminders, and data freshness. Important, but separate from customer progress.
              </p>
            </div>
            <span className="text-xs text-gray-500 bg-gray-700 px-2 py-1 rounded">
              Reporting date {data.displayDate}
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {opsChecks.map((check) => (
              <a
                key={check.label}
                href={check.href}
                className={`rounded-lg border p-4 transition-colors ${
                  check.ok
                    ? 'border-green-700/40 bg-green-950/20 hover:bg-green-950/30'
                    : 'border-yellow-700/50 bg-yellow-950/20 hover:bg-yellow-950/30'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-white">{check.label}</p>
                    <p className="mt-1 text-2xl font-bold text-white">{check.value}</p>
                    <p className="mt-1 text-xs text-gray-400">{check.detail}</p>
                  </div>
                  <span className={`rounded px-2 py-1 text-xs font-semibold ${
                    check.ok ? 'bg-green-900/70 text-green-200' : 'bg-yellow-900/70 text-yellow-100'
                  }`}>
                    {check.ok ? 'OK' : 'Needs review'}
                  </span>
                </div>
              </a>
            ))}
          </div>
        </div>

        {/* Trend charts — reads daily_metric_snapshots (history), so this shows
            change over time instead of a single live snapshot. */}
        <MetricTrends password={password} />

        {/* MI Growth & Engagement */}
        {data.miGrowth && (
          <div className="bg-gray-800 rounded-lg p-6 mb-8">
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 className="text-xl font-semibold text-white">Mindy Growth & Engagement</h2>
                <p className="text-sm text-gray-400">
                  Current user inventory is separated from 7-day movement, email clicks, and app time.
                </p>
              </div>
              <span className="text-xs text-gray-500 bg-gray-700 px-2 py-1 rounded">
                Last {data.miGrowth.periodDays} days
              </span>
            </div>

            <div className="mb-5 rounded-lg border border-blue-900/50 bg-blue-950/20 p-3 text-xs leading-5 text-blue-100/80">
              Deltas compare the last {data.miGrowth.periodDays} days against the prior {data.miGrowth.periodDays} days, so they can go down even when total profiles go up. Inventory totals live in Audience Funnel.
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
              <div className="bg-gray-900/60 rounded-lg p-4">
                <p className="text-gray-400 text-sm">New or Imported Users</p>
                <p className="text-3xl font-bold text-white">{data.miGrowth.acquisition.signups.current.toLocaleString()}</p>
                <p className={`text-xs mt-1 ${trendClass(data.miGrowth.acquisition.signups)}`}>
                  {formatSignedDelta(data.miGrowth.acquisition.signups.delta)} vs prior {data.miGrowth.periodDays}d
                </p>
              </div>
              <div className="bg-gray-900/60 rounded-lg p-4">
                <p className="text-gray-400 text-sm">Profile Setups/Updates</p>
                <p className="text-3xl font-bold text-green-400">{data.miGrowth.acquisition.profilesCompletedOrUpdated.current.toLocaleString()}</p>
                <p className={`text-xs mt-1 ${trendClass(data.miGrowth.acquisition.profilesCompletedOrUpdated)}`}>
                  activity window, {formatSignedDelta(data.miGrowth.acquisition.profilesCompletedOrUpdated.delta)} vs prior {data.miGrowth.periodDays}d
                </p>
              </div>
              <div className="bg-gray-900/60 rounded-lg p-4">
                <p className="text-gray-400 text-sm">App Active Users</p>
                <p className="text-3xl font-bold text-purple-300">{data.miGrowth.app.activeUsers.current.toLocaleString()}</p>
                <p className={`text-xs mt-1 ${trendClass(data.miGrowth.app.activeUsers)}`}>
                  {data.miGrowth.app.activeToday.toLocaleString()} active today
                </p>
              </div>
              <div className="bg-gray-900/60 rounded-lg p-4">
                <p className="text-gray-400 text-sm">Time In MI</p>
                <p className="text-3xl font-bold text-white">{formatMinutes(data.miGrowth.app.totalMinutes7d)}</p>
                <p className="text-xs text-gray-500 mt-1">
                  {formatMinutes(data.miGrowth.app.avgMinutesPerActiveUser)} per active user
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
              <div className="bg-gray-900/60 rounded-lg p-4">
                <h3 className="text-sm font-semibold text-white mb-1">Audience Funnel</h3>
                <p className="mb-3 text-xs text-gray-500">Current inventory, not a 7-day trend.</p>
                <div className="space-y-2 text-sm">
                  <div className="flex justify-between"><span className="text-gray-400">Total users</span><span className="font-mono text-white">{data.miGrowth.audience.totalUsers.toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Active alert audience</span><span className="font-mono text-white">{data.miGrowth.audience.activeAlerts.toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Custom profiles</span><span className="font-mono text-green-400">{data.miGrowth.audience.customProfiles.toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Default profile only</span><span className="font-mono text-yellow-300">{data.miGrowth.audience.defaultProfilesOnly.toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">No profile yet</span><span className="font-mono text-red-300">{data.miGrowth.audience.noProfile.toLocaleString()}</span></div>
                  <div className="flex justify-between pt-2 border-t border-gray-700"><span className="text-gray-400">Briefings eligible</span><span className="font-mono text-white">{data.miGrowth.audience.briefingsEligible.toLocaleString()}</span></div>
                  <div className="flex justify-between"><span className="text-gray-400">Briefings blocked: need profile</span><span className="font-mono text-orange-300">{data.miGrowth.audience.briefingsProfileIncomplete.toLocaleString()}</span></div>
                </div>
              </div>

              <div className="bg-gray-900/60 rounded-lg p-4">
                <h3 className="text-sm font-semibold text-white mb-1">Email Click Tracking</h3>
                <p className="text-xs text-gray-500 mb-3">Provider clicks from email links. These are not the same as saved feedback records.</p>
                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div><p className="text-gray-500">Sent</p><p className="font-mono text-white">{data.miGrowth.email.sent7d.toLocaleString()}</p></div>
                  <div><p className="text-gray-500">Delivered</p><p className="font-mono text-green-400">{data.miGrowth.email.delivered7d.toLocaleString()}</p></div>
                  <div><p className="text-gray-500">Open Rate</p><p className="font-mono text-white">{data.miGrowth.email.openRate}</p></div>
                  <div><p className="text-gray-500">Click Rate</p><p className="font-mono text-blue-300">{data.miGrowth.email.clickRate}</p></div>
                </div>
                {data.miGrowth.email.topLinks.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-gray-700">
                    <p className="text-xs text-gray-500 mb-2">Top clicked email links</p>
                    <div className="flex flex-wrap gap-2">
                      {data.miGrowth.email.topLinks.slice(0, 4).map(link => (
                        <span key={link.label} className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-200">
                          {link.label}: {link.count}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-gray-900/60 rounded-lg p-4">
                <h3 className="text-sm font-semibold text-white mb-3">Where Time Goes</h3>
                {data.miGrowth.app.topAreas.length > 0 ? (
                  <div className="space-y-2">
                    {data.miGrowth.app.topAreas.map(area => (
                      <div key={area.area} className="flex items-center justify-between gap-3 text-sm">
                        <span className="truncate text-gray-300">{area.area}</span>
                        <span className="shrink-0 font-mono text-white">{formatMinutes(area.minutes)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-gray-500">{data.miGrowth.app.trackingNote}</p>
                )}
              </div>
            </div>

            {data.miGrowth.levers.length > 0 && (
              <div className="mt-5 rounded-lg border border-hairline bg-ground-deep/40 p-4">
                <h3 className="text-sm font-semibold text-white mb-3">Levers To Pull</h3>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                  {data.miGrowth.levers.slice(0, 3).map((lever) => (
                    <div key={lever.label} className="rounded bg-gray-900/70 p-3">
                      <span className={`text-xs font-semibold uppercase ${
                        lever.priority === 'high' ? 'text-red-300' : lever.priority === 'medium' ? 'text-yellow-300' : 'text-gray-400'
                      }`}>
                        {lever.priority}
                      </span>
                      <p className="mt-1 text-sm font-semibold text-white">{lever.label}</p>
                      <p className="mt-1 text-xs text-gray-400">{lever.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Customer Results */}
        {data.outcomeMetrics && (
          <div className="bg-gray-800 rounded-lg p-6 mb-8">
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 className="text-xl font-semibold text-white">Customer Results Funnel</h2>
                <p className="text-sm text-gray-400">
                  Answers whether MI helps users find contracts and move toward winning them.
                </p>
              </div>
              <span className="text-xs text-gray-500 bg-gray-700 px-2 py-1 rounded">
                Last {data.outcomeMetrics.periodDays} days
              </span>
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 mb-5">
              <div className="rounded-lg border border-emerald-800/40 bg-emerald-950/15 p-4">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-lg font-semibold text-white">Find Federal Contracts</h3>
                    <p className="mt-1 text-sm text-emerald-200/70">{data.outcomeMetrics.verdicts.findContracts}</p>
                  </div>
                  <span className="rounded bg-emerald-900/60 px-2 py-1 text-xs font-semibold text-emerald-100">Discovery</span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Opp Clicks</p>
                    <p className="text-2xl font-bold text-white">{data.outcomeMetrics.findContracts.opportunityClicks.toLocaleString()}</p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Clickers</p>
                    <p className="text-2xl font-bold text-white">{data.outcomeMetrics.findContracts.uniqueClickers.toLocaleString()}</p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Saved Opps</p>
                    <p className="text-2xl font-bold text-emerald-300">{data.outcomeMetrics.findContracts.savedOpportunities.toLocaleString()}</p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Pursuit Briefs</p>
                    <p className="text-2xl font-bold text-purple-300">{data.outcomeMetrics.findContracts.pursuitBriefsSent.toLocaleString()}</p>
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Top clicks</p>
                    {data.outcomeMetrics.findContracts.topClicked.length > 0 ? (
                      <div className="space-y-1">
                        {data.outcomeMetrics.findContracts.topClicked.slice(0, 4).map(item => (
                          <div key={item.label} className="flex justify-between gap-3">
                            <span className="truncate text-gray-300">{item.label}</span>
                            <span className="font-mono text-white">{item.count}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-gray-500">No opportunity clicks tracked yet.</p>
                    )}
                  </div>
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Saved by agency</p>
                    {data.outcomeMetrics.findContracts.topAgenciesSaved.length > 0 ? (
                      <div className="space-y-1">
                        {data.outcomeMetrics.findContracts.topAgenciesSaved.slice(0, 4).map(item => (
                          <div key={item.agency} className="flex justify-between gap-3">
                            <span className="truncate text-gray-300">{item.agency}</span>
                            <span className="font-mono text-white">{item.count}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-gray-500">No saved opportunities yet.</p>
                    )}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-blue-800/40 bg-blue-950/15 p-4">
                <div className="flex items-start justify-between gap-3 mb-4">
                  <div>
                    <h3 className="text-lg font-semibold text-white">Win Federal Contracts</h3>
                    <p className="mt-1 text-sm text-blue-200/70">{data.outcomeMetrics.verdicts.winContracts}</p>
                  </div>
                  <span className="rounded bg-blue-900/60 px-2 py-1 text-xs font-semibold text-blue-100">Pipeline</span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Pipeline Adds</p>
                    <p className="text-2xl font-bold text-white">{data.outcomeMetrics.winContracts.pipelineItemsCreated.toLocaleString()}</p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Active Stages</p>
                    <p className="text-2xl font-bold text-blue-300">
                      {(data.outcomeMetrics.winContracts.pursuing + data.outcomeMetrics.winContracts.bidding + data.outcomeMetrics.winContracts.submitted).toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">Submitted/Won</p>
                    <p className="text-2xl font-bold text-emerald-300">
                      {(data.outcomeMetrics.winContracts.submitted + data.outcomeMetrics.winContracts.won).toLocaleString()}
                    </p>
                  </div>
                  <div className="rounded bg-gray-900/60 p-3">
                    <p className="text-xs text-gray-500">GCG Help</p>
                    <p className="text-2xl font-bold text-yellow-300">{data.outcomeMetrics.winContracts.whiteGloveHelpRequests.toLocaleString()}</p>
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Pipeline stage</p>
                    {data.outcomeMetrics.winContracts.stageBreakdown.length > 0 ? (
                      <div className="space-y-1">
                        {data.outcomeMetrics.winContracts.stageBreakdown.map(item => (
                          <div key={item.stage} className="flex justify-between gap-3">
                            <span className="capitalize text-gray-300">{item.stage}</span>
                            <span className="font-mono text-white">{item.count}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-gray-500">No pipeline movement tracked yet.</p>
                    )}
                  </div>
                  <div>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">Next actions</p>
                    {data.outcomeMetrics.winContracts.nextActionBreakdown.length > 0 ? (
                      <div className="space-y-1">
                        {data.outcomeMetrics.winContracts.nextActionBreakdown.slice(0, 5).map(item => (
                          <div key={item.action} className="flex justify-between gap-3">
                            <span className="text-gray-300">{formatNextAction(item.action)}</span>
                            <span className="font-mono text-white">{item.count}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-gray-500">No next-action choices tracked yet.</p>
                    )}
                  </div>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-3 border-t border-gray-800 pt-3 text-sm">
                  <div className="flex justify-between"><span className="text-gray-300">Due soon</span><span className="font-mono text-yellow-300">{data.outcomeMetrics.winContracts.dueSoon}</span></div>
                  <div className="flex justify-between"><span className="text-gray-300">Pipeline value</span><span className="font-mono text-white">{formatCurrencyCompact(data.outcomeMetrics.winContracts.totalPipelineValue)}</span></div>
                  <div className="flex justify-between"><span className="text-gray-300">Recorded helpful rate</span><span className="font-mono text-white">{data.outcomeMetrics.experience.helpfulRate}</span></div>
                  <div className="flex justify-between"><span className="text-gray-300">Zero-alert users</span><span className="font-mono text-yellow-300">{data.outcomeMetrics.experience.zeroAlertUsers7d}</span></div>
                </div>
              </div>
            </div>

            {data.outcomeMetrics.levers.length > 0 && (
              <div className="rounded-lg border border-hairline bg-ground-deep/40 p-4">
                <h3 className="text-sm font-semibold text-white mb-3">Outcome Levers</h3>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                  {data.outcomeMetrics.levers.slice(0, 3).map(lever => (
                    <div key={lever.label} className="rounded bg-gray-900/70 p-3">
                      <span className={`text-xs font-semibold uppercase ${
                        lever.priority === 'high' ? 'text-red-300' : lever.priority === 'medium' ? 'text-yellow-300' : 'text-gray-400'
                      }`}>
                        {lever.priority}
                      </span>
                      <p className="mt-1 text-sm font-semibold text-white">{lever.label}</p>
                      <p className="mt-1 text-xs text-gray-400">{lever.detail}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Legacy email launch health */}
        <div className="bg-gray-800 rounded-lg p-6 mb-8">
          <div className="flex items-start justify-between gap-4 mb-5">
            <div>
              <h2 className="text-xl font-semibold text-white">Email Engagement Snapshot</h2>
              <p className="text-sm text-gray-400">Email open/click activity. Use Mindy Growth above for the primary engagement read.</p>
            </div>
            <span className="text-xs text-gray-500 bg-gray-700 px-2 py-1 rounded">Last 7 days</span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-gray-900/60 rounded-lg p-4">
              <p className="text-gray-400 text-sm">Email-Engaged Users</p>
              <p className="text-3xl font-bold text-white">{data.betaHealth.weeklyActiveUsers.toLocaleString()}</p>
              <p className="text-xs text-gray-500 mt-1">Opened or clicked</p>
            </div>
            <div className="bg-gray-900/60 rounded-lg p-4">
              <p className="text-gray-400 text-sm">Email DAU / WAU</p>
              <p className="text-3xl font-bold text-purple-300">{data.betaHealth.dauWauRatio}</p>
              <p className="text-xs text-gray-500 mt-1">{data.betaHealth.dailyActiveUsers} email-active today</p>
            </div>
            <div className="bg-gray-900/60 rounded-lg p-4">
              <p className="text-gray-400 text-sm">Alerts Audience</p>
              <p className="text-3xl font-bold text-white">{data.betaHealth.activeBetaUsers.toLocaleString()}</p>
              <p className="text-xs text-gray-500 mt-1">{data.betaHealth.queueSize.toLocaleString()} queued</p>
            </div>
            <div className="bg-gray-900/60 rounded-lg p-4">
              <p className="text-gray-400 text-sm">Profile Completion Snapshot</p>
              <p className="text-3xl font-bold text-green-400">{data.betaHealth.profileCompletionRate}</p>
              <p className="text-xs text-gray-500 mt-1">{data.betaHealth.activationRate7d} active in 7d</p>
            </div>
          </div>

          {/* Return curve — the Duolingo habit signal: are the same users coming
              back day over day? Distinct engaged users per day, last 7 days. */}
          {data.betaHealth.returnCurve && data.betaHealth.returnCurve.length > 0 && (() => {
            const curve = data.betaHealth.returnCurve!;
            const max = Math.max(...curve.map(d => d.activeUsers), 1);
            return (
              <div className="mt-5 border-t border-gray-700/60 pt-5">
                <div className="flex items-baseline justify-between gap-3 mb-3">
                  <p className="text-sm font-medium text-gray-300">Daily return curve — habit signal</p>
                  <p className="text-xs text-gray-500">Distinct engaged users per day · <span className="text-purple-300 font-mono">{data.betaHealth.dauWauRatio}</span> DAU/WAU (habit ≈ 20%+)</p>
                </div>
                <div className="flex items-end gap-2 h-20">
                  {curve.map((d) => (
                    <div key={d.date} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                      <span className="text-[11px] font-mono text-gray-300 tabular-nums">{d.activeUsers}</span>
                      <div
                        className="w-full rounded-t bg-gradient-to-t from-purple-600/70 to-blue-400/80"
                        style={{ height: `${Math.max(4, (d.activeUsers / max) * 56)}px` }}
                        title={`${d.date}: ${d.activeUsers} active`}
                      />
                      <span className="text-[10px] text-gray-500 tabular-nums">{d.date.slice(5)}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>

        {/* Tool Access Snapshot */}
        {miAccountSummary && (
          <div className="bg-gray-800 rounded-lg p-6 mb-8">
            <div className="flex flex-col gap-2 mb-5 md:flex-row md:items-start md:justify-between">
              <div>
                <h2 className="text-xl font-semibold text-white">Mindy Account Setup Snapshot</h2>
                <p className="text-sm text-gray-400">
                  Entitlement, login identity, profile readiness, and setup-email status for Mindy users.
                </p>
              </div>
              <a href="/admin/mi-accounts" className="rounded bg-input px-3 py-2 text-sm font-semibold text-white hover:bg-slate-600">
                Open Accounts
              </a>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3">
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Entitled Users</p>
                <p className="text-2xl font-bold text-white">{miAccountSummary.entitledCandidates.toLocaleString()}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Have Login</p>
                <p className="text-2xl font-bold text-emerald-300">{miAccountSummary.existingAuthAccounts.toLocaleString()}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Need Setup</p>
                <p className="text-2xl font-bold text-amber-300">{miAccountSummary.needsSetup.toLocaleString()}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Need Profile</p>
                <p className="text-2xl font-bold text-blue-300">{(miAccountSummary.needsProfile || 0).toLocaleString()}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Setup Emails</p>
                <p className="text-2xl font-bold text-purple-300">{(miAccountSummary.setupEmailsSent || 0).toLocaleString()}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Internal Users</p>
                <p className="text-2xl font-bold text-cyan-300">{(miAccountSummary.internalUsers || 0).toLocaleString()}</p>
              </div>
            </div>
          </div>
        )}

        {toolAccessSummary && (
          <div className="bg-gray-800 rounded-lg p-6 mb-8">
            <div className="flex flex-col gap-2 mb-5 md:flex-row md:items-start md:justify-between">
              <div>
                <h2 className="text-xl font-semibold text-white">Tool Access Snapshot</h2>
                <p className="text-sm text-gray-400">
                  Access Control counts by GovCon tool. AI Tools/mo is tracked separately in Stripe revenue.
                </p>
              </div>
              <a href="/admin" className="rounded bg-input px-3 py-2 text-sm font-semibold text-white hover:bg-slate-600">
                Open Access Control
              </a>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Unique Emails</p>
                <p className="text-2xl font-bold text-white">{toolAccessSummary.uniqueEmails}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Market Assassin</p>
                <p className="text-2xl font-bold text-blue-300">{toolAccessSummary.marketAssassin}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Opportunity Hunter</p>
                <p className="text-2xl font-bold text-green-300">{toolAccessSummary.opportunityHunterPro}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Content Reaper</p>
                <p className="text-2xl font-bold text-purple-300">{toolAccessSummary.contentReaper}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Recompete</p>
                <p className="text-2xl font-bold text-amber-300">{toolAccessSummary.recompete}</p>
              </div>
              <div className="rounded bg-gray-900/60 p-4">
                <p className="text-xs text-gray-400">Contractor DB</p>
                <p className="text-2xl font-bold text-emerald-300">{toolAccessSummary.contractorDb}</p>
              </div>
            </div>
          </div>
        )}

        {/* Delivery + Matching Quality */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 mb-8">
          <div className="bg-gray-800 rounded-lg p-6">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h2 className="text-lg font-semibold text-white">Provider Delivery Health</h2>
                <p className="text-sm text-gray-400">7-day email provider events. Link clicks here are raw engagement signals.</p>
              </div>
              <a href="/admin/emails" className="text-sm text-purple-300 hover:text-purple-200">Email History</a>
            </div>
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">Sent</p>
                <p className="text-2xl font-bold text-white">{data.providerEmailHealth.sends7d.toLocaleString()}</p>
              </div>
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">Delivered</p>
                <p className="text-2xl font-bold text-green-400">{data.providerEmailHealth.deliveryRate}</p>
              </div>
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">Click Rate</p>
                <p className="text-2xl font-bold text-blue-300">{data.providerEmailHealth.clickRate}</p>
              </div>
            </div>
            <div className="grid grid-cols-4 gap-3 text-sm">
              <div>
                <p className="text-gray-500">Opened</p>
                <p className="text-white font-mono">{data.providerEmailHealth.opened7d}</p>
              </div>
              <div>
                <p className="text-gray-500">Clicked</p>
                <p className="text-white font-mono">{data.providerEmailHealth.clicked7d}</p>
              </div>
              <div>
                <p className="text-gray-500">Bounced</p>
                <p className="text-red-400 font-mono">{data.providerEmailHealth.bounced7d}</p>
              </div>
              <div>
                <p className="text-gray-500">Complaints</p>
                <p className="text-red-400 font-mono">{data.providerEmailHealth.complained7d}</p>
              </div>
            </div>
            {data.providerEmailHealth.topLinks.length > 0 && (
              <div className="mt-4 pt-4 border-t border-gray-700">
                <p className="text-gray-400 text-sm mb-2">Top Provider Link Clicks</p>
                <div className="flex flex-wrap gap-2">
                  {data.providerEmailHealth.topLinks.map((link) => (
                    <span key={link.label} className="px-2 py-1 bg-gray-700 rounded text-sm text-white">
                      {link.label}: {link.count}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <p className="text-xs text-gray-500 mt-4">
              Use this for deliverability and CTA interest. Helpful/not-helpful totals are stored feedback records in Matching Quality.
            </p>
          </div>

          <div className="bg-gray-800 rounded-lg p-6">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <h2 className="text-lg font-semibold text-white">Matching Quality</h2>
                <p className="text-sm text-gray-400">Saved helpful/not-helpful feedback records plus alert-volume risk signals.</p>
              </div>
              <a href="/admin/feedback" className="text-sm text-purple-300 hover:text-purple-200">Feedback</a>
            </div>
            <div className="grid grid-cols-3 gap-3 mb-4">
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">Recorded Helpful Rate</p>
                <p className={`text-2xl font-bold ${parseInt(data.matchingQuality.helpfulRate) >= 60 ? 'text-green-400' : 'text-red-400'}`}>
                  {data.matchingQuality.helpfulRate}
                </p>
              </div>
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">Zero Alerts 7d</p>
                <p className="text-2xl font-bold text-yellow-300">{data.matchingQuality.zeroAlertUsers7d}</p>
              </div>
              <div className="bg-gray-900/60 rounded p-3">
                <p className="text-xs text-gray-400">30+ Alerts 7d</p>
                <p className="text-2xl font-bold text-orange-300">{data.matchingQuality.highVolumeUsers7d}</p>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div>
                <p className="text-gray-500">Recorded total</p>
                <p className="text-white font-mono">{data.matchingQuality.totalFeedback}</p>
              </div>
              <div>
                <p className="text-gray-500">Recorded helpful</p>
                <p className="text-green-400 font-mono">{data.matchingQuality.helpful}</p>
              </div>
              <div>
                <p className="text-gray-500">Recorded not helpful</p>
                <p className="text-red-400 font-mono">{data.matchingQuality.notHelpful}</p>
              </div>
            </div>
            <div className="mt-4 pt-4 border-t border-gray-700 grid grid-cols-1 md:grid-cols-3 gap-3">
              {Object.entries(data.matchingQuality.byType).map(([type, stats]) => (
                <div key={type} className="bg-gray-700/70 rounded p-3">
                  <p className="text-white capitalize font-medium">{type} feedback</p>
                  <p className="text-sm text-gray-300 mt-1">
                    <span className="text-green-400">{stats.helpful}</span>
                    <span className="text-gray-500"> / </span>
                    <span className="text-red-400">{stats.notHelpful}</span>
                    <span className="text-gray-500 float-right">{stats.helpfulRate}</span>
                  </p>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Main Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 mb-8">
          {/* Completed alert delivery day */}
          <div id="daily-alerts-delivery" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
            <div className="flex justify-between items-start gap-4 mb-5">
              <div>
                <h2 className="text-lg font-semibold text-white">Daily Alerts</h2>
                <p className="mt-1 text-xs text-gray-500">Sent on this date. Audience totals live below.</p>
              </div>
              <span className="shrink-0 text-xs text-gray-400 bg-gray-700 px-2 py-1 rounded">
                {data.emailOperations.date ? new Date(data.emailOperations.date + 'T00:00:00').toLocaleDateString() : 'Yesterday'}
              </span>
            </div>
            <div className="mb-5">
              <p className="text-5xl font-bold text-green-400">{data.emailOperations.alerts.sent.toLocaleString()}</p>
              <p className="mt-1 text-sm text-gray-400">
                sent from {alertProcessed.toLocaleString()} processed users; {alertAudience.toLocaleString()} active alert users total
              </p>
            </div>
            <div className="space-y-3">
              <div className="flex justify-between">
                <span className="text-gray-400">Processed</span>
                <span className="text-white font-mono">{alertProcessed.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Skipped by rules</span>
                <span className="text-yellow-400 font-mono">{data.emailOperations.alerts.skipped.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Failures</span>
                <span className="text-red-400 font-mono">{data.emailOperations.alerts.failed.toLocaleString()}</span>
              </div>
              <div className="pt-2 border-t border-gray-700 flex justify-between">
                <span className="text-gray-400">Delivery health</span>
                <span className="text-white font-semibold">{data.emailOperations.alerts.successRate}</span>
              </div>
              <p className="text-xs text-gray-500 pt-2 border-t border-gray-700">
                This can move down when fewer users qualify for that date, more users are skipped by rules, or the send window is still catching up.
              </p>
            </div>
          </div>

          {/* Completed briefing delivery day */}
          <div id="briefings-delivery" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
            <div className="flex justify-between items-start gap-4 mb-5">
              <div>
                <h2 className="text-lg font-semibold text-white">Briefings</h2>
                <p className="mt-1 text-xs text-gray-500">Completed send date after entitlement, matching, and dedupe.</p>
              </div>
              <span className="shrink-0 text-xs text-gray-400 bg-gray-700 px-2 py-1 rounded">
                {data.emailOperations.date ? new Date(data.emailOperations.date + 'T00:00:00').toLocaleDateString() : 'Yesterday'}
              </span>
            </div>
            <div className="mb-5">
              <p className="text-5xl font-bold text-purple-300">{data.emailOperations.briefings.sent.toLocaleString()}</p>
              <p className="mt-1 text-sm text-gray-400">sent on this completed date from {briefingAudience.toLocaleString()} currently eligible users</p>
            </div>
            <div className="space-y-3">
              <div className="flex justify-between">
                <span className="text-gray-400">Processed</span>
                <span className="text-white font-mono">{briefingProcessed.toLocaleString()}</span>
              </div>
              {/* Breakdown by type */}
              {data.emailOperations.briefings.byType && (
                <div className="pl-4 space-y-1 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-500">↳ Daily Brief</span>
                    <span className="text-gray-400 font-mono">{data.emailOperations.briefings.byType.daily || 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">↳ Weekly Deep Dive</span>
                    <span className="text-gray-400 font-mono">{data.emailOperations.briefings.byType.weekly || 0}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">↳ Pursuit Brief</span>
                    <span className="text-gray-400 font-mono">{data.emailOperations.briefings.byType.pursuit || 0}</span>
                  </div>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-gray-400">Failures</span>
                <span className="text-red-400 font-mono">{data.emailOperations.briefings.failed.toLocaleString()}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Pending</span>
                <span className="text-blue-400 font-mono">{data.emailOperations.briefings.pending.toLocaleString()}</span>
              </div>
              <div className="pt-2 border-t border-gray-700 flex justify-between">
                <span className="text-gray-400">Delivery health</span>
                <span className="text-white font-semibold">{data.emailOperations.briefings.successRate}</span>
              </div>
              <p className="text-xs text-gray-500 pt-2 border-t border-gray-700">
                Lever: reduce the profile-incomplete group so more entitled users receive relevant briefings.
              </p>
            </div>
          </div>

          {/* Bootcamp Rollout — only while a rollout is actually active (invites
              still going out). The May 2026 rollout finished (0 remaining), so
              this section hides itself instead of showing a completed campaign
              as if it were ongoing. Auto-reappears if a new rollout starts. */}
          {data.bootcampRollout && data.bootcampRollout.totalBootcampUsers > 0 && (() => {
            const bc = data.bootcampRollout;
            const rolloutDone = bc.invitationsRemaining === 0;
            const cohort = bc.totalBootcampUsers;
            // Source of truth = REAL profile content (hasCustomProfile), the same
            // test the GHL reignite drip uses — so the dashboard and the campaign
            // agree. The treatment_type label went stale after 6/30 (many labeled
            // needs_setup have since configured), so we don't lead with it.
            const hasReal = typeof bc.needsSetupReal === 'number';
            const needsSetup = hasReal ? bc.needsSetupReal! : Math.max(cohort - bc.profilesCompleted, 0);
            const activated = hasReal ? (bc.configuredReal ?? 0) : bc.readyForAlerts;
            const activatedPct = cohort > 0 ? Math.round((activated / cohort) * 100) : 0;
            const staleLabel = bc.labelStale ?? 0;
            return (
            <div id="bootcamp-rollout" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
              <div className="flex justify-between items-start gap-4 mb-5">
                <div>
                  <h2 className="text-lg font-semibold text-white">Profile Setup</h2>
                  <p className="mt-1 text-xs text-gray-500">
                    Bootcamp cohort by actual profile content (matches the GHL reignite audience). Worked by the drip + weekly reminder cron.
                  </p>
                </div>
                <span className="shrink-0 text-xs text-emerald-400 bg-emerald-900/30 px-2 py-1 rounded">
                  {cohort.toLocaleString()} cohort
                </span>
              </div>
              {/* Lead metric = who GENUINELY still needs setup, by real profile content. */}
              <div className="mb-5">
                <p className="text-5xl font-bold text-yellow-400">{needsSetup.toLocaleString()}</p>
                <p className="mt-1 text-sm text-gray-400">
                  still need setup{cohort > 0 ? ` (${Math.round((needsSetup / cohort) * 100)}% of cohort)` : ''}
                  {hasReal && <span className="text-gray-600"> · empty profile = reignite audience</span>}
                </p>
              </div>
              <div className="space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-gray-400">Configured (real profile)</span>
                  <div className="flex items-center gap-2">
                    <span className="text-emerald-400 font-mono">{activated.toLocaleString()}</span>
                    <span className="text-gray-500 text-sm">({activatedPct}%)</span>
                  </div>
                </div>
                {hasReal && staleLabel > 0 && (
                  <div className="flex justify-between items-center pl-4">
                    <span className="text-gray-500 text-sm">↳ mislabeled needs_setup (stale)</span>
                    <span className="text-amber-300/80 font-mono text-sm">{staleLabel.toLocaleString()}</span>
                  </div>
                )}
                {hasReal && typeof bc.treatmentNeedsSetup === 'number' && (
                  <div className="flex justify-between items-center">
                    <span className="text-gray-500 text-sm">treatment_type=needs_setup (stale label)</span>
                    <span className="text-gray-500 font-mono text-sm">{bc.treatmentNeedsSetup.toLocaleString()}</span>
                  </div>
                )}
                <div className="pt-2 border-t border-gray-700 flex justify-between items-center">
                  <span className="text-gray-400">Invite rollout</span>
                  <span className="text-gray-300 text-sm font-mono">
                    {rolloutDone
                      ? `Complete — ${bc.invitationsSent.toLocaleString()} sent`
                      : bc.invitationsRemaining === null
                        ? `${bc.invitationsSent.toLocaleString()} sent, remaining unavailable (attendee list not loaded)`
                        : `${bc.invitationsSent.toLocaleString()} sent, ${bc.invitationsRemaining.toLocaleString()} left`}
                  </span>
                </div>
                {bc.lastInvitationSent && (
                  <div className="flex justify-between">
                    <span className="text-gray-400">Last invite email</span>
                    <span className="text-gray-300 text-sm">
                      {new Date(bc.lastInvitationSent).toLocaleDateString()}
                    </span>
                  </div>
                )}
                <p className="text-xs text-gray-500 pt-2 border-t border-gray-700">
                  {needsSetup.toLocaleString()} empty-profile users are the reignite audience (GHL <span className="text-gray-400">mindy-profile-incomplete</span> tag
                  + weekly <span className="text-gray-400">profile-completion-reminders</span> cron).
                  {staleLabel > 0 && <> The 6/30 treatment_type label is stale — {staleLabel.toLocaleString()} still tagged needs_setup have actually configured; re-run the sync to refresh.</>}
                </p>
              </div>
            </div>
            );
          })()}

          {/* User Health */}
          <div id="user-health" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
            <h2 className="text-lg font-semibold text-white mb-1">User Inventory Health</h2>
            <p className="mb-4 text-xs text-gray-500">Current account/settings inventory. These totals should not be compared directly to daily sends.</p>
            <div className="space-y-3">
              <div className="flex justify-between">
                <span className="text-gray-400">Total user records</span>
                <span className="text-white font-mono">{data.userHealth.totalUsers}</span>
              </div>
              {/* NAICS Breakdown */}
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Custom NAICS</span>
                <div className="flex items-center gap-2">
                  <div className="w-20 h-2 bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-green-500"
                      style={{ width: `${Math.round((data.userHealth.naicsConfigured / data.userHealth.totalUsers) * 100)}%` }}
                    />
                  </div>
                  <span className="text-green-400 font-mono text-sm">{data.userHealth.naicsConfigured}</span>
                </div>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Default NAICS Only</span>
                <div className="flex items-center gap-2">
                  <div className="w-20 h-2 bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-amber-500"
                      style={{ width: `${Math.round(((data.userHealth.defaultNaicsOnly || 0) / data.userHealth.totalUsers) * 100)}%` }}
                    />
                  </div>
                  <span className="text-amber-400 font-mono text-sm">{data.userHealth.defaultNaicsOnly || 0}</span>
                </div>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-gray-400">No NAICS</span>
                <div className="flex items-center gap-2">
                  <div className="w-20 h-2 bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-red-500"
                      style={{ width: `${Math.round(((data.userHealth.noNaics || 0) / data.userHealth.totalUsers) * 100)}%` }}
                    />
                  </div>
                  <span className="text-red-400 font-mono text-sm">{data.userHealth.noNaics || 0}</span>
                </div>
              </div>
              {typeof data.userHealth.profileConfigured === 'number' && (
                <div className="flex justify-between items-center pt-1">
                  <span className="text-gray-500 text-xs">↳ real profile (NAICS, keywords, or agencies)</span>
                  <span className="text-emerald-400 font-mono text-xs">{data.userHealth.profileConfigured.toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-gray-400">Business Type Set</span>
                <div className="flex items-center gap-2">
                  <div className="w-20 h-2 bg-gray-700 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-yellow-500"
                      style={{ width: data.userHealth.businessTypePercent }}
                    />
                  </div>
                  <span className="text-white font-mono text-sm">{data.userHealth.businessTypePercent}</span>
                </div>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Alerts enabled total</span>
                <span className="text-white font-mono">{data.userHealth.alertsEnabledTotal}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Configured daily alerts</span>
                <span className="text-white font-mono">{data.userHealth.dailyFrequencyConfigured}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Configured weekly alerts</span>
                <span className="text-white font-mono">{data.userHealth.weeklyFrequencyConfigured}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Paid briefings entitled</span>
                <span className="text-white font-mono">{data.userHealth.briefingsEntitled}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Briefings delivery eligible</span>
                <span className="text-white font-mono">{data.userHealth.briefingsCronEligible}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Briefings setting enabled</span>
                <span className="text-white font-mono">{data.userHealth.briefingsEnabled}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Briefings blocked: profile incomplete</span>
                <span className="text-orange-300 font-mono">{data.userHealth.briefingsProfileIncomplete}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Expired Briefings</span>
                <span className="text-white font-mono">{data.userHealth.briefingsExpired}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Internal/Comp Excluded</span>
                <span className="text-white font-mono">{data.userHealth.internalExcluded}</span>
              </div>
              <p className="text-xs text-gray-500 pt-2 border-t border-gray-700">
                Delivery eligible is entitlement-gated and excludes internal, free, and expired users.
                Actual sends also depend on fresh matches and daily deduplication, so sends can differ from inventory.
              </p>
            </div>
          </div>

          {/* Weekly Digest */}
          <div id="weekly-digest" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
            <div className="flex flex-col gap-3 mb-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">Weekly Digest</h2>
                <p className="mt-1 text-xs text-gray-500">
                  Weekly opportunity digest for users who prefer less frequent emails.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-gray-500 bg-gray-700 px-2 py-1 rounded">
                  {data.weeklyAlerts.cycleDate}
                </span>
                {data.weeklyAlerts.remaining > 0 && (
                  <button
                    onClick={() => {
                      const confirmed = window.confirm(
                        'Process the next weekly digest batch now? This will send real weekly alert emails.'
                      );
                      if (confirmed) {
                        handleAction('process-weekly-fallback');
                      }
                    }}
                    className="px-3 py-1.5 bg-yellow-600 hover:bg-yellow-700 text-xs font-semibold text-white rounded transition-colors"
                  >
                    Process Next Batch
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-3">
              <div className="rounded-lg bg-gray-900/60 p-4">
                <div className="flex justify-between">
                  <span className="text-gray-400">Current Queue</span>
                  <span className={data.weeklyAlerts.remaining > 0 ? 'text-yellow-400 font-mono' : 'text-green-400 font-mono'}>
                    {data.weeklyAlerts.remaining === 0 ? 'Clear' : `${data.weeklyAlerts.remaining} remaining`}
                  </span>
                </div>
                <p className="mt-2 text-xs text-gray-500">
                  This is the blocker count. Sent, failed, and skipped below are delivery-history counts for this weekly cycle.
                </p>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Eligible This Cycle</span>
                <span className="text-white font-mono">{data.weeklyAlerts.eligibleTotal}</span>
              </div>
              <div className="pl-4 space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-green-500">Custom NAICS</span>
                  <span className="text-green-400 font-mono">{data.weeklyAlerts.eligibleWithCustomNaics}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-amber-500">Default NAICS only</span>
                  <span className="text-amber-400 font-mono">{data.weeklyAlerts.eligibleWithDefaultNaicsOnly}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-red-500">No NAICS</span>
                  <span className="text-red-400 font-mono">{data.weeklyAlerts.eligibleNoNaics}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-gray-700">
                  <span className="text-gray-500">User-selected weekly</span>
                  <span className="text-gray-400 font-mono">{data.weeklyAlerts.explicitWeeklyUsers}</span>
                </div>
              </div>
              <div className="pt-2 border-t border-gray-700 flex justify-between">
                <span className="text-gray-400">Delivery History: Sent</span>
                <span className="text-green-400 font-mono">{data.weeklyAlerts.sent}</span>
              </div>
              <div className="pl-4 space-y-1 text-sm">
                <div className="flex justify-between">
                  <span className="text-gray-500">Processed digest</span>
                  <span className="text-gray-400 font-mono">{data.weeklyAlerts.processedFreeFallback}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Processed selected</span>
                  <span className="text-gray-400 font-mono">{data.weeklyAlerts.processedExplicitWeekly}</span>
                </div>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Delivery History: Failed</span>
                <span className="text-red-400 font-mono">{data.weeklyAlerts.failed}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Delivery History: Skipped</span>
                <span className="text-yellow-400 font-mono">{data.weeklyAlerts.skipped}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Queue Remaining</span>
                <span className={data.weeklyAlerts.remaining > 0 ? 'text-yellow-400 font-mono' : 'text-green-400 font-mono'}>
                  {data.weeklyAlerts.remaining}
                </span>
              </div>
              <div className="pt-2 border-t border-gray-700 flex justify-between">
                <span className="text-gray-400">Historical Send Rate</span>
                <span className="text-white font-semibold">{data.weeklyAlerts.successRate}</span>
              </div>
              <p className="text-xs text-gray-500 pt-2 border-t border-gray-700">
                Last sent: {data.weeklyAlerts.lastSentAt ? new Date(data.weeklyAlerts.lastSentAt).toLocaleString() : 'None yet'}.
                Next run: {new Date(data.weeklyAlerts.nextScheduledAtUtc).toLocaleString()}.
                {data.weeklyAlerts.remaining > 0
                  ? ' Use Process Next Batch to clear up to one cron batch now.'
                  : ' This cycle is fully processed.'}
              </p>
            </div>
          </div>
        </div>

        {/* Second Row - 7-Day Trends */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          {/* 7-Day Alert Delivery */}
          <div className="bg-gray-800 rounded-lg p-6">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
              <div>
                <h2 className="text-lg font-semibold text-white">7-Day Alert Delivery (Mindy Free)</h2>
                <p className="text-sm text-gray-400 mt-1">
                  Sent emails by completed send date. This is delivery volume, not subscriber growth.
                </p>
              </div>
              <div className="text-right">
                <div className="text-2xl font-bold text-green-400">{alertAudience.toLocaleString()}</div>
                <div className="text-xs uppercase tracking-wide text-gray-500">active alert audience</div>
              </div>
            </div>
            {data.trends.alerts.length > 0 ? (
              <div className="space-y-2">
                {data.trends.alerts.map((day) => {
                  const processed = day.sent + day.failed + day.skipped;
                  return (
                    <div key={day.date} className="flex items-center gap-4">
                      <span className="text-gray-400 w-24 text-sm">{day.date}</span>
                      <div className="flex-1 flex items-center gap-2">
                        <div
                          className="h-4 bg-green-600 rounded"
                          style={{ width: `${Math.max(day.sent / 10, 2)}%` }}
                          title={`Sent: ${day.sent}`}
                        />
                        {day.skipped > 0 && (
                          <div
                            className="h-4 bg-yellow-500 rounded"
                            style={{ width: `${Math.max(day.skipped / 10, 2)}%` }}
                            title={`Skipped by rules or dedupe: ${day.skipped}`}
                          />
                        )}
                        {day.failed > 0 && (
                          <div
                            className="h-4 bg-red-600 rounded"
                            style={{ width: `${Math.max(day.failed / 10, 2)}%` }}
                            title={`Failed: ${day.failed}`}
                          />
                        )}
                      </div>
                      <div className="w-24 text-right">
                        <div className="text-white font-mono text-sm">{day.sent}</div>
                        {processed !== day.sent && (
                          <div className="text-[11px] text-gray-500">{processed} processed</div>
                        )}
                      </div>
                    </div>
                  );
                })}
                <p className="text-xs text-gray-500 pt-2">
                  A lower send day usually means fewer fresh matches, more dedupe/skips, or a partial cron run.
                  Audience growth is tracked separately in Audience Funnel.
                </p>
              </div>
            ) : (
              <p className="text-gray-500">No alert data for this period</p>
            )}
          </div>

          {/* 7-Day Briefing Trend */}
          <div className="bg-gray-800 rounded-lg p-6">
            <h2 className="text-lg font-semibold text-white mb-4">7-Day Briefing Trend (Mindy Pro)</h2>
            {/* Legend */}
            <div className="flex gap-4 mb-3 text-xs">
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 bg-emerald-500 rounded" />
                <span className="text-gray-400">Daily</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 bg-blue-500 rounded" />
                <span className="text-gray-400">Weekly</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 bg-amber-500 rounded" />
                <span className="text-gray-400">Pursuit</span>
              </div>
              <div className="flex items-center gap-1">
                <div className="w-3 h-3 bg-red-600 rounded" />
                <span className="text-gray-400">Failed</span>
              </div>
            </div>
            {data.trends.briefings.length > 0 ? (
              <div className="space-y-2">
                {data.trends.briefings.map((day) => {
                  const byType = day.byType || { daily: 0, weekly: 0, pursuit: 0 };
                  const maxScale = 500; // Scale factor for bar widths
                  return (
                    <div key={day.date} className="flex items-center gap-4">
                      <span className="text-gray-400 w-24 text-sm">{day.date}</span>
                      <div className="flex-1 flex items-center gap-0.5">
                        {/* Daily - Green */}
                        {byType.daily > 0 && (
                          <div
                            className="h-4 bg-emerald-500 rounded-l"
                            style={{ width: `${Math.max((byType.daily / maxScale) * 100, 1)}%` }}
                            title={`Daily: ${byType.daily}`}
                          />
                        )}
                        {/* Weekly - Blue */}
                        {byType.weekly > 0 && (
                          <div
                            className={`h-4 bg-blue-500 ${byType.daily === 0 ? 'rounded-l' : ''}`}
                            style={{ width: `${Math.max((byType.weekly / maxScale) * 100, 1)}%` }}
                            title={`Weekly: ${byType.weekly}`}
                          />
                        )}
                        {/* Pursuit - Amber */}
                        {byType.pursuit > 0 && (
                          <div
                            className={`h-4 bg-amber-500 ${byType.daily === 0 && byType.weekly === 0 ? 'rounded-l' : ''}`}
                            style={{ width: `${Math.max((byType.pursuit / maxScale) * 100, 1)}%` }}
                            title={`Pursuit: ${byType.pursuit}`}
                          />
                        )}
                        {/* Failed - Red */}
                        {day.failed > 0 && (
                          <div
                            className={`h-4 bg-red-600 ${day.sent === 0 ? 'rounded-l' : ''} rounded-r`}
                            style={{ width: `${Math.max((day.failed / maxScale) * 100, 1)}%` }}
                            title={`Failed: ${day.failed}`}
                          />
                        )}
                        {/* Show empty state if nothing */}
                        {day.sent === 0 && day.failed === 0 && (
                          <div className="h-4 bg-gray-700 rounded w-1" title="No data" />
                        )}
                      </div>
                      <div className="w-32 text-right">
                        <span className="text-white font-mono text-sm">{day.sent}</span>
                        {day.byType && (
                          <span className="text-[10px] text-gray-500 ml-1">
                            ({byType.daily}d {byType.weekly}w {byType.pursuit}p)
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
                <div className="mt-5 rounded-lg border border-gray-700 bg-gray-900/50 p-4">
                  <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-white">Why This Changed</h3>
                      <p className="mt-1 text-xs text-gray-500">
                        Delivery volume moves when eligibility, profiles, failures, or pursuit sends change.
                      </p>
                    </div>
                    <p className="text-xs text-gray-500">
                      Latest: {latestBriefingDay?.date || 'N/A'}
                    </p>
                  </div>
                  <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {briefingMovement.map((item) => (
                      <div key={item.label} className="rounded-lg border border-gray-700 bg-gray-800/70 p-3">
                        <div className="text-[11px] uppercase tracking-wide text-gray-500">{item.label}</div>
                        <div className={`mt-1 font-mono text-xl font-semibold ${item.tone}`}>{item.value}</div>
                        <div className="mt-1 text-xs text-gray-500">{item.detail}</div>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-xs text-gray-500">
                    This panel explains send volume, not pure subscriber growth.
                  </p>
                </div>
              </div>
            ) : (
              <p className="text-gray-500">No briefing data for this period</p>
            )}
          </div>
        </div>

        {/* Third Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          {/* Dead Letter Queue */}
          <div id="dead-letter-queue" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
            <h2 className="text-lg font-semibold text-white mb-4">Dead Letter Queue</h2>
            <div className="space-y-3">
              <div className="flex justify-between">
                <span className="text-gray-400">Pending Retries</span>
                <span className={`font-mono ${data.deadLetter.pending > 0 ? 'text-yellow-400' : 'text-green-400'}`}>
                  {data.deadLetter.pending}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Exhausted (gave up)</span>
                <span className="text-red-400 font-mono">{data.deadLetter.exhausted}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-400">Resolved</span>
                <span className="text-green-400 font-mono">{data.deadLetter.resolved}</span>
              </div>
              {data.deadLetter.oldestPending && (
                <div className="pt-2 border-t border-gray-700">
                  <span className="text-gray-400 text-sm">
                    Oldest pending: {new Date(data.deadLetter.oldestPending).toLocaleString()}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Data Health */}
        <div id="data-health" className="scroll-mt-6 bg-gray-800 rounded-lg p-6 mb-8">
          <h2 className="text-lg font-semibold text-white mb-4">Data Health</h2>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div>
              <p className="text-gray-400 text-sm">Total Forecasts</p>
              <p className="text-2xl font-bold text-white">{data.dataHealth.totalForecasts.toLocaleString()}</p>
            </div>
            <div>
              <p className="text-gray-400 text-sm">SAM Cache</p>
              <p className="text-2xl font-bold text-white">{data.dataHealth.samCacheCount.toLocaleString()}</p>
            </div>
            <div>
              <p className="text-gray-400 text-sm">Forecast Agencies</p>
              <p className="text-2xl font-bold text-white">{Object.keys(data.dataHealth.byAgency).length}</p>
            </div>
            <div>
              <p className="text-gray-400 text-sm">SAM Last Update</p>
              <p className="text-sm text-white">
                {data.dataHealth.samCacheLastUpdate
                  ? new Date(data.dataHealth.samCacheLastUpdate).toLocaleDateString()
                  : 'N/A'}
              </p>
            </div>
          </div>

          {/* SOW/PWS catalog backfill progress (#66) — watch it fill */}
          {data.sowCatalog && data.sowCatalog.total > 0 && (
            <div className="mt-4 pt-4 border-t border-gray-700">
              <div className="flex items-center justify-between mb-2">
                <p className="text-gray-400 text-sm">
                  📄 SOW/PWS Catalog{' '}
                  {data.sowCatalog.complete
                    ? <span className="text-emerald-400 font-medium">— complete ✓</span>
                    : <span className="text-amber-400 font-medium">— backfilling ({data.sowCatalog.pctComplete}%)</span>}
                </p>
                <p className="text-xs text-gray-500">
                  {data.sowCatalog.checked.toLocaleString()} / {data.sowCatalog.total.toLocaleString()} with-attachment opps checked · {data.sowCatalog.remaining.toLocaleString()} left
                </p>
              </div>
              <div className="w-full h-2 bg-gray-700 rounded-full overflow-hidden mb-3">
                <div className={`h-full ${data.sowCatalog.complete ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${data.sowCatalog.pctComplete}%` }} />
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/30">{data.sowCatalog.hasSow.toLocaleString()} with SOW/PWS</span>
                {Object.entries(data.sowCatalog.byType).sort(([, a], [, b]) => b - a).map(([type, n]) => (
                  <span key={type} className="px-2 py-0.5 rounded bg-gray-700 text-gray-300">{type.toUpperCase()}: {n.toLocaleString()}</span>
                ))}
              </div>
              {/* Recompete corpus (#66 retention) — once active is done, the cron
                  recovers SOWs from expired solicitations for recompete intel. */}
              {data.sowCatalog.recompeteRemaining > 0 && (
                <p className="text-[11px] text-gray-500 mt-2">
                  🔁 Recompete corpus: {data.sowCatalog.recompeteRemaining.toLocaleString()} expired solicitations queued to recover SOWs from {data.sowCatalog.complete ? '(in progress)' : '(after active completes)'}
                </p>
              )}
            </div>
          )}

          {Object.keys(data.dataHealth.byAgency).length > 0 && (
            <div className="mt-4 pt-4 border-t border-gray-700">
              <p className="text-gray-400 text-sm mb-2">Forecasts by Agency</p>
              <div className="flex flex-wrap gap-2">
                {Object.entries(data.dataHealth.byAgency)
                  .sort(([, a], [, b]) => b - a)
                  .slice(0, 10)
                  .map(([agency, count]) => (
                    <span key={agency} className="px-2 py-1 bg-gray-700 rounded text-sm text-white">
                      {agency}: {count}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>

        {/* Quick Actions */}
        <div id="quick-actions" className="scroll-mt-6 bg-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold text-white mb-4">Quick Actions</h2>
          <div id="profile-reminder-agent" className="scroll-mt-6 mb-5 rounded-lg border border-orange-500/30 bg-orange-950/20 p-4">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h3 className="text-white font-semibold">Profile Completion Reminder Agent</h3>
                <p className="text-sm text-gray-400 mt-1">
                  {data.userHealth.briefingsProfileIncomplete} profiles are still incomplete. This count only drops after users finish setup.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="text-sm text-gray-400">
                  Limit
                  <input
                    type="number"
                    min={1}
                    max={250}
                    value={profileReminderLimit}
                    onChange={(e) => setProfileReminderLimit(Number(e.target.value))}
                    className="ml-2 w-20 px-3 py-2 bg-gray-700 text-white rounded border border-gray-600 focus:border-purple-500 focus:outline-none"
                  />
                </label>
                <button
                  onClick={() => handleAction('preview-profile-reminders', { limit: profileReminderLimit })}
                  className="px-4 py-2 bg-slate-600 hover:bg-slate-500 text-white rounded transition-colors"
                >
                  Preview
                </button>
                <button
                  onClick={() => {
                    const confirmed = window.confirm(`Send profile reminder emails to up to ${profileReminderLimit} users?`);
                    if (confirmed) {
                      handleAction('send-profile-reminders', { limit: profileReminderLimit, batchSize: 10 });
                    }
                  }}
                  className="px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded transition-colors"
                >
                  Send Approved Batch
                </button>
              </div>
            </div>
            {!profileReminderRun && (
              <p className="mt-4 text-sm text-gray-400">
                Click Preview to load the next unsent batch. This card now hides the general backlog sample so it does not look like the active send list.
              </p>
            )}
            {profileReminderRun && (
              <div className="mt-4 rounded-lg border border-slate-600 bg-ground-deep/60 p-4">
                <div className="mb-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
                  <div>
                    <p className="text-sm font-semibold text-white">
                      Last Profile Reminder {profileReminderRun.mode === 'preview' ? 'Preview' : 'Send'}
                    </p>
                    <p className="text-xs text-gray-400">
                      Completed {new Date(profileReminderRun.completedAt).toLocaleTimeString()}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2 text-xs">
                    <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
                      Incomplete profiles: {profileReminderRun.summary.usersWithEmptyProfiles}
                    </span>
                    {typeof profileReminderRun.summary.skippedRecentlyReminded === 'number' && (
                      <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
                        Recently reminded: {profileReminderRun.summary.skippedRecentlyReminded}
                      </span>
                    )}
                    {typeof profileReminderRun.summary.eligibleToSend === 'number' && (
                      <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
                        Eligible this cycle: {profileReminderRun.summary.eligibleToSend}
                      </span>
                    )}
                    {typeof profileReminderRun.summary.cursorSkipped === 'number' && profileReminderRun.summary.cursorSkipped > 0 && (
                      <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
                        Already passed this cycle: {profileReminderRun.summary.cursorSkipped}
                      </span>
                    )}
                    {typeof profileReminderRun.summary.remaining === 'number' && (
                      <span className="rounded bg-gray-800 px-2 py-1 text-gray-300">
                        Remaining after batch: {profileReminderRun.summary.remaining}
                      </span>
                    )}
                  </div>
                </div>

                {profileReminderRun.mode === 'preview' ? (
                  <div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Next Batch</p>
                        <p className="text-2xl font-bold text-blue-300">
                          {profileReminderRun.summary.wouldSendNow?.length || 0}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Limit</p>
                        <p className="text-2xl font-bold text-white">
                          {profileReminderRun.summary.sendLimit || profileReminderLimit}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Total Briefing Users</p>
                        <p className="text-2xl font-bold text-white">
                          {profileReminderRun.summary.totalBriefingsUsers}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Remaining After Previewed Batch</p>
                        <p className="text-2xl font-bold text-orange-300">
                          {profileReminderRun.summary.remainingAfterSend ?? Math.max(
                            (profileReminderRun.summary.eligibleToSend ?? profileReminderRun.summary.usersWithEmptyProfiles) -
                            (profileReminderRun.summary.wouldSendNow?.length || 0),
                            0
                          )}
                        </p>
                      </div>
                    </div>
                    {typeof profileReminderRun.summary.skippedRecentlyReminded === 'number' && profileReminderRun.summary.skippedRecentlyReminded > 0 && (
                      <p className="mb-3 text-sm text-gray-400">
                        Skipping {profileReminderRun.summary.skippedRecentlyReminded} users already reminded in the last {profileReminderRun.summary.reminderCooldownDays || 14} days.
                      </p>
                    )}
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                      Preview batch
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(profileReminderRun.summary.wouldSendNow || []).slice(0, 25).map((user) => {
                        const email = getPreviewEmail(user);
                        return (
                        <span key={email} className="rounded bg-blue-950/70 px-2 py-1 text-xs text-blue-100">
                          {email}
                        </span>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Processed</p>
                        <p className="text-2xl font-bold text-white">
                          {profileReminderRun.summary.processed || 0}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Sent</p>
                        <p className="text-2xl font-bold text-green-400">
                          {profileReminderRun.summary.sent || 0}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Failed</p>
                        <p className={(profileReminderRun.summary.failed || 0) > 0 ? 'text-2xl font-bold text-red-400' : 'text-2xl font-bold text-green-400'}>
                          {profileReminderRun.summary.failed || 0}
                        </p>
                      </div>
                      <div className="rounded bg-gray-900 p-3">
                        <p className="text-xs text-gray-500">Remaining After Batch</p>
                        <p className="text-2xl font-bold text-orange-300">
                          {profileReminderRun.summary.remaining || 0}
                        </p>
                      </div>
                    </div>
                    {profileReminderMath && (
                      <p className={`mb-3 text-sm ${profileReminderMathAddsUp ? 'text-gray-400' : 'text-yellow-200'}`}>
                        {profileReminderMathAddsUp
                          ? `Math check: ${profileReminderMath.total} empty profiles = ${profileReminderMath.recentlyReminded} recently reminded + ${profileReminderMath.alreadyPassed} already passed this cycle + ${profileReminderMath.processed} processed now + ${profileReminderMath.remaining} remaining.`
                          : 'This saved run used older reminder math. The next preview or send will show the corrected breakdown.'}
                      </p>
                    )}
                    <p className="mb-3 text-sm text-gray-500">
                      Reminder sends move users through this queue. The incomplete profile count only changes when users click through and finish their setup.
                    </p>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                      Latest processed
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {(profileReminderRun.results || []).slice(0, 12).map((result) => (
                        <span
                          key={result.email}
                          className={`rounded px-2 py-1 text-xs ${
                            result.status === 'sent'
                              ? 'bg-green-950/70 text-green-100'
                              : result.status === 'failed'
                                ? 'bg-red-950/70 text-red-100'
                                : 'bg-gray-900 text-gray-300'
                          }`}
                          title={result.error || result.status}
                        >
                          {result.email}: {result.status}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-4 items-center mb-4">
            <input
              type="email"
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder="Test email"
              className="px-4 py-2 bg-gray-700 text-white rounded border border-gray-600 focus:border-purple-500 focus:outline-none"
            />
            <button
              onClick={() => handleAction('send-test-alert')}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded transition-colors"
            >
              Send Test Alert
            </button>
            <button
              onClick={() => handleAction('send-test-briefing')}
              className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded transition-colors"
            >
              Send Test Briefing
            </button>
            <button
              onClick={() => handleAction('process-dead-letter')}
              className="px-4 py-2 bg-yellow-600 hover:bg-yellow-700 text-white rounded transition-colors"
            >
              Process Dead Letter Queue
            </button>
            <button
              onClick={() => handleAction('send-naics-reminder')}
              className="px-4 py-2 bg-orange-600 hover:bg-orange-700 text-white rounded transition-colors"
            >
              Send NAICS Reminders
            </button>
          </div>
          {actionResult && (
            <pre className="mt-4 p-4 bg-gray-900 rounded text-sm text-gray-300 overflow-x-auto">
              {actionResult}
            </pre>
          )}
        </div>

        {/* Revenue & Products */}
        {data.revenue.available && data.revenue.thirtyDay && (
          <div className="mt-6 bg-gray-800 rounded-lg p-6">
            <h2 className="text-lg font-semibold text-white mb-4">Revenue & Products (30 Days)</h2>
            <p className="mb-5 text-sm text-gray-400">
              Stripe revenue by product. AI Tools/mo is a separate product line and does not automatically mean GovCon tool access.
            </p>

            {/* Revenue Summary */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
              <div>
                <p className="text-gray-400 text-sm">30-Day Revenue</p>
                <p className="text-2xl font-bold text-green-400">
                  ${data.revenue.thirtyDay.total.toLocaleString()}
                </p>
              </div>
              <div>
                <p className="text-gray-400 text-sm">7-Day Revenue</p>
                <p className="text-2xl font-bold text-green-400">
                  ${data.revenue.sevenDay?.total.toLocaleString() || 0}
                </p>
              </div>
              <div>
                <p className="text-gray-400 text-sm">Purchases (30d)</p>
                <p className="text-2xl font-bold text-white">{data.revenue.thirtyDay.count}</p>
              </div>
              <div>
                <p className="text-gray-400 text-sm">Avg Order</p>
                <p className="text-2xl font-bold text-white">
                  ${data.revenue.thirtyDay.avgOrder.toLocaleString()}
                </p>
              </div>
            </div>

            {/* Products Breakdown */}
            {Object.keys(data.revenue.thirtyDay.byProduct).length > 0 && (
              <div className="mb-6 pt-4 border-t border-gray-700">
                <p className="text-gray-400 text-sm mb-3">What They Purchased</p>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {Object.entries(data.revenue.thirtyDay.byProduct)
                    .sort(([, a], [, b]) => b.revenue - a.revenue)
                    .map(([product, stats]) => (
                      <div key={product} className="bg-gray-700 rounded-lg p-3">
                        <p className="text-white font-medium truncate" title={product}>{product}</p>
                        <div className="flex justify-between mt-1">
                          <span className="text-gray-400 text-sm">{stats.count} sales</span>
                          <span className="text-green-400 font-mono">${stats.revenue.toLocaleString()}</span>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
            )}

            {/* Recent Transactions - Shows ALL Stripe transactions for 1-1-1 strategy visibility */}
            {data.revenue.recentPurchases && data.revenue.recentPurchases.length > 0 && (
              <div className="pt-4 border-t border-gray-700">
                <p className="text-gray-400 text-sm mb-3">Recent Transactions</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="text-gray-400 text-left">
                        <th className="pb-2">Email</th>
                        <th className="pb-2">Product</th>
                        <th className="pb-2">Type</th>
                        <th className="pb-2 text-right">Amount</th>
                        <th className="pb-2 text-right">Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.revenue.recentPurchases.map((p, i) => (
                        <tr key={i} className="border-t border-gray-700">
                          <td className="py-2 text-white truncate max-w-[180px]" title={p.email}>
                            {p.email}
                          </td>
                          <td className="py-2 text-gray-300 truncate max-w-[200px]" title={p.product}>
                            {p.product}
                          </td>
                          <td className="py-2">
                            <span className={`px-2 py-0.5 rounded text-xs ${
                              p.type === 'subscription'
                                ? 'bg-purple-900/50 text-purple-300'
                                : 'bg-blue-900/50 text-blue-300'
                            }`}>
                              {p.type === 'subscription' ? '🔄 recurring' : '💵 one-time'}
                            </span>
                          </td>
                          <td className="py-2 text-green-400 text-right font-mono">
                            ${p.amount.toLocaleString()}
                          </td>
                          <td className="py-2 text-gray-400 text-right">
                            {new Date(p.date).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* General Unconfigured Users */}
        {data.userHealth.unconfiguredEmails.length > 0 && (
          <details className="mt-6 bg-gray-800 rounded-lg p-6">
            <summary className="cursor-pointer text-lg font-semibold text-white">
              General Unconfigured Users ({data.userHealth.totalUsers - data.userHealth.naicsConfigured} total)
            </summary>
            <p className="mt-3 text-sm text-gray-400">
              Broad alert-profile sample. This is separate from the Profile Completion Reminder Agent batch above.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {data.userHealth.unconfiguredEmails.map((email) => (
                <span key={email} className="px-2 py-1 bg-gray-700 rounded text-sm text-gray-300">
                  {email}
                </span>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
