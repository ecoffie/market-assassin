/**
 * Sales sign-up alert: post every NEW Mindy free sign-up to the sales team's
 * Slack channel so a rep can reach out while the lead is warm.
 *
 * Where it posts: see notifySalesOfSignup. With no sales target configured it is
 * a no-op, so the signup flow behaves exactly as before.
 *
 * Never throws. The signup route runs it with after(), so the new user's response
 * never waits on Slack, and one overall deadline bounds the whole attempt. Any
 * failure is only logged (without the email address).
 */
import type { LeadAttribution } from '@/lib/mindy/lead-attribution';
import { after } from 'next/server';
import { postSlackMessage } from '@/lib/slack/post-message';

export const SALES_SIGNUP_WEBHOOK_ENV = 'SALES_SIGNUP_SLACK_WEBHOOK_URL';
/** One overall deadline for the whole attempt, across every target. */
export const SALES_ALERT_DEADLINE_MS = 3000;
/** Sources that name the signup form itself, not a marketing channel. */
const FORM_SOURCES = new Set(['mindy_signup', 'mindy-signup']);

export interface SalesSignupAlertInput {
  email: string;
  source?: string | null;
  attribution?: LeadAttribution;
  referralCode?: string | null;
  /** true when the DB was down and the signup was queued for later setup. */
  queued?: boolean;
  /** Defaults to now; injectable for tests. */
  at?: Date;
}

// Slack mrkdwn treats &, < and > as control characters.
function esc(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function easternTime(at: Date): string {
  return at.toLocaleString('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) + ' ET';
}

/** Build the Slack message. Pure, so it is unit-tested directly. */
export function buildSalesSignupMessage(input: SalesSignupAlertInput): { text: string } {
  const a = input.attribution || {};
  const rows: Array<[string, string | null | undefined]> = [
    ['Email', input.email],
    ['Signed up', easternTime(input.at || new Date())],
    // Marketing channel first (Codex review): the route's source defaults to the form name.
    ['Source', a.utm_source || (input.source && !FORM_SOURCES.has(input.source) ? input.source : null) || 'direct / unknown'],
    ['Sign-up form', input.source && input.source !== a.utm_source ? input.source : null],
    ['Campaign', [a.utm_medium, a.utm_campaign, a.utm_content].filter(Boolean).join(' · ') || null],
    ['Came from', a.referrer || null],
    ['Referral code', input.referralCode || null],
  ];
  const lines = rows
    .filter(([, v]) => typeof v === 'string' && v.trim())
    .map(([k, v]) => `*${k}:* ${esc(String(v).trim().slice(0, 300))}`);
  const title = input.queued
    ? ':new: *New Mindy sign-up* (queued while the database recovers; may be an existing customer, and a resubmit can repeat this alert)'
    : ':new: *New Mindy sign-up*';
  return { text: [title, ...lines].join('\n') };
}

async function postWebhook(url: string, body: { text: string }, signal: AbortSignal): Promise<boolean> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) console.warn(`[Sales Alert] Slack webhook answered ${res.status}`);
  return res.ok;
}

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(new Error('deadline'));
    else signal.addEventListener('abort', () => reject(new Error('deadline')), { once: true });
  });
}

/**
 * Post the alert to the first sales target that is configured:
 *   1. SALES_SIGNUP_SLACK_WEBHOOK_URL (a dedicated channel for sign-ups)
 *   2. the Mindy Slack bot (SLACK_BOT_TOKEN) in SLACK_SALES_CHANNEL, the channel
 *      the "Contact sales" form already uses
 *   3. SLACK_LEAD_WEBHOOK_URL (the #leads webhook)
 * It deliberately never falls back to the ops channels, because the alert carries
 * a customer email. Resolves true when Slack accepted it; never throws.
 */
export async function notifySalesOfSignup(
  input: SalesSignupAlertInput,
  deadlineMs: number = SALES_ALERT_DEADLINE_MS,
): Promise<boolean> {
  // One deadline across every target: it aborts in-flight webhook fetches, and a
  // bot post still pending at the deadline is abandoned (no fallback afterwards),
  // so a slow Slack can neither stretch the attempt nor double-post via #leads.
  const signal = AbortSignal.timeout(deadlineMs);
  try {
    const message = buildSalesSignupMessage(input);
    const targets: Array<[string, () => Promise<boolean>]> = [];
    const dedicated = process.env[SALES_SIGNUP_WEBHOOK_ENV];
    if (dedicated && dedicated.startsWith('https://hooks.slack.com/')) targets.push(['signup webhook', () => postWebhook(dedicated, message, signal)]);
    const channel = process.env.SLACK_SALES_CHANNEL;
    if (process.env.SLACK_BOT_TOKEN && channel) {
      targets.push(['sales bot', async () => (await Promise.race([postSlackMessage({ channel, text: message.text }), rejectOnAbort(signal)])).ok]);
    }
    const leads = process.env.SLACK_LEAD_WEBHOOK_URL;
    if (leads && leads.startsWith('https://hooks.slack.com/')) targets.push(['leads webhook', () => postWebhook(leads, message, signal)]);

    for (const [name, send] of targets) {
      if (signal.aborted) break;
      try {
        if (await send()) return true;
      } catch (err) {
        console.warn(`[Sales Alert] ${name} failed (non-fatal):`, signal.aborted ? 'deadline reached' : (err as Error)?.message || 'error');
      }
    }
  } catch (err) {
    console.warn('[Sales Alert] failed (non-fatal):', (err as Error)?.message || 'error');
  }
  return false;
}

/**
 * Fire the alert without delaying the signup response. Uses Next's after() so
 * the work runs once the response is sent; where after() is unavailable (no
 * request scope, e.g. unit tests) it falls back to fire-and-forget. Never throws.
 */
export function scheduleSalesSignupAlert(input: SalesSignupAlertInput): void {
  const run = () => notifySalesOfSignup(input).then(() => undefined);
  try {
    after(run);
  } catch {
    void run().catch(() => {});
  }
}
