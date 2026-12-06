'use client';

import { useState, useEffect, useCallback, useRef, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import UnifiedSidebar, { type MIPanel } from '@/components/UnifiedSidebar';
import MarketIntelligenceHeader from '@/components/briefings/MarketIntelligenceHeader';
import ProfileStatsBar from '@/components/briefings/ProfileStatsBar';
import OnboardingWizard from '@/components/briefings/OnboardingWizard';
import SettingsPanel from '@/components/briefings/SettingsPanel';
import ForecastsPanel from '@/components/bd-assist/ForecastsPanel';
import SbirPanel from '@/components/briefings/SbirPanel';
import GrantsPanel from '@/components/briefings/GrantsPanel';
import ShareButton from '@/components/briefings/ShareButton';
import { SaveToPipelineButton } from '@/components/briefings/SaveToPipelineButton';
import GettingStartedPanel from '@/components/app/panels/GettingStartedPanel';
import { getMIApiHeaders, storedMIEmail } from '@/components/app/authHeaders';
import { briefingsEntry } from '@/lib/briefings/legacy-session';
import { sendAppEngagement } from '@/components/app/track';
import PipelineBoard from '@/components/bd-assist/PipelineBoard';
import ContactsPanel from '@/components/bd-assist/ContactsPanel';
import { persistAccessEmail, readStoredAccessEmail, readAccessCookie, clearAccessEmail } from '@/lib/access-cookie';

// Client-specific types for briefing display
// Note: These are intentionally separate from server-side types in @/lib/briefings/delivery/types.ts
// because the server types have additional fields (userId, processingTimeMs) not needed for UI rendering

interface QuickStat {
  label: string;
  value: string | number;
  trend?: 'up' | 'down' | 'neutral';
}

interface BriefingItemFormatted {
  id: string;
  rank: number;
  category: string;
  categoryIcon: string;
  title: string;
  subtitle: string;
  description: string;
  detailLine?: string;
  urgencyBadge?: string;
  amount?: string;
  deadline?: string;
  actionUrl: string;
  actionLabel: string;
  signals: string[];
  // Pipeline-related fields
  noticeId?: string;
  solicitationNumber?: string;
  agency?: string;
  naicsCode?: string;
  setAside?: string;
}

interface BriefingSection {
  title: string;
  items: BriefingItemFormatted[];
}

interface GeneratedBriefing {
  id: string;
  generatedAt: string;
  briefingDate: string;
  summary: {
    headline: string;
    subheadline: string;
    quickStats: QuickStat[];
    urgentAlerts: number;
  };
  topItems: BriefingSection[];
  categorizedItems: Record<string, BriefingSection>;
  totalItems: number;
  sourcesIncluded: string[];
}

interface BriefingEntry {
  id?: string;
  briefing_date: string;
  briefing_type?: string;
  generated_at: string;
  items_count: number;
  content: GeneratedBriefing;
}

interface LegacyAIBriefing {
  id?: string;
  generatedAt?: string;
  briefingDate?: string;
  opportunities?: Array<{
    rank?: number;
    agency?: string;
    contractName?: string;
    incumbent?: string;
    displacementAngle?: string;
    value?: string;
    window?: string;
  }>;
  teamingPlays?: Array<{
    playNumber?: number;
    strategyName?: string;
    rationale?: string;
    targetPrimes?: string[];
    suggestedOpener?: string;
  }>;
}

interface SamGreenBriefingPayload {
  date?: string;
  opportunities?: Array<{
    rank?: number;
    title?: string;
    agency?: string;
    naicsCode?: string;
    setAside?: string | null;
    responseDeadline?: string;
    daysRemaining?: number;
    noticeType?: string;
    solicitationNumber?: string;
    samLink?: string;
    quickWinAssessment?: string;
    postedDate?: string;
  }>;
  deadlinesThisWeek?: Array<{
    title?: string;
    fullTitle?: string;
    deadline?: string;
    daysRemaining?: number;
    samLink?: string;
    noticeType?: string;
    noticeId?: string;
    agency?: string;
    naicsCode?: string;
    setAside?: string;
  }>;
  actionTips?: string[];
  noticeSummary?: {
    totalMatched?: number;
    rfp?: number;
    rfq?: number;
    sourcesSought?: number;
    preSol?: number;
    combined?: number;
    other?: number;
  };
}

interface PursuitBriefingPayload {
  id?: string;
  sourceNoticeId?: string;
  agency?: string;
  contractName?: string;
  contractNumber?: string;
  value?: string;
  opportunityScore?: number;
  whyWorthPursuing?: string;
  workingHypothesis?: string;
  immediateNextMove?: unknown;
  priorityIntel?: unknown[];
  risks?: unknown[];
  actionPlan?: Array<{
    step?: string;
    action?: string;
    day?: number;
    owner?: string;
    due?: string;
    deadline?: string;
    notes?: string;
  }>;
  outreachTargets?: Array<{
    name?: string;
    role?: string;
    organization?: string;
    company?: string;
    email?: string;
    phone?: string;
    approach?: string;
  }>;
  relatedMarketSignals?: unknown[];
}

type PursuitActionPlanItem = NonNullable<PursuitBriefingPayload['actionPlan']>[number];
type PursuitOutreachTarget = NonNullable<PursuitBriefingPayload['outreachTargets']>[number];

function asArray<T = unknown>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}

function displayText(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);

  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = [
      record.action,
      record.step,
      record.headline,
      record.risk,
      record.implication,
      record.mitigation,
      record.approach,
      record.notes,
      record.name,
    ].map(part => displayText(part)).find(Boolean);

    if (preferred) {
      const details = [
        record.owner ? `Owner: ${displayText(record.owner)}` : null,
        record.deadline ? `Deadline: ${displayText(record.deadline)}` : null,
        record.due ? `Due: ${displayText(record.due)}` : null,
        record.impact ? `Impact: ${displayText(record.impact)}` : null,
        record.likelihood ? `Likelihood: ${displayText(record.likelihood)}` : null,
      ].filter(Boolean);
      return details.length > 0 ? `${preferred} (${details.join(' • ')})` : preferred;
    }
  }

  return fallback;
}

function isGeneratedBriefing(value: unknown): value is GeneratedBriefing {
  if (!value || typeof value !== 'object') return false;
  return 'summary' in value && 'topItems' in value;
}

function isSamGreenBriefing(value: unknown): value is SamGreenBriefingPayload {
  if (!value || typeof value !== 'object') return false;
  // GREEN briefings have opportunities with 'title' and 'samLink' fields
  // Legacy AI briefings have 'contractName' and 'displacementAngle' instead
  if (!('opportunities' in value) || !Array.isArray((value as SamGreenBriefingPayload).opportunities)) {
    return false;
  }
  const opportunities = (value as SamGreenBriefingPayload).opportunities || [];
  // Check if first opportunity has GREEN-specific fields (samLink or noticeType)
  // rather than legacy AI fields (contractName or displacementAngle)
  if (opportunities.length > 0) {
    const firstOpp = opportunities[0] as Record<string, unknown>;
    // GREEN format has samLink or noticeType; legacy has contractName or displacementAngle
    const hasGreenFields = 'samLink' in firstOpp || 'noticeType' in firstOpp;
    const hasLegacyFields = 'contractName' in firstOpp || 'displacementAngle' in firstOpp;
    return hasGreenFields && !hasLegacyFields;
  }
  // Empty opportunities array - check for other GREEN-specific fields
  return 'noticeSummary' in value || 'deadlinesThisWeek' in value;
}

function isPursuitBriefing(value: unknown): value is PursuitBriefingPayload {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    'contractName' in record &&
    ('whyWorthPursuing' in record || 'immediateNextMove' in record || 'actionPlan' in record)
  );
}

function getBriefingKey(entry: Pick<BriefingEntry, 'id' | 'briefing_date' | 'generated_at' | 'briefing_type'>) {
  return entry.id || `${entry.briefing_date}:${entry.briefing_type || 'briefing'}:${entry.generated_at}`;
}

function formatBriefingType(type?: string) {
  if (type === 'pursuit') return 'Pursuit';
  if (type === 'weekly') return 'Weekly';
  if (type === 'daily') return 'Daily';
  return 'Briefing';
}

function normalizeBriefing(raw: unknown, fallbackDate: string, fallbackGeneratedAt: string): GeneratedBriefing {
  if (isGeneratedBriefing(raw)) {
    return raw;
  }

  if (isPursuitBriefing(raw)) {
    const briefing = raw;
    const actionPlan = asArray<PursuitActionPlanItem>(briefing.actionPlan);
    const outreachTargets = asArray<PursuitOutreachTarget>(briefing.outreachTargets);
    const relatedSignals = asArray(briefing.relatedMarketSignals).map(signal => displayText(signal)).filter(Boolean);
    const risks = asArray(briefing.risks).map(risk => displayText(risk)).filter(Boolean);
    const priorityIntel = asArray(briefing.priorityIntel).map(item => displayText(item)).filter(Boolean);
    const immediateNextMove = displayText(briefing.immediateNextMove);

    const actionPlanText = actionPlan
      .map((step, index) => [
        `${index + 1}. ${step.step || step.action || 'Next action'}`,
        step.owner ? `Owner: ${step.owner}` : null,
        step.due || step.deadline ? `Due: ${step.due || step.deadline}` : null,
        step.notes || null,
      ].filter(Boolean).join(' - '))
      .join('\n');
    const outreachText = outreachTargets
      .map(target => [
        target.name,
        target.role,
        target.organization || target.company,
        target.email,
        target.phone,
        target.approach,
      ].filter(Boolean).join(' - '))
      .join('\n');
    const signals = [
      briefing.agency,
      briefing.contractNumber ? `Contract ${briefing.contractNumber}` : undefined,
      briefing.sourceNoticeId ? `Notice ${briefing.sourceNoticeId}` : undefined,
      ...priorityIntel.map(item => `Intel: ${item}`),
      ...relatedSignals,
      ...risks.map(risk => `Risk: ${risk}`),
    ].filter(Boolean) as string[];
    const item: BriefingItemFormatted = {
      id: `pursuit-${briefing.sourceNoticeId || briefing.id || fallbackGeneratedAt}`,
      rank: 1,
      category: 'Pursuit Brief',
      categoryIcon: '🎯',
      title: briefing.contractName || 'Pursuit intelligence brief',
      subtitle: [
        briefing.agency || 'Federal agency',
        briefing.value ? `Value: ${briefing.value}` : null,
        typeof briefing.opportunityScore === 'number' ? `Score: ${briefing.opportunityScore}` : null,
      ].filter(Boolean).join(' • '),
      description: [
        briefing.whyWorthPursuing,
        briefing.workingHypothesis ? `Working hypothesis: ${briefing.workingHypothesis}` : null,
        immediateNextMove ? `Immediate next move: ${immediateNextMove}` : null,
        actionPlanText ? `Action plan:\n${actionPlanText}` : null,
        outreachText ? `Outreach targets:\n${outreachText}` : null,
      ].filter(Boolean).join('\n\n'),
      detailLine: immediateNextMove || briefing.whyWorthPursuing || 'Capture guidance generated for this pursuit.',
      urgencyBadge: 'HIGH',
      amount: briefing.value,
      actionUrl: briefing.sourceNoticeId ? `https://sam.gov/opp/${briefing.sourceNoticeId}/view` : '/briefings',
      actionLabel: briefing.sourceNoticeId ? 'View source notice' : 'Open pursuit workspace',
      signals,
      noticeId: briefing.sourceNoticeId,
      agency: briefing.agency,
    };

    return {
      id: briefing.id || `pursuit-${fallbackDate}`,
      generatedAt: fallbackGeneratedAt,
      briefingDate: fallbackDate,
      summary: {
        headline: 'Pursuit intelligence brief',
        subheadline: immediateNextMove || briefing.whyWorthPursuing || 'Capture guidance for one priority opportunity.',
        quickStats: [
          { label: 'Pursuits', value: 1 },
          { label: 'Action Steps', value: actionPlan.length },
          { label: 'Contacts', value: outreachTargets.length },
        ],
        urgentAlerts: 1,
      },
      topItems: [
        {
          title: 'Priority Pursuit',
          items: [item],
        },
      ],
      categorizedItems: {
        pursuit: {
          title: 'Pursuit Brief',
          items: [item],
        },
      },
      totalItems: 1,
      sourcesIncluded: ['Briefing Log', 'GovCon Giants AI'],
    };
  }

  if (isSamGreenBriefing(raw)) {
    const briefing = raw;
    const opportunities = briefing.opportunities || [];
    const deadlinesThisWeek = briefing.deadlinesThisWeek || [];
    const noticeSummary = briefing.noticeSummary;

    const opportunityItems: BriefingItemFormatted[] = opportunities.map((opp, index) => {
      const signals = [
        opp.noticeType,
        opp.setAside || undefined,
        opp.naicsCode ? `NAICS ${opp.naicsCode}` : undefined,
        opp.solicitationNumber ? `Sol# ${opp.solicitationNumber}` : undefined,
        opp.postedDate ? `Posted ${opp.postedDate}` : undefined,
      ].filter(Boolean) as string[];

      // Split the GREEN payload into a headline thesis and supporting detail so
      // the collapsed MI cards can mirror the older richer layout.
      const descriptionParts: string[] = [];
      if (opp.naicsCode) {
        descriptionParts.push(`Industry: NAICS ${opp.naicsCode}`);
      }
      if (opp.setAside) {
        descriptionParts.push(`Set-Aside: ${opp.setAside}`);
      }
      if (typeof opp.daysRemaining === 'number') {
        if (opp.daysRemaining <= 3) {
          descriptionParts.push(`⚠️ Only ${opp.daysRemaining} day${opp.daysRemaining === 1 ? '' : 's'} remaining to respond!`);
        } else if (opp.daysRemaining <= 7) {
          descriptionParts.push(`Response due in ${opp.daysRemaining} days.`);
        }
      }
      const detailLine = descriptionParts.length > 0
        ? descriptionParts.join(' • ')
        : 'Active opportunity matching your profile. Click to view full details on SAM.gov.';

      const expandedNarrativeParts = [
        opp.quickWinAssessment || 'Active opportunity matching your profile.',
        opp.noticeType
          ? `${opp.noticeType} notice from ${opp.agency || 'a federal agency'}`
          : opp.agency
            ? `Opportunity from ${opp.agency}`
            : null,
        opp.naicsCode ? `aligned to NAICS ${opp.naicsCode}` : null,
        opp.setAside ? `with ${opp.setAside} terms` : 'open for review under the current solicitation terms',
        typeof opp.daysRemaining === 'number'
          ? opp.daysRemaining <= 3
            ? `Response is due in ${opp.daysRemaining} day${opp.daysRemaining === 1 ? '' : 's'}, so this is an immediate action item.`
            : `Response is due in ${opp.daysRemaining} days, which still leaves time to review scope, teaming, and bid fit.`
          : null,
        opp.postedDate ? `Notice was posted ${opp.postedDate}.` : null,
        opp.solicitationNumber ? `Solicitation reference: ${opp.solicitationNumber}.` : null,
      ].filter(Boolean);

      const description = expandedNarrativeParts.join(' ');

      return {
        id: `sam-opportunity-${opp.rank || index + 1}`,
        rank: opp.rank || index + 1,
        category: 'Opportunity',
        categoryIcon: '📄',
        title: opp.title || `Opportunity ${index + 1}`,
        subtitle: [
          opp.agency || 'Federal agency',
          opp.setAside || null,
          opp.noticeType || null,
        ].filter(Boolean).join(' • '),
        description,
        detailLine,
        urgencyBadge: typeof opp.daysRemaining === 'number' && opp.daysRemaining <= 7 ? 'HIGH' : undefined,
        amount: opp.quickWinAssessment || undefined,
        deadline: opp.responseDeadline,
        actionUrl: opp.samLink || '/briefings',
        actionLabel: 'View on SAM.gov',
        signals,
        // Pipeline fields (convert null to undefined for type safety)
        solicitationNumber: opp.solicitationNumber || undefined,
        agency: opp.agency || undefined,
        naicsCode: opp.naicsCode || undefined,
        setAside: opp.setAside || undefined,
      };
    });

    const deadlineItems: BriefingItemFormatted[] = deadlinesThisWeek.map((deadline, index) => ({
      id: `deadline-${deadline.noticeId || index + 1}`,
      rank: index + 1,
      category: 'Opportunity',
      categoryIcon: '⏰',
      title: deadline.fullTitle || deadline.title || `Deadline ${index + 1}`,
      subtitle: [
        deadline.agency || 'Federal agency',
        deadline.setAside || null,
        deadline.noticeType || null,
      ].filter(Boolean).join(' • '),
      description: [
        deadline.agency || null,
        deadline.noticeType || null,
        deadline.setAside || null,
        typeof deadline.daysRemaining === 'number'
          ? `Response due in ${deadline.daysRemaining} day${deadline.daysRemaining === 1 ? '' : 's'}`
          : 'Upcoming response deadline',
      ].filter(Boolean).join(' • '),
      urgencyBadge: typeof deadline.daysRemaining === 'number' && deadline.daysRemaining <= 7 ? 'URGENT' : undefined,
      amount: typeof deadline.daysRemaining === 'number'
        ? `Due in ${deadline.daysRemaining} day${deadline.daysRemaining === 1 ? '' : 's'}`
        : 'Upcoming deadline',
      deadline: deadline.deadline,
      actionUrl: deadline.samLink || '/briefings',
      actionLabel: 'View on SAM.gov',
      signals: [
        deadline.noticeType,
        deadline.setAside,
        deadline.naicsCode ? `NAICS ${deadline.naicsCode}` : undefined,
      ].filter(Boolean) as string[],
      // Pipeline fields (convert null to undefined for type safety)
      noticeId: deadline.noticeId || undefined,
      agency: deadline.agency || undefined,
      naicsCode: deadline.naicsCode || undefined,
      setAside: deadline.setAside || undefined,
    }));

    const quickStats: QuickStat[] = [
      { label: 'Opportunities', value: opportunities.length },
      { label: 'Deadlines This Week', value: deadlinesThisWeek.length },
      { label: 'Total Matched', value: noticeSummary?.totalMatched ?? opportunities.length },
    ];

    const sourceSummary = [
      noticeSummary?.sourcesSought ? `${noticeSummary.sourcesSought} sources sought` : null,
      noticeSummary?.rfp ? `${noticeSummary.rfp} RFPs` : null,
      noticeSummary?.rfq ? `${noticeSummary.rfq} RFQs` : null,
      noticeSummary?.preSol ? `${noticeSummary.preSol} pre-solicitations` : null,
    ].filter(Boolean);

    return {
      id: `sam-green-${fallbackDate}`,
      generatedAt: fallbackGeneratedAt,
      briefingDate: fallbackDate,
      summary: {
        headline: opportunities.length > 0 ? `${opportunities.length} opportunities identified` : 'Market intelligence briefing',
        subheadline: sourceSummary.length > 0
          ? `${sourceSummary.join(' • ')} matched your profile.`
          : 'Your latest market intelligence briefing is ready.',
        quickStats,
        urgentAlerts: deadlineItems.filter(item => item.urgencyBadge === 'URGENT' || item.urgencyBadge === 'HIGH').length,
      },
      topItems: [
        {
          title: 'Top Intelligence',
          items: opportunityItems.slice(0, 5),
        },
      ],
      categorizedItems: {
        opportunities: {
          title: 'All Opportunities',
          items: opportunityItems,
        },
        deadlines: {
          title: 'Deadlines This Week',
          items: deadlineItems,
        },
      },
      totalItems: opportunityItems.length + deadlineItems.length,
      sourcesIncluded: ['SAM.gov', 'Briefing Log'],
    };
  }

  const legacy = (raw || {}) as LegacyAIBriefing;
  const opportunities = legacy.opportunities || [];
  const teamingPlays = legacy.teamingPlays || [];

  const topOpportunityItems: BriefingItemFormatted[] = opportunities.map((opp, index) => ({
    id: `opportunity-${index + 1}`,
    rank: opp.rank || index + 1,
    category: 'Opportunity',
    categoryIcon: '📄',
    title: opp.contractName || `Opportunity ${index + 1}`,
    subtitle: `${opp.agency || 'Federal agency'}${opp.incumbent ? ` • Incumbent: ${opp.incumbent}` : ''}`,
    description: opp.displacementAngle || 'Opportunity identified from your briefing pipeline.',
    urgencyBadge: index < 3 ? 'HIGH' : undefined,
    amount: opp.value,
    deadline: opp.window,
    actionUrl: '/briefings',
    actionLabel: 'View briefing workspace',
    signals: [opp.agency, opp.incumbent].filter(Boolean) as string[],
  }));

  const teamingItems: BriefingItemFormatted[] = teamingPlays.map((play, index) => ({
    id: `teaming-${index + 1}`,
    rank: play.playNumber || index + 1,
    category: 'Teaming Play',
    categoryIcon: '🤝',
    title: play.strategyName || `Teaming Play ${index + 1}`,
    subtitle: play.targetPrimes?.length ? `Targets: ${play.targetPrimes.join(', ')}` : 'Suggested teaming move',
    description: play.rationale || play.suggestedOpener || 'Recommended teaming move from your briefing.',
    actionUrl: '/briefings',
    actionLabel: 'Open briefing workspace',
    signals: play.targetPrimes || [],
  }));

  return {
    id: legacy.id || `legacy-${fallbackDate}`,
    generatedAt: legacy.generatedAt || fallbackGeneratedAt,
    briefingDate: legacy.briefingDate || fallbackDate,
    summary: {
      headline: opportunities.length > 0 ? `${opportunities.length} opportunities identified` : 'Market intelligence briefing',
      subheadline: teamingPlays.length > 0
        ? `${teamingPlays.length} teaming plays surfaced from your latest briefing`
        : 'Your latest market intelligence briefing is ready.',
      quickStats: [
        { label: 'Opportunities', value: opportunities.length },
        { label: 'Teaming Plays', value: teamingPlays.length },
      ],
      urgentAlerts: Math.min(3, opportunities.length),
    },
    topItems: [
      {
        title: 'Top Opportunities',
        items: topOpportunityItems.slice(0, 5),
      },
    ],
    categorizedItems: {
      opportunities: {
        title: 'All Opportunities',
        items: topOpportunityItems,
      },
      teaming: {
        title: 'Teaming Plays',
        items: teamingItems,
      },
    },
    totalItems: topOpportunityItems.length + teamingItems.length,
    sourcesIncluded: ['Briefing Log'],
  };
}

type PageStatus = 'loading' | 'gate' | 'verifying' | 'onboarding' | 'denied' | 'ready' | 'free_signup' | 'free_ready';

type FilterType = 'all' | 'urgent' | 'opportunity' | 'teaming';

// Default NAICS codes assigned during bootcamp batch enrollment
// Users with ONLY these codes should still go through onboarding
const DEFAULT_NAICS_SET = new Set(['541512', '541611', '541330', '541990', '561210']);

interface ProfileSetupState {
  hasNaics: boolean;
  hasCustomNaics: boolean; // true if user has NAICS beyond just defaults
  hasBusinessDescription: boolean;
  businessDescription: string;
}

function BriefingsDashboardContent() {
  const searchParams = useSearchParams();
  const [email, setEmail] = useState('');
  const [inputEmail, setInputEmail] = useState('');
  const [status, setStatus] = useState<PageStatus>('gate');
  const [briefings, setBriefings] = useState<BriefingEntry[]>([]);
  const [selectedBriefingKey, setSelectedBriefingKey] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [linkSending, setLinkSending] = useState(false);
  const [linkMessage, setLinkMessage] = useState('');
  // R1 migration: true when we know who the reader claims to be but have no verified session yet.
  const [needsVerification, setNeedsVerification] = useState(false);
  const [settingsPanelOpen, setSettingsPanelOpen] = useState(false);
  const [pendingSetupOpen, setPendingSetupOpen] = useState(false); // Track if we should open settings after auth/onboarding
  const [profileStatsRefreshKey, setProfileStatsRefreshKey] = useState(0);
  const [profileSetupState, setProfileSetupState] = useState<ProfileSetupState>({
    hasNaics: false,
    hasCustomNaics: false,
    hasBusinessDescription: false,
    businessDescription: '',
  });
  const [searchTerm, setSearchTerm] = useState('');
  const [activeFilter, setActiveFilter] = useState<FilterType>('all');

  // Unified MI panel state - controls which panel is shown
  const [activePanel, setActivePanel] = useState<MIPanel>('dashboard');
  const panelStartedAtRef = useRef<number>(Date.now());
  const lastTrackedPanelRef = useRef<MIPanel>('dashboard');
  // Land new users on Getting Started for the first 14 days OR until all 3
  // journeys are done. Fires once, only if the user hasn't already navigated.
  const journeyLandingCheckedRef = useRef(false);
  useEffect(() => {
    if (!email || journeyLandingCheckedRef.current) return;
    journeyLandingCheckedRef.current = true;
    import('@/lib/journeys/definitions').then(({ shouldForceJourneyLanding }) => {
      fetch(`/api/app/journeys?email=${encodeURIComponent(email)}`, { headers: getMIApiHeaders(email) })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (d?.success && shouldForceJourneyLanding(d.progress)) setActivePanel('start'); })
        .catch(() => {});
    });
  }, [email]);

  // Track if user is on free tier (alerts only, no briefings access)
  const [isFreeUser, setIsFreeUser] = useState(false);

  const selectedBriefingEntry = briefings.find(b => getBriefingKey(b) === selectedBriefingKey) ?? null;
  const selectedBriefing = selectedBriefingEntry?.content ?? null;

  const trackEngagement = useCallback((
    eventType: 'page_view' | 'tool_use' | 'login' | 'profile_update' | 'onboarding_step' | 'export',
    metadata: Record<string, unknown> = {},
    eventSource = 'market_intelligence'
  ) => {
    // Only the SIGNED-IN email — never the unverified inputEmail box. The server derives
    // identity from the MI token and 401s a claim the token does not cover; and passing a
    // different email to getMIApiHeaders would purge the real token as "stale".
    // Authenticated keepalive fetch, never sendBeacon (no auth header) — see track.ts.
    if (!email || !email.includes('@')) return;
    sendAppEngagement(email.toLowerCase().trim(), { eventType, eventSource, metadata }, '/api/app/engagement');
  }, [email]);

  const flushPanelTime = useCallback((reason: string, panelOverride?: MIPanel) => {
    const panel = panelOverride || lastTrackedPanelRef.current;
    const now = Date.now();
    const durationMs = now - panelStartedAtRef.current;

    // Ignore tiny transitions and cap one event so a suspended tab cannot distort time-in-app.
    if (durationMs >= 5000) {
      trackEngagement('tool_use', {
        panel,
        area: panel,
        duration_ms: Math.min(durationMs, 30 * 60 * 1000),
        reason,
        status,
      }, 'market_intelligence');
    }

    panelStartedAtRef.current = now;
  }, [status, trackEngagement]);

  // Filter items based on search term and active filter
  const filterItems = useCallback((items: BriefingItemFormatted[]): BriefingItemFormatted[] => {
    let filtered = items;

    // Apply search filter
    if (searchTerm.trim()) {
      const term = searchTerm.toLowerCase();
      filtered = filtered.filter(item => {
        const searchableParts = [
          item.title,
          item.subtitle,
          item.description,
          ...asArray(item.signals),
        ];
        return searchableParts.some(part => displayText(part).toLowerCase().includes(term));
      });
    }

    // Apply category filter
    if (activeFilter !== 'all') {
      filtered = filtered.filter(item => {
        if (activeFilter === 'urgent') {
          return item.urgencyBadge === 'URGENT' || item.urgencyBadge === 'HIGH';
        }
        if (activeFilter === 'opportunity') {
          return item.category === 'Opportunity';
        }
        if (activeFilter === 'teaming') {
          return item.category === 'Teaming Play';
        }
        return true;
      });
    }

    return filtered;
  }, [searchTerm, activeFilter]);

  // Get filtered counts for badges
  const getFilteredCounts = useCallback(() => {
    if (!selectedBriefing) return { all: 0, urgent: 0, opportunity: 0, teaming: 0 };

    const allItems = [
      ...selectedBriefing.topItems.flatMap(s => s.items),
      ...Object.values(selectedBriefing.categorizedItems).flatMap(s => s.items),
    ];

    // Dedupe by id
    const uniqueItems = Array.from(new Map(allItems.map(i => [i.id, i])).values());

    return {
      all: uniqueItems.length,
      urgent: uniqueItems.filter(i => i.urgencyBadge === 'URGENT' || i.urgencyBadge === 'HIGH').length,
      opportunity: uniqueItems.filter(i => i.category === 'Opportunity').length,
      teaming: uniqueItems.filter(i => i.category === 'Teaming Play').length,
    };
  }, [selectedBriefing]);

  const filterCounts = getFilteredCounts();

  // Export functions
  const exportToCSV = useCallback(() => {
    if (!selectedBriefing) return;

    const allItems = [
      ...selectedBriefing.topItems.flatMap(s => s.items),
      ...Object.values(selectedBriefing.categorizedItems).flatMap(s => s.items),
    ];
    const uniqueItems = Array.from(new Map(allItems.map(i => [i.id, i])).values());
    const filtered = filterItems(uniqueItems);

    const headers = ['Rank', 'Category', 'Title', 'Agency/Subtitle', 'Description', 'Amount', 'Deadline', 'Urgency', 'Signals'];
    const rows = filtered.map(item => [
      item.rank,
      item.category,
      item.title,
      item.subtitle,
      item.description,
      item.amount || '',
      item.deadline || '',
      item.urgencyBadge || '',
      item.signals.join('; '),
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map(row => row.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(',')),
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `briefing-${selectedBriefing.briefingDate}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    trackEngagement('export', {
      panel: activePanel,
      area: activePanel,
      briefingDate: selectedBriefing.briefingDate,
      format: 'csv',
    }, 'market_intelligence');
  }, [selectedBriefing, filterItems, trackEngagement, activePanel]);

  const exportToPrint = useCallback(() => {
    window.print();
    trackEngagement('export', {
      panel: activePanel,
      area: activePanel,
      format: 'print',
    }, 'market_intelligence');
  }, [trackEngagement, activePanel]);

  // Check profile setup state for smart-skip onboarding.
  // Users with only default NAICS codes (from batch enrollment) should still go through onboarding.
  // Returns { authFailed: true } if the API can't authenticate — caller should NOT force onboarding
  // in that case (it would wipe a real saved profile).
  const checkProfileSetupState = useCallback(async (userEmail: string): Promise<ProfileSetupState & { authFailed?: boolean }> => {
    const fetchOnce = async () => {
      // Authenticated by the signed Mindy session, never by the plaintext ma_access_email cookie.
      const res = await fetch(`/api/alerts/preferences?email=${encodeURIComponent(userEmail)}`, { headers: getMIApiHeaders(userEmail) });
      return { status: res.status, body: await res.json().catch(() => null) };
    };

    const empty: ProfileSetupState = { hasNaics: false, hasCustomNaics: false, hasBusinessDescription: false, businessDescription: '' };

    try {
      const result = await fetchOnce();

      if (result.status === 401) {
        // No valid session (expired, invalid, or a different account) — surface the failure so
        // the caller sends the user to a secure sign-in link instead of pushing them through
        // onboarding and overwriting their saved profile. Re-writing the plaintext cookie used
        // to "fix" this; that cookie is no longer evidence of identity.
        return { ...empty, authFailed: true };
      }

      const data = result.body;
      if (data?.success && data.data) {
        const naicsCodes: string[] = data.data.naicsCodes || [];
        const businessDescription = String(data.data.businessDescription || '').trim();
        const hasNaics = naicsCodes.length > 0;
        // Check if user has customized NAICS (has codes beyond just defaults)
        const hasOnlyDefaults = hasNaics && naicsCodes.every((code: string) => DEFAULT_NAICS_SET.has(code));
        const hasCustomNaics = hasNaics && !hasOnlyDefaults;
        return {
          hasNaics,
          hasCustomNaics,
          hasBusinessDescription: businessDescription.length > 0,
          businessDescription,
        };
      }
      return empty;
    } catch {
      return { ...empty, authFailed: true };
    }
  }, []);

  const fetchBriefings = useCallback(async (userEmail: string) => {
    const res = await fetch(`/api/briefings/latest?email=${encodeURIComponent(userEmail)}&days=30`, { headers: getMIApiHeaders(userEmail) });
    if (res.status === 401) {
      // The briefing API accepts only a verified session. Ask for a secure sign-in link.
      setInputEmail(userEmail);
      setNeedsVerification(true);
      setError('Please confirm it’s you — we’ll email a secure sign-in link.');
      setStatus('gate');
      return;
    }
    if (res.status === 403) {
      clearAccessEmail();
      setStatus('denied');
      return;
    }
    const data = await res.json();
    if (!data.success) {
      setStatus('denied');
      return;
    }

    const entries: BriefingEntry[] = (data.briefings || []).map((entry: {
      id?: string;
      briefing_date: string;
      briefing_type?: string;
      generated_at: string;
      items_count: number;
      content: unknown;
    }) => ({
      ...entry,
      content: normalizeBriefing(entry.content, entry.briefing_date, entry.generated_at),
    }));
    // Single briefing response (days=1 fallback)
    if (data.briefing && !data.briefings) {
      const singleEntry = {
        id: data.id,
        briefing_date: data.briefing_date,
        briefing_type: data.briefing_type,
        generated_at: data.generated_at,
        items_count: data.briefing?.totalItems || 0,
        content: normalizeBriefing(data.briefing, data.briefing_date, data.generated_at),
      };
      entries.push(singleEntry);
    }

    setBriefings(entries);
    if (entries.length > 0) {
      setSelectedBriefingKey(getBriefingKey(entries[0]));
    }
    setEmail(userEmail);
    persistAccessEmail(userEmail);
    setStatus('ready');
  }, []);

  const verifyAndLoadUser = useCallback(async (userEmail: string) => {
    setStatus('verifying');

    try {
      // First check access
      const response = await fetch('/api/briefings/verify', {
        method: 'POST',
        headers: getMIApiHeaders(userEmail, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ email: userEmail }),
      });
      const data = await response.json().catch(() => ({}));

      // Not signed in on this browser is NOT "no access". /api/briefings/verify answers 401
      // auth_required for any unverified caller, and this used to fall through to 'denied',
      // telling a trialing customer "No Access Found — purchase access" (2026-11-25). Ask for
      // the secure sign-in link instead, the same as fetchBriefings does on a 401.
      if (response.status === 401 || data.auth_required) {
        setInputEmail(userEmail);
        setNeedsVerification(true);
        setError('Please confirm it’s you — we’ll email a secure sign-in link.');
        setStatus('gate');
        return;
      }

      if (!data.hasAccess) {
        clearAccessEmail();
        setStatus('denied');
        return;
      }

      // Persist BOTH localStorage and the auth cookie. Without the cookie,
      // downstream APIs (/api/alerts/preferences etc.) return 401, which the
      // profile-state check used to swallow — that bounced existing Pro users
      // back through onboarding and forced them to re-enter NAICS/agencies.
      setEmail(userEmail);
      persistAccessEmail(userEmail);

      const profileSetup = await checkProfileSetupState(userEmail);

      // If auth genuinely fails after cookie restore + retry, leave the user on
      // the gate with an error message rather than wiping their saved profile
      // by forcing them through onboarding.
      if (profileSetup.authFailed) {
        setInputEmail(userEmail);
        setNeedsVerification(true);
        setError('Please confirm it’s you — we’ll email a secure sign-in link.');
        setStatus('gate');
        return;
      }

      setProfileSetupState(profileSetup);

      // Show onboarding if user has no NAICS or only default NAICS (from batch enrollment)
      if (!profileSetup.hasCustomNaics) {
        setStatus('onboarding');
        return;
      }

      // Profile complete, load briefings
      await fetchBriefings(userEmail);
    } catch {
      setStatus('gate');
    }
  }, [checkProfileSetupState, fetchBriefings]);

  // Campaign activation links include the entitled billing email.
  useEffect(() => {
    const emailParam = searchParams.get('email')?.toLowerCase().trim();
    if (!emailParam) {
      return;
    }

    // A link's ?email= is a hint, not identity: load only when the signed session is that account.
    const entry = briefingsEntry({ sessionEmail: storedMIEmail(), urlEmail: emailParam });
    if (entry.kind === 'session') {
      void verifyAndLoadUser(entry.email);
      return;
    }
    setInputEmail(emailParam);
    setNeedsVerification(true);
    setStatus('gate');
  }, [searchParams, verifyAndLoadUser]);

  // On mount, check localStorage. If no saved email and no URL param, redirect to signup —
  // UNLESS the user came here via "Already signed up?" (?recover=1), in which case show the
  // email gate so they can self-recover without bouncing back to the signup form.
  useEffect(() => {
    if (searchParams.get('email')) {
      return;
    }

    // R1 migration: the signed Mindy session is the only identity. A remembered plaintext
    // email (localStorage / ma_access_email cookie) is the LEGACY identification: it pre-fills
    // the secure sign-in link request, and never loads anyone's briefings by itself.
    const entry = briefingsEntry({ sessionEmail: storedMIEmail(), legacyEmail: readStoredAccessEmail() || readAccessCookie() });
    if (entry.kind === 'session') {
      void verifyAndLoadUser(entry.email);
      return;
    }
    if (entry.kind === 'needs_verification') {
      setInputEmail(entry.hintEmail);
      setNeedsVerification(true);
      setStatus('gate');
      return;
    }

    if (searchParams.get('recover') === '1') {
      // Stay on the gate — handleSubmit / handleSendSecureLink will recover access.
      return;
    }

    // No authenticated user - redirect to free signup instead of showing gate
    window.location.href = '/alerts/signup';
  }, [searchParams, verifyAndLoadUser]);

  // Capture ?setup=true or ?setup=free intent early and clean up URL
  useEffect(() => {
    const setupParam = searchParams.get('setup');
    if (setupParam === 'true') {
      setPendingSetupOpen(true);
      // Clean up URL immediately to avoid re-triggering
      const url = new URL(window.location.href);
      url.searchParams.delete('setup');
      window.history.replaceState({}, '', url.toString());
    } else if (setupParam === 'free') {
      // MI Free signup - redirect to the alerts signup which works correctly
      // The alerts signup handles free users properly (alerts only, no briefings)
      window.location.href = '/alerts/signup';
      return;
    }
  }, [searchParams]);

  // Open settings panel when status becomes ready AND we have a pending setup intent
  useEffect(() => {
    if (status === 'ready' && pendingSetupOpen) {
      setSettingsPanelOpen(true);
      setPendingSetupOpen(false);
    }
  }, [status, pendingSetupOpen]);

  useEffect(() => {
    if (status !== 'ready' && status !== 'free_ready') return;

    trackEngagement('page_view', {
      panel: activePanel,
      area: activePanel,
      status,
      isFreeUser,
    }, 'market_intelligence');
  }, [status, activePanel, isFreeUser, trackEngagement]);

  useEffect(() => {
    if (status !== 'ready' && status !== 'free_ready') {
      panelStartedAtRef.current = Date.now();
      lastTrackedPanelRef.current = activePanel;
      return;
    }

    const previousPanel = lastTrackedPanelRef.current;
    if (previousPanel !== activePanel) {
      flushPanelTime('panel_change', previousPanel);
      lastTrackedPanelRef.current = activePanel;
      trackEngagement('tool_use', {
        panel: activePanel,
        area: activePanel,
        action: 'panel_open',
        status,
      }, 'market_intelligence');
    }
  }, [activePanel, flushPanelTime, status, trackEngagement]);

  useEffect(() => {
    if (status !== 'ready' && status !== 'free_ready') return;

    const handlePageHide = () => {
      flushPanelTime('page_hide');
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushPanelTime('visibility_hidden');
      } else {
        panelStartedAtRef.current = Date.now();
      }
    };

    window.addEventListener('pagehide', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      flushPanelTime('component_unmount');
    };
  }, [flushPanelTime, status]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputEmail.toLowerCase().trim();
    if (!trimmed) return;
    setError('');
    // A typed address is not identity. If it is the signed-in account, load; otherwise send the
    // one-time sign-in link to that mailbox. When the stored session was just rejected
    // (needsVerification), re-verifying it would only 401 again, so send the link instead.
    if (!needsVerification && trimmed === storedMIEmail()) {
      await verifyAndLoadUser(trimmed);
      return;
    }
    await handleSendSecureLink();
  };

  const handleSendSecureLink = async () => {
    const trimmed = inputEmail.toLowerCase().trim();
    if (!trimmed) {
      setError('Enter your email first so we can send the secure link.');
      return;
    }

    setLinkSending(true);
    setLinkMessage('');
    setError('');

    try {
      const response = await fetch('/api/access-links/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed, destination: 'briefings', returnTo: '/briefings' }),
      });
      const data = await response.json();

      if (!data.success) {
        setError(data.error || 'Could not send secure link.');
        return;
      }

      setLinkMessage('Secure link sent. Open it from your email on this device to sign in to your briefings.');
    } catch {
      setError('Could not send secure link. Please try again.');
    } finally {
      setLinkSending(false);
    }
  };

  const handleOnboardingComplete = async () => {
    trackEngagement('profile_update', {
      step: 'onboarding_complete',
      source: 'briefings_page',
    }, 'onboarding');

    // Check if user has briefings access (MI Pro) or just alerts (MI Free)
    try {
      const res = await fetch(`/api/alerts/preferences?email=${encodeURIComponent(email)}`, { headers: getMIApiHeaders(email) });
      const data = await res.json();

      if (data.success && data.data) {
        const hasBriefingsAccess = data.data.briefingsEnabled === true;

        if (hasBriefingsAccess) {
          // MI Pro user - fetch and show briefings
          await fetchBriefings(email);
        } else {
          // MI Free user - show free tier dashboard (alerts only)
          setIsFreeUser(true);
          setStatus('free_ready');
        }
      } else {
        // Fallback: assume free tier
        setIsFreeUser(true);
        setStatus('free_ready');
      }
    } catch {
      // On error, fallback to free tier dashboard
      setIsFreeUser(true);
      setStatus('free_ready');
    }
  };

  // Handle free signup - creates user with alerts-only access (MI Free tier)
  const handleFreeSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputEmail.toLowerCase().trim();
    if (!trimmed) {
      setError('Please enter your email');
      return;
    }

    setStatus('verifying');
    setError('');

    try {
      // Create user with free tier (alerts only, not briefings)
      const response = await fetch('/api/alerts/save-profile', {
        method: 'POST',
        headers: getMIApiHeaders(trimmed, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email: trimmed,
          naicsCodes: [], // Will be set in onboarding
          alertsEnabled: true,
          briefingsEnabled: false, // Free tier = alerts only
          source: 'free_signup',
          isActive: true,
        }),
      });

      const data = await response.json();
      if (!data.success) {
        setError(data.error || 'Could not create account. Please try again.');
        setStatus('free_signup');
        return;
      }

      // Set email and go to onboarding
      setEmail(trimmed);
      persistAccessEmail(trimmed);
      trackEngagement('onboarding_step', {
        step: 'free_signup_created',
        source: 'briefings_page',
      }, 'onboarding');
      setStatus('onboarding');
    } catch {
      setError('Could not create account. Please try again.');
      setStatus('free_signup');
    }
  };

  const handleSwitchAccount = () => {
    clearAccessEmail();
    setStatus('gate');
    setEmail('');
    setBriefings([]);
    setSelectedBriefingKey(null);
    setInputEmail('');
  };

  const toggleItem = (id: string) => {
    setExpandedItems(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  };

  const formatDateLong = (dateStr: string) => {
    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  };

  // --- Loading State ---
  if (status === 'loading' || status === 'verifying') {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="text-center">
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-purple-600 to-purple-800 flex items-center justify-center mx-auto mb-4">
            <span className="text-white font-bold text-xl">MI</span>
          </div>
          <div className="text-gray-400 text-lg">Loading your briefings...</div>
        </div>
      </div>
    );
  }

  // --- Email Gate with Mindy AI Branding ---
  if (status === 'gate') {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
        <div className="max-w-md w-full">
          {/* Header branding */}
          <div className="text-center mb-8">
            <div className="inline-flex items-center gap-3 mb-4">
              <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-purple-600 to-purple-800 flex items-center justify-center shadow-lg shadow-purple-500/20">
                <span className="text-white font-bold text-2xl">MI</span>
              </div>
            </div>
            <h1 className="text-3xl font-bold text-white mb-2">Mindy AI</h1>
            <p className="text-purple-400">Your personalized GovCon briefings</p>
          </div>

          {/* Features list */}
          <div className="mb-8 space-y-3">
            <div className="flex items-center gap-3 text-gray-300">
              <span className="w-6 h-6 rounded-full bg-purple-600/20 flex items-center justify-center text-purple-400 text-sm">✓</span>
              <span>Daily Brief — prioritized opportunities</span>
            </div>
            <div className="flex items-center gap-3 text-gray-300">
              <span className="w-6 h-6 rounded-full bg-purple-600/20 flex items-center justify-center text-purple-400 text-sm">✓</span>
              <span>Weekly Deep Dive — strategic analysis</span>
            </div>
          </div>

          {/* Login form */}
          <div className="p-6 bg-gray-900 border border-gray-800 rounded-2xl">
            <form onSubmit={handleSubmit}>
              {needsVerification ? (
                <p className="text-sm text-gray-300 mb-3">
                  For your security, we now confirm it’s you before showing your briefings. We’ll email a one-time sign-in link to this address.
                </p>
              ) : null}
              <label htmlFor="email" className="block text-sm font-medium text-gray-300 mb-2">
                Enter your email
              </label>
              <input
                type="email"
                id="email"
                value={inputEmail}
                onChange={(e) => setInputEmail(e.target.value)}
                required
                className="w-full p-3 mb-4 bg-gray-800 border border-gray-700 rounded-xl text-white placeholder-gray-500 focus:border-purple-500 focus:outline-none"
                placeholder="you@example.com"
              />
              {error && <p className="text-red-400 text-sm mb-4">{error}</p>}
              <button
                type="submit"
                disabled={linkSending}
                className="w-full py-3 bg-purple-600 hover:bg-purple-500 text-white font-semibold rounded-xl transition-colors disabled:opacity-60"
              >
                {linkSending ? 'Sending secure link...' : 'Email me a secure sign-in link'}
              </button>
            </form>
            <div className="mt-4 text-center text-sm text-gray-400">
              Already use Mindy?{' '}
              <Link href="/app" className="text-purple-400 hover:text-purple-300">Sign in</Link>
            </div>
            {linkMessage ? <p className="text-green-400 text-sm mt-3 text-center">{linkMessage}</p> : null}
          </div>

          <p className="text-gray-500 text-sm mt-6 text-center">
            New here?{' '}
            <Link href="/pricing" className="text-emerald-400 hover:underline font-medium">
              Start for free
            </Link>
            {' · '}
            <Link href="/market-intelligence" className="text-purple-400 hover:underline">
              View Pro pricing
            </Link>
          </p>
        </div>
      </div>
    );
  }

  // --- Onboarding Wizard ---
  if (status === 'onboarding') {
    return (
      <OnboardingWizard
        email={email}
        onComplete={handleOnboardingComplete}
        initialBusinessDescription={profileSetupState.businessDescription}
        skipDescriptionStep={profileSetupState.hasNaics && profileSetupState.hasBusinessDescription}
      />
    );
  }

  // --- Access Denied ---
  if (status === 'denied') {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
        <div className="max-w-md w-full p-8 bg-gray-900 border border-gray-800 rounded-2xl text-center">
          <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-purple-600 to-purple-800 flex items-center justify-center mx-auto mb-4">
            <span className="text-white font-bold text-2xl">MI</span>
          </div>
          <h1 className="text-2xl font-bold text-white mb-2">No Access Found</h1>
          <p className="text-gray-400 mb-6">
            Mindy AI includes daily briefs and weekly deep dives.
            Purchase access to unlock your personalized GovCon intelligence.
          </p>
          <Link
            href="/market-intelligence"
            className="inline-block py-3 px-6 bg-purple-600 hover:bg-purple-500 text-white font-semibold rounded-xl transition-colors"
          >
            View Pro Access Options
          </Link>
          <div className="mt-4 space-y-2">
            <Link
              href="/pricing"
              className="block text-emerald-400 text-sm hover:text-emerald-300 font-medium"
            >
              Start for free →
            </Link>
            <button
              onClick={() => { setStatus('gate'); setError(''); }}
              className="block mx-auto text-gray-500 text-sm hover:text-gray-300"
            >
              Try a different email
            </button>
          </div>
        </div>
      </div>
    );
  }

  // --- MI Free Signup ---
  if (status === 'free_signup') {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
        <div className="max-w-md w-full">
          {/* Header branding */}
          <div className="text-center mb-8">
            <div className="inline-flex items-center gap-3 mb-4">
              <div className="w-14 h-14 rounded-xl bg-gradient-to-br from-emerald-500 to-emerald-700 flex items-center justify-center shadow-lg shadow-emerald-500/20">
                <span className="text-white font-bold text-2xl">M</span>
              </div>
            </div>
            <h1 className="text-3xl font-bold text-white mb-2">Mindy Free</h1>
            <p className="text-emerald-400">Start your GovCon intelligence journey</p>
          </div>

          {/* What's included */}
          <div className="mb-8 space-y-3">
            <div className="flex items-center gap-3 text-gray-300">
              <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
              <span>Daily Opportunity Alerts — never miss a posting</span>
            </div>
            <div className="flex items-center gap-3 text-gray-300">
              <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
              <span>Opportunity Hunter — find government buyers</span>
            </div>
            <div className="flex items-center gap-3 text-gray-300">
              <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
              <span>Personalized by your NAICS codes</span>
            </div>
            <div className="flex items-center gap-3 text-gray-500">
              <span className="w-6 h-6 rounded-full bg-gray-800 flex items-center justify-center text-gray-600 text-sm">—</span>
              <span>Daily Briefings, Forecasts, SBIR/STTR <span className="text-purple-400">(Pro)</span></span>
            </div>
          </div>

          {/* Free signup form */}
          <div className="p-6 bg-gray-900 border border-gray-800 rounded-2xl">
            <form onSubmit={handleFreeSignup}>
              <label htmlFor="free-email" className="block text-sm font-medium text-gray-300 mb-2">
                Enter your email to get started — it&apos;s free
              </label>
              <input
                type="email"
                id="free-email"
                value={inputEmail}
                onChange={(e) => setInputEmail(e.target.value)}
                required
                className="w-full p-3 mb-4 bg-gray-800 border border-gray-700 rounded-xl text-white placeholder-gray-500 focus:border-emerald-500 focus:outline-none"
                placeholder="you@example.com"
              />
              {error && <p className="text-red-400 text-sm mb-4">{error}</p>}
              <button
                type="submit"
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-xl transition-colors"
              >
                Start Free — No Credit Card
              </button>
            </form>
          </div>

          {/* Already have access link */}
          <p className="text-gray-500 text-sm mt-6 text-center">
            Already have access?{' '}
            <button
              onClick={() => setStatus('gate')}
              className="text-purple-400 hover:underline"
            >
              Sign in
            </button>
          </p>

          {/* Upgrade link */}
          <p className="text-gray-500 text-sm mt-2 text-center">
            Want daily briefings?{' '}
            <Link href="/market-intelligence" className="text-purple-400 hover:underline">
              See Mindy Pro — $149/mo
            </Link>
          </p>
        </div>
      </div>
    );
  }

  // --- MI Free Ready (completed onboarding, alerts-only tier) ---
  if (status === 'free_ready') {
    return (
      <div className="min-h-screen bg-gray-950 flex items-center justify-center px-4">
        <div className="max-w-lg w-full">
          {/* Success header */}
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-emerald-600/20 mb-4">
              <svg className="w-8 h-8 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <h1 className="text-3xl font-bold text-white mb-2">You&apos;re All Set!</h1>
            <p className="text-gray-400">
              Your Mindy Free account is ready. You&apos;ll start receiving daily opportunity alerts at <span className="text-emerald-400">{email}</span>
            </p>
          </div>

          {/* What's included */}
          <div className="p-6 bg-gray-900 border border-gray-800 rounded-2xl mb-6">
            <h2 className="text-lg font-semibold text-white mb-4">Your Mindy Free Benefits</h2>
            <div className="space-y-3">
              <div className="flex items-center gap-3 text-gray-300">
                <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
                <span>Daily Opportunity Alerts — sent to your inbox</span>
              </div>
              <div className="flex items-center gap-3 text-gray-300">
                <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
                <span>Matched to your NAICS codes</span>
              </div>
              <div className="flex items-center gap-3 text-gray-300">
                <span className="w-6 h-6 rounded-full bg-emerald-600/20 flex items-center justify-center text-emerald-400 text-sm">✓</span>
                <span>Opportunity Hunter search access</span>
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="space-y-3">
            <Link
              href="/opportunity-hunter"
              className="block w-full py-3 px-6 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-xl transition-colors text-center"
            >
              Search Opportunities Now →
            </Link>
            <button
              onClick={() => setSettingsPanelOpen(true)}
              className="block w-full py-3 px-6 bg-gray-800 hover:bg-gray-700 text-white font-semibold rounded-xl transition-colors text-center"
            >
              Update My Profile
            </button>
          </div>

          {/* Upgrade CTA */}
          <div className="mt-8 p-6 bg-gradient-to-r from-purple-900/30 to-purple-800/20 border border-purple-500/30 rounded-2xl">
            <h3 className="text-lg font-semibold text-white mb-2">Want More Intelligence?</h3>
            <p className="text-gray-400 text-sm mb-4">
              Upgrade to Mindy Pro for AI-powered daily briefings, forecasts, SBIR/STTR intel, and pipeline tracking.
            </p>
            <Link
              href="/market-intelligence"
              className="inline-block py-2 px-4 bg-purple-600 hover:bg-purple-500 text-white font-semibold rounded-lg transition-colors"
            >
              See Mindy Pro — $149/mo
            </Link>
          </div>

          {/* Settings panel for profile updates */}
          <SettingsPanel
            isOpen={settingsPanelOpen}
            onClose={() => setSettingsPanelOpen(false)}
            email={email}
            onSaved={() => {}}
          />
        </div>
      </div>
    );
  }

  // --- Dashboard ---
  return (
    <div className="flex min-h-screen bg-gray-950 text-white">
      {/* Unified Sidebar - switches content panels, not routes */}
      <UnifiedSidebar activePanel={activePanel} onPanelChange={setActivePanel} />

      {/* Main Content Area */}
      <div className="flex-1 min-w-0">
        {/* Header with Mindy AI branding */}
        <MarketIntelligenceHeader
          email={email}
          onSettingsClick={() => setSettingsPanelOpen(true)}
          onSwitchAccount={handleSwitchAccount}
        />

        {/* Settings Panel */}
        <SettingsPanel
          isOpen={settingsPanelOpen}
          onClose={() => setSettingsPanelOpen(false)}
          email={email}
          onSaved={() => setProfileStatsRefreshKey(prev => prev + 1)}
        />

        {/* Panel Content - Rendered based on activePanel */}

        {/* Getting Started — guided journeys for new users */}
        {activePanel === 'start' && (
          <div className="p-6">
            <GettingStartedPanel email={email} onPanelChange={(p) => setActivePanel(p as MIPanel)} />
          </div>
        )}

        {/* Pipeline Panel */}
        {activePanel === 'pipeline' && (
          <div className="p-6">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Pipeline</h2>
              <p className="text-gray-400">Track your pursuit opportunities through each stage.</p>
            </div>
            <PipelineBoard email={email} />
          </div>
        )}

        {/* Contacts Panel */}
        {activePanel === 'contacts' && (
          <div className="p-6">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Contacts</h2>
              <p className="text-gray-400">Manage your relationships and teaming partners.</p>
            </div>
            <ContactsPanel email={email} />
          </div>
        )}

        {/* Forecasts Panel */}
        {activePanel === 'forecasts' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Procurement Forecasts</h2>
              <p className="text-gray-400">Early-warning intel on upcoming opportunities 6-18 months before solicitation.</p>
            </div>
            <ForecastsPanel email={email} />
          </div>
        )}

        {/* SBIR Panel */}
        {activePanel === 'sbir' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">SBIR/STTR Opportunities</h2>
              <p className="text-gray-400">Small business R&D funding from NIH, NSF, DOD, and other federal agencies.</p>
            </div>
            <SbirPanel email={email} />
          </div>
        )}

        {/* Grants Panel */}
        {activePanel === 'grants' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Federal Grants</h2>
              <p className="text-gray-400">Access $700B+ in annual federal grant funding from Grants.gov.</p>
            </div>
            <GrantsPanel email={email} />
          </div>
        )}

        {/* Research Panel - placeholder for Federal Market Assassin */}
        {activePanel === 'research' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Market Research</h2>
              <p className="text-gray-400">Deep market intelligence with 8 strategic reports.</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
              <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-red-500 to-red-700 flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">🔍</span>
              </div>
              <h3 className="text-xl font-semibold mb-2">Federal Market Assassin</h3>
              <p className="text-gray-400 mb-6 max-w-md mx-auto">
                Enter 5 inputs, select target agencies, and get 8 comprehensive market research reports instantly.
              </p>
              <a
                href="/federal-market-assassin"
                className="inline-block px-6 py-3 bg-red-600 hover:bg-red-500 text-white font-semibold rounded-lg transition-colors"
              >
                Launch Market Research Tool
              </a>
            </div>
          </div>
        )}

        {/* Recompetes Panel - placeholder */}
        {activePanel === 'recompetes' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Recompete Tracker</h2>
              <p className="text-gray-400">Track expiring contracts and recompete opportunities.</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
              <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-orange-500 to-orange-700 flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">⏰</span>
              </div>
              <h3 className="text-xl font-semibold mb-2">Expiring Contracts</h3>
              <p className="text-gray-400 mb-6 max-w-md mx-auto">
                Find contracts approaching expiration and position for recompete.
              </p>
              <a
                href="/recompete"
                className="inline-block px-6 py-3 bg-orange-600 hover:bg-orange-500 text-white font-semibold rounded-lg transition-colors"
              >
                View Recompete Tracker
              </a>
            </div>
          </div>
        )}

        {/* Contractors Panel - placeholder */}
        {activePanel === 'contractors' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Contractor Database</h2>
              <p className="text-gray-400">3,500+ federal contractors with SBLO contacts.</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
              <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-blue-500 to-blue-700 flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">🏢</span>
              </div>
              <h3 className="text-xl font-semibold mb-2">Federal Contractors</h3>
              <p className="text-gray-400 mb-6 max-w-md mx-auto">
                Search contractors by NAICS, agency, and certifications. Export contacts for teaming outreach.
              </p>
              <a
                href="/contractor-database"
                className="inline-block px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white font-semibold rounded-lg transition-colors"
              >
                Search Contractors
              </a>
            </div>
          </div>
        )}

        {/* Content Reaper Panel - placeholder */}
        {activePanel === 'content' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Content Reaper</h2>
              <p className="text-gray-400">AI-powered content generator for GovCon.</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
              <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-purple-500 to-purple-700 flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">✍️</span>
              </div>
              <h3 className="text-xl font-semibold mb-2">AI Content Generator</h3>
              <p className="text-gray-400 mb-6 max-w-md mx-auto">
                Generate LinkedIn posts, capability statements, and marketing content tailored to federal agencies.
              </p>
              <a
                href="/content-generator"
                className="inline-block px-6 py-3 bg-purple-600 hover:bg-purple-500 text-white font-semibold rounded-lg transition-colors"
              >
                Launch Content Reaper
              </a>
            </div>
          </div>
        )}

        {/* Action Planner Panel - placeholder */}
        {activePanel === 'planner' && (
          <div className="max-w-7xl mx-auto px-4 py-8">
            <div className="mb-6">
              <h2 className="text-2xl font-bold text-white mb-2">Action Planner</h2>
              <p className="text-gray-400">36-task roadmap to federal contracting success.</p>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl p-8 text-center">
              <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-indigo-500 to-indigo-700 flex items-center justify-center mx-auto mb-4">
                <span className="text-3xl">📋</span>
              </div>
              <h3 className="text-xl font-semibold mb-2">Guided Action Plan</h3>
              <p className="text-gray-400 mb-6 max-w-md mx-auto">
                Step-by-step tasks organized in 5 phases to build your federal contracting business.
              </p>
              <a
                href="/planner"
                className="inline-block px-6 py-3 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold rounded-lg transition-colors"
              >
                Open Action Planner
              </a>
            </div>
          </div>
        )}

        {/* Dashboard Panel - Default briefings view */}
        {activePanel === 'dashboard' && (
          <>
            {/* Profile Stats Bar - Shows opportunity match stats */}
            <ProfileStatsBar
              email={email}
              refreshKey={profileStatsRefreshKey}
              onTabChange={(tab) => {
                // Map old tabs to new panels
                if (tab === 'forecasts') setActivePanel('forecasts');
                else if (tab === 'sbir') setActivePanel('sbir');
                else if (tab === 'grants') setActivePanel('grants');
              }}
            />

          {/* Briefings Content */}
          {briefings.length === 0 ? (
            /* Empty state */
            <div className="flex items-center justify-center py-32 px-4">
              <div className="text-center">
                <div className="w-16 h-16 rounded-xl bg-gradient-to-br from-purple-600/20 to-purple-800/20 flex items-center justify-center mx-auto mb-4">
                  <span className="text-4xl">📨</span>
                </div>
                <h2 className="text-xl font-semibold mb-2">No Briefings Yet</h2>
                <p className="text-gray-400 max-w-md">
                  Your first briefing will appear here after the next daily delivery (7 AM UTC).
                  Check your email — it may already be in your inbox.
                </p>
                <button
                  onClick={() => setSettingsPanelOpen(true)}
                  className="mt-6 px-6 py-2 bg-purple-600/20 text-purple-400 rounded-lg hover:bg-purple-600/30 transition-colors"
                >
                  Review your settings
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col lg:flex-row">
          {/* Date sidebar - horizontal on mobile, vertical on desktop */}
          <aside className="lg:w-64 border-b lg:border-b-0 lg:border-r border-gray-800 lg:min-h-[calc(100vh-65px)]">
            {/* Mobile: horizontal scroll */}
            <div className="flex lg:hidden overflow-x-auto gap-2 p-3">
              {briefings.map(b => (
                <button
                  key={getBriefingKey(b)}
                  onClick={() => { setSelectedBriefingKey(getBriefingKey(b)); setExpandedItems(new Set()); }}
                  className={`shrink-0 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                    selectedBriefingKey === getBriefingKey(b)
                      ? 'bg-purple-500/20 text-purple-400 border border-purple-500/40'
                      : 'bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700'
                  }`}
                >
                  {formatDate(b.briefing_date)}
                  <span className="ml-1 text-[10px] uppercase opacity-50">{formatBriefingType(b.briefing_type)}</span>
                  <span className="ml-1.5 text-xs opacity-60">{b.items_count}</span>
                </button>
              ))}
            </div>
            {/* Desktop: vertical list */}
            <div className="hidden lg:block p-3">
              <p className="text-xs text-gray-500 uppercase tracking-wider mb-3 px-2">Past Briefings</p>
              {briefings.map(b => (
                <button
                  key={getBriefingKey(b)}
                  onClick={() => { setSelectedBriefingKey(getBriefingKey(b)); setExpandedItems(new Set()); }}
                  className={`w-full text-left px-3 py-2.5 rounded-lg mb-1 transition-colors ${
                    selectedBriefingKey === getBriefingKey(b)
                      ? 'bg-purple-500/15 text-purple-400'
                      : 'text-gray-400 hover:bg-gray-900 hover:text-gray-300'
                  }`}
                >
                  <span className="font-medium text-sm">{formatDate(b.briefing_date)}</span>
                  <span className="ml-2 rounded bg-gray-800 px-1.5 py-0.5 text-[10px] uppercase tracking-wide opacity-70">
                    {formatBriefingType(b.briefing_type)}
                  </span>
                  <span className="float-right text-xs opacity-50">{b.items_count} items</span>
                </button>
              ))}
            </div>
          </aside>

          {/* Main content */}
          <main className="flex-1 max-w-4xl mx-auto p-4 lg:p-8">
            {selectedBriefing ? (
              <>
                {/* Date heading */}
                <p className="text-gray-500 text-sm mb-1">
                  {formatDateLong(selectedBriefing.briefingDate)}
                  {selectedBriefingEntry?.briefing_type ? (
                    <span className="ml-2 rounded bg-purple-500/15 px-2 py-0.5 text-xs uppercase tracking-wide text-purple-300">
                      {formatBriefingType(selectedBriefingEntry.briefing_type)}
                    </span>
                  ) : null}
                </p>

                {/* Search and Filter Bar */}
                <div className="mb-6 mt-4 space-y-3">
                  {/* Search input */}
                  <div className="relative">
                    <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                      placeholder="Search opportunities, agencies, keywords..."
                      className="w-full pl-10 pr-4 py-2.5 bg-gray-900 border border-gray-800 rounded-lg text-sm text-white placeholder-gray-500 focus:border-purple-500 focus:outline-none"
                    />
                    {searchTerm && (
                      <button
                        onClick={() => setSearchTerm('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                      </button>
                    )}
                  </div>

                  {/* Filter buttons and Export */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => setActiveFilter('all')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                          activeFilter === 'all'
                            ? 'bg-purple-500/20 text-purple-400 border border-purple-500/40'
                            : 'bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700'
                        }`}
                      >
                        All <span className="ml-1 opacity-60">{filterCounts.all}</span>
                      </button>
                      <button
                        onClick={() => setActiveFilter('urgent')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                          activeFilter === 'urgent'
                            ? 'bg-red-500/20 text-red-400 border border-red-500/40'
                            : 'bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700'
                        }`}
                      >
                        Urgent <span className="ml-1 opacity-60">{filterCounts.urgent}</span>
                      </button>
                      <button
                        onClick={() => setActiveFilter('opportunity')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                          activeFilter === 'opportunity'
                            ? 'bg-blue-500/20 text-blue-400 border border-blue-500/40'
                            : 'bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700'
                        }`}
                      >
                        Opportunities <span className="ml-1 opacity-60">{filterCounts.opportunity}</span>
                      </button>
                      <button
                        onClick={() => setActiveFilter('teaming')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${
                          activeFilter === 'teaming'
                            ? 'bg-green-500/20 text-green-400 border border-green-500/40'
                            : 'bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700'
                        }`}
                      >
                        Teaming <span className="ml-1 opacity-60">{filterCounts.teaming}</span>
                      </button>
                    </div>

                    {/* Export buttons */}
                    <div className="flex gap-2 print:hidden">
                      <button
                        onClick={exportToCSV}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700 hover:text-gray-300 transition-colors flex items-center gap-1.5"
                        title="Export to CSV"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                        CSV
                      </button>
                      <button
                        onClick={exportToPrint}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-gray-900 text-gray-400 border border-gray-800 hover:border-gray-700 hover:text-gray-300 transition-colors flex items-center gap-1.5"
                        title="Print / Save as PDF"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
                        </svg>
                        Print
                      </button>
                    </div>
                  </div>
                </div>

                {/* Summary */}
                <h2 className="text-2xl font-bold mb-1">{selectedBriefing.summary.headline}</h2>
                <p className="text-gray-400 mb-6">{selectedBriefing.summary.subheadline}</p>

                {/* Quick stats */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
                  {selectedBriefing.summary.quickStats.map((stat, i) => (
                    <div key={i} className="bg-gray-900 border border-gray-800 rounded-lg p-4 text-center">
                      <div className="text-2xl font-bold text-purple-400">
                        {stat.value}
                        {stat.trend === 'up' && <span className="text-green-400 text-sm ml-1">&#9650;</span>}
                        {stat.trend === 'down' && <span className="text-red-400 text-sm ml-1">&#9660;</span>}
                      </div>
                      <div className="text-xs text-gray-500 uppercase tracking-wider mt-1">{stat.label}</div>
                    </div>
                  ))}
                  {selectedBriefing.summary.urgentAlerts > 0 && (
                    <div className="bg-red-950/30 border border-red-900/50 rounded-lg p-4 text-center">
                      <div className="text-2xl font-bold text-red-400">{selectedBriefing.summary.urgentAlerts}</div>
                      <div className="text-xs text-red-400/70 uppercase tracking-wider mt-1">Urgent Alerts</div>
                    </div>
                  )}
                </div>

                {/* Top Items */}
                {selectedBriefing.topItems.length > 0 && filterItems(selectedBriefing.topItems.flatMap(s => s.items)).length > 0 && (
                  <section className="mb-8">
                    <h3 className="text-lg font-semibold mb-4 text-gray-300">Top Intelligence</h3>
                    <div className="space-y-3">
                      {filterItems(selectedBriefing.topItems.flatMap(s => s.items)).map(item => (
                        <ItemCard
                          key={item.id}
                          item={item}
                          expanded={expandedItems.has(item.id)}
                          onToggle={() => toggleItem(item.id)}
                          searchTerm={searchTerm}
                          email={email}
                        />
                      ))}
                    </div>
                  </section>
                )}

                {/* Categorized Items */}
                {Object.entries(selectedBriefing.categorizedItems)
                  .filter(([, section]) => filterItems(section.items).length > 0)
                  .map(([key, section]) => (
                    <section key={key} className="mb-8">
                      <h3 className="text-lg font-semibold mb-4 text-gray-300">{section.title}</h3>
                      <div className="space-y-3">
                        {filterItems(section.items).map(item => (
                          <ItemCard
                            key={item.id}
                            item={item}
                            expanded={expandedItems.has(item.id)}
                            onToggle={() => toggleItem(item.id)}
                            searchTerm={searchTerm}
                            email={email}
                          />
                        ))}
                      </div>
                    </section>
                  ))}

                {/* No results message */}
                {(searchTerm || activeFilter !== 'all') &&
                  filterItems(selectedBriefing.topItems.flatMap(s => s.items)).length === 0 &&
                  Object.values(selectedBriefing.categorizedItems).every(s => filterItems(s.items).length === 0) && (
                  <div className="text-center py-12 text-gray-500">
                    <svg className="w-12 h-12 mx-auto mb-3 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                    </svg>
                    <p className="text-sm">No items match your search or filter</p>
                    <button
                      onClick={() => { setSearchTerm(''); setActiveFilter('all'); }}
                      className="mt-3 text-sm text-purple-400 hover:text-purple-300"
                    >
                      Clear filters
                    </button>
                  </div>
                )}

                {/* Sources */}
                <div className="mt-12 pt-6 border-t border-gray-800 text-center">
                  <p className="text-gray-600 text-xs">
                    Sources: {selectedBriefing.sourcesIncluded.join(', ')} &middot; Generated by GovCon Giants AI
                  </p>
                </div>
              </>
            ) : (
              <div className="text-center py-20 text-gray-500">Select a briefing from the sidebar</div>
            )}
          </main>
        </div>
          )}
        </>
      )}
      </div>
    </div>
  );
}

function highlightText(text: string, searchTerm: string): React.ReactNode {
  if (!searchTerm.trim()) return text;
  const parts = text.split(new RegExp(`(${searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'));
  return parts.map((part, i) =>
    part.toLowerCase() === searchTerm.toLowerCase() ? (
      <mark key={i} className="bg-yellow-500/30 text-yellow-200 rounded px-0.5">{part}</mark>
    ) : (
      part
    )
  );
}

function ItemCard({
  item,
  expanded,
  onToggle,
  searchTerm = '',
  email,
}: {
  item: BriefingItemFormatted;
  expanded: boolean;
  onToggle: () => void;
  searchTerm?: string;
  email: string;
}) {
  const isUrgent = item.urgencyBadge === 'URGENT' || item.urgencyBadge === 'HIGH';
  const summaryText = item.amount || item.description;
  const collapsedDetailText = item.detailLine || (
    item.amount && item.description && item.description !== item.amount
      ? item.description
      : ''
  );

  return (
    <div
      className={`bg-gray-900 border border-gray-800 rounded-lg overflow-hidden cursor-pointer transition-colors hover:border-gray-700 ${
        isUrgent ? 'border-l-4 border-l-red-500' : 'border-l-4 border-l-purple-500'
      }`}
      onClick={onToggle}
    >
      <div className="p-4">
        {/* Header row */}
        <div className="flex items-start gap-3">
          <span className="text-xl shrink-0">{item.categoryIcon}</span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h4 className="font-semibold text-sm text-white">{highlightText(item.title, searchTerm)}</h4>
              {item.urgencyBadge && (
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                  isUrgent ? 'bg-red-500/20 text-red-400' : 'bg-purple-500/20 text-purple-400'
                }`}>
                  {item.urgencyBadge}
                </span>
              )}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">{highlightText(item.subtitle, searchTerm)}</p>
            {collapsedDetailText && (
              <p className="text-xs text-gray-400 mt-1 leading-snug line-clamp-2">
                {highlightText(collapsedDetailText, searchTerm)}
              </p>
            )}
          </div>
          <div className="shrink-0 text-right max-w-sm">
            {summaryText && (
              <p className="text-sm font-semibold text-green-400 leading-snug line-clamp-2">
                {highlightText(summaryText, searchTerm)}
              </p>
            )}
            {item.deadline && <p className="text-xs text-gray-500 mt-1">{item.deadline}</p>}
          </div>
        </div>

        {/* Expanded content */}
        <div
          className={`transition-all duration-200 overflow-hidden ${
            expanded ? 'max-h-96 opacity-100 mt-3' : 'max-h-0 opacity-0'
          }`}
        >
          <p className="text-sm text-gray-400 leading-relaxed mb-3">{highlightText(item.description, searchTerm)}</p>
          {item.signals.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-3">
              {item.signals.map((signal, i) => (
                <span key={i} className="text-xs bg-gray-800 text-gray-400 px-2 py-0.5 rounded">
                  {highlightText(signal, searchTerm)}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-4">
            <a
              href={item.actionUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="inline-block text-sm font-medium text-purple-400 hover:text-purple-300"
            >
              {item.actionLabel} &rarr;
            </a>
            {/* Save to Pipeline button - only for opportunities */}
            {item.category === 'Opportunity' && (
              <div onClick={(e) => e.stopPropagation()}>
                <SaveToPipelineButton
                  opportunity={{
                    title: item.title,
                    noticeId: item.noticeId,
                    solicitationNumber: item.solicitationNumber,
                    agency: item.agency,
                    naicsCode: item.naicsCode,
                    setAside: item.setAside,
                    deadline: item.deadline,
                    samLink: item.actionUrl,
                  }}
                  email={email}
                  variant="small"
                />
              </div>
            )}
            <div onClick={(e) => e.stopPropagation()}>
              <ShareButton
                opportunity={{
                  id: item.id,
                  title: item.title,
                  agency: item.subtitle,
                  description: item.description,
                  deadline: item.deadline,
                  ui_link: item.actionUrl,
                }}
                email={email}
                variant="small"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function BriefingsDashboard() {
  return (
    <Suspense fallback={
      <div className="min-h-screen bg-gray-950 flex items-center justify-center">
        <div className="text-gray-400">Loading Mindy AI...</div>
      </div>
    }>
      <BriefingsDashboardContent />
    </Suspense>
  );
}
