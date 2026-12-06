/**
 * Per-search alert status: what THIS saved search can do, reported FIRST and separately from the
 * saved-search alerts job (delivery-readiness.ts).
 *
 * Why: the saved-search-alerts run is marked `error` whenever ANY search fails (from 2026-09-30, three
 * searches on one hard-bounced internal address plus one malformed customer search). The tool handed
 * that run status to the host as "delivery degraded, last success Sept 29", and a host told a customer
 * whose two brand-new searches had never been evaluated that Mindy's email alerts were unreliable —
 * while the same runs delivered ~46 alerts a day.
 *
 * Rules:
 *   - Saving and validating a search never implies delivery works.
 *   - One invalid search is THAT search blocked; valid searches continue.
 *   - A confirmed suppressed recipient is an action item for that recipient, not an outage.
 *   - A suppression LOOKUP that fails is a processing error (unknown), never "suppressed".
 *   - No email yet is explained from RECORDED facts only: not yet checked, checked with no alert sent
 *     (baseline vs no-new-match is not recorded, so it is stated as unknown), or skipped.
 *   - No future alert is promised: it depends on the schedule, a new match, and a successful send.
 *   - Another customer's failure never becomes this search's status.
 *   - Provider acceptance is not delivery. The provider's delivery event (the receiving mail server
 *     took it) is the furthest evidence Mindy has; inbox placement stays not_observable.
 *   - Unreadable evidence is `unknown`, never "fine" and never "failed".
 */
import { getAppSupabase } from '@/lib/app/workspace';
import { applyMapFilters, parseMapFilters, withMergedSetAside, withMergedNoticeType } from '@/lib/opportunities/map-filters';
import { applyMapsOpenFilters, mapsOpenRequest } from '@/lib/opportunities/maps-open-discovery';
import { resolveOpenEngine, savedFilterGetter } from './open-evaluator';
import { hierarchyFilterLimitations, type FilterLimitation, type MapHorizon } from '@/lib/opportunities/hierarchy-sub-agency';
import { isSavedSearchDueAt } from './cadence';
import type { SavedSearchDeliveryReadiness } from './delivery-readiness';
import { storedNaicsValidity } from './stored-naics';
import type { SavedSearchRow } from './types';
import { valueShapeError } from './validate-filters';

export type SearchDeliveryStatus =
  /** alerts_enabled=false or cadence paused — a user choice, not a failure. */
  | 'paused'
  /** The STORED filters cannot be evaluated (value shape, or every NAICS code unknown). This search only. */
  | 'blocked_invalid_filters'
  /** The account's address is on the suppression list (bounce/complaint/unsubscribe). Action item. */
  | 'blocked_recipient_suppressed'
  /** The account has no deliverable address on file (synthetic client namespace). */
  | 'blocked_recipient_address'
  /** Due in the latest run that processed searches, but not evaluated by it. */
  | 'failing'
  /** Saved after the latest run; its first check has not happened yet. */
  | 'not_yet_evaluated'
  /**
   * Checked at least once (recorded: last_alerted_at) and no alert sent yet (recorded:
   * total_alerts_sent = 0). The records do NOT say whether only the first-check baseline has run or
   * later checks found no new match (the cron stores no per-check outcome), so this is reported as
   * exactly that, never guessed from timing.
   */
  | 'checked_no_alert_sent'
  /** Alerts for this search were sent and the provider accepted mail to this account. */
  | 'delivered'
  /** The recipient check could not be read — a processing error, not a verdict. */
  | 'unknown';

/** First evaluation snapshots current matches as "seen" and sends nothing; only later NEW matches email. */
export type SearchBaseline = 'pending' | 'established';

/**
 * Can these filters reach a SAM open notice? A supported filter with no records is
 * `no_matches_in_available_data` (a future posting can still alert) — never "unsupported".
 */
export type FilterReach = 'matches_open_now' | 'matched_historically' | 'no_matches_in_available_data' | 'unknown';
export type FilterReachResult = { reach: FilterReach; detail: string | null };

/**
 * Whether the filter IMPLEMENTATION can represent the search on the horizons it alerts on. Only an
 * actual limitation counts (hierarchyFilterLimitations, #1840); zero records never does.
 */
export type FilterSupport = 'supported' | 'partially_supported' | 'unsupported';

/** The single most important thing to tell the customer about THIS search, most severe first. */
export type AlertHeadline =
  | 'search_blocked_invalid_filters'
  | 'search_blocked_recipient'
  | 'search_failing'
  | 'search_filter_unsupported'
  | 'job_failure'
  | 'paused'
  | 'awaiting_first_check'
  | 'no_alert_yet'
  | 'delivering'
  | 'unknown';

export type SavedSearchAlertStatus = {
  saved: true;
  /** Structural validation at save time. Stored-filter evaluability is `search_delivery`. */
  validated: true;
  filter_support: FilterSupport;
  filter_limitations: FilterLimitation[];
  /** Stored NAICS codes that are not Census 2022 codes (reported, never silently dropped). */
  invalid_naics: string[];
  filter_reach: FilterReach;
  filter_reach_detail: string | null;
  search_delivery: SearchDeliveryStatus;
  search_delivery_reason: string | null;
  baseline: SearchBaseline;
  last_evaluated_at: string | null;
  alerts_sent: number;
  /** Last saved-search alert the email PROVIDER accepted for this account. Not inbox delivery. */
  recipient_last_alert_provider_accepted_at: string | null;
  /**
   * What the provider last reported about alerts to this account (account-level; a send is not tied
   * to one search). `unconfirmed` = accepted, no delivery event yet. null = no alert, or unreadable.
   */
  recipient_last_alert_outcome: AlertDeliveryOutcome | null;
  /** When the receiving mail server took the latest alert. Not inbox placement. */
  recipient_last_alert_delivered_at: string | null;
  inbox_delivery: 'not_observable';
  next_evaluation_at: string | null;
  job: 'saved-search-alerts';
  job_status: SavedSearchDeliveryReadiness['job_status'];
  job_status_reason: string;
  headline: AlertHeadline;
  /** Customer-facing: this search first, then (only if relevant) the labelled saved-search alerts job. */
  summary: string;
};

export type AlertDeliveryOutcome = 'delivered' | 'unconfirmed' | 'delayed' | 'bounced' | 'complained' | 'suppressed';

export type RecipientEvidence = {
  suppressed: string | null | undefined; // reason; null = not suppressed; undefined = lookup failed
  lastAlertAt: string | null | undefined; // undefined = unreadable
  /** Newest provider delivery event for this account's alerts. null = none; undefined = unreadable. */
  lastDeliveryEvent?: { type: string; at: string } | null;
};

/** Provider webhook events that report what happened to a send (email.sent only repeats acceptance). */
const DELIVERY_EVENT_OUTCOME: Record<string, AlertDeliveryOutcome> = {
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delayed',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.suppressed': 'suppressed',
};

/**
 * Reads the EVENT log, not email_provider_sends.status: that column is overwritten in webhook arrival
 * order, so a late email.sent turns a delivered row back to `sent` (measured 2026-11-07, 30 days: 1,864
 * delivered events, yet 185 of those rows read `sent`).
 *
 * A delivery event older than the latest accepted send belongs to an earlier alert, so the latest is
 * `unconfirmed`. Bad outcomes also leave the accepted set, which is why the comparison is >=.
 */
export function alertDeliveryOutcome(recipient: RecipientEvidence): { outcome: AlertDeliveryOutcome | null; deliveredAt: string | null } {
  const ev = recipient.lastDeliveryEvent;
  if (ev === undefined) return { outcome: null, deliveredAt: null };
  const accepted = recipient.lastAlertAt ? Date.parse(recipient.lastAlertAt) : null;
  const known = ev ? DELIVERY_EVENT_OUTCOME[ev.type] : undefined;
  if (!ev || !known || (accepted !== null && Date.parse(ev.at) < accepted)) {
    return { outcome: recipient.lastAlertAt ? 'unconfirmed' : null, deliveredAt: null };
  }
  return { outcome: known, deliveredAt: known === 'delivered' ? ev.at : null };
}

const RUN_EVAL_SLACK_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKLY_STALE_MS = 8 * DAY_MS;

/** Recipient-level evidence, read once per account (every search of one account shares it). */
export async function readRecipientEvidence(userEmail: string): Promise<RecipientEvidence> {
  const supabase = getAppSupabase();
  const email = userEmail.toLowerCase().trim();
  const [supp, sends, events] = await Promise.all([
    supabase.from('email_suppressions').select('reason').eq('user_email', email).maybeSingle(),
    supabase
      .from('email_provider_sends')
      .select('sent_at')
      .eq('user_email', email)
      .eq('email_type', 'saved_search_alert')
      .in('status', ['sent', 'delivered'])
      .order('sent_at', { ascending: false })
      .limit(1),
    supabase
      .from('email_provider_events')
      .select('event_type, occurred_at')
      .eq('user_email', email)
      .eq('email_type', 'saved_search_alert')
      .in('event_type', Object.keys(DELIVERY_EVENT_OUTCOME))
      .order('occurred_at', { ascending: false })
      .limit(1),
  ]);
  const ev = events.data?.[0] as { event_type?: string; occurred_at?: string } | undefined;
  return {
    suppressed: supp.error ? undefined : ((supp.data as { reason?: string } | null)?.reason ?? null),
    lastAlertAt: sends.error ? undefined : ((sends.data?.[0] as { sent_at?: string } | undefined)?.sent_at ?? null),
    lastDeliveryEvent: events.error ? undefined : (ev?.event_type && ev.occurred_at ? { type: ev.event_type, at: ev.occurred_at } : null),
  };
}

/** Is THIS account's address on the suppression list? reason, null = no, undefined = lookup failed. */
export async function readRecipientSuppression(userEmail: string): Promise<string | null | undefined> {
  try {
    const { data, error } = await getAppSupabase()
      .from('email_suppressions')
      .select('reason')
      .eq('user_email', userEmail.toLowerCase().trim())
      .maybeSingle();
    return error ? undefined : ((data as { reason?: string } | null)?.reason ?? null);
  } catch {
    return undefined;
  }
}

export type SearchAlertBlock = {
  kind: 'invalid_filters' | 'recipient_address' | 'recipient_suppressed';
  /** Operator / agent wording. */
  reason: string;
  /** Shown to the search's owner in the app: what is wrong and what to do. */
  ownerMessage: string;
};

/**
 * Why this search cannot alert, or null. The one rule behind both the MCP status and the app's notice,
 * so they cannot disagree. A paused search has no block (its owner chose that), and a failed suppression
 * lookup (undefined) is not a block: unknown is never reported as "on hold".
 */
export function searchAlertBlock(
  search: Pick<SavedSearchRow, 'user_email' | 'filters' | 'alerts_enabled' | 'alert_frequency'>,
  suppressed: string | null | undefined,
): SearchAlertBlock | null {
  if (!search.alerts_enabled || search.alert_frequency === 'paused') return null;
  const filters = (search.filters || {}) as Record<string, unknown>;
  const shapeErr = valueShapeError(filters);
  if (shapeErr) {
    return {
      kind: 'invalid_filters',
      reason: `its stored filters cannot be evaluated (${shapeErr})`,
      ownerMessage: "Email alerts are blocked: this search's saved filters can't be read. Open it on the map and save it again.",
    };
  }
  const { stored, invalid } = storedNaicsValidity(filters);
  if (stored.length > 0 && invalid.length === stored.length) {
    return {
      kind: 'invalid_filters',
      reason: `none of its NAICS codes exist (${invalid.join(', ')})`,
      ownerMessage: `Email alerts are blocked: NAICS ${invalid.join(', ')} ${invalid.length > 1 ? 'are not valid codes' : 'is not a valid code'}, so this search can't match anything. Open it on the map, choose the correct code, and save it again.`,
    };
  }
  if (search.user_email.toLowerCase().endsWith('@clients.getmindy.ai')) {
    return {
      kind: 'recipient_address',
      reason: 'the account has no deliverable email address on file',
      ownerMessage: 'Email alerts are on hold: this account has no deliverable email address on file. Contact admin@getmindy.ai to fix it.',
    };
  }
  if (suppressed) {
    return {
      kind: 'recipient_suppressed',
      reason: `the account email is on the suppression list (${suppressed})`,
      ownerMessage: 'Email alerts are on hold: your account email is on our do-not-send list after a bounce, complaint or unsubscribe. Contact admin@getmindy.ai to fix it.',
    };
  }
  return null;
}

function filterGetter(filters: Record<string, unknown>) {
  return (k: string) => {
    const v = filters[k];
    if (v === undefined || v === null) return null;
    return Array.isArray(v) ? v.join(',') : typeof v === 'object' ? null : String(v);
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function anyRow(supabase: any, apply: (q: any) => any): Promise<boolean | null> {
  const { data, error } = await apply(supabase.from('sam_opportunities').select('notice_id').limit(1));
  if (error) return null;
  return !!data?.length;
}

/**
 * Probe whether the saved filters reach any SAM notice — open now, else ever — through the SAME Open
 * evaluator the alert cron runs (SAVED_SEARCH_OPEN_CANONICAL → the Map's canonical adapter; otherwise the
 * legacy parseMapFilters/applyMapFilters). Reach must describe the search that is actually emailed.
 * Profile-scoped searches resolve against the owner's profile at send time, so they are not probed.
 */
export async function probeFilterReach(filters: Record<string, unknown>): Promise<FilterReachResult> {
  if (filters.scope === 'profile') return { reach: 'unknown', detail: 'profile-scoped search' };
  if (valueShapeError(filters)) return { reach: 'unknown', detail: 'stored filters cannot be evaluated' };
  const supabase = getAppSupabase();
  const canonical = resolveOpenEngine(process.env.SAVED_SEARCH_OPEN_CANONICAL, false, null) === 'canonical';
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let openApply: (q: any) => any, everApply: (q: any) => any;
    if (canonical) {
      const req = mapsOpenRequest(withMergedNoticeType(withMergedSetAside(savedFilterGetter(filters))));
      // A refused plan is not "no matches" — the cron will not run it either.
      if (req.plan.status !== 'ok') return { reach: 'unknown', detail: `search needs refinement: ${req.plan.refinement ?? req.plan.status}` };
      const ever = { ...req, filters: { ...req.filters, status: 'all' as const } };
      openApply = (q) => applyMapsOpenFilters(q, req);
      everApply = (q) => applyMapsOpenFilters(q, ever);
    } else {
      const open = parseMapFilters(withMergedNoticeType(withMergedSetAside(filterGetter(filters))));
      const all = parseMapFilters(withMergedNoticeType(withMergedSetAside(filterGetter(filters))));
      all.status = 'all';
      openApply = (q) => applyMapFilters(q, open);
      everApply = (q) => applyMapFilters(q, all);
    }
    const open = await anyRow(supabase, openApply);
    if (open === null) return { reach: 'unknown', detail: null };
    if (open) return { reach: 'matches_open_now', detail: null };
    const ever = await anyRow(supabase, everApply);
    if (ever === null) return { reach: 'unknown', detail: null };
    return ever ? { reach: 'matched_historically', detail: null } : { reach: 'no_matches_in_available_data', detail: null };
  } catch {
    return { reach: 'unknown', detail: null };
  }
}

/** The horizons this search ALERTS on (same gate as the cron: Open for mode=open, Forecast when enabled). */
function alertHorizons(search: SavedSearchRow): MapHorizon[] {
  const h: MapHorizon[] = [];
  if (search.mode === 'open') h.push('open');
  const hz = (search.filters as Record<string, unknown>)?.horizons;
  const forecast = hz && typeof hz === 'object' ? (hz as Record<string, unknown>).forecast === true : (search.mode as string) === 'forecast';
  if (forecast) h.push('forecast');
  return h;
}

function nextDailyRun(cronExpr: string | null, now: Date): Date | null {
  if (!cronExpr) return null;
  const [m, h] = cronExpr.trim().split(/\s+/).map(Number);
  if (!Number.isInteger(m) || !Number.isInteger(h)) return null;
  const next = new Date(now);
  next.setUTCHours(h, m, 0, 0);
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

function nextEvaluation(search: SavedSearchRow, cronExpr: string | null, now: Date): string | null {
  let next = nextDailyRun(cronExpr, now);
  if (!next) return null;
  for (let i = 0; i < 8 && !isSavedSearchDueAt(search.alert_frequency, next); i++) {
    next = new Date(next.getTime() + DAY_MS);
  }
  return isSavedSearchDueAt(search.alert_frequency, next) ? next.toISOString() : null;
}

/**
 * Due in the latest run that processed searches yet not evaluated by it? Every evaluation (baseline,
 * no new matches, send) stamps last_alerted_at, so a due search left unstamped failed on its own.
 * Only judged against a run that provably processed searches (healthy / partial_failure).
 */
function missedLatestRun(search: SavedSearchRow, job: SavedSearchDeliveryReadiness, now: Date): boolean {
  if (search.alert_frequency === 'weekly') {
    const created = Date.parse(search.created_at);
    const last = search.last_alerted_at ? Date.parse(search.last_alerted_at) : 0;
    return now.getTime() - created > WEEKLY_STALE_MS && now.getTime() - last > WEEKLY_STALE_MS;
  }
  if (job.job_status !== 'healthy' && job.job_status !== 'partial_failure') return false;
  if (!job.latest_run_in_window || !job.latest_run_started_at) return false;
  const runAt = Date.parse(job.latest_run_started_at);
  if (!Number.isFinite(runAt) || !isSavedSearchDueAt(search.alert_frequency, new Date(runAt))) return false;
  if (Date.parse(search.created_at) >= runAt) return false;
  const last = search.last_alerted_at ? Date.parse(search.last_alerted_at) : 0;
  return last < runAt - RUN_EVAL_SLACK_MS;
}

function utc(iso: string | null): string {
  return iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : 'an unknown time';
}

function jobNote(job: SavedSearchDeliveryReadiness, thisSearchAffected: boolean): string {
  const why = job.job_status_reason.replace(/^saved-search alerts: /, '');
  switch (job.job_status) {
    case 'healthy':
      return '';
    case 'partial_failure':
      return thisSearchAffected
        ? ` Saved-search alerts: ${why}.`
        : ' Saved-search alerts: the latest run had failures in other saved searches; this one is not affected.';
    case 'job_failure':
      return ` Saved-search alerts: ${why}. No saved-search alert emails can be expected until it recovers.`;
    case 'unknown':
      return ` Saved-search alerts: status could not be established (${why}).`;
    case 'not_observed':
      return ' Saved-search alerts: the job has not been seen to run yet.';
  }
}

/** Exactly as far as the evidence goes: accepted, then handed to the receiving server. Never "in the inbox". */
function deliverySentence(s: Omit<SavedSearchAlertStatus, 'summary'>): string {
  const accepted = utc(s.recipient_last_alert_provider_accepted_at);
  switch (s.recipient_last_alert_outcome) {
    case 'delivered':
      return `The latest one for this account reached the receiving mail server at ${utc(s.recipient_last_alert_delivered_at)} (whether it landed in the inbox or spam is not tracked).`;
    case 'bounced':
    case 'complained':
    case 'suppressed':
      return `Our email provider reported the latest alert for this account as ${s.recipient_last_alert_outcome}; the last one it accepted was at ${accepted}.`;
    case 'delayed':
      return `Our email provider reported a delay on the latest alert for this account; the last one it accepted was at ${accepted}.`;
    default:
      return `Our email provider last accepted one for this account at ${accepted}; delivery to the receiving mail server is not confirmed yet (inbox placement is not tracked).`;
  }
}

function summarize(s: Omit<SavedSearchAlertStatus, 'summary'>, job: SavedSearchDeliveryReadiness): string {
  const first = s.next_evaluation_at ? ` Next scheduled check: ${utc(s.next_evaluation_at)}.` : '';
  const reach = s.filter_reach === 'matched_historically'
    ? ' Its filters have matched past notices; none are open right now.'
    : s.filter_reach === 'no_matches_in_available_data'
      ? " No notice in Mindy's data has matched these filters yet; that alone does not make the search invalid."
      : s.filter_reach === 'matches_open_now' ? ' Its filters match notices that are open now.' : '';
  const limits = s.filter_support === 'partially_supported'
    ? ` ${[...new Set(s.filter_limitations.map((l) => l.reason))].join(' ')}`
    : '';
  const naics = s.invalid_naics.length ? ` Unknown NAICS code(s) ${s.invalid_naics.join(', ')} cannot match anything.` : '';
  let lead: string;
  switch (s.headline) {
    case 'search_blocked_invalid_filters':
      lead = `This saved search is blocked: ${s.search_delivery_reason}. It will not alert until its filters are corrected; your other searches are unaffected.`;
      break;
    case 'search_blocked_recipient':
      lead = `Alerts for this search are held: ${s.search_delivery_reason}. Action needed on the account email; this is not a system outage.`;
      break;
    case 'search_failing':
      lead = `This saved search was skipped by the latest saved-search alerts run (${s.search_delivery_reason}), so its alerts are not currently going out.`;
      break;
    case 'search_filter_unsupported':
      lead = `This saved search cannot run as written: ${[...new Set(s.filter_limitations.map((l) => l.reason))].join(' ')}`;
      break;
    case 'job_failure':
      lead = 'This saved search is saved and valid.';
      break;
    case 'paused':
      lead = 'This saved search is saved with alerts paused; no emails until alerts are re-enabled.';
      break;
    case 'awaiting_first_check':
      lead = 'This saved search is saved and valid. Delivery is not yet tested. Its first scheduled check records current matches without emailing; after that, an alert email is sent only if a later check finds a new matching notice and the send succeeds.';
      break;
    case 'no_alert_yet':
      lead = 'This saved search has been checked, but no alert has been sent for it yet. Mindy records that it was checked, not whether that was only its first check (which records current matches without emailing) or a later check that found no new match.';
      break;
    case 'delivering':
      lead = `Alerts for this search have been sent. ${deliverySentence(s)}`;
      break;
    default:
      lead = `This saved search is saved and valid. Its delivery status could not be checked (${s.search_delivery_reason ?? 'evidence unreadable'}).`;
  }
  const tail = s.headline === 'search_blocked_invalid_filters' || s.headline === 'paused' ? '' : `${reach}${limits}${naics}${first}`;
  const note = s.search_delivery === 'paused' ? '' : jobNote(job, s.headline === 'search_failing');
  return `${lead}${tail}${note}`.trim();
}

/** Compose one search's customer-facing status from job readiness + recipient evidence. */
export function composeSearchAlertStatus(
  search: SavedSearchRow,
  job: SavedSearchDeliveryReadiness,
  recipient: RecipientEvidence,
  reach: FilterReachResult,
  now: Date = new Date(),
): SavedSearchAlertStatus {
  const filters = (search.filters || {}) as Record<string, unknown>;
  const baseline: SearchBaseline = search.last_alerted_at ? 'established' : 'pending';
  const paused = !search.alerts_enabled || search.alert_frequency === 'paused';
  const { stored, invalid } = storedNaicsValidity(filters);
  const allNaicsInvalid = stored.length > 0 && invalid.length === stored.length;
  const block = searchAlertBlock(search, recipient.suppressed);
  const delivery = alertDeliveryOutcome(recipient);

  const horizons = alertHorizons(search);
  const limitations = hierarchyFilterLimitations(filters, horizons);
  const limitedHorizons = new Set(limitations.map((l) => l.horizon));
  const filter_support: FilterSupport = !limitations.length ? 'supported'
    : horizons.every((h) => limitedHorizons.has(h)) ? 'unsupported' : 'partially_supported';

  let search_delivery: SearchDeliveryStatus;
  let reason: string | null = null;
  if (paused) {
    search_delivery = 'paused';
  } else if (block) {
    search_delivery = block.kind === 'invalid_filters' ? 'blocked_invalid_filters'
      : block.kind === 'recipient_address' ? 'blocked_recipient_address' : 'blocked_recipient_suppressed';
    reason = block.reason;
  } else if (missedLatestRun(search, job, now)) {
    search_delivery = 'failing';
    reason = 'not evaluated by the latest run';
  } else if (recipient.suppressed === undefined) {
    search_delivery = 'unknown';
    reason = 'the recipient suppression check failed (processing error)';
  } else if ((search.total_alerts_sent || 0) > 0 && recipient.lastAlertAt) {
    search_delivery = 'delivered';
  } else if (!search.last_alerted_at) {
    search_delivery = 'not_yet_evaluated';
  } else {
    search_delivery = 'checked_no_alert_sent';
  }

  let headline: AlertHeadline;
  if (search_delivery === 'blocked_invalid_filters') headline = 'search_blocked_invalid_filters';
  else if (search_delivery === 'blocked_recipient_suppressed' || search_delivery === 'blocked_recipient_address') headline = 'search_blocked_recipient';
  else if (search_delivery === 'failing') headline = 'search_failing';
  else if (filter_support === 'unsupported' && !paused) headline = 'search_filter_unsupported';
  else if (paused) headline = 'paused';
  else if (job.job_status === 'job_failure') headline = 'job_failure';
  else if (search_delivery === 'delivered') headline = 'delivering';
  else if (search_delivery === 'not_yet_evaluated') headline = 'awaiting_first_check';
  else if (search_delivery === 'checked_no_alert_sent') headline = 'no_alert_yet';
  else headline = 'unknown';

  const partial: Omit<SavedSearchAlertStatus, 'summary'> = {
    saved: true,
    validated: true,
    filter_support,
    filter_limitations: limitations,
    invalid_naics: allNaicsInvalid ? [] : invalid,
    filter_reach: reach.reach,
    filter_reach_detail: reach.detail,
    search_delivery,
    search_delivery_reason: reason,
    baseline,
    last_evaluated_at: search.last_alerted_at,
    alerts_sent: search.total_alerts_sent || 0,
    recipient_last_alert_provider_accepted_at: recipient.lastAlertAt ?? null,
    recipient_last_alert_outcome: delivery.outcome,
    recipient_last_alert_delivered_at: delivery.deliveredAt,
    inbox_delivery: 'not_observable',
    next_evaluation_at: paused || search_delivery === 'blocked_invalid_filters' ? null : nextEvaluation(search, job.cron_expr, now),
    job: 'saved-search-alerts',
    job_status: job.job_status,
    job_status_reason: job.job_status_reason,
    headline,
  };
  return { ...partial, summary: summarize(partial, job) };
}
