'use client';

import { reportedOffers } from '@/lib/opportunities/offers';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { MapPin, Landmark, Building2, Flame, Zap, CalendarClock, type LucideIcon } from 'lucide-react';
import type { AppTier } from '../UnifiedSidebar';
import { CURRENT_END_LABEL, CURRENT_END_NOTE } from '@/lib/recompete/current-end-label';
import { recompeteTiming } from '@/lib/recompete/recompete-timing';
import type { FollowOnOutcome } from '@/lib/recompete/follow-on-outcome';
import { getMIApiHeaders, authedFetch } from '../authHeaders';
import { SaveToPipelineButton } from '@/components/briefings/SaveToPipelineButton';
import { formatAwardCeiling, formatMindyCurrency, formatReportedAmount } from '@/lib/mindy/formatters';
import ContractorLink from '../contractors/ContractorLink';
import { NaicsAutocompleteInput } from '../../codes/NaicsAutocompleteInput';
import AwardDetailDrawer from '../awards/AwardDetailDrawer';
import AwardDataSourceNote from '../awards/AwardDataSourceNote';
import { isAwardChoice } from '../awards/AwardCandidateChooser';
import RecompeteSowMatch from '../awards/RecompeteSowMatch';
import SaveContactButton from '../contacts/SaveContactButton';
// overseasRegionFromOffice is no longer needed here: it existed to compensate for the
// static file's `State` being the VENDOR's state (an overseas office would falsely match
// the user's area). The API returns real place_of_performance_state.
import { classifyLocation, MATCH_META, type LocationMatch } from '@/lib/geo/location-match';
import { formatDodaacOffice } from '@/lib/gov-contacts/dodaac';
import { useDodaacNames } from '@/components/app/useDodaacNames';
import StaleDataBanner from '@/components/app/StaleDataBanner';
import { resolveEligibleSetAsides } from '@/lib/vault/certifications';
import { mapLinkForRecompete } from '@/lib/maps/map-links';
import MindyLoader from '@/components/app/MindyLoader';
import {
  FILTER_INPUT_CLASS,
  FilterActions,
  FilterCard,
  FilterCheckbox,
  FilterField,
  FilterGrid,
  FilterLinkButton,
  FilterNote,
  FilterSegmented,
  FilterSelect,
  FilterSubmit,
  ProfileChips,
  UseSavedProfileButton,
} from '@/components/app/filters/FilterCard';
import TabAskBox from '@/components/app/TabAskBox';
import { isTabAskEnabled, type TabAskCount } from '@/lib/app/tab-ask';
import { recompetesAskAdapter, type RecompetesAskParams } from '@/lib/app/tab-ask-adapters/recompetes';
import ClosedSection from '@/components/app/ClosedSection';
import { splitByDue } from '@/lib/app/split-by-due';
import { addMonthsIso, federalToday } from '@/lib/dates/federal-day';

/** The panel's near-term window: contracts ending within this many months are hidden by default (#3045). */
const NEAR_TERM_MONTHS = 3;

interface RecompetesPanelProps {
  email: string | null;
  tier: AppTier;
}

interface ExpiringContract {
  piid: string;
  /** Kept / lost / unknown from a VERIFIED follow-on link only (follow-on-outcome.ts); unknown today. */
  followOnOutcome?: FollowOnOutcome;
  // recompete_opportunities.contract_id — the map's ?recompete= record address. Distinct from
  // the PIID (the map falls back to PIID, but contract_id is the exact key).
  contractId?: string;
  title: string;
  incumbent: { name: string; uei: string };
  agency: string;
  subAgency?: string;
  naics: string;
  value: number;
  potentialValue: number;
  obligated: number;          // spent-to-date (total_obligation) — how much they've actually used
  startDate: string;          // period_of_performance_start — when the incumbent's term began
  expirationDate: string;
  daysUntilExpiration: number;
  /** Offers received on the current award. null = NOT REPORTED (never 0, never 1). */
  bidsReceived: number | null;
  competitionLevel: string;
  competitionType: string;
  location: { city?: string; state?: string; zip?: string };
  locationMatch?: LocationMatch; // computed vs. the user's service area
  // Vehicle rollup: when this card represents a multiple-award IDIQ, the other
  // awardees on the same vehicle (the lead incumbent is `incumbent.name`).
  isMultiAward?: boolean;
  awardeeCount?: number;
  awardees?: string[];
  // Real buyer work-words for this NAICS (naics_vocabulary) — what the code
  // actually means in agency award text. Shown as chips for context.
  vocab?: string[];
}

// IDV/IDIQ + task-order row from /api/app/idv-contracts (USASpending). Eric: the
// vehicles + task orders behind the recompetes, same data different award type.
interface IDVRow {
  awardId: string;
  generatedId?: string;          // generated_unique_award_id — for award drill-down (#51)
  recipientName: string;
  recipientUei: string;
  awardAmount: number;
  description: string;
  startDate: string;
  endDate: string;
  agency: string;
  subAgency?: string;
  naicsCode: string;
  pscCode: string;
  popState: string;
  usaSpendingUrl: string;
  locationMatch?: LocationMatch; // vs. user's service area (the "in your area" signal)
}

// The full Contract Summary (#50 award-detail), fetched on drill-down.
interface AwardDetail {
  obligated: number | null; ceiling: number; // obligated null = USASpending omitted it (#2784)
  ceilingSource?: string | null; // 'not_reported' → ceiling 0 means not reported, never $0
  parentIdvPiid: string | null; parentIdvId: string | null;
  popStart: string | null; popEnd: string | null; popPotentialEnd: string | null;
  recipientCity: string; recipientState: string; recipientCongressionalDistrict: string;
  naicsDescription: string; pscDescription: string; fundingAccount: string | null;
  usaSpendingUrl: string;
  dataSource?: string; dataAsOf?: string | null; notInWarehouse?: string[]; // set when live USASpending did not answer
}

interface ContractSummary {
  totalContracts: number;
  totalValue: number;
  /** null when no returned contract reports an offer count (unknown, never 0). */
  avgBidsPerContract: number | null;
  soleSourceContracts: number;
  lowCompetitionContracts: number;
  urgentContracts: number;
  inAreaContracts: number; // hq + service + neighboring
}

interface RecompeteApiContract {
  contract_id?: string | null;
  award_id?: string | null;
  piid?: string | null;
  incumbent_name?: string | null;
  incumbent_uei?: string | null;
  awarding_agency?: string | null;
  awarding_sub_agency?: string | null;
  awarding_office?: string | null;
  naics_code?: string | null;
  naics_description?: string | null;
  description?: string | null;
  total_obligation?: number | null;
  potential_total_value?: number | null;
  period_of_performance_start?: string | null;
  period_of_performance_current_end?: string | null;
  follow_on_outcome?: FollowOnOutcome;
  place_of_performance_city?: string | null;
  place_of_performance_state?: string | null;
  place_of_performance_zip?: string | null;
  competition_type?: string | null;
  number_of_offers?: number | null;
  recompete_likelihood?: string | null;
  // Vehicle rollup (multiple-award IDIQ collapsed to 1 card with N awardees).
  is_multi_award?: boolean;
  awardee_count?: number;
  awardees?: string[];
  combined_ceiling?: number | null;
  vocab?: string[];
}

interface SavedProfileDefaults {
  naicsCodes: string[];
  agencies: string[];
  states: string[];
  hqState?: string;
  /**
   * Set-aside lanes this firm may compete in, derived from their Vault
   * certifications. Empty = no certs on file, so the eligibility toggle is
   * hidden rather than shown doing nothing.
   */
  eligibleSetAsides: string[];
  /** 'vault' = maintained certs · 'business_type' = onboarding fallback · 'none'. */
  eligibilitySource: 'vault' | 'business_type' | 'none';
  source: string;
}

function formatCurrency(value: number): string {
  return formatMindyCurrency(value);
}

function formatDate(dateStr: string): string {
  try {
    return new Date(dateStr).toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

/** A contract end date is a calendar day — keep only YYYY-MM-DD so it counts as running through that day. */
function contractEndDay(dateStr?: string | null): string | undefined {
  const v = (dateStr || '').trim();
  if (!v) return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : v;
}

/**
 * Days from TODAY (the Eastern federal day, as the API counts) to an ISO end date. The browser's local date would
 * disagree around midnight (a browser past midnight showed 0 for an award ending tomorrow Eastern).
 */
export function getDaysUntil(dateStr?: string | null, now: Date = new Date()): number {
  const end = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return 0;
  const toUtc = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  return Math.round((toUtc(end) - toUtc(federalToday(now))) / 86_400_000);
}

function extractNaicsCode(value?: string | null): string {
  return (value || '').match(/\d{2,6}/)?.[0] || '';
}

function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values
    .map(value => (value || '').trim())
    .filter(Boolean)));
}

/**
 * Competition signal from the row's own fields. 'unknown' when neither the competition type nor an offer count is
 * reported — absent data is not "full competition" (it used to return 'full').
 */
export function getCompetitionLevel(contract: Pick<RecompeteApiContract, 'competition_type' | 'number_of_offers'>): string {
  const competitionType = (contract.competition_type || '').toLowerCase();
  const offers = reportedOffers(contract.number_of_offers);

  if (competitionType.includes('not competed') || competitionType.includes('sole source') || offers === 1) {
    return 'sole_source';
  }

  if (offers !== null && offers > 1 && offers <= 3) {
    return 'low';
  }

  if (!competitionType && offers === null) return 'unknown';
  return 'full';
}

function getRecompeteOverview(contract: ExpiringContract): string {
  const agency = contract.agency || 'this agency';
  const incumbent = contract.incumbent?.name || 'the incumbent';
  const daysText = contract.daysUntilExpiration <= 0
    ? 'the current award has reached its listed end date'
    : `the current award ends in ${contract.daysUntilExpiration} days`;
  const competitionText = contract.competitionLevel === 'sole_source'
    ? 'It appears to have a sole-source or single-offer competition signal, so validate whether the next requirement may open up or remain limited.'
    : contract.competitionLevel === 'low'
      ? `It shows a lower-competition signal with ${contract.bidsReceived} recorded offers, so this may be worth early capture work.`
      : 'Use this as an early warning to research the incumbent, agency buyer, and likely recompete path.';

  return `${agency} has an expiring award held by ${incumbent}; ${daysText}. ${competitionText}`;
}

function mapRecompeteContract(contract: RecompeteApiContract): ExpiringContract {
  const expirationDate = contract.period_of_performance_current_end || '';
  const piid = contract.piid || contract.award_id || contract.contract_id || '';
  const incumbentName = contract.incumbent_name || 'Unknown incumbent';

  return {
    piid,
    contractId: contract.contract_id || undefined,
    title: contract.description || contract.naics_description || `${incumbentName} recompete`,
    incumbent: {
      name: incumbentName,
      uei: contract.incumbent_uei || '',
    },
    agency: contract.awarding_agency || 'Unknown agency',
    subAgency: contract.awarding_sub_agency || contract.awarding_office || undefined,
    naics: contract.naics_code || '',
    value: contract.total_obligation || 0,
    potentialValue: contract.potential_total_value || contract.total_obligation || 0,
    obligated: contract.total_obligation || 0,
    startDate: contract.period_of_performance_start || '',
    expirationDate,
    daysUntilExpiration: getDaysUntil(expirationDate),
    bidsReceived: reportedOffers(contract.number_of_offers),
    competitionLevel: getCompetitionLevel(contract),
    competitionType: contract.competition_type || contract.recompete_likelihood || 'Recompete candidate',
    location: {
      city: contract.place_of_performance_city || undefined,
      state: contract.place_of_performance_state || undefined,
      zip: contract.place_of_performance_zip || undefined,
    },
    isMultiAward: contract.is_multi_award || false,
    awardeeCount: contract.awardee_count || 0,
    awardees: contract.awardees || [],
    vocab: contract.vocab || [],
    followOnOutcome: contract.follow_on_outcome,
  };
}

export default function RecompetesPanel({ email, tier }: RecompetesPanelProps) {
  const dodaacNames = useDodaacNames();
  void tier;
  const [contracts, setContracts] = useState<ExpiringContract[]>([]);
  // How many vehicles match the CURRENT filters server-side (pagination.total).
  // The list below only holds a 200-row page, so this is the honest "of N" figure.
  // `matchCapped` = the server's scan hit its cap → render as "N+", never a hard count.
  const [matchTotal, setMatchTotal] = useState<number | null>(null);
  const [matchCapped, setMatchCapped] = useState(false);
  // Parity with get_expiring_contracts (#2305 / #3045): default to contracts ending 3+ months out,
  // with an honest near-term count and a visible "Show all" toggle (monthsMin=0).
  const [includeNearTerm, setIncludeNearTerm] = useState(false);
  const [nearTermExcluded, setNearTermExcluded] = useState<number | null | undefined>(undefined);
  // Set by the Show-all/Hide toggle: the SAME search re-runs, so the server's near-term count may still apply to it.
  const retainNearTermRef = useRef(false);
  // Every server-side parameter EXCEPT monthsMin, as sent when the near-term count was obtained. The count is carried
  // across Show all only when the new request's signature is identical (eligibility, NAICS, state, … all included).
  const nearTermSigRef = useRef<string | null>(null);
  // Newest-request-wins: every /api/recompete call takes a generation number; a response from an older call never
  // touches state (a slow Hide landing after a newer Ask Mindy filter must not overwrite rows or counts).
  const searchGenRef = useRef(0);
  const [nearTermMonths, setNearTermMonths] = useState(3);
  const [lastSubmitted, setLastSubmitted] = useState<{
    naics: string; months: string; competition: string;
    defaults: SavedProfileDefaults | null;
    ask?: { state: string; eligibleFor: string[] };
  } | null>(null);
  const [summary, setSummary] = useState<ContractSummary | null>(null);
  const [profileDefaults, setProfileDefaults] = useState<SavedProfileDefaults | null>(null);
  const [usingProfileDefaults, setUsingProfileDefaults] = useState(false);
  // OFF by default. Certs only ADD lanes, and 65% of rows have an unknown
  // set-aside — defaulting this on would decide for the user that unrestricted
  // work isn't worth their time. Their call, not ours.
  const [eligibleOnly, setEligibleOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedContracts, setExpandedContracts] = useState<Set<string>>(new Set());
  // Graceful degradation: set when the API served last-good data during an outage.
  const [degraded, setDegraded] = useState<{ servedAt: string | null } | null>(null);

  // Search filters
  const [naicsFilter, setNaicsFilter] = useState('');
  const [monthsFilter, setMonthsFilter] = useState('24');
  const [competitionFilter, setCompetitionFilter] = useState('');
  // "My states only" — hard-filter the list to the user's selected service states
  // (place of performance in hq/service). Off by default so the page keeps its
  // show-all-and-label behavior; on = strict to where you work (Eric, Jun 26 2026).
  const [myStatesOnly, setMyStatesOnly] = useState(false);

  // Award-type view (Eric: IDV is the same USASpending data, a different slice —
  // a toggle here, not a separate panel). 'definitive' = current recompete view.
  const [awardType, setAwardType] = useState<'definitive' | 'task'>('definitive');
  const [idvContracts, setIdvContracts] = useState<IDVRow[]>([]);
  const [idvLoading, setIdvLoading] = useState(false);
  // Award drill-down (#51): the expanded award + its fetched Contract Summary.
  const [drillAwardId, setDrillAwardId] = useState<string | null>(null);
  const [drillDetail, setDrillDetail] = useState<Record<string, AwardDetail | 'loading' | 'error' | 'choose'>>({});

  // Fetch the full Contract Summary for an award on first expand (cached).
  const loadAwardDetail = useCallback(async (row: IDVRow) => {
    const key = row.generatedId || row.awardId;
    if (!key || drillDetail[key]) return;
    setDrillDetail(d => ({ ...d, [key]: 'loading' }));
    try {
      // If we have the real generated_internal_id, hit ?id= directly. If we only
      // have a PIID (generatedId empty), use ?piid= so the route runs
      // resolvePiidToId — otherwise the PIID is sent as id and 404s.
      const param = row.generatedId ? 'id' : 'piid';
      const res = await authedFetch(`/api/app/award-detail?${param}=${encodeURIComponent(key)}`, email);
      const data = await res.json();
      // #3465: a PIID shared by several awards answers 409 with candidates; the drawer lets the user choose.
      setDrillDetail(d => ({ ...d, [key]: data?.success ? (data.detail as AwardDetail) : isAwardChoice(data) ? 'choose' : 'error' }));
    } catch {
      setDrillDetail(d => ({ ...d, [key]: 'error' }));
    }
  }, [drillDetail, email]);

  const toggleExpandedContract = (contractId: string) => {
    setExpandedContracts(prev => {
      const next = new Set(prev);
      if (next.has(contractId)) {
        next.delete(contractId);
      } else {
        next.add(contractId);
      }
      return next;
    });
  };

  const applyFilters = useCallback((
    sourceContracts: ExpiringContract[],
    naics: string,
    months: string,
    competition: string,
    defaults?: SavedProfileDefaults | null
  ) => {
    const naicsTerms = uniqueStrings(naics.split(/[, ]+/)).map(extractNaicsCode).filter(Boolean);
    const agencyTerms = defaults?.agencies || [];
    const stateTerms = defaults?.states || [];
    const monthsNumber = months === 'all' ? null : parseInt(months, 10);
    const now = new Date();

    let mappedContracts = sourceContracts.filter(contract => {
      if (naicsTerms.length > 0 && !naicsTerms.some(term => contract.naics.startsWith(term))) {
        return false;
      }

      if (agencyTerms.length > 0) {
        const agencyText = `${contract.agency} ${contract.subAgency || ''}`.toLowerCase();
        if (!agencyTerms.some(agency => agencyText.includes(agency.toLowerCase()))) {
          return false;
        }
      }

      // Geography is NO LONGER a silent filter. We show all contracts and
      // surface a visible location-match badge instead (Eric 2026-06-04 —
      // "I don't see how it measures against the places I work"). The badge
      // is computed below; out-of-area contracts stay visible, labeled.

      if (monthsNumber) {
        // The API's exact window (Eastern federal day + calendar months): end > today and end <= today + N months.
        // Fixed-length day-count months disagreed near the boundary and could drop a record the server had counted.
        const end = String(contract.expirationDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return false;
        const todayIso = federalToday(now);
        if (end <= todayIso || end > addMonthsIso(todayIso, monthsNumber)) return false;
      }

      return true;
    });

    if (competition === 'sole_source') {
      mappedContracts = mappedContracts.filter(contract => contract.competitionLevel === 'sole_source');
    } else if (competition === 'low') {
      mappedContracts = mappedContracts.filter(contract =>
        contract.competitionLevel === 'low' || contract.competitionLevel === 'sole_source'
      );
    }

    // Tag every contract with its location match vs. the user's service area.
    const geo = { hqState: defaults?.hqState, serviceStates: stateTerms };
    mappedContracts = mappedContracts.map(contract => ({
      ...contract,
      locationMatch: classifyLocation(contract.location.state, geo),
    }));

    // Sort: in-area first (hq > service > neighbor > outside > unknown), then
    // by value within each tier. So the places you work surface to the top,
    // but nothing is hidden.
    mappedContracts = mappedContracts.sort((a, b) => {
      const ra = MATCH_META[a.locationMatch || 'unknown'].rank;
      const rb = MATCH_META[b.locationMatch || 'unknown'].rank;
      if (ra !== rb) return ra - rb;
      return b.value - a.value;
    });

    const totalValue = mappedContracts.reduce((sum, contract) => sum + contract.value, 0);
    const offersWithValues = mappedContracts.filter((contract): contract is typeof contract & { bidsReceived: number } => contract.bidsReceived !== null);
    const avgBids = offersWithValues.length > 0
      ? offersWithValues.reduce((sum, contract) => sum + contract.bidsReceived, 0) / offersWithValues.length
      : null;

    setContracts(mappedContracts);
    setSummary({
      totalContracts: mappedContracts.length,
      totalValue,
      avgBidsPerContract: avgBids === null ? null : Math.round(avgBids * 10) / 10,
      soleSourceContracts: mappedContracts.filter(contract => contract.competitionLevel === 'sole_source').length,
      lowCompetitionContracts: mappedContracts.filter(contract => contract.competitionLevel === 'low').length,
      urgentContracts: mappedContracts.filter(contract =>
        contract.daysUntilExpiration > 0 && contract.daysUntilExpiration <= 90
      ).length,
      inAreaContracts: mappedContracts.filter(contract =>
        contract.locationMatch === 'hq' || contract.locationMatch === 'service' || contract.locationMatch === 'neighbor'
      ).length,
    });
    return mappedContracts.length;
  }, []);

  // Search the LIVE recompete_opportunities table via /api/recompete.
  //
  // This used to filter a 3.4MB static `public/contracts-data.js` snapshot client-side
  // (9,450 rows, no UEI, frozen at build time) and returned before ever reaching the
  // API. The real table holds ~129k rows synced hourly, which cannot be shipped to the
  // browser — so NAICS + expiry filtering is SERVER-side now. Agency/competition
  // matching and the location badge still run client-side over the returned page
  // (see applyFilters). Issue #301.
  const searchContracts = useCallback(async (
    naics: string,
    months: string,
    competition: string,
    defaults?: SavedProfileDefaults | null,
    // Ask Mindy only (OFF unless NEXT_PUBLIC_TAB_ASK=on): the route's existing `state` param and the
    // asked set-aside lanes. Absent on every other call, so those requests are unchanged.
    ask?: { state: string; eligibleFor: string[] },
    includeNearTermOverride?: boolean,
    skipNearTermCount?: boolean,
  ): Promise<TabAskCount> => {
    const gen = ++searchGenRef.current;
    setSearching(true);
    setError(null);
    setLastSubmitted({ naics, months, competition, defaults: defaults ?? null, ask });

    try {
      const params = new URLSearchParams();
      // Send ALL of the profile's NAICS codes — the API ORs across them. Previously
      // this sent `naics.split()[0]`, so a 5-code profile only ever saw code #1.
      const codes = uniqueStrings(naics.split(/[, ]+/)).map(extractNaicsCode).filter(Boolean);
      if (codes.length > 0) params.set('naics', codes.join(','));
      params.set('months', months === 'all' ? '60' : months);
      // The panel OPTS IN to the 3-month near-term default (the API's omitted monthsMin means every date).
      // A window of NEAR_TERM_MONTHS or less IS the near-term window: nothing to hide (monthsMin must stay below months,
      // or the API refuses the empty range).
      const windowMonths = months === 'all' ? 60 : parseInt(months, 10);
      const hideNearTerm = !(includeNearTermOverride ?? includeNearTerm) && !(Number.isFinite(windowMonths) && windowMonths <= NEAR_TERM_MONTHS);
      params.set('monthsMin', hideNearTerm ? String(NEAR_TERM_MONTHS) : '0');
      // On Show all (monthsMin=0 with window > 3 months), re-fetch the live near-term count
      // server-side so same-day syncs never leave a stale carried count (#3100).
      if (!hideNearTerm && !skipNearTermCount && (!Number.isFinite(windowMonths) || windowMonths > NEAR_TERM_MONTHS)) {
        params.set('countNearTerm', String(NEAR_TERM_MONTHS));
      }
      if (ask?.state) params.set('state', ask.state);
      // Opt-in eligibility narrowing. Sends the user's OWN lanes; the API also
      // keeps every unknown-set-aside contract, so this never hides work whose
      // eligibility we simply don't know.
      const eligible = defaults?.eligibleSetAsides ?? profileDefaults?.eligibleSetAsides ?? [];
      if (ask) {
        if (ask.eligibleFor.length) params.set('eligibleFor', ask.eligibleFor.join(','));
      } else if (eligibleOnly && eligible.length) params.set('eligibleFor', eligible.join(','));
      params.set('limit', '200');
      params.set('sort', 'value');
      params.set('order', 'desc');

      const sigParams = new URLSearchParams(params);
      sigParams.delete('monthsMin');
      sigParams.delete('countNearTerm');
      const requestSig = sigParams.toString();
      const res = await fetch(`/api/recompete?${params.toString()}`, {
        headers: getMIApiHeaders(email),
      });
      const data = await res.json();
      if (gen !== searchGenRef.current) return null; // a newer search superseded this one: change nothing

      if (!data.success) throw new Error(data.error || 'Failed to search contracts');

      // If the API degraded to last-good data during an outage, surface the honest
      // "as of {time}" banner; otherwise clear it (we're back on live data).
      setDegraded(data._degraded ? { servedAt: data._servedAt ?? null } : null);
      // The DATA SOURCE is part of the signature: a count from a last-good snapshot is never carried into live results
      // (or the reverse), so every number shown comes from the same source as the stale-data warning.
      // The federal DAY is part of it too: a panel left open past midnight never carries yesterday's count into today.
      const sourcedSig = `${requestSig}|${data._degraded ? `snapshot:${data._servedAt ?? '?'}` : 'live'}|${federalToday(new Date())}`;

      // The TRUTHFUL count of vehicles matching these filters server-side — the page
      // below is capped at 200, so this is the only honest "how many are there".
      // `capped` means the server's scan stopped early → the number is a floor ("N+").
      const total = typeof data.pagination?.total === 'number' ? data.pagination.total : null;
      const capped = Boolean(data.pagination?.capped);
      setMatchTotal(total);
      setMatchCapped(capped);

      if (data.near_term && typeof data.near_term === 'object') {
        nearTermSigRef.current = sourcedSig;
        setNearTermExcluded(typeof data.near_term.excluded_count === 'number' ? data.near_term.excluded_count : null);
        setNearTermMonths(typeof data.near_term.months === 'number' ? data.near_term.months : 3);
      } else if (data.near_term_count && typeof data.near_term_count === 'object') {
        // Fresh server count fetched alongside Show all (monthsMin=0&countNearTerm=3): replaces any
        // carried count so same-day syncs never show a stale figure, and a failed count query (null)
        // renders "—" ("count unavailable") instead of retaining a stale pre-sync count.
        nearTermSigRef.current = sourcedSig;
        setNearTermExcluded(typeof data.near_term_count.count === 'number' ? data.near_term_count.count : null);
        setNearTermMonths(typeof data.near_term_count.months === 'number' ? data.near_term_count.months : NEAR_TERM_MONTHS);
      } else if (!retainNearTermRef.current || nearTermSigRef.current !== sourcedSig) {
        // A NEW search, or any server-side filter changed (e.g. "Set-asides I qualify for"): the old count is not this
        // search's count. Drop it ("—" / page count only when the page holds every match).
        setNearTermExcluded(undefined);
        nearTermSigRef.current = null;
      }
      retainNearTermRef.current = false;

      // Prefer the VEHICLE-grouped view (1 card per IDIQ, awardees listed) over
      // raw awardee rows, so a 196-winner vehicle isn't 196 duplicate cards
      // (Eric, Jun 25). Falls back to contracts if vehicles isn't present.
      const source = (data.vehicles?.length ? data.vehicles : data.contracts) || [];
      const mappedContracts = (source as RecompeteApiContract[]).map(mapRecompeteContract);
      const shown = applyFilters(mappedContracts, naics, months, competition, defaults ?? null);
      // Same "is there more" rule as the panel's own "Showing N of M" line; total unknown ⇒ not claimed.
      return { shown, more: capped || (total !== null && total > shown) };
    } catch (err) {
      if (gen !== searchGenRef.current) return null; // superseded: a newer search owns the panel's state
      console.error('Contract search error:', err);
      setError('Failed to connect to server');
      setContracts([]);
      setMatchTotal(null);
      setMatchCapped(false);
      setNearTermExcluded(undefined);
    } finally {
      if (gen === searchGenRef.current) {
        setSearching(false);
        setLoading(false);
      }
    }
    return null;
  }, [applyFilters, email, eligibleOnly, includeNearTerm, profileDefaults]);

  // Fetch task orders (subcontracting targets) on demand. limit=100 + the API
  // reports the TRUE total (Eric: "50 looks like a sample not the whole").
  const fetchIdv = useCallback(async (naics: string) => {
    setIdvLoading(true);
    try {
      const params = new URLSearchParams({ mode: 'task', limit: '100' });
      if (naics) params.set('naics', naics.split(/[, ]+/)[0]);
      const res = await authedFetch(`/api/app/idv-contracts?${params.toString()}`, email);
      const data = await res.json();
      // Tag each with "in your area" vs the saved profile (Eric's tribe story:
      // a firm winning a task order IN YOUR AREA is the BD trigger), then sort
      // area-matches first.
      const geo = { hqState: profileDefaults?.hqState, serviceStates: profileDefaults?.states || [] };
      const rows = ((data?.contracts || []) as IDVRow[]).map(r => ({
        ...r, locationMatch: classifyLocation(r.popState, geo),
      }));
      rows.sort((a, b) => MATCH_META[a.locationMatch || 'unknown'].rank - MATCH_META[b.locationMatch || 'unknown'].rank);
      setIdvContracts(rows);
    } catch {
      setIdvContracts([]);
    } finally {
      setIdvLoading(false);
    }
  }, [email, profileDefaults]);

  // Switch view; load task-order data on demand.
  const switchAwardType = useCallback((type: 'definitive' | 'task') => {
    setAwardType(type);
    if (type === 'task') fetchIdv(naicsFilter);
  }, [fetchIdv, naicsFilter]);

  // Load the shared profile defaults once, then search the live table with them.
  useEffect(() => {
    if (!email) return;

    async function loadProfileAndContracts() {
      setLoading(true);
      setError(null);

      try {
        const [prefsResponse, workspaceResponse] = await Promise.all([
          fetch(`/api/alerts/preferences?email=${encodeURIComponent(email as string)}`),
          authedFetch(`/api/app/workspace?email=${encodeURIComponent(email as string)}`, email),
        ]);

        const [prefs, workspace] = await Promise.all([
          prefsResponse.json().catch(() => null),
          workspaceResponse.json().catch(() => null),
        ]);

        const workspaceSettings = workspace?.settings || {};
        const workspaceProfile = workspace?.profile || {};
        const profileDefaultsNext: SavedProfileDefaults = {
          naicsCodes: uniqueStrings([
            ...(prefs?.data?.naicsCodes || []),
            ...(workspaceSettings.naics_codes || []),
            ...(workspaceProfile.notification?.naics_codes || []),
            ...(workspaceProfile.briefing?.naics_codes || []),
          ]).map(extractNaicsCode).filter(Boolean),
          agencies: uniqueStrings([
            ...(prefs?.data?.targetAgencies || []),
            ...(workspaceSettings.target_agencies || []),
            ...(workspaceProfile.notification?.agencies || []),
            ...(workspaceProfile.briefing?.agencies || []),
          ]),
          states: uniqueStrings([
            ...(prefs?.data?.locationStates || []),
            prefs?.data?.locationState,
          ]).map(state => state.toUpperCase()),
          // HQ state for the location-match badge: prefer an explicit HQ from
          // the identity profile/workspace, else the singular locationState
          // (typically the user's primary state), else the first service state.
          hqState: (
            workspaceProfile.identity?.hq_state ||
            workspaceProfile.profile?.hq_state ||
            prefs?.data?.locationState ||
            prefs?.data?.locationStates?.[0] ||
            ''
          ).toString().toUpperCase() || undefined,
          // Vault certifications -> set-aside lanes. 'Full & Open' is dropped:
          // it is the universal baseline the query already ORs in, not a lane.
          // Vault first; fall back to the single business_type string the user
          // gave at onboarding. 752 alert users have a business_type and NO
          // vault certs — without this fallback the eligibility toggle is
          // invisible to all of them, and asking them to re-enter what we
          // already hold is the wrong ask.
          eligibleSetAsides: resolveEligibleSetAsides(
            workspaceProfile.identity?.certifications || [],
            workspaceSettings.business_type || prefs?.data?.businessType || null,
          ).codes,
          /** Where those lanes came from — drives the "confirm this" nudge. */
          eligibilitySource: resolveEligibleSetAsides(
            workspaceProfile.identity?.certifications || [],
            workspaceSettings.business_type || prefs?.data?.businessType || null,
          ).source,
          source: prefs?.data ? 'saved settings profile' : 'workspace profile',
        };

        setProfileDefaults(profileDefaultsNext);
        const profileNaics = profileDefaultsNext.naicsCodes.join(', ');
        setNaicsFilter(profileNaics);
        setUsingProfileDefaults(profileDefaultsNext.naicsCodes.length > 0 || profileDefaultsNext.agencies.length > 0 || profileDefaultsNext.states.length > 0);
        // searchContracts clears `loading` in its own finally.
        await searchContracts(profileNaics, '24', '', profileDefaultsNext);
      } catch (err) {
        console.error('Failed to load recompete defaults:', err);
        setError('Failed to load recompete dataset.');
        setLoading(false);
      }
    }

    loadProfileAndContracts();
    // FLASH-LOOP FIX (Eric 2026-08-04 "expiring contracts keeps flashing"): this is a load-ONCE
    // effect (when email becomes available). It must NOT depend on searchContracts — that callback
    // depends on `profileDefaults`, which THIS effect sets via setProfileDefaults, so including it
    // made the chain effect→setProfileDefaults→searchContracts recreated→effect re-runs→setLoading(true)
    // (skeleton)→…→infinite skeleton↔content flicker. The mount call passes `defaults` explicitly, so
    // the stale-closure searchContracts is fine here. Re-search on filter changes goes through
    // handleSearch, never this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email]);

  const handleSearch = () => {
    if (awardType === 'task') { fetchIdv(naicsFilter); return; }
    setUsingProfileDefaults(false);
    searchContracts(naicsFilter, monthsFilter, competitionFilter, null);
  };

  const useSavedProfile = () => {
    const profileNaics = profileDefaults?.naicsCodes.join(', ') || '';
    setNaicsFilter(profileNaics);
    setUsingProfileDefaults(true);
    searchContracts(profileNaics, monthsFilter, competitionFilter, profileDefaults);
  };

  const viewAllContracts = () => {
    setNaicsFilter('');
    setMonthsFilter('all');
    setCompetitionFilter('');
    setUsingProfileDefaults(false);
    // "View all" means ALL expiring contracts, including those ending within 3 months (monthsMin=0).
    setIncludeNearTerm(true);
    searchContracts('', 'all', '', null, undefined, true, true);
  };

  // "Show only these": list exactly the near-term window (monthsMin=0 & months=N), so the contracts the banner
  // counted are what is listed, even when later, higher-value vehicles would fill a Show-all page.
  const showNearTermOnly = () => {
    const months = String(nearTermMonths);
    setIncludeNearTerm(true);
    setMonthsFilter(months);
    const target = lastSubmitted ?? {
      naics: naicsFilter, months: monthsFilter, competition: competitionFilter,
      defaults: usingProfileDefaults ? profileDefaults : null, ask: undefined,
    };
    searchContracts(target.naics, months, target.competition, target.defaults, target.ask, true);
  };

  const toggleNearTerm = () => {
    const next = !includeNearTerm;
    setIncludeNearTerm(next);
    retainNearTermRef.current = true; // same search: keep the server's near-term count
    const target = lastSubmitted ?? {
      naics: naicsFilter,
      months: monthsFilter,
      competition: competitionFilter,
      defaults: usingProfileDefaults ? profileDefaults : null,
      ask: undefined,
    };
    searchContracts(
      target.naics,
      target.months,
      target.competition,
      target.defaults,
      target.ask,
      next,
    );
  };

  // ── Ask Mindy on this tab (OFF unless NEXT_PUBLIC_TAB_ASK=on) ────────────────────────────────
  // The question becomes THIS tab's filters and reloads THIS tab's list through /api/recompete; Clear
  // puts back exactly what was on screen before the first question (filters + rows), with no request.
  const tabAskOn = isTabAskEnabled();
  const [askSnapshot, setAskSnapshot] = useState<null | {
    naics: string; usingProfile: boolean; myStatesOnly: boolean; eligibleOnly: boolean;
    awardType: 'definitive' | 'task'; contracts: ExpiringContract[]; summary: ContractSummary | null;
    matchTotal: number | null; matchCapped: boolean; degraded: { servedAt: string | null } | null; error: string | null;
    includeNearTerm: boolean; nearTermExcluded: number | null | undefined; nearTermMonths: number;
    nearTermSig: string | null;
    lastSubmitted: typeof lastSubmitted;
  }>(null);

  const handleTabAsk = async (p: RecompetesAskParams): Promise<TabAskCount> => {
    if (!askSnapshot) {
      setAskSnapshot({
        naics: naicsFilter, usingProfile: usingProfileDefaults, myStatesOnly, eligibleOnly, awardType,
        contracts, summary, matchTotal, matchCapped, degraded, error,
        includeNearTerm, nearTermExcluded, nearTermMonths, nearTermSig: nearTermSigRef.current, lastSubmitted,
      });
    }
    // The answer is an expiring-contracts list, shown unnarrowed by the profile-only toggles (the
    // asked set-aside travels in the request itself).
    const ask = { state: p.state, eligibleFor: p.eligibleFor };
    setAwardType('definitive');
    setMyStatesOnly(false);
    setEligibleOnly(false);
    setUsingProfileDefaults(false);
    setNaicsFilter(p.naics);
    return searchContracts(p.naics, monthsFilter, competitionFilter, null, ask);
  };

  const clearTabAsk = () => {
    if (!askSnapshot) return;
    setNaicsFilter(askSnapshot.naics);
    setUsingProfileDefaults(askSnapshot.usingProfile);
    setMyStatesOnly(askSnapshot.myStatesOnly);
    setEligibleOnly(askSnapshot.eligibleOnly);
    setAwardType(askSnapshot.awardType);
    setContracts(askSnapshot.contracts);
    setSummary(askSnapshot.summary);
    setMatchTotal(askSnapshot.matchTotal);
    setMatchCapped(askSnapshot.matchCapped);
    setDegraded(askSnapshot.degraded);
    setError(askSnapshot.error);
    setIncludeNearTerm(askSnapshot.includeNearTerm);
    setNearTermExcluded(askSnapshot.nearTermExcluded);
    nearTermSigRef.current = askSnapshot.nearTermSig; // the restored count's own search, not the asked one
    setNearTermMonths(askSnapshot.nearTermMonths);
    setLastSubmitted(askSnapshot.lastSubmitted);
    setAskSnapshot(null);
  };

  const getCompetitionBadge = (level: string) => {
    switch (level) {
      case 'sole_source':
        return 'bg-green-500/20 text-green-400';
      case 'low':
        return 'bg-amber-500/20 text-amber-400';
      default:
        return 'bg-slate-500/20 text-muted';
    }
  };

  const getUrgencyBadge = (days: number): { bg: string; text: string; label: string; icon: LucideIcon | null } => {
    if (days <= 30) return { bg: 'bg-red-500/20 border-red-500/30', text: 'text-red-400', label: 'Urgent', icon: Flame };
    if (days <= 90) return { bg: 'bg-amber-500/20', text: 'text-amber-400', label: 'Soon', icon: Zap };
    if (days <= 180) return { bg: 'bg-blue-500/20', text: 'text-blue-400', label: '6 mo', icon: CalendarClock };
    return { bg: 'bg-slate-500/20', text: 'text-muted', label: `${Math.round(days / 30)} mo`, icon: null };
  };
  // "My states only" view. classifyLocation already tagged each row vs. the user's
  // hq/service states, so in-state = hq | service (the states you actually selected;
  // neighbor/outside/overseas/unknown are excluded). When off, show everything.
  const hasStateProfile = (profileDefaults?.states?.length || 0) > 0;
  const visibleContracts = useMemo(
    () => (myStatesOnly
      ? contracts.filter((c) => c.locationMatch === 'hq' || c.locationMatch === 'service')
      : contracts),
    [contracts, myStatesOnly],
  );
  // Keep the summary cards consistent with the filtered list.
  const visibleSummary = useMemo(() => {
    if (!summary) return null;
    if (!myStatesOnly) return summary;
    const totalValue = visibleContracts.reduce((s, c) => s + c.value, 0);
    return {
      ...summary,
      totalContracts: visibleContracts.length,
      totalValue,
      urgentContracts: visibleContracts.filter((c) => c.daysUntilExpiration > 0 && c.daysUntilExpiration <= 90).length,
    };
  }, [summary, myStatesOnly, visibleContracts]);
  // Client-side scope (my states / profile agencies or states) narrows the LIST in the browser; the server's near-term count is
  // over the request's filters only, so under that scope it is not the list's count and is never shown as one.
  // The page holds every match only when the server's total is known, not capped, and fits on it: only then is a
  // page-derived count a real count.
  const pageHoldsAllMatches = !matchCapped && matchTotal !== null && matchTotal <= contracts.length;
  const nearTermScopeMismatch = myStatesOnly
    || (usingProfileDefaults && ((profileDefaults?.agencies.length ?? 0) > 0 || (profileDefaults?.states.length ?? 0) > 0));

  // How many of the rendered (first 1,000) awards have already passed their end date — header breakdown.
  const endedCount = useMemo(
    () => splitByDue(visibleContracts.slice(0, 1000), (c) => contractEndDay(c.expirationDate)).closed.length,
    [visibleContracts],
  );
  const shownContractsCount = (myStatesOnly ? visibleContracts.length : summary?.totalContracts) || 0;

  // The honest count of what MATCHES the current filters server-side. Rendered "N+"
  // when the server's scan was capped, because then it's a floor and not a total.
  // This is deliberately NOT labelled "in database": it is scoped to the filters,
  // and the panel never sees a whole-corpus count (issue #301).
  const matchTotalLabel = matchTotal === null
    ? null
    : `${matchTotal.toLocaleString()}${matchCapped ? '+' : ''}`;
  // Only claim there's more to see when we know there is.
  const hasMoreThanShown = matchTotal !== null && (matchCapped || matchTotal > shownContractsCount);

  if (loading) {
    return <MindyLoader title="Loading expiring contracts" steps={["Contracts ending soon", "Current holders", "Contract values"]} />;
  }

  return (
    <div className="p-6 space-y-6">
      <StaleDataBanner
        degraded={!!degraded}
        servedAt={degraded?.servedAt}
        onRetry={() => searchContracts(naicsFilter, monthsFilter, competitionFilter)}
      />
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white">Expiring Contracts</h1>
          <p className="text-muted mt-1">
            Existing awards ending soon that may be rebid. Use this to spot recompete targets before the next solicitation.
          </p>
          {profileDefaults && (
            <ProfileChips
              usingProfile={usingProfileDefaults}
              naicsCodes={profileDefaults.naicsCodes}
              agencyCount={profileDefaults.agencies.length}
              states={profileDefaults.states}
            />
          )}
        </div>
        {profileDefaults && <UseSavedProfileButton onClick={useSavedProfile} disabled={searching} />}
      </div>

      {tabAskOn && (
        <TabAskBox adapter={recompetesAskAdapter} onAsk={handleTabAsk} onClear={clearTabAsk} />
      )}

      {/* Summary Cards — reflect the ACTIVE view (Eric: was stuck on the 804
          expiring numbers when switched to Subcontracting). */}
      {awardType === 'definitive' && visibleSummary && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-white">{visibleSummary.totalContracts}</div>
            <div className="text-xs text-faint">{myStatesOnly ? 'In Your States' : usingProfileDefaults ? 'Profile Matches' : 'Expiring Awards Shown'}</div>
            {/* Scoped to the CURRENT filters — this said "N total in database" off a
                stale 9,450-row static file while the table held ~129k rows (#301).
                The panel never loads the whole corpus, so it must not quote a
                corpus-wide number it doesn't have. */}
            {matchTotalLabel && (
              <div className="text-[11px] text-slate-600 mt-1">of {matchTotalLabel} matching these filters</div>
            )}
          </div>
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-emerald-400">{formatCurrency(visibleSummary.totalValue)}</div>
            <div className="text-xs text-faint">Potential Rebid Value</div>
          </div>
          {/* Was "Sole Source" — always 0 (static data has no competition_type).
              Replaced with average rebid value, which the dataset DOES carry. */}
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-green-400">{formatCurrency(visibleSummary.totalContracts ? visibleSummary.totalValue / visibleSummary.totalContracts : 0)}</div>
            <div className="text-xs text-faint">Avg Rebid Value</div>
            <div className="text-[11px] text-slate-600 mt-1">Per expiring award</div>
          </div>
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-red-400" data-testid="ending-soon-count">
              {nearTermExcluded !== undefined
                // The server's count for this search (also after Show all), in award records; never a page-derived 0.
                ? (nearTermExcluded === null || nearTermScopeMismatch ? '—' : nearTermExcluded.toLocaleString())
                : pageHoldsAllMatches
                ? visibleSummary.urgentContracts
                : '—'}
            </div>
            <div className="text-xs text-faint">Ending Soon</div>
            <div className="text-[11px] text-faint mt-1">
              {!includeNearTerm && nearTermExcluded !== undefined
                ? (nearTermExcluded === null
                  ? `Within ${nearTermMonths} months (count unavailable)`
                  : nearTermScopeMismatch
                  ? `Within ${nearTermMonths} months (hidden; no count for this filter)`
                  : `Within ${nearTermMonths} months (hidden by default; award records)`)
                : includeNearTerm && nearTermExcluded !== undefined
                ? (nearTermExcluded === null
                  ? `Within ${nearTermMonths} months (count unavailable)`
                  : nearTermScopeMismatch
                  ? `Within ${nearTermMonths} months (no count for this filter)`
                  : `Within ${nearTermMonths} months (all results; award records)`)
                : pageHoldsAllMatches
                ? 'Within 90 days'
                : 'Within 90 days (not all results are on this page)'}
            </div>
          </div>
        </div>
      )}
      {/* Subcontracting view gets its OWN summary so the count reflects reality. */}
      {awardType === 'task' && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-white">{idvLoading ? '…' : idvContracts.length.toLocaleString()}</div>
            <div className="text-xs text-faint">Subcontracting Targets</div>
            <div className="text-[11px] text-slate-600 mt-1">Primes winning task orders</div>
          </div>
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-emerald-400">{formatCurrency(idvContracts.reduce((s, c) => s + (c.awardAmount || 0), 0))}</div>
            <div className="text-xs text-faint">Combined Task-Order $</div>
          </div>
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-blue-400">{idvContracts.filter(c => c.locationMatch === 'hq' || c.locationMatch === 'service' || c.locationMatch === 'neighbor').length}</div>
            <div className="text-xs text-faint">In or near your area</div>
          </div>
          <div className="bg-ground border border-surface rounded-xl p-4">
            <div className="text-2xl font-bold text-amber-400">{new Set(idvContracts.map(c => c.recipientName)).size}</div>
            <div className="text-xs text-faint">Distinct primes</div>
          </div>
        </div>
      )}

      {/* Search Form — the shared Opportunities filter card (src/components/app/filters/FilterCard),
          the same card, fields and actions as Upcoming buys. */}
      <div data-tip="recompetes-filters">
      <FilterCard name="recompetes" title="Explore Expiring Contracts">
        {/* Two views (Eric: IDVs already show in Expiring tagged "IDIQ" — drop
            that toggle as redundant. Keep Task Orders = who's winning the work →
            who to chase for SUBCONTRACTING). */}
        <div className="flex flex-wrap items-center gap-2 mb-4">
          <FilterSegmented
            ariaLabel="Expiring contracts view"
            value={awardType}
            onChange={(v) => switchAwardType(v)}
            options={[
              { value: 'definitive', label: 'Expiring contracts', title: 'Awards ending soon — recompete targets (incumbents, expiry, track)' },
              { value: 'task', label: 'Subcontracting (task orders)', title: 'Who is winning task orders now — your subcontracting targets' },
            ] as const}
          />
          <span className="text-[11px] text-faint">
            {awardType === 'definitive' ? 'Definitive contracts ending soon' : 'Primes winning task orders — approach them to sub'}
          </span>
        </div>

        <FilterGrid dataTip="recompetes-filters">
          <FilterField label="NAICS Code(s)">
            <NaicsAutocompleteInput
              value={naicsFilter}
              onChange={setNaicsFilter}
              placeholder="541512, 236, 238"
              className={FILTER_INPUT_CLASS}
            />
          </FilterField>
          <FilterField label="Expiring Within">
            <FilterSelect value={monthsFilter} onChange={(e) => setMonthsFilter(e.target.value)}>
              <option value="all">All Dates</option>
              <option value="3">3 Months</option>
              <option value="6">6 Months</option>
              <option value="12">12 Months</option>
              <option value="18">18 Months</option>
              <option value="24">24 Months</option>
            </FilterSelect>
          </FilterField>
          {/* Competition filter hidden: the static recompete dataset carries no
              number-of-offers / competition_type, so this would always return 0
              (it hardcoded competitionLevel:'full'). Re-enable when the view is
              sourced from /api/recompete, which has the real competition data. */}
          <FilterSubmit onClick={handleSearch} disabled={searching}>
            {searching ? 'Searching...' : 'Search'}
          </FilterSubmit>
        </FilterGrid>
        {awardType === 'definitive' && hasStateProfile && (
          <FilterCheckbox
            checked={myStatesOnly}
            onChange={setMyStatesOnly}
            label="My states only"
            hint={<>{profileDefaults?.states?.join(', ')} — hides out-of-area &amp; overseas work</>}
          />
        )}
        {/* Eligibility toggle — only shown when the user actually has certs on
            file, so it never appears as a control that does nothing. OFF by
            default: certs ADD lanes, and unrestricted work is still winnable. */}
        {awardType === 'definitive' && (profileDefaults?.eligibleSetAsides?.length ?? 0) > 0 && (
          <FilterCheckbox
            checked={eligibleOnly}
            onChange={setEligibleOnly}
            label="Set-asides I qualify for"
            hint={<>{profileDefaults?.eligibleSetAsides?.join(', ')} — plus unrestricted &amp; unknown work</>}
          />
        )}
        {/* Lanes came from the single onboarding business_type, not maintained
            certs. Nudge to confirm — a firm holding 8(a) AND WOSB only gets one
            of them from that field. */}
        {awardType === 'definitive' && profileDefaults?.eligibilitySource === 'business_type' && (
          <p className="mb-3 text-xs text-faint">
            Based on the certification you gave at signup. Hold more than one?{' '}
            <a href="/app?panel=vault&section=identity" className="text-amber-400 underline hover:text-amber-300">
              Add them in your Vault
            </a>{' '}
            so nothing reserved for you gets filtered out.
          </p>
        )}
        {/* Nothing on file at all — the toggle cannot render, so tell them what
            they are missing rather than showing an empty space. */}
        {awardType === 'definitive' && profileDefaults?.eligibilitySource === 'none' && (
          <p className="mb-3 text-xs text-faint">
            Set-aside work is reserved for certified firms.{' '}
            <a href="/app?panel=vault&section=identity" className="text-amber-400 underline hover:text-amber-300">
              Add your certifications
            </a>{' '}
            to filter this list to what you can actually win.
          </p>
        )}
        {awardType === 'definitive' && usingProfileDefaults && hasMoreThanShown && (
          <div className="mb-4 rounded-lg border border-hairline bg-ground-deep/50 p-3 text-sm text-muted">
            Showing {shownContractsCount.toLocaleString()} of {matchTotalLabel} expiring awards{myStatesOnly ? ' in your states' : ' matching your saved profile'}.
            <button
              type="button"
              onClick={viewAllContracts}
              className="ml-2 font-medium text-amber-400 hover:text-amber-300"
            >
              View all
            </button>
          </div>
        )}
        <FilterActions>
          <FilterLinkButton onClick={viewAllContracts} disabled={searching}>
            View All Expiring Contracts →
          </FilterLinkButton>
          <FilterNote>
            {usingProfileDefaults
              ? 'Using saved profile NAICS'
              : 'Defaults come from settings. Change fields here only to explore a different slice.'}
          </FilterNote>
        </FilterActions>
      </FilterCard>
      </div>

      {/* Error */}
      {error && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 text-red-400">
          {error}
        </div>
      )}

      {/* Task orders = subcontracting targets (USASpending). Stays in-app per
          Eric: no external links; show $ with formatMindyCurrency (B/M/commas). */}
      {awardType === 'task' && (
        <div className="bg-ground border border-surface rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-surface flex items-center justify-between">
            <h3 className="text-sm font-semibold text-muted uppercase tracking-wider">
              {idvLoading ? 'Loading…' : `${idvContracts.length.toLocaleString()} Subcontracting Targets`}
            </h3>
            <span className="text-[11px] text-faint">Primes winning task orders — approach to sub</span>
          </div>
          {/* Mirrors the Expiring row format (Eric: copy that — it's distinct +
              useful). Project + location prominent, prime clickable, area badge. */}
          <div className="divide-y divide-slate-800">
            {idvContracts.map((c) => {
              const inArea = c.locationMatch === 'hq' || c.locationMatch === 'service' || c.locationMatch === 'neighbor';
              return (
                <div key={c.awardId} className={`p-5 hover:bg-surface/50 transition-colors ${inArea ? 'bg-emerald-500/5' : ''}`}>
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      {/* Badges */}
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded text-xs font-medium bg-amber-500/20 text-amber-300">Task order</span>
                        {c.naicsCode && <span className="px-2 py-0.5 rounded text-xs font-medium bg-input text-ink-soft">NAICS {c.naicsCode}</span>}
                        {c.pscCode && <span className="px-2 py-0.5 rounded text-xs font-medium bg-input text-ink-soft">PSC {c.pscCode}</span>}
                      </div>

                      {/* PROJECT (description) — the "what project" Eric wanted up front */}
                      <h4 className="text-white font-medium line-clamp-2 mb-1">
                        {c.description || `${c.recipientName} — task order`}
                      </h4>

                      {/* Agency */}
                      <p className="text-muted text-sm mb-1">
                        {c.agency}{c.subAgency && c.subAgency !== c.agency && <span className="text-faint"> • {c.subAgency}</span>}
                      </p>

                      {/* Prime = the subcontracting contact. These task-order
                          winners often AREN'T in the cached contractor DB (Eric:
                          ContractorLink → "Contractor not found"). We have the
                          REAL award though — link the name to its USASpending
                          award page, which has the full company detail. Same
                          resolution as the #19 teaming fix: don't open the empty
                          cached drawer for entities not in the DB. */}
                      <div className="flex items-center gap-1.5 mb-2">
                        <span className="text-xs text-muted">Prime (sub to them):</span>
                        {c.usaSpendingUrl ? (
                          <a href={c.usaSpendingUrl} target="_blank" rel="noreferrer" className="text-xs font-medium text-purple-300 hover:text-purple-200 underline decoration-dotted">
                            {c.recipientName} ↗
                          </a>
                        ) : (
                          <span className="text-xs font-medium text-slate-200">{c.recipientName}</span>
                        )}
                        {/* Unified save (#40) — pin this prime as a subcontracting
                            contact under the agency. */}
                        <SaveContactButton
                          email={email}
                          size="xs"
                          contact={{
                            full_name: c.recipientName,
                            organization: c.recipientName,
                            agency: c.subAgency || c.agency,
                            office: c.agency,
                            source: 'task_order',
                            source_record_id: c.awardId,
                          }}
                        />
                      </div>

                      {/* WHERE — project location + "in your area" badge (the tribe-story trigger) */}
                      <div className="flex items-center gap-2 flex-wrap text-xs text-faint mt-0.5">
                        <span className="inline-flex items-center gap-1"><MapPin className="h-3 w-3 shrink-0 text-faint" strokeWidth={2} /> {c.popState || 'Location not specified'}</span>
                        {inArea && (
                          <span title={MATCH_META[c.locationMatch!].hint} className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            c.locationMatch === 'hq' ? 'bg-emerald-500/20 text-emerald-300'
                            : c.locationMatch === 'service' ? 'bg-blue-500/20 text-blue-300'
                            : 'bg-amber-500/20 text-amber-300'}`}>
                            {MATCH_META[c.locationMatch!].label}
                          </span>
                        )}
                      </div>

                      {/* Award drill-down toggle (#51) — the full Contract Summary. */}
                      <button
                        type="button"
                        onClick={() => {
                          const willOpen = drillAwardId !== c.awardId;
                          setDrillAwardId(willOpen ? c.awardId : null);
                          if (willOpen) loadAwardDetail(c);
                        }}
                        className="mt-1.5 text-xs text-purple-300 hover:text-purple-200 transition-colors"
                      >
                        {drillAwardId === c.awardId ? '▼ Hide award detail' : '▸ Award detail (ceiling, vehicle, dates)'}
                      </button>
                    </div>

                    {/* Value & period */}
                    <div className="text-right shrink-0 min-w-[150px] flex flex-col items-end">
                      <div className="text-lg font-bold text-emerald-400">{formatCurrency(c.awardAmount)}</div>
                      <div className="text-xs text-faint">Task-order value</div>
                      {c.endDate && <div className="text-sm font-medium text-white mt-2">Ends {formatDate(c.endDate)}</div>}
                      <div className="text-[10px] text-slate-600 mt-1">UEI {c.recipientUei || '—'}</div>
                      <div className="mt-3 flex flex-col items-end gap-1">
                        <div className="text-[11px] uppercase tracking-wider text-slate-600">Add to My Pursuits</div>
                        <SaveToPipelineButton
                          opportunity={{
                            title: c.description || `${c.recipientName} — subcontracting target`,
                            noticeId: c.awardId,
                            solicitationNumber: c.awardId,
                            agency: c.agency,
                            naicsCode: c.naicsCode || undefined,
                            valueEstimate: formatCurrency(c.awardAmount),
                            source: 'mi_beta_subcontracting',
                          }}
                          email={email || ''}
                          variant="small"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Award detail drawer (#51) — the real Contract Summary:
                      obligated→ceiling, parent vehicle, period of performance,
                      recipient detail. Grounds the subcontracting decision. */}
                  {drillAwardId === c.awardId && (() => {
                    const key = c.generatedId || c.awardId;
                    const det = drillDetail[key];
                    if (det === 'loading' || !det) return <div className="mt-3 rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint">Loading award detail from USASpending…</div>;
                    if (det === 'choose') return <AwardDetailDrawer piid={key} email={email} className="mt-3" fallbackUrl={c.usaSpendingUrl} />;
                    if (det === 'error') return <div className="mt-3 rounded-lg border border-hairline bg-ground-deep/50 p-3 text-xs text-faint">Couldn’t load the award detail. <a href={c.usaSpendingUrl} target="_blank" rel="noreferrer" className="text-purple-300">View on USASpending ↗</a></div>;
                    const d = det as AwardDetail;
                    return (
                      <div className="mt-3 rounded-lg border border-purple-800 bg-purple-950 p-4">
                        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-faint">Obligated → Ceiling</div>
                            <div className="text-sm font-semibold text-emerald-300">{formatReportedAmount(d.obligated)} → {formatAwardCeiling(d.ceiling, d.ceilingSource)}</div>
                            <div className="text-[10px] text-slate-600">the real prize size</div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-faint">Parent vehicle (IDV)</div>
                            <div className="text-sm font-medium text-white truncate">{d.parentIdvPiid || d.parentIdvId || '—'}</div>
                            <div className="text-[10px] text-slate-600">{d.parentIdvId ? 'get on this to compete' : 'standalone award'}</div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-faint">Period of performance</div>
                            <div className="text-sm font-medium text-white">{d.popStart ? formatDate(d.popStart) : '?'} → {d.popPotentialEnd ? formatDate(d.popPotentialEnd) : (d.popEnd ? formatDate(d.popEnd) : '?')}</div>
                            <div className="text-[10px] text-slate-600">recompete window</div>
                          </div>
                          <div>
                            <div className="text-[10px] uppercase tracking-wider text-faint">Incumbent</div>
                            <div className="text-sm font-medium text-white truncate">{[d.recipientCity, d.recipientState].filter(Boolean).join(', ') || '—'}</div>
                            <div className="text-[10px] text-slate-600">{d.recipientCongressionalDistrict ? `CD ${d.recipientState}-${d.recipientCongressionalDistrict}` : ''}{d.fundingAccount ? ` · ${d.fundingAccount.slice(0, 22)}` : ''}</div>
                          </div>
                        </div>
                        <AwardDataSourceNote detail={d} />
                        {(d.naicsDescription || d.pscDescription) && (
                          <div className="mt-2 text-[11px] text-faint">
                            {d.naicsDescription && <span>NAICS: {d.naicsDescription}</span>}
                            {d.naicsDescription && d.pscDescription && <span className="text-slate-700"> · </span>}
                            {d.pscDescription && <span>PSC: {d.pscDescription}</span>}
                          </div>
                        )}
                        <a href={d.usaSpendingUrl} target="_blank" rel="noreferrer" className="mt-2 inline-block text-[11px] text-purple-300 hover:text-purple-200">Full Contract Summary on USASpending ↗</a>
                      </div>
                    );
                  })()}
                </div>
              );
            })}
            {!idvLoading && idvContracts.length === 0 && (
              <div className="px-5 py-6 text-center text-sm text-faint">No task orders for this NAICS. Try a NAICS in the search above.</div>
            )}
          </div>
        </div>
      )}

      {/* Near-term default banner (#2305 / #3045): matches get_expiring_contracts and alerts */}
      {awardType === 'definitive' && !includeNearTerm && nearTermExcluded !== undefined && (nearTermExcluded === null || nearTermExcluded > 0) && (
        <div
          data-testid="near-term-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-ground px-4 py-3 text-sm text-muted"
        >
          <span>
            {nearTermExcluded === null
              ? `Ending within ${nearTermMonths} months: count unavailable`
              : nearTermScopeMismatch
              // The list is narrowed in the browser (my states / profile agencies) but the server count is not: never
              // show a number for a different filter than the list. Say they are hidden; Show all reveals them.
              ? `Contracts ending within ${nearTermMonths} months are hidden (no count for this filter)`
              // Unit is AWARD RECORDS: the cards group awards by vehicle, so one IDIQ with many awardees is one card.
              : `${nearTermExcluded.toLocaleString()} award record${nearTermExcluded === 1 ? '' : 's'} ending within ${nearTermMonths} months (cards group awards by vehicle)`}
            {' · '}
            <button
              type="button"
              data-testid="near-term-toggle"
              onClick={toggleNearTerm}
              disabled={searching}
              className="font-medium text-amber-400 hover:text-amber-300 underline underline-offset-2 disabled:opacity-50"
            >
              Show all
            </button>
            {' · '}
            <button
              type="button"
              data-testid="near-term-only"
              onClick={showNearTermOnly}
              disabled={searching}
              className="font-medium text-amber-400 hover:text-amber-300 underline underline-offset-2 disabled:opacity-50"
            >
              Show only these
            </button>
          </span>
        </div>
      )}
      {awardType === 'definitive' && includeNearTerm && (
        <div
          data-testid="near-term-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-hairline bg-ground px-4 py-3 text-sm text-muted"
        >
          <span>
            Showing all dates (including within {nearTermMonths} months)
            {' · '}
            <button
              type="button"
              data-testid="near-term-toggle"
              onClick={toggleNearTerm}
              disabled={searching}
              className="font-medium text-amber-400 hover:text-amber-300 underline underline-offset-2 disabled:opacity-50"
            >
              Hide &lt;{nearTermMonths} months
            </button>
          </span>
        </div>
      )}

      {/* Contract List */}
      {awardType === 'definitive' && contracts.length > 0 && (
        <div className="bg-ground border border-surface rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-surface">
            <h3 className="text-sm font-semibold text-muted uppercase tracking-wider">
              {visibleContracts.length.toLocaleString()} Expiring Awards{myStatesOnly ? ' · in your states' : ''}
              {endedCount > 0 && (
                <span className="ml-2 normal-case tracking-normal font-normal text-faint">
                  · {(Math.min(visibleContracts.length, 1000) - endedCount).toLocaleString()} still running · {endedCount.toLocaleString()} ended{visibleContracts.length > 1000 ? ' in the first 1,000' : ''}
                </span>
              )}
              {searching && <span className="ml-2 normal-case text-faint animate-pulse">updating…</span>}
            </h3>
          </div>
          {myStatesOnly && visibleContracts.length === 0 ? (
            <div className="px-5 py-8 text-center text-sm text-faint">
              No expiring awards with a place of performance in {profileDefaults?.states?.join(', ')}.
              <button type="button" onClick={() => setMyStatesOnly(false)} className="ml-1 font-medium text-purple-300 hover:text-purple-200">
                Show all areas
              </button>
            </div>
          ) : (
          (() => {
          // A contract whose current end date has already passed moves to a collapsed list
          // (owner, 2026-12-03). The end date is a calendar day: it still counts as ahead all that day.
          const capped = visibleContracts.slice(0, 1000);
          const { upcoming: aheadContracts, closed: endedContracts } = splitByDue(capped, (c) => contractEndDay(c.expirationDate));
          const renderContract = (contract: ExpiringContract) => {
              const urgency = getUrgencyBadge(contract.daysUntilExpiration);
              const isExpanded = expandedContracts.has(contract.piid);

              return (
                // Whole card is the click target (Eric: "the box isn't clickable,
                // only the words"). Interactive children (incumbent link, Track,
                // the Details button) stopPropagation so they still act on their own.
                <div
                  key={contract.piid}
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  onClick={() => toggleExpandedContract(contract.piid)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleExpandedContract(contract.piid); }
                  }}
                  className={`cursor-pointer p-5 transition-colors hover:bg-surface/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500/60 ${contract.daysUntilExpiration <= 90 ? 'bg-red-500/5' : ''}`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      {/* Badges */}
                      <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${urgency.bg} ${urgency.text}`}>
                          {urgency.icon && <urgency.icon className="h-3 w-3 shrink-0" strokeWidth={2} />}
                          {urgency.label}
                        </span>
                        <span className={`px-2 py-0.5 rounded text-xs font-medium ${getCompetitionBadge(contract.competitionLevel)}`}>
                          {contract.competitionLevel === 'sole_source' ? 'Sole Source' :
                           contract.competitionLevel === 'low' ? `${contract.bidsReceived} bids` : contract.competitionType}
                        </span>
                        {contract.naics && (
                          <span className="px-2 py-0.5 rounded text-xs font-medium bg-input text-ink-soft">
                            NAICS {contract.naics}
                          </span>
                        )}
                        {/* Real buyer work-words for this code (naics_vocabulary) —
                            what the NAICS actually means in agency award text. */}
                        {(contract.vocab || []).slice(0, 3).map((w) => (
                          <span key={w} className="px-2 py-0.5 rounded text-xs font-medium bg-navy/40 text-ink-soft/80">
                            {w}
                          </span>
                        ))}
                      </div>

                      {/* Title — the whole card toggles now, so this is just the
                          visual affordance (no nested button inside a clickable card). */}
                      <div data-tip="recompetes-result" className="group mb-1 flex w-full items-start gap-2">
                        <h4 className="text-white font-medium line-clamp-2 group-hover:text-purple-200">
                          {contract.title || 'Contract'}
                        </h4>
                        <span className="mt-0.5 shrink-0 text-xs font-medium text-purple-300 group-hover:text-purple-200">
                          {isExpanded ? 'Hide details ▲' : 'Details ▼'}
                        </span>
                      </div>

                      {/* Agency + decoded contracting office (DoDAAC, DoD only) */}
                      <p className="text-muted text-sm mb-1">
                        {contract.agency}
                        {contract.subAgency && <span className="text-faint"> • {contract.subAgency}</span>}
                        {formatDodaacOffice(contract.piid || null, dodaacNames) && (
                          <span className="inline-flex items-center gap-1 text-emerald-400/80"> • <Landmark className="h-3 w-3 shrink-0" strokeWidth={2} /> {formatDodaacOffice(contract.piid || null, dodaacNames)}</span>
                        )}
                      </p>

                      {/* Incumbent — clickable to open YoY award history */}
                      {contract.incumbent?.name && (
                        <div className="flex items-center gap-1.5 mb-2" onClick={(e) => e.stopPropagation()}>
                          <span className="text-xs text-muted">
                            {contract.isMultiAward ? 'Lead incumbent:' : 'Incumbent:'}
                          </span>
                          <ContractorLink
                            name={contract.incumbent.name}
                            email={email}
                            variant="inline"
                            className="text-xs font-medium"
                          >
                            {contract.incumbent.name}
                          </ContractorLink>
                        </div>
                      )}

                      {/* Multiple-award IDIQ rollup: one card = one vehicle, with
                          its other awardees listed (Eric, Jun 25 — 5 winners = 1
                          vehicle, not 5 recompetes). */}
                      {contract.isMultiAward && (contract.awardeeCount || 0) > 1 && (
                        <div className="mb-2 rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-2.5 py-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-200">
                            <Building2 className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
                            <span>Multiple-award IDIQ · {contract.awardeeCount} awardees</span>
                          </div>
                          {contract.awardees && contract.awardees.length > 0 && (
                            <div className="mt-1.5 flex flex-wrap gap-1">
                              {contract.awardees.slice(0, 12).map((name) => (
                                <span key={name} className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-ink-soft">
                                  {name}
                                </span>
                              ))}
                              {contract.awardees.length > 12 && (
                                <span className="px-1 py-0.5 text-[11px] text-faint">+{contract.awardees.length - 12} more</span>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Location — always shown, with a match badge vs. the
                          user's service area so geography is visible, not a
                          silent filter. */}
                      <div className="flex items-center gap-2 flex-wrap text-xs text-faint mt-0.5">
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="h-3 w-3 shrink-0 text-faint" strokeWidth={2} /> {contract.location?.state
                            ? `${contract.location.city ? `${contract.location.city}, ` : ''}${contract.location.state}${contract.location.zip ? ` ${contract.location.zip}` : ''}`
                            : 'Location not specified'}
                        </span>
                        {contract.locationMatch && contract.locationMatch !== 'unknown' && (
                          <span
                            title={MATCH_META[contract.locationMatch].hint}
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              contract.locationMatch === 'hq' ? 'bg-emerald-500/20 text-emerald-300'
                              : contract.locationMatch === 'service' ? 'bg-blue-500/20 text-blue-300'
                              : contract.locationMatch === 'neighbor' ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-slate-600/40 text-muted'
                            }`}
                          >
                            {MATCH_META[contract.locationMatch].label}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Value & Dates — headline ceiling, then spent-to-date and the
                        FULL term (start → expiry) so you can judge how much of the
                        contract the incumbent has actually used and for how long. */}
                    <div className="text-right shrink-0 min-w-[168px] flex flex-col items-end">
                      <div className="text-lg font-bold text-emerald-400">{formatCurrency(contract.potentialValue || contract.value)}</div>
                      <div className="text-xs text-faint">Contract ceiling</div>
                      {/* Spent-to-date: only show when we have a real, distinct obligated figure. */}
                      {contract.obligated > 0 && contract.potentialValue > 0 && contract.obligated < contract.potentialValue && (
                        <div className="mt-1 text-xs text-muted">
                          <span className="text-slate-200 font-medium">{formatCurrency(contract.obligated)}</span> spent
                          <span className="text-slate-600"> · {Math.round((contract.obligated / contract.potentialValue) * 100)}% used</span>
                        </div>
                      )}
                      <div className="mt-2 text-sm font-medium text-white">
                        {contract.startDate ? (
                          <>Started {formatDate(contract.startDate)}</>
                        ) : (
                          <span className="text-faint">Start date —</span>
                        )}
                      </div>
                      {/* The current period's end, not the re-bid date (a reader took "Expires" for it). */}
                      <div className="text-sm font-medium text-white" data-testid="recompete-current-end">
                        {CURRENT_END_LABEL} {formatDate(contract.expirationDate)}
                      </div>
                      <div className="text-[11px] text-faint max-w-[220px]" data-testid="recompete-current-end-note">
                        {CURRENT_END_NOTE}
                      </div>
                      {/* Follow-on timing (recompete-timing.ts, T6 benchmark on 82 hand-confirmed recompetes): the end date
                          inside 90 days, a window beyond it. From the end date and today only. */}
                      {(() => {
                        const timing = recompeteTiming(contract.expirationDate || null);
                        if (!timing || !timing.short) return null;
                        return (
                          <div className="mt-1 max-w-[220px]" data-testid="recompete-follow-on-timing">
                            <div className="text-sm font-medium text-white">Follow-on likely: {timing.short}</div>
                            <div className="text-[11px] text-faint">{timing.note} {timing.basis}</div>
                          </div>
                        );
                      })()}
                      {/* Recompete outcome (follow-on-outcome.ts): kept / lost from a VERIFIED link only, shown only when
                          known. This list holds contracts still running, so an unknown outcome shows nothing (never
                          "not recompeted"). */}
                      {contract.followOnOutcome && contract.followOnOutcome.status !== 'unknown' && (
                        <div className="mt-1 max-w-[220px] text-sm font-medium text-white" data-testid="recompete-follow-on-outcome">
                          {contract.followOnOutcome.label}
                        </div>
                      )}
                      <div className={`text-xs mt-1 ${urgency.text}`}>
                        {contract.daysUntilExpiration} days left
                      </div>
                      <div data-tip="recompetes-track" className="mt-3 flex flex-col items-end gap-1" onClick={(e) => e.stopPropagation()}>
                        <div className="text-[11px] uppercase tracking-wider text-slate-600">Add to My Pursuits</div>
                        <SaveToPipelineButton
                          opportunity={{
                            title: contract.title || `${contract.incumbent?.name || 'Incumbent'} recompete`,
                            noticeId: contract.piid,
                            solicitationNumber: contract.piid,
                            agency: contract.agency,
                            naicsCode: contract.naics || undefined,
                            deadline: contract.expirationDate || undefined,
                            valueEstimate: formatCurrency(contract.potentialValue || contract.value),
                            source: 'mi_beta_expiring_contracts',
                          }}
                          email={email || ''}
                          variant="small"
                        />
                        {(() => {
                          const mapHref = mapLinkForRecompete(contract.contractId);
                          return mapHref ? (
                            <a href={mapHref} className="text-[11px] text-purple-300 hover:text-purple-200">
                              Open on the map →
                            </a>
                          ) : null;
                        })()}
                      </div>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="mt-5 rounded-xl border border-hairline bg-ground-deep/50 p-4" onClick={(e) => e.stopPropagation()}>
                      <div className="grid gap-4 lg:grid-cols-[1.4fr_1fr]">
                        <div>
                          <h5 className="text-sm font-semibold text-white">Overview</h5>
                          <p className="mt-2 text-sm leading-6 text-ink-soft">
                            {getRecompeteOverview(contract)}
                          </p>
                          {/* Live Contract Summary (#53) — the real obligated→
                              ceiling, parent vehicle, period of performance, and
                              incumbent location, resolved from the PIID. */}
                          {contract.piid && (
                            <AwardDetailDrawer
                              piid={contract.piid}
                              fallbackUrl={`https://www.usaspending.gov/keyword_search/${encodeURIComponent(contract.piid)}`}
                              email={email}
                              className="mt-3"
                            />
                          )}
                          <RecompeteSowMatch
                            piid={contract.piid}
                            naics={contract.naics}
                            agency={[contract.agency, contract.subAgency].filter(Boolean).join(' ')}
                            description={contract.title}
                            email={email}
                            className="mt-3"
                          />
                          <div className="mt-4 flex flex-wrap gap-2">
                            {contract.piid && (
                              <span className="rounded bg-surface px-2 py-1 text-xs text-ink-soft">
                                Award {contract.piid}
                              </span>
                            )}
                            {contract.incumbent?.uei && (
                              <span className="rounded bg-surface px-2 py-1 text-xs text-ink-soft">
                                UEI {contract.incumbent.uei}
                              </span>
                            )}
                            {contract.naics && (
                              <span className="rounded bg-surface px-2 py-1 text-xs text-ink-soft">
                                NAICS {contract.naics}
                              </span>
                            )}
                            {contract.location?.state && (
                              <span className="rounded bg-surface px-2 py-1 text-xs text-ink-soft">
                                {contract.location.city ? `${contract.location.city}, ` : ''}{contract.location.state}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="rounded-lg border border-surface bg-ground p-4">
                          <h5 className="text-sm font-semibold text-white">Capture Notes</h5>
                          <dl className="mt-3 space-y-3 text-sm">
                            <div className="flex justify-between gap-3">
                              <dt className="text-faint">Incumbent</dt>
                              <dd className="text-right">
                                {contract.incumbent?.name ? (
                                  <ContractorLink
                                    name={contract.incumbent.name}
                                    email={email}
                                    variant="inline"
                                    className="text-slate-200"
                                  >
                                    {contract.incumbent.name}
                                  </ContractorLink>
                                ) : (
                                  <span className="text-slate-200">Unknown</span>
                                )}
                              </dd>
                            </div>
                            <div className="flex justify-between gap-3">
                              <dt className="text-faint">Potential value</dt>
                              <dd className="text-right text-emerald-300">{formatCurrency(contract.potentialValue || contract.value)}</dd>
                            </div>
                            <div className="flex justify-between gap-3">
                              <dt className="text-faint">Competition</dt>
                              <dd className="text-right text-slate-200">{contract.competitionType || 'Unknown'}</dd>
                            </div>
                            <div className="flex justify-between gap-3">
                              <dt className="text-faint">Offers</dt>
                              <dd className="text-right text-slate-200">{contract.bidsReceived ?? 'Not reported'}</dd>
                            </div>
                            <div className="flex justify-between gap-3">
                              <dt className="text-faint">{CURRENT_END_LABEL}</dt>
                              <dd className="text-right text-slate-200">{formatDate(contract.expirationDate)}</dd>
                            </div>
                          </dl>
                        </div>
                      </div>

                      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-surface pt-4">
                        <SaveToPipelineButton
                          opportunity={{
                            title: contract.title || `${contract.incumbent?.name || 'Incumbent'} recompete`,
                            noticeId: contract.piid,
                            solicitationNumber: contract.piid,
                            agency: contract.agency,
                            naicsCode: contract.naics || undefined,
                            deadline: contract.expirationDate || undefined,
                            valueEstimate: formatCurrency(contract.potentialValue || contract.value),
                            source: 'mi_beta_expiring_contracts',
                          }}
                          email={email || ''}
                        />
                        <span className="text-xs text-faint">
                          After tracking, open My Pursuits to move it from Tracking to Pursuing, Bidding, Submitted, Won, or Lost.
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
          };
          return (
          <>
          <div className="divide-y divide-slate-800">
            {aheadContracts.map(renderContract)}
            {aheadContracts.length === 0 && (
              <div className="px-5 py-6 text-center text-sm text-faint">Every award shown here has already passed its end date.</div>
            )}
            {visibleContracts.length > 1000 && (
              <div className="p-5 text-center text-sm text-muted">
                Showing first 1,000 by value. Narrow the filters or open the full tool for export.
              </div>
            )}
          </div>
          <ClosedSection
            count={endedContracts.length}
            label="Ended — past the end date"
            className="mx-5 mb-4"
            bodyClassName="mt-2 divide-y divide-surface"
          >
            {endedContracts.map(renderContract)}
          </ClosedSection>
          </>
          );
          })()
          )}
        </div>
      )}

      {/* Fetching a new filter set from the server. Filtering is server-side now, so
          there IS a round-trip between filter changes — show it rather than briefly
          rendering the "No recompetes found" empty state, which reads as "no data". */}
      {awardType === 'definitive' && searching && contracts.length === 0 && (
        <div className="bg-ground border border-surface rounded-xl p-6 text-center text-sm text-muted">
          <div className="animate-pulse">Searching expiring awards…</div>
        </div>
      )}

      {/* Empty State */}
      {!loading && !searching && contracts.length === 0 && !error && (
        <div className="bg-purple-950 border border-purple-800 rounded-xl p-6 text-center">
          <div className="text-5xl mb-4">⏰</div>
          <p className="text-ink-soft mb-2">
            <strong className="text-white">No recompetes found for these filters</strong>
          </p>
          <p className="text-muted text-sm mb-4">
            Try a broader NAICS prefix, a longer expiration window, or all competition types.
          </p>
          <button
            type="button"
            onClick={viewAllContracts}
            className="inline-block px-6 py-2 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-lg transition-colors"
          >
            View all expiring awards
          </button>
        </div>
      )}
    </div>
  );
}
