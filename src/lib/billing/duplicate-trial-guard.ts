/**
 * Duplicate free-trial guard (2026-11-28).
 *
 * The 14-day trial buttons are Stripe Payment Links, so nothing on our side runs before checkout.
 * People were checking out twice (double click, back button, monthly then annual): 7 people held two
 * live trials on Nov 28, and each would have been charged twice when the trials ended.
 *
 * Rule: when a NEW Mindy app subscription arrives in `trialing` and the same email already has an
 * OLDER live Mindy app subscription (trialing / active / past_due, not set to cancel), the new one is
 * a duplicate and is cancelled at once. It is still in trial, so nothing is charged. The older one
 * always wins, so two webhooks racing on the same pair can never cancel both.
 *
 * Fails SAFE: if the lookup errors, nothing is cancelled.
 */
import type Stripe from 'stripe';
import { isMindyAppSubscription, isTeamSubscription } from '@/lib/billing/app-subscription-end';

const LIVE = new Set(['active', 'trialing', 'past_due']);

type Sub = Pick<Stripe.Subscription, 'id' | 'status' | 'created' | 'cancel_at_period_end' | 'items' | 'metadata'>;

const olderThan = (a: Sub, b: Sub) => a.created < b.created || (a.created === b.created && a.id < b.id);

/** The older live subscription that makes `newSub` a duplicate, or null when it is not one. */
export function findOriginalForDuplicateTrial(newSub: Sub, sameEmailSubs: Sub[]): Sub | null {
  if (newSub.status !== 'trialing' || !isMindyAppSubscription(newSub)) return null;
  const newIsTeam = isTeamSubscription(newSub);
  return sameEmailSubs.find((s) =>
    s.id !== newSub.id &&
    LIVE.has(s.status) &&
    !s.cancel_at_period_end &&
    isMindyAppSubscription(s) &&
    // A Pro holder starting a Team trial is moving up, not repeating themselves.
    !(newIsTeam && !isTeamSubscription(s)) &&
    olderThan(s, newSub),
  ) ?? null;
}

export interface DuplicateTrialDeps {
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
  cancelSubscription(id: string, comment: string): Promise<void>;
}

export type DuplicateTrialResult =
  | { action: 'cancelled'; cancelledId: string; keptId: string }
  | { action: 'none' }
  | { action: 'check_failed'; detail: string };

export async function cancelIfDuplicateTrial(
  email: string,
  newSub: Stripe.Subscription,
  deps: DuplicateTrialDeps,
): Promise<DuplicateTrialResult> {
  if (!email || newSub.status !== 'trialing' || !isMindyAppSubscription(newSub)) return { action: 'none' };
  let subs: Stripe.Subscription[];
  try {
    subs = await deps.listSubscriptionsForEmail(email.toLowerCase().trim());
  } catch (err) {
    return { action: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  const original = findOriginalForDuplicateTrial(newSub, subs);
  if (!original) return { action: 'none' };
  try {
    await deps.cancelSubscription(newSub.id, `Duplicate trial: ${original.id} is already live for this email`);
  } catch (err) {
    return { action: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  return { action: 'cancelled', cancelledId: newSub.id, keptId: original.id };
}
