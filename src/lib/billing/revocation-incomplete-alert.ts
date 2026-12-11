/**
 * Ops alert for a Stripe access revocation that keeps failing (Reviewer B follow-up on #2988, 2026-12-05).
 *
 * When a KV delete or the user_profiles write fails, the webhook answers 500 and Stripe redelivers (the revocation
 * is idempotent). A one-off blip clears on the first redelivery and needs nobody. A failure that is still happening
 * after Stripe has been retrying for PERSISTENT_AFTER_SECONDS means a cancelled customer may still hold paid access,
 * so ops hears about it, at most once per subscription per UTC day (shouldSendAlert; the dedupe state is committed
 * by sendOpsAlert only after Slack accepts, so a failed post is retried on the next redelivery).
 *
 * Never throws: the webhook must still answer 500 so Stripe keeps retrying.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { fingerprint, shouldSendAlert as realShouldSendAlert } from '@/lib/ops-alert-dedup';
import { sendOpsAlert as realSendOpsAlert } from '@/lib/ops-alert';

/** Stripe redelivers within minutes, then backs off for up to 3 days; an hour of failures is not a blip. */
export const PERSISTENT_AFTER_SECONDS = 3600;

export interface RevocationIncompleteInput {
  sb: SupabaseClient | null;
  capability: 'alert_pro' | 'fhc_membership' | 'mindy_app' | 'membership_pro';
  subscriptionId: string;
  email: string;
  eventId: string;
  /** Stripe `event.created` (unix seconds). Redeliveries keep the original value. */
  eventCreated: number;
  kvFailed: boolean;
  profileFailed: boolean;
  /** What failed, when the failure is neither the KV delete nor the profile write (e.g. a combined revoke result). */
  detail?: string;
  nowMs?: number;
}

export interface RevocationIncompleteDeps {
  shouldSendAlert: typeof realShouldSendAlert;
  sendOpsAlert: typeof realSendOpsAlert;
}

export type RevocationAlertOutcome =
  | { alerted: true }
  | { alerted: false; reason: 'transient' | 'suppressed' | 'no_store' | 'delivery_failed' | 'error' };

export function isPersistentFailure(eventCreated: number, nowMs: number): boolean {
  return Number.isFinite(eventCreated) && nowMs / 1000 - eventCreated >= PERSISTENT_AFTER_SECONDS;
}

export async function alertRevocationIncomplete(
  input: RevocationIncompleteInput,
  deps: RevocationIncompleteDeps = { shouldSendAlert: realShouldSendAlert, sendOpsAlert: realSendOpsAlert },
): Promise<RevocationAlertOutcome> {
  try {
    const nowMs = input.nowMs ?? Date.now();
    if (!isPersistentFailure(input.eventCreated, nowMs)) return { alerted: false, reason: 'transient' };

    const key = `stripe_revocation_incomplete:${input.subscriptionId}`;
    const failed = [input.kvFailed ? 'kv' : null, input.profileFailed ? 'profile' : null, input.detail ? 'revoke' : null].filter(Boolean) as string[];
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const print = fingerprint([input.capability, ...failed, day]);

    // No DB to hold the gate: still alert (a missed alert is worse than a duplicate), without a dedupe commit.
    const gate = input.sb ? await deps.shouldSendAlert(input.sb, key, print) : { send: true, reason: 'no-store' as const };
    if (!gate.send) return { alerted: false, reason: 'suppressed' };

    const hours = Math.floor((nowMs / 1000 - input.eventCreated) / 3600);
    const delivery = await deps.sendOpsAlert({
      subject: `Stripe cancellation still not revoked after ${hours}h: ${input.capability} access may still be live`,
      html: `<p>Subscription ${input.subscriptionId} (${input.email}) ended, but revoking ${input.capability} has failed for ${hours}h (${failed.join(' + ')} write failed${input.detail ? `: ${input.detail}` : ''}). Stripe keeps redelivering; each attempt is idempotent.</p><p>Check KV and user_profiles for this email and revoke by hand if the next redelivery also fails.</p><p>Event: ${input.eventId}</p>`,
      alertKey: 'stripe_revocation_incomplete',
      ...(input.sb ? { dedupe: { key, fingerprint: print } } : {}),
    });
    if (!delivery.ok) return { alerted: false, reason: 'delivery_failed' };
    return { alerted: true };
  } catch (e) {
    console.error('[stripe-webhook] revocation-incomplete alert failed (webhook still returns 500):', e);
    return { alerted: false, reason: 'error' };
  }
}
