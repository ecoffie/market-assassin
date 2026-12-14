/**
 * Sales sign-up alert: post every NEW Mindy free sign-up to the sales team's
 * Slack channel so a rep can reach out while the lead is warm.
 *
 * Where it posts: see notifySalesOfSignup. With no sales target configured it is
 * a no-op, so the signup flow behaves exactly as before.
 *
 * Never throws and never blocks the signup for long: a short timeout bounds the
 * Slack call, and any failure is only logged (without the email address).
 */
import type { LeadAttribution } from '@/lib/mindy/lead-attribution';
import { postSlackMessage } from '@/lib/slack/post-message';

export const SALES_SIGNUP_WEBHOOK_ENV = 'SALES_SIGNUP_SLACK_WEBHOOK_URL';
const SLACK_TIMEOUT_MS = 3000;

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
    ['Source', input.source || a.utm_source || 'direct / unknown'],
    ['Campaign', [a.utm_medium, a.utm_campaign, a.utm_content].filter(Boolean).join(' · ') || null],
    ['Came from', a.referrer || null],
    ['Referral code', input.referralCode || null],
  ];
  const lines = rows
    .filter(([, v]) => typeof v === 'string' && v.trim())
    .map(([k, v]) => `*${k}:* ${esc(String(v).trim().slice(0, 300))}`);
  const title = input.queued
    ? ':new: *New Mindy sign-up* (queued: their setup email is delayed while the database recovers)'
    : ':new: *New Mindy sign-up*';
  return { text: [title, ...lines].join('\n') };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); }),
  ]).finally(() => clearTimeout(timer));
}

async function postWebhook(url: string, body: { text: string }): Promise<boolean> {
  const res = await withTimeout(fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), SLACK_TIMEOUT_MS);
  if (!res.ok) console.warn(`[Sales Alert] Slack webhook answered ${res.status}`);
  return res.ok;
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
export async function notifySalesOfSignup(input: SalesSignupAlertInput): Promise<boolean> {
  const message = buildSalesSignupMessage(input);
  const targets: Array<[string, () => Promise<boolean>]> = [];
  const dedicated = process.env[SALES_SIGNUP_WEBHOOK_ENV];
  if (dedicated && dedicated.startsWith('https://hooks.slack.com/')) targets.push(['signup webhook', () => postWebhook(dedicated, message)]);
  const channel = process.env.SLACK_SALES_CHANNEL;
  if (process.env.SLACK_BOT_TOKEN && channel) {
    targets.push(['sales bot', async () => (await withTimeout(postSlackMessage({ channel, text: message.text }), SLACK_TIMEOUT_MS)).ok]);
  }
  const leads = process.env.SLACK_LEAD_WEBHOOK_URL;
  if (leads && leads.startsWith('https://hooks.slack.com/')) targets.push(['leads webhook', () => postWebhook(leads, message)]);

  for (const [name, send] of targets) {
    try {
      if (await send()) return true;
    } catch (err) {
      console.warn(`[Sales Alert] ${name} failed (non-fatal):`, (err as Error)?.message || 'error');
    }
  }
  return false;
}
