/**
 * Duplicate free-trial DETECTION (2026-11-30). Detection only: nothing here cancels, links or merges anything.
 *
 * The 14-day trial buttons are Stripe Payment Links, so none of our code runs before checkout. People check out
 * twice (double click, back button, monthly then annual). On 2026-11-28, 7 people held two live trials each and
 * would have been charged twice when the trials ended.
 *
 * Eric's rule: we cannot know which subscription a person wants to keep, so we never cancel automatically. A
 * duplicate is FLAGGED for the admin team, who ask the person. Different emails are separate customers by default
 * and are never linked automatically: the check is per email only.
 *
 * A NEW Mindy app subscription that arrives in `trialing` is a duplicate when the same email already has an OLDER
 * live Mindy app subscription (trialing / active / past_due, not set to cancel). The older one is always the
 * "original", so two webhooks racing on the same pair flag it once, never twice.
 */
import type Stripe from 'stripe';
import { isMindyAppSubscription, isTeamSubscription } from '@/lib/billing/app-subscription-end';

const LIVE = new Set(['active', 'trialing', 'past_due']);

export type TrialSub = Pick<Stripe.Subscription, 'id' | 'status' | 'created' | 'cancel_at_period_end' | 'items' | 'metadata'>;

const olderThan = (a: TrialSub, b: TrialSub) => a.created < b.created || (a.created === b.created && a.id < b.id);

/** The older live subscription that makes `newSub` a duplicate, or null when it is not one. */
export function findOriginalForDuplicateTrial(newSub: TrialSub, sameEmailSubs: TrialSub[]): TrialSub | null {
  if (newSub.status !== 'trialing' || newSub.cancel_at_period_end || !isMindyAppSubscription(newSub)) return null;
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

/** Every duplicate among one email's subscriptions (newest-is-duplicate pairs), for the dry-run listing. */
export function duplicateTrialPairs(sameEmailSubs: TrialSub[]): Array<{ duplicate: TrialSub; original: TrialSub }> {
  const out: Array<{ duplicate: TrialSub; original: TrialSub }> = [];
  for (const s of [...sameEmailSubs].sort((a, b) => (olderThan(a, b) ? -1 : 1))) {
    const original = findOriginalForDuplicateTrial(s, sameEmailSubs);
    if (original) out.push({ duplicate: s, original });
  }
  return out;
}

export interface DuplicateTrialDeps {
  listSubscriptionsForEmail(email: string): Promise<Stripe.Subscription[]>;
}

export type DuplicateTrialResult =
  | { action: 'duplicate'; duplicateId: string; originalId: string; originalStatus: string }
  | { action: 'none' }
  | { action: 'check_failed'; detail: string };

/** Detect only. The caller flags a duplicate for the admin team; it never cancels. */
export async function detectDuplicateTrial(
  email: string,
  newSub: Stripe.Subscription,
  deps: DuplicateTrialDeps,
): Promise<DuplicateTrialResult> {
  if (!email || newSub.status !== 'trialing' || !isMindyAppSubscription(newSub)) return { action: 'none' };
  let subs: Stripe.Subscription[];
  try {
    subs = await deps.listSubscriptionsForEmail(email.trim());
  } catch (err) {
    return { action: 'check_failed', detail: err instanceof Error ? err.message : String(err) };
  }
  if (!subs.some((s) => s.id === newSub.id)) subs = [...subs, newSub];
  const original = findOriginalForDuplicateTrial(newSub, subs);
  return original
    ? { action: 'duplicate', duplicateId: newSub.id, originalId: original.id, originalStatus: original.status }
    : { action: 'none' };
}

/**
 * The duplicate check runs inside checkout.session.completed, BEFORE the access grant, and makes several sequential
 * Stripe calls. Bound it (Reviewers A and B on #2819): a slow Stripe API must never push the webhook past Stripe's
 * window (a retry would re-run the grant). On timeout the result is check_failed and the checkout proceeds.
 */
export const DUPLICATE_TRIAL_CHECK_TIMEOUT_MS = 4000;

export function withCheckTimeout(work: Promise<DuplicateTrialResult>, ms = DUPLICATE_TRIAL_CHECK_TIMEOUT_MS): Promise<DuplicateTrialResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<DuplicateTrialResult>((resolve) => {
    timer = setTimeout(() => resolve({ action: 'check_failed', detail: `duplicate-trial check timed out after ${ms}ms` }), ms);
  });
  return Promise.race([
    work.catch((e: unknown): DuplicateTrialResult => ({ action: 'check_failed', detail: e instanceof Error ? e.message : String(e) })),
    timeout,
  ]).finally(() => clearTimeout(timer));
}
