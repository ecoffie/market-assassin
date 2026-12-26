/**
 * An active or trialing Stripe subscription stamps briefings_access = 'subscription', expiring at the end of its
 * current period (Eric, 2026-12-26).
 *
 * Every writer of customer_classifications (the Stripe webhook, /api/admin/backfill-stripe and
 * /api/admin/classify-customers-v2) used to grant 'subscription' only when the plan's PRICE fell in an old band
 * ($48–50/mo, $98–100/mo, $798–800/yr). Every current plan ($149, $249, $599 a month, a $2,490 year) fell through to
 * 'none', and resolveBriefingAudience dropped them from the Friday send. The plan's price says nothing about whether
 * the customer is paying; the subscription's status does. So this rule reads status and period end, never the amount.
 *
 * It only upgrades. A canceled, past-due or unpaid subscription earns nothing here (the writer's existing result
 * stands, and the cancel webhook still clears access). A stronger or longer grant is kept: lifetime, an internal
 * 'excluded' row, or a time-boxed grant that outlasts the subscription's period.
 */
import { BRIEFING_ENTITLED_ACCESS } from '@/lib/briefings/delivery/rollout';

export interface StampableSubscription {
  status?: string | null;
  current_period_end?: string | number | null;
  livemode?: boolean | null;
}

export interface BriefingsStamp {
  briefingsAccess: string;
  briefingsExpiry: string | null;
}

const LIVE_STATUSES = new Set(['active', 'trialing']);

function periodEndMs(value: StampableSubscription['current_period_end']): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value; // Stripe sends seconds
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The live subscriptions' period end, or null when there is no live subscription.
 * `periodEnd` is the latest known period end (ISO), or null when no live subscription reports one.
 */
export function liveSubscriptionPeriod(
  subscriptions: ReadonlyArray<StampableSubscription> | null | undefined,
  now: number = Date.now(),
): { periodEnd: string | null } | null {
  let live = false;
  let latest: number | null = null;
  for (const sub of subscriptions || []) {
    if (sub.livemode === false) continue;
    if (!LIVE_STATUSES.has(String(sub.status || '').toLowerCase())) continue;
    const end = periodEndMs(sub.current_period_end);
    if (end !== null && end < now) continue; // a stale 'active' row whose period has already ended
    live = true;
    if (end !== null && (latest === null || end > latest)) latest = end;
  }
  if (!live) return null;
  return { periodEnd: latest === null ? null : new Date(latest).toISOString() };
}

/** The writer's stamp, upgraded to 'subscription' when a live subscription earns more than it already has. */
export function applyLiveSubscriptionStamp(
  current: BriefingsStamp,
  subscriptions: ReadonlyArray<StampableSubscription> | null | undefined,
  now: number = Date.now(),
): BriefingsStamp {
  const live = liveSubscriptionPeriod(subscriptions, now);
  if (!live) return current;

  const access = current.briefingsAccess;
  if (access === 'lifetime' || access === 'excluded') return current;

  if (BRIEFING_ENTITLED_ACCESS.has(access) && access !== 'subscription') {
    const currentEnd = current.briefingsExpiry ? new Date(current.briefingsExpiry).getTime() : null;
    // A time-boxed grant with no expiry never lapses; one that outlasts the period is the better stamp.
    if (currentEnd === null) return current;
    if (live.periodEnd !== null && currentEnd >= new Date(live.periodEnd).getTime()) return current;
  }

  return { briefingsAccess: 'subscription', briefingsExpiry: live.periodEnd };
}
