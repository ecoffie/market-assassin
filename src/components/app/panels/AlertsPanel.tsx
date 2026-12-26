'use client';

import MindyLoader from '@/components/app/MindyLoader';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Target, RefreshCw, Check, Lock, Flame, Zap, Star, Users, MapPin, Landmark, Plus, ClipboardList, AlertTriangle, ArrowRight } from 'lucide-react';
import Link from 'next/link';
import type { AppTier, AppPanel } from '../UnifiedSidebar';
import { getMIApiHeaders, authedFetch } from '../authHeaders';
import TargetingSetupNotice from '../TargetingSetupNotice';
import { useToast } from '../Toast';
import { formatOpportunityLocation } from '@/lib/mindy/opportunity-location';
import { getBuyerAgencyParts } from '@/lib/mindy/agency-display';
import { getNaics, getPsc } from '@/lib/codes/lookup';
import { NaicsBadgeList } from '@/components/codes/NaicsBadge';
import { formatDodaacOffice } from '@/lib/gov-contacts/dodaac';
import { useDodaacNames } from '@/components/app/useDodaacNames';
import { userNeedsMindySetup } from '@/lib/alerts/profile-setup';
import SamAttachmentLinks from '@/components/app/SamAttachmentLinks';
import CollapsibleOpportunityDescription from '@/components/app/CollapsibleOpportunityDescription';
import OpportunityDetailStrip from '@/components/app/OpportunityDetailStrip';
import { computeNextAction, nextActionButton } from '@/lib/pipeline/next-action';
import { computeWhyFit } from '@/lib/opportunities/why-fit';
import { mapLinkForOpportunity } from '@/lib/maps/map-links';
import { samNoticeIdFrom } from '../mapRecordIds';
import TabAskBox from '@/components/app/TabAskBox';
import { isTabAskEnabled, type TabAskCount } from '@/lib/app/tab-ask';
import { alertsAskAdapter, type AlertsAskParams } from '@/lib/app/tab-ask-adapters/alerts';
import ClosedSection from '@/components/app/ClosedSection';
import { splitByDue } from '@/lib/app/split-by-due';
import { FeedbackLabel, expandFrom, collapseTo, EXPAND_STYLE } from '@/components/app/motion';

interface AlertsPanelProps {
  email: string | null;
  tier: AppTier;
  onPanelChange?: (panel: AppPanel) => void;
}

interface Alert {
  id: string;
  title: string;
  solicitationNumber?: string;
  description?: string;
  department?: string;
  subTier?: string;
  office?: string;
  buyerName?: string;
  buyerOffice?: string;
  parentAgency?: string;
  buyerDisplay?: string;
  postedDate?: string;
  responseDeadline?: string;
  noticeType?: string;
  naicsCode?: string;
  pscCode?: string;
  setAside?: string;
  setAsideDescription?: string;
  setAsideEligible?: boolean;
  popState?: string;
  popCity?: string;
  popZip?: string;
  popCountry?: string;
  url: string;
  daysLeft?: number | null;
  isUrgent?: boolean;
  isClosingSoon?: boolean;
  // Honest response-runway (from the shared runway model, server-computed).
  runwayLabel?: string;
  runwayTier?: 'closed' | 'tight' | 'soon' | 'open' | 'none';
  recommendationScore?: number;
  feedbackReasons?: string[];
  descriptionUrl?: string | null;
  ctaTags?: Array<{
    ctaId: string;
    name: string;
    shortName: string;
    confidence: 'high' | 'medium' | 'low';
    matchSource: string;
  }>;
  // Extra SAM record fields populated by the static + per-opp
  // backfill jobs. Used by the Details drawer to render the full
  // opportunity in-app instead of bouncing to sam.gov.
  attachments?: Array<Record<string, unknown> | string>;
  pointsOfContact?: Array<Record<string, unknown>>;
  officeAddress?: Record<string, unknown> | null;
  fairOpportunity?: Record<string, unknown> | null;
  additionalInfoLink?: string | null;
  additionalInfoText?: string | null;
}

interface CtaCodeOption {
  cta_id: string;
  name: string;
  short_name: string;
  description: string;
  priority_order: number;
}

function ctaConfidenceClass(confidence: 'high' | 'medium' | 'low'): string {
  if (confidence === 'high') return 'bg-violet-600/30 text-violet-100 border border-violet-500/50';
  if (confidence === 'medium') return 'bg-violet-500/15 text-violet-200 border border-violet-500/25';
  return 'bg-transparent text-violet-300 border border-violet-500/30 border-dashed';
}

type AlertFilter = 'all' | 'solicitation' | 'sources' | 'setaside' | 'urgent';
type SortMode = 'recommendation' | 'deadline' | 'posted' | 'agency';
type FeedbackType =
  | 'good_match'
  | 'bad_match'
  | 'not_my_industry'
  | 'too_big_small'
  | 'already_knew'
  | 'want_more_like_this';

const FEEDBACK_OPTIONS: Array<{ type: FeedbackType; label: string }> = [
  { type: 'good_match', label: 'Good match' },
  { type: 'bad_match', label: 'Bad match' },
  { type: 'not_my_industry', label: 'Not my industry' },
  { type: 'too_big_small', label: 'Too big/small' },
  { type: 'already_knew', label: 'Already knew' },
  { type: 'want_more_like_this', label: 'More like this' },
];

function getAlertLocation(alert: Alert) {
  return formatOpportunityLocation({
    popCity: alert.popCity,
    popState: alert.popState,
    popZip: alert.popZip,
    popCountry: alert.popCountry,
  });
}

function getAlertBuyer(alert: Alert) {
  return getBuyerAgencyParts({
    agency: alert.buyerName,
    department: alert.department,
    subTier: alert.subTier,
    office: alert.buyerOffice || alert.office,
  });
}

/** The request limit the feed sends to /api/app/opportunities (a full page may mean more rows exist). */
const FEED_LIMIT = 1000;

function matchesFilter(alert: Alert, alertFilter: AlertFilter) {
  if (alertFilter === 'all') return true;
  if (alertFilter === 'solicitation') return alert.noticeType?.toLowerCase().includes('solicitation');
  if (alertFilter === 'sources') {
    const noticeType = alert.noticeType?.toLowerCase() || '';
    return noticeType.includes('sources') || noticeType.includes('request for information');
  }
  if (alertFilter === 'setaside') return !!alert.setAside;
  if (alertFilter === 'urgent') return alert.isUrgent || alert.isClosingSoon;
  return true;
}

/** The rows the list shows for these controls (before sorting). The list and Ask Mindy's count share it. */
function visibleAlerts(
  alerts: Alert[],
  opts: { dismissed: Set<string>; filter: AlertFilter; search: string; state: string },
): Alert[] {
  const normalizedSearch = opts.search.trim().toLowerCase();
  return alerts
    .filter(alert => !opts.dismissed.has(alert.id))
    .filter(alert => matchesFilter(alert, opts.filter))
    .filter(alert => !opts.state || alert.popState === opts.state)
    .filter(alert => {
      if (!normalizedSearch) return true;
      return [
        alert.title,
        alert.department,
        alert.office,
        alert.noticeType,
        alert.naicsCode,
        alert.solicitationNumber,
        alert.popCity,
        alert.popState,
        alert.popZip,
        alert.popCountry,
      ].some(value => value?.toLowerCase().includes(normalizedSearch));
    });
}

/** Identity of the inputs the auto-load effect re-runs on (loadAlerts' dependencies). */
function feedLoadKey(email: string | null, q: string, filter: AlertFilter, cta: string[]): string {
  return JSON.stringify([email, q, filter, cta]);
}

export default function AlertsPanel({ email, tier, onPanelChange }: AlertsPanelProps) {
  const dodaacNames = useDodaacNames();
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<AlertFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('recommendation');
  const [selectedAlert, setSelectedAlert] = useState<Alert | null>(null);
  // "Expand the same element" (UI batch 3): the clicked card grows into the details drawer and
  // the drawer shrinks back into it on close. Presentation only; see expandFrom in motion.tsx.
  const detailOrigin = useRef<HTMLElement | null>(null);
  const openDetails = (alert: Alert, card: HTMLElement) => {
    trackAlertEvent('tool_use', alert, 'open_details');
    detailOrigin.current = card;
    expandFrom(card, () => setSelectedAlert(alert));
  };
  const closeDetails = () => {
    const card = detailOrigin.current;
    detailOrigin.current = null;
    collapseTo(card, () => setSelectedAlert(null));
  };
  // Per-session dismissal of the generic-feed setup banner (nudge, don't nag).
  const [genericBannerDismissed, setGenericBannerDismissed] = useState(false);
  // Lazy-loaded full descriptions per notice_id. SAM stores most
  // descriptions as URL pointers, so the drawer fetches the real
  // text on open and caches it across drawer re-opens.
  const [lazyDescriptions, setLazyDescriptions] = useState<Record<string, string>>({});
  const [loadingDescription, setLoadingDescription] = useState<string | null>(null);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);

  // Mindy Analyst (AI bid/no-bid) — Pro feature. Cached per
  // (notice_id, user) server-side; we also cache in-memory so flipping
  // between drawer-open/close doesn't refetch.
  interface AnalystAnalysis {
    recommendation: 'pursue' | 'watch' | 'skip';
    score: number;
    why_pursue: string[];
    concerns: string[];
    competitors_likely: string[];
    effort_estimate: string;
    next_step: string;
  }
  const [analystByOpp, setAnalystByOpp] = useState<Record<string, AnalystAnalysis>>({});
  const [analystLoading, setAnalystLoading] = useState<string | null>(null);
  const [analystError, setAnalystError] = useState<{ id: string; teaser: boolean; message: string } | null>(null);
  const [savingAlertIds, setSavingAlertIds] = useState<Set<string>>(new Set());
  const [savedAlertIds, setSavedAlertIds] = useState<Set<string>>(new Set());
  // alert.id → pipeline row id, so the toast's Undo action can DELETE
  // the row that was just inserted. Mirrors the DashboardPanel pattern.
  const [pipelineRowByAlert, setPipelineRowByAlert] = useState<Record<string, string>>({});
  const { showToast } = useToast();
  const [feedbackByAlert, setFeedbackByAlert] = useState<Record<string, FeedbackType>>({});
  const [savingFeedbackIds, setSavingFeedbackIds] = useState<Set<string>>(new Set());
  const [dismissedAlertIds, setDismissedAlertIds] = useState<Set<string>>(new Set());
  const [totalCount, setTotalCount] = useState(0);
  const [ctaOptions, setCtaOptions] = useState<CtaCodeOption[]>([]);
  const [selectedCtaIds, setSelectedCtaIds] = useState<string[]>([]);
  const [ctaSectionOpen, setCtaSectionOpen] = useState(false);
  const [ctaNeedsBackfill, setCtaNeedsBackfill] = useState(false);
  const [stateFilter, setStateFilter] = useState<string>('');
  const [searchCriteria, setSearchCriteria] = useState<{
    naicsCodes: string[];
    keywords: string[];
    businessDescription: string | null;
    businessType: string | null;
    setAsidePreferences: string[];
    locationStates: string[];
  }>({
    naicsCodes: [],
    keywords: [],
    businessDescription: null,
    businessType: null,
    setAsidePreferences: [],
    locationStates: [],
  });

  const canUsePipeline = tier !== 'free';
  const isFreeTier = tier === 'free';
  const needsProfileSetup = useMemo(
    () => userNeedsMindySetup({
      naics_codes: searchCriteria.naicsCodes,
      keywords: searchCriteria.keywords,
      business_description: searchCriteria.businessDescription,
    }),
    [searchCriteria],
  );
  // Maps-native company setup, not the retired /app profile builder (2026-08-25).
  const mindySetupHref = '/opportunity-map?setup=company';
  const mindyProHref = '/market-intelligence';
  const getAuthHeaders = useCallback((init?: HeadersInit) => getMIApiHeaders(email, init), [email]);

  // Collaboration signal — how many OTHER users are tracking each shown opp (anonymous).
  const [interestCounts, setInterestCounts] = useState<Record<string, number>>({});

  const trackAlertEvent = useCallback((eventType: 'link_click' | 'tool_use', alert: Alert, action: string) => {
    if (!email) return;

    fetch('/api/mindy/engagement', {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        email,
        eventType,
        eventSource: isFreeTier ? 'daily_alerts' : 'source_feed',
        metadata: {
          action,
          opportunity_id: alert.id,
          title: alert.title,
          agency: getAlertBuyer(alert).primary,
        },
      }),
      keepalive: true,
    }).catch(() => {});
  }, [email, getAuthHeaders, isFreeTier]);

  // The feed's ONE server load (GET /api/app/opportunities). Resolves to the rows it loaded, or null
  // when the load failed (unknown — never reported as 0). The auto-load effect and Ask Mindy share it.
  const fetchAlerts = useCallback(async (searchQuery: string, filter: AlertFilter, selectedCtaIds: string[]): Promise<Alert[] | null> => {
    setIsLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (email) params.set('email', email);
      // Show every matching opportunity for the user's profile. The
      // marketing promise is "never go to SAM.gov again" — capping the
      // feed contradicts that. The API itself protects against runaway
      // queries via its internal fetchLimit (2000).
      params.set('limit', String(FEED_LIMIT));
      if (selectedCtaIds.length > 0) {
        params.set('cta', selectedCtaIds.join(','));
      }
      // Search the FULL SAM corpus server-side, not the 1000-row client window.
      // keywordOnly=true makes the term browse ALL SAM (replaces the NAICS filter)
      // so a user searching a term outside their profile codes still finds it —
      // previously the box only substring-matched the loaded page.
      const q = searchQuery.trim();
      if (q) {
        params.set('q', q);
        params.set('keywordOnly', 'true');
      }
      // Notice-type tabs → server filter (the API supports noticeType). Maps the
      // panel's filter values to the API's recognized types.
      if (filter === 'solicitation') params.set('noticeType', 'solicitation');
      else if (filter === 'sources') params.set('noticeType', 'sources_sought');

      const res = await authedFetch(`/api/app/opportunities?${params.toString()}`, email);
      const data = await res.json();

      if (data.success) {
        const rows: Alert[] = data.opportunities || [];
        setAlerts(rows);
        setTotalCount(data.count || 0);
        setCtaNeedsBackfill(Boolean(data.ctaFilter?.needsBackfill));
        if (data.searchCriteria) {
          setSearchCriteria({
            naicsCodes: data.searchCriteria.naicsCodes || [],
            keywords: data.searchCriteria.keywords || [],
            businessDescription: data.searchCriteria.businessDescription ?? null,
            businessType: data.searchCriteria.businessType ?? null,
            setAsidePreferences: data.searchCriteria.setAsidePreferences || [],
            locationStates: data.searchCriteria.locationStates || [],
          });
        }
        return rows;
      } else {
        setError(data.error || 'Failed to load opportunities');
        setAlerts([]);
      }
    } catch (err) {
      console.error('Failed to load alerts:', err);
      setError('Failed to connect to server');
      setAlerts([]);
    } finally {
      setIsLoading(false);
    }
    return null;
  }, [email]);

  const loadAlerts = useCallback(async () => {
    await fetchAlerts(searchQuery, filter, selectedCtaIds);
  }, [fetchAlerts, selectedCtaIds, searchQuery, filter]);

  // Ask Mindy loads the feed itself (to count what it shows), then sets the tab's controls; this key
  // tells the auto-load effect that exact load already happened, so it does not fire a duplicate.
  // Never set while Ask Mindy is OFF.
  const skipAutoLoadKeyRef = useRef<string | null>(null);

  useEffect(() => {
    fetch('/api/cta/codes')
      .then((res) => res.json())
      .then((data) => {
        if (data.success && Array.isArray(data.ctas)) {
          setCtaOptions(data.ctas);
        }
      })
      .catch(() => {});
  }, []);

  const toggleCtaFilter = (ctaId: string) => {
    setSelectedCtaIds((prev) =>
      prev.includes(ctaId) ? prev.filter((id) => id !== ctaId) : [...prev, ctaId],
    );
  };

  useEffect(() => {
    if (skipAutoLoadKeyRef.current !== null) {
      const already = skipAutoLoadKeyRef.current === feedLoadKey(email, searchQuery, filter, selectedCtaIds);
      skipAutoLoadKeyRef.current = null;
      if (already) return;
    }
    // Debounce so typing in the search box doesn't fire a query per keystroke.
    const t = setTimeout(() => { loadAlerts(); }, 350);
    return () => clearTimeout(t);
    // The key inputs are loadAlerts' own dependencies, so loadAlerts alone decides when this runs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadAlerts]);

  // Collaboration signal: how many OTHER users track each shown opp (anonymous,
  // server gates to >=2). Powers the "X others are tracking this" FOMO badge.
  // Re-polls every 15s so the count tracks LIVE as others tap Interested (great
  // for demos — no refresh needed). The server (which excludes the requester) is
  // the source of truth, so we replace the polled notices' counts wholesale —
  // letting the badge reflect both increases AND decreases without going stale.
  useEffect(() => {
    if (!email || alerts.length === 0) return;
    let cancelled = false;
    const noticeIds = alerts.map(a => a.id).filter(Boolean).slice(0, 200);
    const poll = async () => {
      try {
        const res = await authedFetch('/api/app/opportunity-interest', email, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, noticeIds }),
        });
        if (!res.ok || cancelled) return;
        const data = await res.json();
        if (cancelled) return;
        const fresh = (data.counts || {}) as Record<string, number>;
        // Reset the counts for every notice we just polled, then apply the fresh
        // server values. A notice that dropped below the gate falls out of `fresh`
        // and correctly clears, instead of sticking at its old value.
        setInterestCounts(prev => {
          const next = { ...prev };
          for (const nid of noticeIds) delete next[nid];
          for (const [nid, n] of Object.entries(fresh)) next[nid] = n;
          return next;
        });
      } catch { /* badge is best-effort — never block the panel */ }
    };
    poll();
    const interval = setInterval(poll, 15000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [email, alerts]);

  // One-tap "Interested" — the collaboration network-effect lever. ALL tiers
  // (incl. free/alerts-only) can flag interest; it writes a lightweight
  // user_pipeline row (stage: tracking) that the collab signal counts, WITHOUT
  // exposing the full Pro pipeline. This is what generates the tracking volume
  // that lights up everyone else's "X others tracking this" badge.
  const [interestedAlertIds, setInterestedAlertIds] = useState<Set<string>>(new Set());
  const markInterested = async (alert: Alert) => {
    if (!email) {
      showToast({ message: 'Sign in before tracking opportunities', variant: 'error' });
      return;
    }
    // Optimistic: flip the button immediately. Do NOT bump interestCounts — that
    // metric is "X OTHER users" (the server excludes the requester), so counting
    // your own tap would over-report by 1, and the Math.max merge below would make
    // it permanently sticky. The next 15s poll reflects the true climb.
    setInterestedAlertIds(prev => new Set(prev).add(alert.id));
    try {
      const res = await fetch('/api/pipeline', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          user_email: email,
          notice_id: alert.id,
          source: 'interest_signal',
          external_url: alert.url,
          title: alert.title,
          agency: getAlertBuyer(alert).primary,
          naics_code: alert.naicsCode,
          set_aside: alert.setAside,
          response_deadline: alert.responseDeadline,
          stage: 'tracking',
          priority: alert.isUrgent ? 'critical' : alert.isClosingSoon ? 'high' : 'medium',
          // Give the tracked opp a real next step (fixes the browse→track dead-end).
          next_action: computeNextAction(alert.noticeType, alert.setAside).key,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.success) {
        trackAlertEvent('tool_use', alert, 'mark_interested');
        showToast({ message: "Tracked — you'll see how many others are too", variant: 'success' });
        return;
      }
      throw new Error(data?.error || 'failed');
    } catch {
      // Roll back optimistic UI on failure (button only — count was never bumped).
      setInterestedAlertIds(prev => { const n = new Set(prev); n.delete(alert.id); return n; });
      showToast({ message: 'Could not track that — try again', variant: 'error' });
    }
    // A new tracking row was created — refresh the free "tracked" list so it shows.
    void loadTracked();
  };

  // The user's OWN tracked opportunities (stage=tracking rows they created by
  // clicking "Interested"). Free users had no way to SEE what they tracked — My
  // Pursuits is Pro-locked, so "✓ Tracking" was a dead-end (Eric QC 2026-07-02).
  // Read the same user_pipeline rows back (GET /api/pipeline, no tier gate) and
  // show a lightweight read-only list here.
  type TrackedItem = { id?: string; notice_id?: string; title?: string; agency?: string; external_url?: string; response_deadline?: string; notice_type?: string | null; set_aside?: string | null; value_estimate?: string | null; next_action?: string | null };
  const [tracked, setTracked] = useState<TrackedItem[]>([]);
  const [trackedOpen, setTrackedOpen] = useState(false);

  const loadTracked = useCallback(async () => {
    if (!email) return;
    try {
      const res = await fetch(`/api/pipeline?email=${encodeURIComponent(email)}&stage=tracking`, {
        headers: getMIApiHeaders(email),
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      // GET /api/pipeline returns { opportunities: [...] } (user_pipeline rows).
      const rows: TrackedItem[] = data?.opportunities || (Array.isArray(data) ? data : []);
      if (Array.isArray(rows)) {
        setTracked(rows);
        // Seed the interested set so already-tracked opps show "✓ Tracking" (not
        // "➕ Interested") after a reload — button state now survives refresh.
        const ids = rows.map(r => r.notice_id).filter(Boolean) as string[];
        if (ids.length) setInterestedAlertIds(prev => new Set([...prev, ...ids]));
      }
    } catch { /* best-effort — never block the panel */ }
  }, [email]);

  // Load the user's tracked list once on mount (and whenever email changes).
  useEffect(() => { void loadTracked(); }, [loadTracked]);

  // Market coverage line for the free Alerts page: "Tracking XX% of your market —
  // N codes missing." It lived only in Settings/locked panels, so free users never
  // saw it where they work (Eric QC 2026-07-02). Reuse the SAME keyword-coverage
  // source TargetingCard uses so the number matches everywhere.
  type Coverage = { keyword: string; heldPct: number; coveragePct: number; sectorMarket: number; totalMarket: number; missing: { code: string }[] };
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  useEffect(() => {
    const primary = searchCriteria.keywords?.[0];
    const have = searchCriteria.naicsCodes || [];
    if (!primary) { setCoverage(null); return; }
    let cancelled = false;
    (async () => {
      try {
        const haveParam = have.length ? `&have=${encodeURIComponent(have.join(','))}` : '';
        const res = await authedFetch(`/api/app/keyword-coverage?keyword=${encodeURIComponent(primary)}${haveParam}`, email);
        if (!res.ok || cancelled) return;
        const data = await res.json().catch(() => null);
        // Endpoint returns { coverage: { keyword, heldPct, coveragePct,
        // totalMarket, missing, ... } | null } — unwrap the nested object.
        const c = data?.coverage;
        if (!cancelled && c && typeof c.totalMarket === 'number') setCoverage(c);
      } catch { /* coverage is non-blocking */ }
    })();
    return () => { cancelled = true; };
  }, [searchCriteria.keywords, searchCriteria.naicsCodes, email]);

  const saveToPipeline = async (alert: Alert) => {
    if (!email) {
      showToast({ message: 'Sign in before saving opportunities', variant: 'error' });
      return;
    }

    if (!canUsePipeline) {
      if (needsProfileSetup) {
        window.location.href = mindySetupHref;
        return;
      }
      showToast({
        message: 'Pipeline tracking is included with Mindy Pro',
        variant: 'info',
        action: { label: 'Unlock Pipeline', onClick: () => { window.location.href = mindyProHref; } },
      });
      return;
    }

    // Optimistic: flip the button to "Saved" before the network call
    // settles. Matches DashboardPanel's Track-in-Pipeline pattern.
    setSavedAlertIds(prev => new Set(prev).add(alert.id));
    setSavingAlertIds(prev => new Set(prev).add(alert.id));

    try {
      const res = await fetch('/api/pipeline', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          user_email: email,
          notice_id: alert.id,
          source: 'mi_beta_alerts',
          external_url: alert.url,
          title: alert.title,
          agency: getAlertBuyer(alert).primary,
          naics_code: alert.naicsCode,
          set_aside: alert.setAside,
          response_deadline: alert.responseDeadline,
          stage: 'tracking',
          priority: alert.isUrgent ? 'critical' : alert.isClosingSoon ? 'high' : 'medium',
          notes: [
            alert.noticeType ? `Notice type: ${alert.noticeType}` : null,
            alert.solicitationNumber ? `Solicitation: ${alert.solicitationNumber}` : null,
            getAlertBuyer(alert).parent ? `Parent agency: ${getAlertBuyer(alert).parent}` : null,
            getAlertBuyer(alert).secondary ? `Office: ${getAlertBuyer(alert).secondary}` : null,
          ].filter(Boolean).join('\n'),
        }),
      });
      const data = await res.json();

      if (res.ok && data.success) {
        const pipelineRowId = data.opportunity?.id as string | undefined;
        if (pipelineRowId) {
          setPipelineRowByAlert(prev => ({ ...prev, [alert.id]: pipelineRowId }));
        }
        trackAlertEvent('tool_use', alert, 'save_to_pipeline');
        showToast({
          message: 'Saved to Pipeline',
          variant: 'success',
          action: pipelineRowId
            ? {
                label: 'Undo',
                onClick: () => {
                  setSavedAlertIds(prev => {
                    const next = new Set(prev);
                    next.delete(alert.id);
                    return next;
                  });
                  setPipelineRowByAlert(prev => {
                    const next = { ...prev };
                    delete next[alert.id];
                    return next;
                  });
                  fetch('/api/pipeline', {
                    method: 'DELETE',
                    headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ id: pipelineRowId, user_email: email }),
                  }).catch((err) => console.warn('[AlertsPanel] Undo DELETE failed:', err));
                },
              }
            : undefined,
        });
        return;
      }

      if (res.status === 409) {
        // Already saved — keep optimistic state, but no Undo since we
        // didn't insert anything just now.
        showToast({ message: 'Already in your Pipeline', variant: 'info' });
        return;
      }

      // Server rejected — roll back.
      setSavedAlertIds(prev => {
        const next = new Set(prev);
        next.delete(alert.id);
        return next;
      });
      showToast({
        message: data.error || 'Could not save to Pipeline',
        variant: 'error',
      });
    } catch (err) {
      console.error('Failed to save opportunity:', err);
      setSavedAlertIds(prev => {
        const next = new Set(prev);
        next.delete(alert.id);
        return next;
      });
      showToast({ message: 'Network error — could not save', variant: 'error' });
    } finally {
      setSavingAlertIds(prev => {
        const next = new Set(prev);
        next.delete(alert.id);
        return next;
      });
    }
  };

  const loadFullDescription = useCallback(async (noticeId: string) => {
    if (lazyDescriptions[noticeId]) return; // already cached
    setLoadingDescription(noticeId);
    setDescriptionError(null);
    try {
      const res = await fetch(`/api/sam-description?noticeId=${encodeURIComponent(noticeId)}`);
      const data = await res.json();
      if (!res.ok || !data.success || !data.description) {
        setDescriptionError(data.error || 'Could not load description');
        return;
      }
      setLazyDescriptions((prev) => ({ ...prev, [noticeId]: data.description }));
    } catch (err) {
      console.error('Failed to fetch SAM description:', err);
      setDescriptionError('Network error fetching description');
    } finally {
      setLoadingDescription(null);
    }
  }, [lazyDescriptions]);

  const loadAnalyst = useCallback(async (noticeId: string) => {
    if (!email) return;
    if (analystByOpp[noticeId]) return; // already cached in memory
    setAnalystLoading(noticeId);
    setAnalystError(null);
    try {
      const res = await fetch('/api/analyst/bid-no-bid', {
        method: 'POST',
        headers: getMIApiHeaders(email, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ noticeId, email }),
      });
      const data = await res.json();
      // 402 = pro-gated teaser, render the upgrade card.
      if (res.status === 402 || data.teaser) {
        setAnalystError({ id: noticeId, teaser: true, message: data.error || 'Mindy Pro required' });
        return;
      }
      if (!res.ok || !data.success || !data.analysis) {
        setAnalystError({ id: noticeId, teaser: false, message: data.error || 'Analyst unavailable' });
        return;
      }
      setAnalystByOpp((prev) => ({ ...prev, [noticeId]: data.analysis }));
    } catch (err) {
      console.error('Failed to fetch Analyst:', err);
      setAnalystError({ id: noticeId, teaser: false, message: 'Network error' });
    } finally {
      setAnalystLoading(null);
    }
  }, [email, analystByOpp]);

  // Background-fetch synopsis when drawer opens.
  useEffect(() => {
    if (!selectedAlert) return;
    if (selectedAlert.description || lazyDescriptions[selectedAlert.id]) return;
    if (loadingDescription === selectedAlert.id) return;
    void loadFullDescription(selectedAlert.id);
  }, [selectedAlert, lazyDescriptions, loadingDescription, loadFullDescription]);

  useEffect(() => {
    if (!selectedAlert) return;
    void loadAnalyst(selectedAlert.id);
  }, [selectedAlert, loadAnalyst]);

  const dismissAlert = (alert: Alert) => {
    setDismissedAlertIds(prev => new Set(prev).add(alert.id));
    trackAlertEvent('tool_use', alert, 'dismiss');
    if (selectedAlert?.id === alert.id) setSelectedAlert(null);
    // Dismiss is purely client-side (we just add to a Set), so the
    // Undo just removes the id again. No server call to reverse.
    showToast({
      message: 'Dismissed',
      variant: 'info',
      action: {
        label: 'Undo',
        onClick: () => {
          setDismissedAlertIds(prev => {
            const next = new Set(prev);
            next.delete(alert.id);
            return next;
          });
        },
      },
    });
  };

  const saveFeedback = async (alert: Alert, feedbackType: FeedbackType) => {
    if (!email) {
      showToast({ message: 'Sign in before tuning Mindy matches', variant: 'error' });
      return;
    }

    // Optimistic: stash the selection before the network call so the
    // chip flips immediately.
    const previousFeedback = feedbackByAlert[alert.id];
    setFeedbackByAlert(prev => ({ ...prev, [alert.id]: feedbackType }));
    setSavingFeedbackIds(prev => new Set(prev).add(alert.id));

    try {
      const res = await fetch('/api/mindy/opportunity-feedback', {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          email,
          opportunityId: alert.id,
          feedbackType,
          title: alert.title,
          agency: getAlertBuyer(alert).primary,
          url: alert.url,
          source: isFreeTier ? 'daily_alerts' : 'source_feed',
        }),
      });
      const data = await res.json().catch(() => null);

      if (res.ok && data?.success) {
        showToast({ message: 'Feedback saved — Mindy is learning', variant: 'success' });
        return;
      }

      // Roll back optimistic chip selection.
      setFeedbackByAlert(prev => {
        const next = { ...prev };
        if (previousFeedback) next[alert.id] = previousFeedback;
        else delete next[alert.id];
        return next;
      });
      showToast({
        message: data?.error || 'Could not save feedback',
        variant: 'error',
      });
    } catch (err) {
      console.error('Failed to save feedback:', err);
      setFeedbackByAlert(prev => {
        const next = { ...prev };
        if (previousFeedback) next[alert.id] = previousFeedback;
        else delete next[alert.id];
        return next;
      });
      showToast({ message: 'Network error — feedback not saved', variant: 'error' });
    } finally {
      setSavingFeedbackIds(prev => {
        const next = new Set(prev);
        next.delete(alert.id);
        return next;
      });
    }
  };

  const getNoticeTypeBadge = (type?: string) => {
    if (!type) return 'bg-slate-500/20 text-muted';
    const lowerType = type.toLowerCase();
    if (lowerType.includes('solicitation') && !lowerType.includes('presolicitation')) {
      return 'bg-green-500/20 text-green-400';
    }
    if (lowerType.includes('combined')) {
      return 'bg-teal-500/20 text-teal-400';
    }
    if (lowerType.includes('sources sought') || lowerType.includes('request for information')) {
      return 'bg-purple-500/20 text-purple-400';
    }
    if (lowerType.includes('presolicitation')) {
      return 'bg-orange-500/20 text-orange-400';
    }
    if (lowerType.includes('rfq')) {
      return 'bg-blue-500/20 text-blue-400';
    }
    return 'bg-slate-500/20 text-muted';
  };

  const formatDate = (dateStr?: string) => {
    if (!dateStr) return 'N/A';
    try {
      return new Date(dateStr).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
    } catch {
      return dateStr;
    }
  };

  // Every client-side filter EXCEPT the type pill (dismissed, state, search). The pill counts come
  // from these rows, so they agree with the list shown (they used to count rows before the state filter).
  const baseVisibleAlerts = useMemo(
    () => visibleAlerts(alerts, { dismissed: dismissedAlertIds, filter: 'all', search: searchQuery, state: stateFilter }),
    [alerts, dismissedAlertIds, searchQuery, stateFilter],
  );

  const filterCounts = useMemo<Record<AlertFilter, number>>(() => ({
    all: baseVisibleAlerts.length,
    solicitation: baseVisibleAlerts.filter(alert => matchesFilter(alert, 'solicitation')).length,
    sources: baseVisibleAlerts.filter(alert => matchesFilter(alert, 'sources')).length,
    setaside: baseVisibleAlerts.filter(alert => matchesFilter(alert, 'setaside')).length,
    urgent: baseVisibleAlerts.filter(alert => matchesFilter(alert, 'urgent')).length,
  }), [baseVisibleAlerts]);

  const filteredAlerts = useMemo(() => {
    return baseVisibleAlerts
      .filter(alert => matchesFilter(alert, filter))
      .sort((a, b) => {
        if (sortMode === 'recommendation') {
          // Server already sorted by recommendationScore (set-aside fit +
          // agency fit + feedback). Preserve that order so the feed feels
          // like the email which uses the same scoring.
          return 0;
        }
        if (sortMode === 'agency') {
          return (a.department || '').localeCompare(b.department || '');
        }
        if (sortMode === 'posted') {
          return new Date(b.postedDate || 0).getTime() - new Date(a.postedDate || 0).getTime();
        }
        return new Date(a.responseDeadline || 8640000000000000).getTime() - new Date(b.responseDeadline || 8640000000000000).getTime();
      });
  }, [baseVisibleAlerts, filter, sortMode]);

  const availableStates = useMemo(() => {
    const set = new Set<string>();
    for (const alert of alerts) {
      if (alert.popState) set.add(alert.popState);
    }
    return Array.from(set).sort();
  }, [alerts]);

  // ── Ask Mindy on this tab (OFF unless NEXT_PUBLIC_TAB_ASK=on) ────────────────────────────────
  // The question becomes THIS tab's search box + state dropdown and reloads THIS tab's feed through
  // its own load; Clear puts back exactly what was on screen before the first question (controls +
  // rows), without another request.
  const tabAskOn = isTabAskEnabled();
  const [askSnapshot, setAskSnapshot] = useState<null | {
    filter: AlertFilter; search: string; state: string; cta: string[];
    rows: Alert[]; total: number; ctaNeedsBackfill: boolean;
  }>(null);

  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

  /** Set the controls the auto-load effect watches, telling it a load for them already happened. */
  const setFeedControls = (next: { filter: AlertFilter; search: string; cta: string[] }) => {
    const nextCta = sameList(next.cta, selectedCtaIds) ? selectedCtaIds : next.cta;
    const nowKey = feedLoadKey(email, searchQuery, filter, selectedCtaIds);
    const nextKey = feedLoadKey(email, next.search, next.filter, nextCta);
    skipAutoLoadKeyRef.current = nextKey === nowKey ? null : nextKey;
    setFilter(next.filter);
    setSearchQuery(next.search);
    if (nextCta !== selectedCtaIds) setSelectedCtaIds(nextCta);
  };

  const handleTabAsk = async (p: AlertsAskParams): Promise<TabAskCount> => {
    if (!askSnapshot) {
      setAskSnapshot({
        filter, search: searchQuery, state: stateFilter, cta: selectedCtaIds,
        rows: alerts, total: totalCount, ctaNeedsBackfill,
      });
    }
    setFeedControls({ filter: 'all', search: p.search, cta: [] });
    setStateFilter(p.state);
    const rows = await fetchAlerts(p.search, 'all', []);
    if (rows === null) return null;
    const shown = visibleAlerts(rows, { dismissed: dismissedAlertIds, filter: 'all', search: p.search, state: p.state }).length;
    return { shown, more: rows.length >= FEED_LIMIT };
  };

  const clearTabAsk = () => {
    if (!askSnapshot) return;
    setFeedControls({ filter: askSnapshot.filter, search: askSnapshot.search, cta: askSnapshot.cta });
    setStateFilter(askSnapshot.state);
    setAlerts(askSnapshot.rows);
    setTotalCount(askSnapshot.total);
    setCtaNeedsBackfill(askSnapshot.ctaNeedsBackfill);
    setError(null);
    setAskSnapshot(null);
  };

  // Mirror the daily-alert email's visual rhythm by chunking results into
  // sections instead of one flat list. Each alert lands in the FIRST
  // bucket it qualifies for so we don't double-count.
  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const sectionedAlerts = useMemo(() => {
    const now = Date.now();
    const urgent: Alert[] = [];
    const recentlyPosted: Alert[] = [];
    const allOther: Alert[] = [];
    // Past-due matches go to a collapsed "Closed or past due" list (owner, 2026-12-03). Only a KNOWN
    // response deadline that has passed; no deadline stays in the buckets below.
    const { upcoming, closed } = splitByDue(filteredAlerts, (a) => a.responseDeadline, null, new Date(now));

    for (const alert of upcoming) {
      if (alert.isUrgent) {
        urgent.push(alert);
        continue;
      }
      const posted = alert.postedDate ? new Date(alert.postedDate).getTime() : 0;
      if (posted && now - posted <= SEVEN_DAYS_MS) {
        recentlyPosted.push(alert);
        continue;
      }
      allOther.push(alert);
    }

    return { urgent, recentlyPosted, allOther, closed };
  }, [filteredAlerts]);

  const todayFormatted = useMemo(() => {
    return new Date().toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }, []);

  // "Today" triage — the two things that make the feed a daily driver: what's NEW
  // since yesterday, and which tracked pursuits are DUE this week. Both computed
  // from fields already loaded (alert.postedDate, tracked.response_deadline); no
  // new fetch. Renders nothing when both are zero (no dead empty-state).
  const todayTriage = useMemo(() => {
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const newToday = alerts.filter((a) => {
      if (!a.postedDate) return false;
      const t = new Date(a.postedDate).getTime();
      return !Number.isNaN(t) && now - t <= DAY;
    }).length;
    const dueThisWeek = tracked.filter((t) => {
      if (!t.response_deadline) return false;
      const d = new Date(t.response_deadline).getTime();
      return !Number.isNaN(d) && d >= now && d - now <= 7 * DAY;
    }).length;
    return { newToday, dueThisWeek };
  }, [alerts, tracked]);

  const filterOptions: Array<{ key: AlertFilter; label: string }> = [
    { key: 'all', label: 'All' },
    { key: 'solicitation', label: 'Solicitations' },
    { key: 'sources', label: 'Sources Sought' },
    { key: 'setaside', label: 'Set-Aside' },
    { key: 'urgent', label: 'Due Soon' },
  ];

  return (
    <div className="p-3 md:p-6 space-y-4 md:space-y-6">
      {/* Why personalized alerts have not started (no targeting / starter codes) + typed-code offers. */}
      <TargetingSetupNotice email={email} surface="alerts_panel" />
      {/* Branded header card — mirrors the daily-alert email banner so the
          in-app feed has the same visual rhythm as what users see in
          their inbox: title, date, match count, profile filter summary.
          Mobile: stack title above buttons, tighter padding so the
          title doesn't word-wrap to one-word-per-line. */}
      <div className="rounded-xl overflow-hidden border border-surface">
        <div className="bg-gradient-to-br from-slate-950 to-slate-900 px-4 md:px-6 py-4 md:py-5">
          <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3 md:gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 md:gap-3">
                <Target className="h-6 w-6 shrink-0 text-purple-300" strokeWidth={1.75} />
                <h1 className="text-lg md:text-xl font-bold text-white leading-tight">
                  {isFreeTier ? 'Mindy Daily Alerts' : 'Mindy Saved Search Alert'}
                </h1>
                {isFreeTier && (
                  <span className="px-2 py-0.5 text-xs bg-surface text-ink-soft rounded shrink-0">Free</span>
                )}
              </div>
              <p className="text-sm text-muted mt-1">
                {todayFormatted}
                {filteredAlerts.length > 0 && <span className="text-emerald-400 ml-2">• {filteredAlerts.length} matches found</span>}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                onClick={loadAlerts}
                disabled={isLoading}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface hover:bg-input text-ink-soft text-sm rounded-lg transition-colors disabled:opacity-50"
              >
                {isLoading ? 'Refreshing…' : <><RefreshCw className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> Refresh</>}
              </button>
              {isFreeTier && needsProfileSetup && (
                // Open the Settings panel (where keywords are editable) rather than
                // /app/onboarding — onboarding bounces any returning user who already
                // has NAICS codes straight back to /app, so the button looked dead
                // (Eric QC 2026-06-16). Fall back to the link only when no panel
                // switcher is wired (e.g. a standalone render).
                onPanelChange ? (
                  <button
                    onClick={() => onPanelChange('settings')}
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold rounded-lg transition-colors"
                  >
                    Set up your keywords →
                  </button>
                ) : (
                  <Link
                    href={mindySetupHref}
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold rounded-lg transition-colors"
                  >
                    Set up your keywords →
                  </Link>
                )
              )}
            </div>
          </div>
        </div>

        {/* Filter summary — mirrors the dark band under the email header.
            Mobile: stack as wrapping flex rows so NAICS badges don't
            squeeze into a 30px column. */}
        {(searchCriteria.naicsCodes.length > 0 || searchCriteria.businessType || searchCriteria.setAsidePreferences.length > 0 || searchCriteria.locationStates.length > 0) && (
          <div className="bg-ground border-t border-surface px-4 md:px-6 py-3 text-xs text-muted">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="font-semibold text-ink-soft">Filters:</span>
              {searchCriteria.naicsCodes.length > 0 && (
                <span className="inline-flex items-center gap-1.5 align-middle flex-wrap">
                  <span className="text-ink-soft">NAICS</span>
                  <NaicsBadgeList codes={searchCriteria.naicsCodes} max={3} size="sm" />
                </span>
              )}
              {searchCriteria.businessType && (
                <span>• {searchCriteria.businessType}</span>
              )}
              {searchCriteria.setAsidePreferences.length > 0 && (
                <span>
                  • Set-asides: {searchCriteria.setAsidePreferences.slice(0, 3).join(', ')}
                </span>
              )}
              {searchCriteria.locationStates.length > 0 && (
                <span>
                  • States: {searchCriteria.locationStates.length <= 4
                    ? searchCriteria.locationStates.join(', ')
                    : `${searchCriteria.locationStates.slice(0, 3).join(', ')} +${searchCriteria.locationStates.length - 3}`}
                </span>
              )}
              {searchCriteria.locationStates.length === 0 && (
                <span className="text-faint">• States: all (national)</span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* "Today" triage strip — the daily-driver hook. New-since-yesterday +
          pursuits due this week, each a click that filters/opens the right view.
          Only renders when there's something to act on (no dead empty-state). */}
      {(todayTriage.newToday > 0 || todayTriage.dueThisWeek > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-surface bg-ground/60 px-4 py-3 text-sm">
          <span className="font-semibold text-white">Today</span>
          {todayTriage.newToday > 0 && (
            <button
              type="button"
              onClick={() => { setFilter('all'); }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25 transition-colors"
            >
              🆕 {todayTriage.newToday} new today
            </button>
          )}
          {todayTriage.dueThisWeek > 0 && (
            <button
              type="button"
              onClick={() => setTrackedOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300 hover:bg-amber-500/25 transition-colors"
            >
              ⏰ {todayTriage.dueThisWeek} pursuit{todayTriage.dueThisWeek === 1 ? '' : 's'} due this week
            </button>
          )}
        </div>
      )}

      {/* Market coverage line — shows free users how much of their line of work
          they're tracking, and nudges the "add missing codes" action in Settings.
          Reuses the same keyword-coverage number as the targeting card. */}
      {coverage && coverage.totalMarket > 0 && (
        <div className="rounded-xl border border-surface bg-ground/60 px-4 py-3 text-sm">
          {coverage.missing.length === 0 ? (
            <span className="inline-flex items-center gap-1 text-ink-soft">
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-300" strokeWidth={2.5} /> Tracking{' '}
              <span className="text-emerald-300 font-semibold">{Math.round((coverage.coveragePct || 0) * 100)}%</span>{' '}
              of your &ldquo;{coverage.keyword}&rdquo; market — your codes capture the real spend.
            </span>
          ) : (
            <span className="text-ink-soft">
              Tracking{' '}
              <span className="text-amber-300 font-semibold">{Math.round(coverage.heldPct * 100)}%</span>{' '}
              of your &ldquo;{coverage.keyword}&rdquo; market.{' '}
              <button
                onClick={() => onPanelChange?.('settings')}
                className="text-purple-400 hover:text-purple-300 font-medium"
              >
                {coverage.missing.length} high-value code{coverage.missing.length > 1 ? 's' : ''} missing — add in Settings →
              </button>
            </span>
          )}
        </div>
      )}

      {/* The user's OWN tracked opportunities. Free users track opps but My Pursuits
          (the full managed pipeline) is Pro-locked. This is a deliberate TEASER of
          that Pro surface (Eric growth-strategy call 2026-07-02): the list is useful
          on its own (deadline countdown + real notice-type/set-aside badge) but each
          row shows a greyed "Contact · Docs · Synopsis — Unlock in Pro" strip so the
          completeness gap vs the Market Dashboard card is VISIBLE, not hidden. We cap
          the on-page VIEW at 5 (tracking itself stays unlimited) and push the rest
          into My Pursuits (Pro). All badge fields are real user_pipeline columns —
          no invented richness. */}
      {tracked.length > 0 && (() => {
        // Deadline countdown from a real response_deadline. Grounded, not decorative.
        const dueLabel = (iso?: string): { text: string; tone: string } | null => {
          if (!iso) return null;
          const d = new Date(iso);
          if (isNaN(d.getTime())) return null;
          const today = new Date(); today.setHours(0, 0, 0, 0);
          const day = new Date(d); day.setHours(0, 0, 0, 0);
          const days = Math.round((day.getTime() - today.getTime()) / 86_400_000);
          if (days < 0) return { text: 'Closed', tone: 'text-faint' };
          if (days === 0) return { text: 'Due today', tone: 'text-red-400' };
          if (days === 1) return { text: 'Due tomorrow', tone: 'text-red-400' };
          if (days <= 7) return { text: `Due in ${days} days`, tone: 'text-amber-400' };
          return { text: `Due in ${days} days`, tone: 'text-muted' };
        };
        const VIEW_CAP = 5;
        const shown = tracked.slice(0, VIEW_CAP);
        const overflow = tracked.length - shown.length;
        return (
        <div className="rounded-xl border border-surface bg-ground/60 overflow-hidden">
          <button
            type="button"
            onClick={() => setTrackedOpen((o) => !o)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-surface/40 transition-colors"
            aria-expanded={trackedOpen}
          >
            <span className="flex items-center gap-2 text-sm font-semibold text-white">
              <Check className="inline h-3.5 w-3.5 text-emerald-400" strokeWidth={2.5} /> You&rsquo;re tracking {tracked.length} opportunit{tracked.length === 1 ? 'y' : 'ies'}
            </span>
            <span className="flex items-center gap-3">
              {/* The receipt's headline doubles as the door to My Pursuits — the
                  real home for managing tracked opps (Pro). Feed = receipt + funnel. */}
              {onPanelChange && (
                <span
                  role="link"
                  tabIndex={0}
                  onClick={(e) => { e.stopPropagation(); onPanelChange('pipeline'); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); onPanelChange('pipeline'); } }}
                  className="text-xs font-medium text-purple-400 hover:text-purple-300 whitespace-nowrap cursor-pointer"
                >
                  open My Pursuits →
                </span>
              )}
              <span className={`text-faint transition-transform ${trackedOpen ? '' : '-rotate-90'}`}>▾</span>
            </span>
          </button>
          {trackedOpen && (
            <ul className="divide-y divide-slate-800 border-t border-surface">
              {shown.map((t, i) => {
                const due = dueLabel(t.response_deadline);
                const badge = t.notice_type || t.set_aside || null;
                return (
                <li key={t.id || t.notice_id || i} className="px-4 py-3 text-sm">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="truncate text-slate-200">{t.title || t.notice_id || 'Tracked opportunity'}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                        {t.agency && <span className="truncate text-faint">{t.agency}</span>}
                        {badge && (
                          <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink-soft">{badge}</span>
                        )}
                        {t.set_aside && t.notice_type && (
                          <span className="rounded bg-purple-500/15 px-1.5 py-0.5 text-[11px] text-purple-300">{t.set_aside}</span>
                        )}
                        {due && <span className={`${due.tone} font-medium`}>{due.text}</span>}
                      </div>
                    </div>
                    {t.external_url && (
                      <a
                        href={t.external_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 text-xs text-purple-400 hover:text-purple-300"
                      >
                        SAM.gov →
                      </a>
                    )}
                  </div>
                  {/* Next action — turns a tracked bookmark into a workflow step.
                      Both tiers get a working button (the habit-formation point);
                      routes to the tool's panel. Legacy rows (null next_action)
                      recompute from notice_type. Renders nothing for track_only. */}
                  {(() => {
                    const na = nextActionButton(t.next_action, t.notice_type);
                    if (!na || !onPanelChange) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => onPanelChange(na.panel)}
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-purple-600/90 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-purple-600 transition-colors"
                      >
                        {na.label}
                        <span aria-hidden>→</span>
                      </button>
                    );
                  })()}
                  {/* Locked Pro strip — advertises what My Pursuits adds (POC, docs,
                      synopsis) without giving it away. Only on free; paid users get
                      the real thing in My Pursuits. */}
                  {isFreeTier && (
                    <button
                      type="button"
                      onClick={() => onPanelChange?.('pipeline')}
                      className="mt-2 flex w-full items-center gap-2 rounded-lg border border-surface bg-ground-deep/50 px-2.5 py-1.5 text-[11px] text-faint hover:border-purple-500/40 hover:text-muted transition-colors"
                      title="Unlock the full pursuit view in Pro"
                    >
                      <Lock className="h-3.5 w-3.5 shrink-0 text-slate-600" strokeWidth={2} />
                      <span>Contact · Documents · AI synopsis</span>
                      <span className="ml-auto text-purple-400 font-medium">Unlock in Pro →</span>
                    </button>
                  )}
                </li>
                );
              })}
              {overflow > 0 && (
                <li className="px-4 py-2.5 text-xs">
                  {isFreeTier ? (
                    <button
                      type="button"
                      onClick={() => onPanelChange?.('pipeline')}
                      className="text-purple-400 hover:text-purple-300 font-medium"
                    >
                      +{overflow} more tracked — manage your full pipeline in My Pursuits (Pro) →
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onPanelChange?.('pipeline')}
                      className="text-purple-400 hover:text-purple-300 font-medium"
                    >
                      +{overflow} more — see all in My Pursuits →
                    </button>
                  )}
                </li>
              )}
            </ul>
          )}
        </div>
        );
      })()}

      {!isFreeTier && (
        <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-4">
          <h2 className="text-sm font-semibold text-emerald-200">Included raw feed for paid accounts</h2>
          <p className="text-sm text-emerald-100/80 mt-1">
            Use this when you want to search or validate every SAM.gov match. Daily Briefings remains the prioritized daily view with summaries and recommendations.
          </p>
        </div>
      )}

      {/* DoD Critical Tech Area filter — collapsed by default (NAPEX / APEX counselors) */}
      {ctaOptions.length > 0 && (
        <div className="rounded-xl border border-violet-500/25 bg-gradient-to-br from-violet-950/40 to-slate-950/60 overflow-hidden">
          <button
            type="button"
            onClick={() => setCtaSectionOpen((open) => !open)}
            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-violet-500/5 transition-colors"
          >
            <div>
              <p className="text-sm font-semibold text-violet-100">Critical Technology Areas (DoD)</p>
              <p className="text-xs text-violet-200/70 mt-0.5">
                Filter to opportunities in DoD&apos;s critical technology areas
                {selectedCtaIds.length > 0 && (
                  <span className="text-violet-300"> · {selectedCtaIds.length} selected</span>
                )}
              </p>
            </div>
            <span className="text-violet-300 text-sm shrink-0">{ctaSectionOpen ? '▾' : '▸'}</span>
          </button>
          {ctaSectionOpen && (
            <div className="px-4 pb-4 border-t border-violet-500/15">
              <div className="flex flex-wrap gap-2 pt-3">
                {ctaOptions.map((cta) => {
                  const active = selectedCtaIds.includes(cta.cta_id);
                  return (
                    <button
                      key={cta.cta_id}
                      type="button"
                      title={cta.description}
                      onClick={() => toggleCtaFilter(cta.cta_id)}
                      className={`px-2.5 py-1 text-xs rounded-full border transition-colors ${
                        active
                          ? 'bg-gradient-to-r from-blue-900 to-violet-700 text-white border-violet-400/50'
                          : 'bg-ground/80 text-violet-200/90 border-hairline hover:border-violet-500/40'
                      }`}
                    >
                      {cta.short_name}
                    </button>
                  );
                })}
              </div>
              {selectedCtaIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedCtaIds([])}
                  className="mt-3 text-xs text-violet-300 hover:text-violet-100"
                >
                  Clear CTA filters
                </button>
              )}
              {ctaNeedsBackfill && selectedCtaIds.length > 0 && (
                <p className="mt-2 text-xs text-amber-300/90">
                  CTA tags are still indexing — results may be sparse until the nightly tag job completes.
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {tabAskOn && (
        <TabAskBox adapter={alertsAskAdapter} onAsk={handleTabAsk} onClear={clearTabAsk} />
      )}

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2" data-tip="alerts-filters">
        {filterOptions.map(({ key, label }) => (
          <button
            key={key}
            onClick={() => setFilter(key)}
            className={`px-3 py-1.5 text-sm rounded-lg border transition-colors ${
              filter === key
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-surface text-muted border-transparent hover:bg-input hover:text-white'
            }`}
          >
            {label} <span className={filter === key ? 'text-emerald-200' : 'text-faint'}>({filterCounts[key]})</span>
          </button>
        ))}
      </div>

      {/* Search and Sort */}
      <div className="flex flex-col md:flex-row gap-3" data-tip="alerts-search">
        <input
          type="search"
          value={searchQuery}
          onChange={(event) => setSearchQuery(event.target.value)}
          placeholder="Search title, agency, NAICS, solicitation..."
          className="flex-1 px-4 py-2.5 bg-ground border border-surface rounded-lg text-sm text-white placeholder-faint focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
        />
        <select
          value={stateFilter}
          onChange={(event) => setStateFilter(event.target.value)}
          className="px-4 py-2.5 bg-ground border border-surface rounded-lg text-sm text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
          aria-label="Filter by state"
        >
          <option value="">All states</option>
          {availableStates.map(s => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <select
          value={sortMode}
          onChange={(event) => setSortMode(event.target.value as SortMode)}
          className="px-4 py-2.5 bg-ground border border-surface rounded-lg text-sm text-white focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 outline-none"
        >
          <option value="recommendation">Best match (recommended)</option>
          <option value="deadline">Sort by response due</option>
          <option value="posted">Sort by newest posted</option>
          <option value="agency">Sort by agency</option>
        </select>
        {(filter !== 'all' || searchQuery || stateFilter || selectedCtaIds.length > 0) && (
          <button
            onClick={() => {
              setFilter('all');
              setSearchQuery('');
              setStateFilter('');
              setSelectedCtaIds([]);
            }}
            className="px-4 py-2.5 bg-surface hover:bg-input text-ink-soft text-sm rounded-lg transition-colors"
          >
            Clear
          </button>
        )}
      </div>


      {!isLoading && alerts.length > 0 && (
        <div className="text-sm text-faint">
          Showing <span className="text-ink-soft">{filteredAlerts.length}</span> of <span className="text-ink-soft">{alerts.length}</span> opportunities
        </div>
      )}

      {/* GENERIC-FEED BANNER — the un-set-up gap. 86% of profiles run on default
          NAICS; ~217 of them actively browse a full-but-GENERIC consulting feed and
          never see the setup prompt (that only shows on the EMPTY state, and their
          feed is full). This inline banner appears at the top of a populated feed
          when the profile is still default/generic — "this feed isn't yours yet."
          Dismissible (per session) so it nudges without nagging. Any tier. */}
      {!isLoading && alerts.length > 0 && needsProfileSetup && !genericBannerDismissed && (
        <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
          <Target className="h-5 w-5 shrink-0 text-amber-300" strokeWidth={2} aria-hidden />
          <p className="text-sm text-ink-soft flex-1">
            This is a <span className="font-semibold text-amber-200">generic feed</span> — you&apos;re seeing default opportunities. Tell Mindy what you do and every opportunity, alert, and match becomes yours.
          </p>
          <div className="flex items-center gap-2 shrink-0">
            <Link
              href={mindySetupHref}
              className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold rounded-lg transition-colors"
            >
              Make it mine →
            </Link>
            <button
              type="button"
              onClick={() => setGenericBannerDismissed(true)}
              className="text-faint hover:text-ink-soft text-xs px-2 py-1"
              aria-label="Dismiss"
            >
              Later
            </button>
          </div>
        </div>
      )}

      {/* Error State */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 text-red-400">
          {error}
        </div>
      )}

      {notice && (
        <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-4 text-emerald-300 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-200 hover:text-white"
            aria-label="Dismiss notice"
          >
            X
          </button>
        </div>
      )}

      {/* Loading State */}
      {isLoading && (
<MindyLoader variant="section" title="Loading your matches" steps={["Open opportunities", "Matching your codes and keywords", "Deadlines"]} />
      )}

      {/* Alert List — bucketed into Urgent / Recently Posted / All so the
          page reads like the daily-alert email (header, sections, list)
          instead of a flat scroll of cards. */}
      {!isLoading && filteredAlerts.length > 0 && (
        <div className="space-y-8">
          {/* Render each non-empty bucket as its own section. Inline the
              same card markup three times via a fragment-returning IIFE so
              we don't restructure the existing markup. */}
          {([
            { key: 'urgent', label: 'Urgent — Closing this week', items: sectionedAlerts.urgent, accent: 'text-red-300' },
            { key: 'recent', label: 'Recently posted', items: sectionedAlerts.recentlyPosted, accent: 'text-emerald-300' },
            { key: 'all', label: 'All matching opportunities', items: sectionedAlerts.allOther, accent: 'text-ink-soft' },
            { key: 'closed', label: 'Closed or past due', items: sectionedAlerts.closed, accent: 'text-faint' },
          ] as const).filter(s => s.items.length > 0).map(section => {
            const cards = section.items.map((alert) => (
            <div
              key={alert.id}
              role="button"
              tabIndex={0}
              data-testid="alert-card"
              onClick={(event) => openDetails(alert, event.currentTarget)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  openDetails(alert, event.currentTarget);
                }
              }}
              className={`block text-left bg-ground border rounded-xl p-4 hover:border-emerald-500/50 transition-colors cursor-pointer ${
                alert.isUrgent ? 'border-red-500/50 bg-red-500/5' : 'border-surface'
              }`}
            >
              <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3 md:gap-4">
                <div className="flex-1 min-w-0">
                  {/* Badges */}
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    {alert.noticeType && (
                      <span className={`px-2 py-0.5 text-xs rounded ${getNoticeTypeBadge(alert.noticeType)}`}>
                        {alert.noticeType}
                      </span>
                    )}
                    {(alert.setAsideDescription || alert.setAside) && (
                      <span className="px-2 py-0.5 text-xs bg-purple-500/20 text-purple-400 rounded">
                        {alert.setAsideDescription || alert.setAside}
                      </span>
                    )}
                    {alert.runwayLabel && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded ${
                          alert.runwayTier === 'tight' || alert.runwayTier === 'closed'
                            ? 'bg-red-500/20 text-red-400 font-medium'
                            : alert.runwayTier === 'soon'
                            ? 'bg-amber-500/20 text-amber-400'
                            : 'bg-emerald-500/20 text-emerald-400'
                        }`}
                      >
                        {alert.runwayTier === 'tight' ? (
                          <Flame className="h-3 w-3 shrink-0" strokeWidth={2.5} />
                        ) : alert.runwayTier === 'soon' ? (
                          <Zap className="h-3 w-3 shrink-0" strokeWidth={2.5} />
                        ) : null}
                        {/* Strip the leading emoji from the shared label — the icon
                            already carries the urgency; keeps the chip clean. */}
                        {alert.runwayLabel.replace(/^[^\w]+\s*/, '')}
                      </span>
                    )}
                    {(alert.ctaTags || []).slice(0, 2).map((tag) => (
                      <button
                        key={`${alert.id}-${tag.ctaId}`}
                        type="button"
                        title={`${tag.name} (${tag.confidence} confidence)`}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleCtaFilter(tag.ctaId);
                          setCtaSectionOpen(true);
                        }}
                        className={`px-2 py-0.5 text-xs rounded ${ctaConfidenceClass(tag.confidence)}`}
                      >
                        {tag.shortName}
                      </button>
                    ))}
                    {(alert.ctaTags?.length || 0) > 2 && (
                      <span className="px-2 py-0.5 text-xs text-violet-300/80">
                        +{(alert.ctaTags?.length || 0) - 2} CTA
                      </span>
                    )}
                    {/* Match-strength chip: surfaces the server-side
                        recommendationScore (set-aside fit + agency fit +
                        user feedback). Mirrors the percentage badge in
                        the daily-alert email — same scoring, same visual
                        weight, so the in-app feed and inbox agree about
                        which opps are best fits. */}
                    {typeof alert.recommendationScore === 'number' && alert.recommendationScore > 0 && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded font-semibold ${
                          alert.recommendationScore >= 50
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : alert.recommendationScore >= 25
                            ? 'bg-emerald-500/10 text-emerald-400'
                            : 'bg-input/40 text-ink-soft'
                        }`}
                        title={
                          alert.feedbackReasons?.length
                            ? `Match reasons: ${alert.feedbackReasons.join(' • ')}`
                            : 'Match quality based on set-aside fit, agency fit, and your feedback'
                        }
                      >
                        <Star className="h-3 w-3 shrink-0" strokeWidth={2} /> {alert.recommendationScore >= 50 ? 'Top match' : alert.recommendationScore >= 25 ? 'Good fit' : 'Possible'}
                      </span>
                    )}
                  </div>

                  {/* Title */}
                  <h3 className="font-medium text-white mb-1 line-clamp-2">{alert.title}</h3>

                  {/* Collaboration signal — "X others are tracking this" (anonymous FOMO) */}
                  {interestCounts[alert.id] >= 2 && (
                    <p className="text-xs font-medium text-cyan-300 mb-1.5 flex items-center gap-1">
                      <Users className="h-3.5 w-3.5 shrink-0" strokeWidth={2} aria-hidden />
                      {interestCounts[alert.id]} others {alert.noticeType?.toLowerCase().includes('sources') ? 'researching this Sources Sought' : 'tracking this'}
                      {alert.noticeType?.toLowerCase().includes('sources') && <span className="text-cyan-400/70"> — respond together</span>}
                    </p>
                  )}

                  {/* Buyer */}
                  <p className="text-sm text-muted">
                    {getAlertBuyer(alert).primary}
                    {getAlertBuyer(alert).secondary && <span className="text-faint"> • {getAlertBuyer(alert).secondary}</span>}
                    {getAlertBuyer(alert).parent && <span className="text-slate-600"> • {getAlertBuyer(alert).parent}</span>}
                  </p>

                  {/* Office (more granular than the buyer line) */}
                  {alert.office && alert.office !== getAlertBuyer(alert).secondary && (
                    <p className="text-xs text-faint mt-0.5">{alert.office}</p>
                  )}

                  {/* PRE-TRACK NUDGE — the give-up fix. 9/10 give-up users have a
                      real profile: they see relevant opps and don't act. Show, in
                      plain language, WHY this fits THEM (their matched NAICS/keyword/
                      set-aside) + WHAT they'd do next — before tracking, so a passive
                      list becomes "here's your move." Renders only when there's a real
                      match (computeWhyFit returns empty otherwise → no noise). */}
                  {(() => {
                    const wf = computeWhyFit(
                      {
                        naicsCode: alert.naicsCode,
                        title: alert.title,
                        description: alert.description,
                        noticeType: alert.noticeType,
                        setAsideEligible: alert.setAsideEligible,
                        setAsideDescription: alert.setAsideDescription || alert.setAside,
                      },
                      { naicsCodes: searchCriteria.naicsCodes, keywords: searchCriteria.keywords },
                    );
                    if (!wf.whyLine) return null;
                    return (
                      <div className="mt-2 flex flex-col gap-1 text-xs">
                        <p className="inline-flex items-start gap-1.5 text-emerald-300">
                          <Check className="h-3.5 w-3.5 shrink-0 mt-px" strokeWidth={2.5} aria-hidden />
                          <span>{wf.whyLine}</span>
                        </p>
                        {wf.nextStep && (
                          <p className="inline-flex items-center gap-1.5 text-ink-soft">
                            <ArrowRight className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} aria-hidden />
                            <span>Next: {wf.nextStep}</span>
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {/* Description preview */}
                  {alert.description && (
                    <p className="text-xs text-muted mt-2 line-clamp-2">
                      {alert.description.length > 220
                        ? `${alert.description.slice(0, 220).trim()}…`
                        : alert.description}
                    </p>
                  )}

                  {/* Meta — keep tight; tooltip via title attr if user wants the description */}
                  <div className="flex flex-wrap items-center gap-3 mt-2 text-xs text-faint">
                    {alert.naicsCode && (() => {
                      const naicsEntry = getNaics(alert.naicsCode);
                      return (
                        <span title={naicsEntry?.title || alert.naicsCode}>
                          NAICS: <span className="font-mono">{alert.naicsCode}</span>
                          {naicsEntry?.title && (
                            <span className="text-slate-600"> — {naicsEntry.title}</span>
                          )}
                        </span>
                      );
                    })()}
                    {alert.pscCode && (
                      (() => {
                        const pscEntry = getPsc(alert.pscCode);
                        return (
                          <span title={pscEntry?.title || alert.pscCode}>
                            PSC: <span className="font-mono">{alert.pscCode}</span>
                            {pscEntry?.title && (
                              <span className="text-slate-600"> — {pscEntry.title}</span>
                            )}
                          </span>
                        );
                      })()
                    )}
                    {getAlertLocation(alert) && (
                      <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3 shrink-0" strokeWidth={2} /> {getAlertLocation(alert)}</span>
                    )}
                    {alert.solicitationNumber && (
                      <span>#{alert.solicitationNumber}</span>
                    )}
                    {/* Decoded contracting office from the DoDAAC (DoD only) —
                        office-level intel, not just the broad agency. */}
                    {formatDodaacOffice(alert.solicitationNumber || null, dodaacNames) && (
                      <span className="inline-flex items-center gap-1 text-emerald-400/80"><Landmark className="h-3 w-3 shrink-0" strokeWidth={2} /> {formatDodaacOffice(alert.solicitationNumber || null, dodaacNames)}</span>
                    )}
                  </div>
                </div>

                {/* Dates + actions. On mobile: full-width footer bar
                    with date left, actions right (44pt tap targets).
                    On md+: right-aligned column as before. */}
                <div className="flex flex-row md:flex-col md:text-right md:shrink-0 items-center md:items-end justify-between gap-3 md:gap-0 pt-3 md:pt-0 border-t md:border-t-0 border-surface/60 md:border-none">
                  <div className="md:order-1">
                    <div className="text-xs text-faint">Response Due</div>
                    <div className={`text-sm font-medium ${
                      alert.isUrgent ? 'text-red-400' : alert.isClosingSoon ? 'text-amber-400' : 'text-white'
                    }`}>
                      {formatDate(alert.responseDeadline)}
                    </div>
                    <div className="hidden md:block text-xs text-faint mt-2">
                      Posted {formatDate(alert.postedDate)}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 md:mt-2 md:order-2">
                    {/* Save button only renders for users who can actually
                        save. Free tier gets nothing here — the upgrade
                        pitch lives in the drawer (Mindy Analyst card),
                        not on every card row. Per-card "Upgrade to Save"
                        was noise. */}
                    {canUsePipeline ? (
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          saveToPipeline(alert);
                        }}
                        data-tip="alerts-save"
                        disabled={savingAlertIds.has(alert.id) || savedAlertIds.has(alert.id)}
                        className="text-xs text-blue-300 hover:text-blue-200 disabled:text-faint disabled:cursor-default px-3 py-2 md:px-2 md:py-1 hover:bg-blue-500/10 rounded min-h-[44px] md:min-h-0 inline-flex items-center transition-transform active:scale-95"
                      >
                        {(() => {
                          const saveState = savedAlertIds.has(alert.id)
                            ? 'saved'
                            : savingAlertIds.has(alert.id)
                              ? 'saving'
                              : 'idle';
                          return (
                            <FeedbackLabel state={saveState} pulseOn="saved">
                              {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving...' : 'Save'}
                            </FeedbackLabel>
                          );
                        })()}
                      </button>
                    ) : (
                      // Free / alerts-only: one-tap "Interested" — the collab
                      // network-effect lever (writes a lightweight tracking row,
                      // no Pro pipeline). Turns passive readers into the tracking
                      // volume that powers everyone's "X others tracking" badge.
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          markInterested(alert);
                        }}
                        data-tip="alerts-save"
                        disabled={interestedAlertIds.has(alert.id)}
                        className="text-xs text-cyan-300 hover:text-cyan-200 disabled:text-cyan-500/60 disabled:cursor-default px-3 py-2 md:px-2 md:py-1 hover:bg-cyan-500/10 rounded min-h-[44px] md:min-h-0 inline-flex items-center transition-transform active:scale-95"
                      >
                        {interestedAlertIds.has(alert.id)
                          ? <FeedbackLabel state="tracking" pulseOn="tracking" className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} /> Tracking</FeedbackLabel>
                          : <FeedbackLabel state="interested" className="inline-flex items-center gap-1"><Plus className="h-3.5 w-3.5 shrink-0" strokeWidth={2.5} /> Interested</FeedbackLabel>}
                      </button>
                    )}
                    <a
                      href={alert.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => event.stopPropagation()}
                      onMouseDown={() => trackAlertEvent('link_click', alert, 'open_sam')}
                      className="text-xs text-emerald-400 hover:text-emerald-300 px-3 py-2 md:px-2 md:py-1 hover:bg-emerald-500/10 rounded min-h-[44px] md:min-h-0 inline-flex items-center"
                    >
                      SAM.gov →
                    </a>
                    {(() => {
                      const mapHref = mapLinkForOpportunity(samNoticeIdFrom(alert.id, alert.url));
                      return mapHref ? (
                        <a
                          href={mapHref}
                          onClick={(event) => event.stopPropagation()}
                          onMouseDown={() => trackAlertEvent('link_click', alert, 'open_on_map')}
                          className="text-xs text-emerald-400 hover:text-emerald-300 px-3 py-2 md:px-2 md:py-1 hover:bg-emerald-500/10 rounded min-h-[44px] md:min-h-0 inline-flex items-center"
                        >
                          Open on the map →
                        </a>
                      ) : null;
                    })()}
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        dismissAlert(alert);
                      }}
                      className="text-xs text-faint hover:text-ink-soft px-3 py-2 md:px-2 md:py-1 hover:bg-surface rounded min-h-[44px] md:min-h-0 inline-flex items-center"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </div>
            </div>
                ));
            if (section.key === 'closed') {
              return (
                <ClosedSection key={section.key} count={section.items.length} bodyClassName="mt-3 space-y-3">
                  {cards}
                </ClosedSection>
              );
            }
            return (
            <section key={section.key}>
              <h2 className={`text-sm font-semibold uppercase tracking-wider mb-3 ${section.accent}`}>
                {section.label}
                <span className="text-faint font-normal normal-case ml-2">({section.items.length})</span>
              </h2>
              <div className="space-y-3">
                {cards}
              </div>
            </section>
            );
          })}
        </div>
      )}

      {/* Empty State */}
      {!isLoading && filteredAlerts.length === 0 && !error && (
        <div className="bg-ground border border-surface rounded-xl p-8 text-center">
          <div className="mb-4 flex justify-center"><ClipboardList className="h-9 w-9 text-faint" strokeWidth={1.5} /></div>
          <h3 className="text-lg font-medium text-white mb-2">No Opportunities Found</h3>
          <p className="text-muted text-sm">
            {selectedCtaIds.length > 0
              ? 'No opportunities match the selected Critical Tech Areas. Try fewer CTAs or expand your NAICS profile.'
              : filter !== 'all'
              ? 'Try a different filter, clear your search, or check back later.'
              : 'Configure your NAICS codes and keywords so Mindy can match opportunities for you.'}
          </p>
          {selectedCtaIds.length === 0 && filter === 'all' && needsProfileSetup && (
            <Link
              href={mindySetupHref}
              className="inline-block mt-4 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold rounded-lg transition-colors"
            >
              Set up your profile →
            </Link>
          )}
        </div>
      )}

      {/* Summary Stats */}
      {!isLoading && alerts.length > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 pt-4 border-t border-surface">
          <div className="bg-ground/50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-white">{alerts.length}</div>
            <div className="text-xs text-faint">Total</div>
          </div>
          <div className="bg-ground/50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-red-400">
              {alerts.filter(a => a.isUrgent).length}
            </div>
            <div className="text-xs text-faint">Urgent</div>
          </div>
          <div className="bg-ground/50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-purple-400">
              {alerts.filter(a => a.setAside).length}
            </div>
            <div className="text-xs text-faint">Set-Asides</div>
          </div>
          <div className="bg-ground/50 rounded-lg p-3 text-center">
            <div className="text-2xl font-bold text-green-400">
              {alerts.filter(a => a.noticeType?.toLowerCase().includes('solicitation')).length}
            </div>
            <div className="text-xs text-faint">Solicitations</div>
          </div>
        </div>
      )}

      {/* Opportunity Detail Drawer */}
      {selectedAlert && (
        <>
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-sm z-40"
            onClick={closeDetails}
          />
          <aside data-testid="alert-detail-drawer" style={EXPAND_STYLE} className="fixed right-0 top-0 h-full w-full max-w-2xl bg-ground-deep border-l border-surface z-50 overflow-y-auto shadow-2xl">
            <div className="sticky top-0 bg-ground-deep/95 backdrop-blur border-b border-surface p-5 flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-faint uppercase tracking-wider">Opportunity Details</p>
                <h2 className="text-lg font-semibold text-white mt-1 line-clamp-2">{selectedAlert.title}</h2>
              </div>
              <button
                onClick={closeDetails}
                className="p-2 text-muted hover:text-white hover:bg-surface rounded-lg transition-colors"
                aria-label="Close details"
              >
                X
              </button>
            </div>

            <div className="p-5 space-y-5">
              <div className="flex flex-wrap gap-2">
                {selectedAlert.noticeType && (
                  <span className={`px-2 py-1 text-xs rounded ${getNoticeTypeBadge(selectedAlert.noticeType)}`}>
                    {selectedAlert.noticeType}
                  </span>
                )}
                {(selectedAlert.setAsideDescription || selectedAlert.setAside) && (
                  <span className="px-2 py-1 text-xs bg-purple-500/20 text-purple-400 rounded">
                    {selectedAlert.setAsideDescription || selectedAlert.setAside}
                  </span>
                )}
                {(selectedAlert.isUrgent || selectedAlert.isClosingSoon) && (
                  <span className="px-2 py-1 text-xs bg-red-500/20 text-red-400 rounded">
                    {selectedAlert.daysLeft} days left
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="bg-ground border border-surface rounded-lg p-3">
                  <div className="text-xs text-faint">Response Due</div>
                  <div className="text-white font-medium mt-1">{formatDate(selectedAlert.responseDeadline)}</div>
                </div>
                <div className="bg-ground border border-surface rounded-lg p-3">
                  <div className="text-xs text-faint">Posted</div>
                  <div className="text-white font-medium mt-1">{formatDate(selectedAlert.postedDate)}</div>
                </div>
              </div>

              <OpportunityDetailStrip
                attachmentCount={selectedAlert.attachments?.length || 0}
                contactCount={
                  selectedAlert.pointsOfContact?.filter((poc) => {
                    const fullName = (poc?.fullName || poc?.full_name || poc?.name) as string | undefined;
                    const pocEmail = poc?.email as string | undefined;
                    const phone = (poc?.phone || poc?.phoneNumber) as string | undefined;
                    return !!(fullName || pocEmail || phone);
                  }).length || 0
                }
                deadlineLabel={formatDate(selectedAlert.responseDeadline)}
                deadlineUrgent={selectedAlert.isUrgent || selectedAlert.isClosingSoon}
                placeLabel={formatOpportunityLocation(selectedAlert) || null}
                attachmentsAnchorId={`alert-docs-${selectedAlert.id}`}
                contactsAnchorId={`alert-poc-${selectedAlert.id}`}
              />

              {selectedAlert.pointsOfContact && selectedAlert.pointsOfContact.length > 0 && (
                <div id={`alert-poc-${selectedAlert.id}`} className="bg-ground border border-surface rounded-lg p-4 scroll-mt-4">
                  <div className="text-xs text-faint uppercase tracking-wider mb-3">
                    Points of Contact
                  </div>
                  <div className="space-y-3">
                    {selectedAlert.pointsOfContact.map((poc, idx) => {
                      const fullName = (poc?.fullName || poc?.full_name || poc?.name) as string | undefined;
                      const title = (poc?.title || poc?.type) as string | undefined;
                      const pocEmail = poc?.email as string | undefined;
                      const phone = (poc?.phone || poc?.phoneNumber) as string | undefined;
                      if (!fullName && !pocEmail && !phone) return null;
                      return (
                        <div key={idx} className="border border-surface rounded-lg p-3 text-sm">
                          {fullName && <p className="text-slate-200 font-medium line-clamp-2">{fullName}</p>}
                          {title && <p className="text-xs text-faint">{title}</p>}
                          {pocEmail && (
                            <a href={`mailto:${pocEmail}`} className="block mt-1 text-purple-300 hover:text-purple-200 text-xs break-all">
                              {pocEmail}
                            </a>
                          )}
                          {phone && (
                            <a href={`tel:${phone}`} className="block text-muted hover:text-slate-200 text-xs">
                              {phone}
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {(selectedAlert.description || lazyDescriptions[selectedAlert.id] || selectedAlert.descriptionUrl || selectedAlert.id) && (
                <div className="bg-ground border border-surface rounded-lg p-4">
                  <CollapsibleOpportunityDescription
                    text={selectedAlert.description || lazyDescriptions[selectedAlert.id]}
                    loading={loadingDescription === selectedAlert.id}
                    pendingRemote={
                      !(selectedAlert.description || lazyDescriptions[selectedAlert.id])
                      && loadingDescription !== selectedAlert.id
                    }
                    onLoad={() => loadFullDescription(selectedAlert.id)}
                    error={descriptionError}
                    onRetry={() => loadFullDescription(selectedAlert.id)}
                  />
                </div>
              )}

              <div className="bg-ground border border-surface rounded-lg p-4 space-y-3">
                <div>
                  <div className="text-xs text-faint">Buyer</div>
                  <div className="text-slate-200">{getAlertBuyer(selectedAlert).primary}</div>
                </div>
                {getAlertBuyer(selectedAlert).secondary && (
                  <div>
                    <div className="text-xs text-faint">Office</div>
                    <div className="text-slate-200">{getAlertBuyer(selectedAlert).secondary}</div>
                  </div>
                )}
                {getAlertBuyer(selectedAlert).parent && (
                  <div>
                    <div className="text-xs text-faint">Parent Agency</div>
                    <div className="text-slate-200">{getAlertBuyer(selectedAlert).parent}</div>
                  </div>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <div className="text-xs text-faint">NAICS</div>
                    <div className="text-slate-200">{selectedAlert.naicsCode || '-'}</div>
                  </div>
                  <div>
                    <div className="text-xs text-faint">PSC</div>
                    <div className="text-slate-200">{selectedAlert.pscCode || '-'}</div>
                  </div>
                </div>
                {selectedAlert.solicitationNumber && (
                  <div>
                    <div className="text-xs text-faint">Solicitation Number</div>
                    <div className="text-slate-200">{selectedAlert.solicitationNumber}</div>
                  </div>
                )}
                {getAlertLocation(selectedAlert) && (
                  <div>
                    <div className="text-xs text-faint">Place of Performance</div>
                    <div className="text-slate-200">{getAlertLocation(selectedAlert)}</div>
                  </div>
                )}
              </div>

              {/* Mindy Analyst — AI bid/no-bid recommendation. Pro
                  feature; free tier gets the upgrade teaser. PRD-ai-bd-
                  department.md Agent #2. */}
              {(() => {
                const analysis = analystByOpp[selectedAlert.id];
                const isLoading = analystLoading === selectedAlert.id;
                const err = analystError?.id === selectedAlert.id ? analystError : null;

                if (analysis) {
                  const recColor =
                    analysis.recommendation === 'pursue'
                      ? { ring: 'border-emerald-500/40', bg: 'bg-emerald-500/10', text: 'text-emerald-300' }
                      : analysis.recommendation === 'watch'
                      ? { ring: 'border-amber-500/40', bg: 'bg-amber-500/10', text: 'text-amber-300' }
                      : { ring: 'border-slate-600/40', bg: 'bg-input/30', text: 'text-muted' };
                  const label = analysis.recommendation === 'pursue'
                    ? 'PURSUE'
                    : analysis.recommendation === 'watch'
                    ? 'WATCH'
                    : 'SKIP';
                  return (
                    <div className={`rounded-xl border ${recColor.ring} ${recColor.bg} p-4 space-y-3`}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <Star className="h-6 w-6 shrink-0 text-amber-300" strokeWidth={1.75} />
                          <div>
                            <p className="text-xs text-faint uppercase tracking-wider">Mindy Analyst</p>
                            <p className={`text-lg font-bold ${recColor.text}`}>
                              {label}
                              <span className="text-sm font-medium text-muted ml-2">
                                Score: {analysis.score}/100
                              </span>
                            </p>
                          </div>
                        </div>
                      </div>

                      {analysis.why_pursue.length > 0 && (
                        <div>
                          <p className="text-xs text-emerald-400 font-semibold mb-1">WHY PURSUE</p>
                          <ul className="text-sm text-slate-200 space-y-1">
                            {analysis.why_pursue.slice(0, 5).map((reason, idx) => (
                              <li key={idx} className="flex items-start gap-2">
                                <Check className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" strokeWidth={2.5} />
                                <span>{reason}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {analysis.concerns.length > 0 && (
                        <div>
                          <p className="text-xs text-amber-400 font-semibold mb-1">CONCERNS</p>
                          <ul className="text-sm text-slate-200 space-y-1">
                            {analysis.concerns.slice(0, 4).map((concern, idx) => (
                              <li key={idx} className="flex items-start gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400 mt-0.5" strokeWidth={2} />
                                <span>{concern}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {analysis.competitors_likely.length > 0 && (
                        <div>
                          <p className="text-xs text-muted font-semibold mb-1">COMPETITORS LIKELY</p>
                          <p className="text-sm text-ink-soft">{analysis.competitors_likely.join(' • ')}</p>
                        </div>
                      )}

                      <div className="pt-2 border-t border-surface/50 space-y-1.5">
                        <p className="text-sm text-ink-soft">
                          <span className="text-xs text-faint uppercase tracking-wider mr-2">Effort</span>
                          {analysis.effort_estimate}
                        </p>
                        <p className="text-sm text-slate-200 font-medium">
                          <span className="text-xs text-faint uppercase tracking-wider mr-2">Next step</span>
                          {analysis.next_step}
                        </p>
                      </div>
                    </div>
                  );
                }

                if (isLoading) {
                  return (
                    <div className="rounded-xl border border-surface bg-ground p-4 flex items-center gap-3 text-sm text-muted">
                      <span className="inline-block w-4 h-4 border-2 border-purple-400 border-t-transparent rounded-full animate-spin" />
                      Mindy Analyst is reading the RFP…
                    </div>
                  );
                }

                if (err?.teaser) {
                  if (needsProfileSetup) {
                    return (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
                        <p className="text-xs text-amber-300 uppercase tracking-wider mb-1">Personalize first</p>
                        <p className="text-sm text-slate-200 mb-3">
                          Add your keywords and NAICS so Mindy can score this opportunity for{' '}
                          <em>your</em> business. Setup is free — takes about 2 minutes.
                        </p>
                        <Link
                          href={mindySetupHref}
                          className="inline-block px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-sm font-semibold rounded-lg transition-colors"
                        >
                          Set up Mindy →
                        </Link>
                      </div>
                    );
                  }

                  return (
                    <div className="rounded-xl border border-purple-500/30 bg-purple-500/10 p-4">
                      <p className="text-xs text-purple-300 uppercase tracking-wider mb-1">Mindy Analyst</p>
                      <p className="text-sm text-slate-200 mb-3">
                        Get an AI bid/no-bid analysis for this opportunity — score, why-pursue reasons,
                        concerns, likely competitors, and the next step. Included with Mindy Pro.
                      </p>
                      <a
                        href={mindyProHref}
                        className="inline-block px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold rounded-lg transition-colors"
                      >
                        Get bid/no-bid analysis
                      </a>
                    </div>
                  );
                }

                if (err) {
                  return (
                    <div className="rounded-xl border border-red-500/30 bg-red-500/5 p-4 text-sm">
                      <p className="text-red-300">Analyst unavailable: {err.message}</p>
                      <button
                        type="button"
                        onClick={() => loadAnalyst(selectedAlert.id)}
                        className="mt-2 text-xs text-purple-300 hover:text-purple-200 underline"
                      >
                        Retry
                      </button>
                    </div>
                  );
                }

                // No state yet (component just mounted) — render nothing.
                return null;
              })()}

              {/* Contracting office address */}
              {selectedAlert.officeAddress && Object.values(selectedAlert.officeAddress).some(Boolean) && (
                <div className="bg-ground border border-surface rounded-lg p-4">
                  <div className="text-xs text-faint uppercase tracking-wider mb-2">
                    Contracting Office Address
                  </div>
                  <p className="text-sm text-slate-200">
                    {[
                      selectedAlert.officeAddress.streetAddress,
                      selectedAlert.officeAddress.streetAddress2,
                      selectedAlert.officeAddress.city,
                      [selectedAlert.officeAddress.state, (selectedAlert.officeAddress.zipcode || selectedAlert.officeAddress.zip)]
                        .filter(Boolean).join(' '),
                      selectedAlert.officeAddress.countryCode,
                    ].filter(Boolean).join(', ') as string}
                  </p>
                </div>
              )}

              {/* Additional info — inline text or external link */}
              {(selectedAlert.additionalInfoText || selectedAlert.additionalInfoLink) && (
                <div className="bg-ground border border-surface rounded-lg p-4">
                  <div className="text-xs text-faint uppercase tracking-wider mb-2">
                    Additional Info
                  </div>
                  {selectedAlert.additionalInfoText && (
                    <p className="text-sm text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {selectedAlert.additionalInfoText}
                    </p>
                  )}
                  {selectedAlert.additionalInfoLink && (
                    <a
                      href={selectedAlert.additionalInfoLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block mt-2 text-sm text-purple-300 hover:text-purple-200 underline break-all"
                    >
                      {selectedAlert.additionalInfoLink}
                    </a>
                  )}
                </div>
              )}

              {selectedAlert.attachments && selectedAlert.attachments.length > 0 && (
                <div
                  id={`alert-docs-${selectedAlert.id}`}
                  className="bg-purple-500/[0.04] border border-purple-500/30 rounded-lg p-4 scroll-mt-4"
                >
                  <SamAttachmentLinks
                    attachments={selectedAlert.attachments}
                    onDownloadClick={() => trackAlertEvent('link_click', selectedAlert, 'download_attachment')}
                  />
                </div>
              )}

              <div className="flex gap-3">
                <button
                  onClick={() => saveToPipeline(selectedAlert)}
                  disabled={savingAlertIds.has(selectedAlert.id) || savedAlertIds.has(selectedAlert.id)}
                  className="flex-1 px-4 py-3 bg-blue-600 hover:bg-blue-500 disabled:bg-surface disabled:text-faint text-white text-center font-medium rounded-lg transition-colors"
                >
                  {savedAlertIds.has(selectedAlert.id)
                    ? 'Saved to Pipeline'
                    : savingAlertIds.has(selectedAlert.id)
                      ? 'Saving...'
                      : canUsePipeline
                        ? 'Save to Pipeline'
                        : needsProfileSetup
                          ? 'Set up to save'
                          : 'Unlock Pipeline'}
                </button>
                <a
                  href={selectedAlert.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => trackAlertEvent('link_click', selectedAlert, 'open_sam')}
                  className="flex-1 px-4 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-center font-medium rounded-lg transition-colors"
                >
                  Open on SAM.gov
                </a>
                {(() => {
                  const mapHref = mapLinkForOpportunity(samNoticeIdFrom(selectedAlert.id, selectedAlert.url));
                  return mapHref ? (
                    <a
                      href={mapHref}
                      onClick={() => trackAlertEvent('link_click', selectedAlert, 'open_on_map')}
                      className="px-4 py-3 text-sm font-medium text-emerald-400 hover:text-emerald-300 text-center"
                    >
                      Open on the map →
                    </a>
                  ) : null;
                })()}
                <button
                  onClick={() => dismissAlert(selectedAlert)}
                  className="px-4 py-3 bg-surface hover:bg-input text-ink-soft rounded-lg transition-colors"
                >
                  Dismiss
                </button>
                <button
                  onClick={closeDetails}
                  className="px-4 py-3 bg-surface hover:bg-input text-ink-soft rounded-lg transition-colors"
                >
                  Close
                </button>
              </div>

              <div className="bg-ground border border-surface rounded-lg p-4">
                <div className="text-xs text-faint uppercase tracking-wider mb-3">Tune Mindy</div>
                <div className="flex flex-wrap gap-2">
                  {FEEDBACK_OPTIONS.map(option => {
                    const selected = feedbackByAlert[selectedAlert.id] === option.type;
                    const saving = savingFeedbackIds.has(selectedAlert.id);
                    return (
                      <button
                        key={option.type}
                        type="button"
                        onClick={() => saveFeedback(selectedAlert, option.type)}
                        disabled={saving}
                        className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs transition-colors ${
                          selected
                            ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                            : 'border-hairline bg-ground-deep text-muted hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        {selected && <Check className="h-3 w-3 shrink-0" strokeWidth={2.5} />}{option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
