/**
 * GA4 funnel for the Monday CEO scorecard — levers 5–10.
 *
 * The scorecard already proves MRR and churn from Stripe (levers 1–4). This module wires the
 * acquisition funnel: how many people arrive, reach pricing, start a trial and pay. The visit
 * steps come from GA4 (property "Mindy — Web", via @/lib/ga4); the trial and paid steps come
 * from Stripe; free accounts from Supabase; lead-magnet registrations from GHL.
 *
 * "Unknown is never zero": every source is read independently and wrapped in `attempt()`. A
 * source that fails (or GA4 credentials that are not configured) reports its lever as `null`
 * with a reason — never as 0. A failure in one source never breaks another or the scorecard.
 *
 * GA4 is gated on `GCP_SA_JSON` (the same service account BigQuery and Search Console use). When
 * it is unset we do not attempt the GA4 Data API at all: `GoogleAuth` would fall back to the GCE
 * metadata server, which is a slow timeout off-cloud and adds nothing in a preview/CI build. In
 * production the env var is set, so the gate is open.
 *
 * Window: 30 days, matching the scorecard's MRR/churn window. Every rate is a window-level
 * funnel rate (X in window ÷ Y in window); per-person attribution across surfaces is a separate
 * track (the server-side `free_account_created` / `mindy_day_registered` → `trial_started`
 * events). Levers that need that attribution report their inputs in `note` with value `null`
 * until it lands, rather than fabricating a rate.
 */
import type Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMindyAppSubscription } from '@/lib/billing/app-subscription-end';
import {
  avgEngagedSeconds,
  formatDuration,
  pageVisitors,
  trialButtonClickers,
  visitorsFromHomepage,
  type Ga4Dates,
} from '@/lib/ga4/conversions';
import { runGa4Report } from '@/lib/ga4/report';
import { countContactsByTag } from '@/lib/ghl/event-registration';
import { LAZY_CONTRACTORS_BLUEPRINT as EVENT } from '@/lib/events/lazy-contractors-blueprint';
import { COURSE_GHL_TAG } from '@/lib/course/govcon-roadmap';
import type { Lever } from './metrics';
import { invoiceSubscriptionId } from './live-state';

/**
 * The four 14-day app trial payment links (src/components/public-site/pricing/app-plan-links.ts).
 * Must match TRIAL_LINK_IDS in src/app/api/admin/conversions/route.ts, the production conversions
 * report: the last two are `…3uK5…`, not `…3tK5…` (funnel.unit.test.ts pins the two sets equal).
 */
export const TRIAL_LINK_IDS = new Set([
  'plink_1Uaz3tK5zyiZ50PBQslxgml9', 'plink_1Uaz3tK5zyiZ50PBxaXnC6Sx',
  'plink_1Uaz3uK5zyiZ50PB59vthuYO', 'plink_1Uaz3uK5zyiZ50PBtVGngPdq',
]);

const LEAD_MAGNETS = [
  { name: "Mindy Day — The Lazy Contractor's Blueprint", path: EVENT.path, tag: EVENT.ghlTag },
  { name: 'Free GovCon course', path: '/course', tag: COURSE_GHL_TAG },
];

const FUNNEL_DAYS = 30;
const GA4_DATES: Ga4Dates = { startDate: `${FUNNEL_DAYS - 1}daysAgo`, endDate: 'today' };

/** True when GA4 credentials are available (the shared service-account JSON). */
export function ga4Configured(): boolean {
  return Boolean(process.env.GCP_SA_JSON);
}

type Maybe<T> = { ok: true; value: T } | { ok: false; error: string };
async function attempt<T>(fn: () => Promise<T>): Promise<Maybe<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
const val = <T>(m: Maybe<T>): T | null => (m.ok ? m.value : null);

/** Pure: a percentage rounded to one decimal, or null when the base is missing/zero. */
export function pct(part: number | null, whole: number | null): number | null {
  if (part === null || whole === null || !(whole > 0)) return null;
  return Math.round((part / whole) * 1000) / 10;
}

/**
 * Completed 14-day app-trial checkouts in [startSec, endSec). A trial starts through one of the four trial
 * payment links OR through a checkout the app creates itself (`/api/checkout/pro-credits`, monthly
 * `/api/checkout/team-seats`: `checkout.sessions.create` with `subscription_data.trial_period_days`, no
 * payment link). The second kind is recognised from the subscription it created: a Mindy app subscription
 * with a trial.
 */
async function trialStarts(stripe: Stripe, startSec: number, endSec: number): Promise<number> {
  let n = 0;
  for await (const s of stripe.checkout.sessions.list({ created: { gte: startSec, lt: endSec }, status: 'complete', limit: 100, expand: ['data.subscription'] })) {
    const link = typeof s.payment_link === 'string' ? s.payment_link : s.payment_link?.id;
    if (link && TRIAL_LINK_IDS.has(link)) { n++; continue; }
    if (s.mode !== 'subscription' || !s.subscription) continue;
    // Expanded above; an id here means the subscription could not be read — unknown, never "not a trial".
    if (typeof s.subscription === 'string') throw new Error(`checkout ${s.id}: subscription not expanded`);
    const sub = s.subscription;
    if ((sub.trial_end || sub.trial_start) && isMindyAppSubscription(sub)) n++;
  }
  return n;
}

/** Look-back for paid sign-ups: a 14-day trial plus Stripe's payment retries can put the first successful
 *  charge well after the subscription was created. */
const PAID_LOOKBACK_DAYS = 60;

/**
 * Mindy app subscriptions THAT STARTED WITH A TRIAL whose FIRST successful non-zero charge was paid in
 * [startSec, endSec), dated by that invoice's paid time. This is the numerator of lever 5 (trial → paid), so a
 * subscription bought outright with no trial (e.g. annual Team seats via `/api/checkout/team-seats`, which
 * omits `trial_period_days`) is not counted: trialStarts() never counted it as a trial either. A trial whose first charge failed (past_due → unpaid / canceled) has no paid
 * invoice and is not a conversion; a late successful retry counts in the window it was actually paid.
 */
async function paidSignups(stripe: Stripe, startSec: number, endSec: number): Promise<number> {
  const fromSec = startSec - PAID_LOOKBACK_DAYS * 86_400;
  // A subscription's invoices are all created after it, so this window holds every invoice of every
  // subscription created since fromSec.
  const firstPaidAt = new Map<string, number>();
  for await (const inv of stripe.invoices.list({ status: 'paid', created: { gte: fromSec, lt: endSec }, limit: 100 })) {
    const paidAt = inv.status_transitions?.paid_at;
    const subId = invoiceSubscriptionId(inv);
    if (!subId || !paidAt || !(inv.amount_paid > 0)) continue;
    const prev = firstPaidAt.get(subId);
    if (prev === undefined || paidAt < prev) firstPaidAt.set(subId, paidAt);
  }
  let n = 0;
  for await (const s of stripe.subscriptions.list({ created: { gte: fromSec, lt: endSec }, status: 'all', limit: 100 })) {
    const paidAt = firstPaidAt.get(s.id);
    if (paidAt === undefined || paidAt < startSec || paidAt >= endSec) continue;
    if ((s.trial_end || s.trial_start) && isMindyAppSubscription(s)) n++;
  }
  return n;
}

/** Free accounts created in [startIso, endIso): every new account gets an alert-settings row. */
async function newAccounts(sb: SupabaseClient, startIso: string, endIso: string): Promise<number> {
  const { count, error } = await sb.from('user_notification_settings')
    .select('user_email', { count: 'exact', head: true }).gte('created_at', startIso).lt('created_at', endIso);
  if (error) throw new Error(error.message);
  if (count === null) throw new Error('count unavailable');
  return count;
}

/** Distinct GA4 active users in the 30-day window (lever 8). */
async function monthlyActiveUsers(): Promise<number> {
  const resp = await runGa4Report({
    dateRanges: [GA4_DATES],
    metrics: [{ name: 'activeUsers' }],
    limit: 1,
  });
  const n = Number(resp.rows?.[0]?.metricValues?.[0]?.value);
  if (!Number.isFinite(n) || n < 0) throw new Error('GA4 returned no activeUsers total');
  return n;
}

/** Total lead-magnet registrations in the window (GHL contacts tagged, added in the window). */
async function leadMagnetRegistrations(startIso: string, endIso: string): Promise<number> {
  let total = 0;
  for (const m of LEAD_MAGNETS) total += await countContactsByTag(m.tag, fetch, { gte: startIso, lte: endIso });
  return total;
}

/**
 * Collect levers 5–10 for the scorecard. Every source is independent; a failure leaves that
 * lever `null` with a reason and never throws. Returns the six levers keyed by their scorecard id.
 */
export async function collectFunnel(
  stripe: Stripe,
  sb: SupabaseClient,
  now: Date = new Date(),
): Promise<Record<string, Lever>> {
  const startMs = now.getTime() - FUNNEL_DAYS * 86_400_000;
  const startSec = Math.floor(startMs / 1000);
  const endSec = Math.ceil(now.getTime() / 1000);
  const startIso = new Date(startMs).toISOString();
  const endIso = now.toISOString();

  const ga4On = ga4Configured();

  // GA4 visit steps — skipped entirely when credentials are not configured (see module note).
  const [visitors, fromHome, clickers, pricingTime, visits] = await Promise.all([
    attempt(() => ga4On ? pageVisitors(['/', '/pricing', ...LEAD_MAGNETS.map((m) => m.path)], GA4_DATES) : Promise.reject(new Error('GA4 not configured (GCP_SA_JSON unset)'))),
    attempt(() => ga4On ? visitorsFromHomepage('/pricing', GA4_DATES) : Promise.reject(new Error('GA4 not configured'))),
    attempt(() => ga4On ? trialButtonClickers('/pricing', GA4_DATES) : Promise.reject(new Error('GA4 not configured'))),
    attempt(() => ga4On ? avgEngagedSeconds('/pricing', GA4_DATES) : Promise.reject(new Error('GA4 not configured'))),
    attempt(() => ga4On ? monthlyActiveUsers() : Promise.reject(new Error('GA4 not configured'))),
  ]);
  // Downstream steps (Stripe / Supabase / GHL) — independent of GA4.
  const [trials, paid, accounts, regs] = await Promise.all([
    attempt(() => trialStarts(stripe, startSec, endSec)),
    attempt(() => paidSignups(stripe, startSec, endSec)),
    attempt(() => newAccounts(sb, startIso, endIso)),
    attempt(() => leadMagnetRegistrations(startIso, endIso)),
  ]);

  const v = val(visitors);
  const homeVisitors = v ? (v['/'] ?? null) : null;
  const pricingVisitors = v ? (v['/pricing'] ?? null) : null;
  const fromHomeN = val(fromHome);
  const clickersN = val(clickers);
  const pricingSec = val(pricingTime);
  const visitsN = val(visits);
  const trialsN = val(trials);
  const paidN = val(paid);
  const accountsN = val(accounts);
  const regsN = val(regs);

  const missing = (phase: number, target: string, unit: string, source: string, note: string): Lever =>
    ({ value: null, unit, target, phase, source, note });

  return {
    '5_trial_to_paid': trialsN === null || paidN === null
      ? missing(2, '≥ 60%', '%', 'Stripe: paid sign-ups ÷ trials started (30d)', `trials ${trialsN ?? 'unavailable'}, paid ${paidN ?? 'unavailable'}`)
      : { value: pct(paidN, trialsN), unit: '%', target: '≥ 60%', phase: 2, source: 'Stripe: paid sign-ups ÷ trials started (30d)', note: `${trialsN} trials, ${paidN} paid in 30d` },
    '6_pricing_to_trial': pricingVisitors === null || trialsN === null
      ? missing(2, '10%, 80% checkout', '%', 'GA4 pricing visitors → Stripe trials', `pricing visitors ${pricingVisitors ?? 'unavailable'}, trials ${trialsN ?? 'unavailable'}`)
      : { value: pct(trialsN, pricingVisitors), unit: '%', target: '10%, 80% checkout', phase: 2, source: 'GA4 pricing visitors → Stripe trials', note: `checkout completion ${pct(trialsN, clickersN?.people ?? null)}% (of ${clickersN?.people ?? '—'} clickers)` },
    '7_home_to_pricing': homeVisitors === null || fromHomeN === null
      ? missing(2, '12%, 60s+', '%', 'GA4 homepage → pricing (pageReferrer)', `homepage ${homeVisitors ?? 'unavailable'}, from-home ${fromHomeN ?? 'unavailable'}`)
      : { value: pct(fromHomeN, homeVisitors), unit: '%', target: '12%, 60s+', phase: 2, source: 'GA4 homepage → pricing (pageReferrer)', note: `avg time on /pricing ${formatDuration(pricingSec)}` },
    '8_monthly_visits': visitsN === null
      ? missing(4, '~50,000', 'visits (30d)', 'GA4 active users in last 30d', visits?.ok ? '' : `GA4 unavailable: ${visits?.error}`)
      : { value: visitsN, unit: 'visits (30d)', target: '~50,000', phase: 4, source: 'GA4 active users in last 30d' },
    '9_free_to_trial': accountsN === null || trialsN === null
      ? missing(2, '20%+', '%', 'Supabase new accounts → Stripe trials (window-level)', `new accounts ${accountsN ?? 'unavailable'}, trials ${trialsN ?? 'unavailable'}`)
      : { value: pct(trialsN, accountsN), unit: '%', target: '20%+', phase: 2, source: 'Supabase new accounts → Stripe trials (window-level)', note: `${accountsN} new accounts, ${trialsN} trials — window-level; per-account attribution pending` },
    '10_lead_magnet_to_trial': missing(2, '10%+', '%', 'GHL lead-magnet registrations → Stripe trials; per-registrant attribution pending', `${regsN ?? 'unavailable'} lead-magnet registrations, ${trialsN ?? 'unavailable'} trials — per-registrant attribution pending (needs mindy_day_registered event)`),
  };
}
