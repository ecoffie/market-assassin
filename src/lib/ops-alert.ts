// Internal OPS alerts → Slack (not email).
//
// Eric moved all internal ops/health/watchdog notifications off email onto
// Slack (2026-07-01) — the cron watchdog + health-check emails were burying his
// inbox. This is a DROP-IN for `sendEmail({ to, subject, html })` in the ADMIN-
// alert routes only: same call shape, but it posts to Slack and ignores `to`.
//
// Customer-facing email (briefings, magic links, receipts, launch/apex) still
// uses sendEmail — do NOT swap those.
//
// Webhook: reuses the funnels SLACK_LEAD_WEBHOOK_URL (single channel) — set the
// same value in Mindy's env. If unset, it no-ops (never breaks a cron).

import type { SupabaseClient } from '@supabase/supabase-js';
import { getWriteClient } from '@/lib/supabase/server-clients';

export interface OpsAlertArgs {
  subject: string;
  html: string;
  // All of these are accepted for drop-in compat with sendEmail()/sendMail()
  // and IGNORED — Slack posts go to the webhook channel, not an address.
  to?: string;
  from?: string;
  text?: string;
  emailType?: string;
  transactional?: boolean;
  /**
   * Dedupe commit for callers gated by shouldSendAlert(): the key + fingerprint are written to ops_alert_state
   * ONLY after Slack accepts the post, so a failed delivery is retried next run instead of being suppressed 72h.
   */
  dedupe?: { key: string; fingerprint: string };
  /** Stable alert type for the fires log when no dedupe key applies (defaults to the dedupe key, else null). */
  alertKey?: string;
}

type Delivery = { ok: boolean; error?: string; transport: 'bot' | 'webhook' | 'none'; channel: string | null };

// Crude but dependency-free HTML → text for the Slack body.
function htmlToText(html: string): string {
  return html
    .replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/li)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export async function sendOpsAlert(args: OpsAlertArgs): Promise<{ ok: boolean; error?: string }> {
  const d = await deliver(args);
  await recordAlertOutcome(args, d);
  return d.ok ? { ok: true } : { ok: false, error: d.error };
}

async function deliver(args: OpsAlertArgs): Promise<Delivery> {
  const body = htmlToText(args.html).slice(0, 2800); // Slack block text limit is 3000
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: `🚨 ${args.subject}`.slice(0, 150), emoji: true } },
    { type: 'section', text: { type: 'mrkdwn', text: body || '_(no detail)_' } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'Mindy ops alert · getmindy.ai' }] },
  ];

  // PREFER bot-token chat.postMessage to a channel Eric actually watches. The
  // #leads webhook (SLACK_LEAD_WEBHOOK_URL) posts to a MUTED channel, so DB/outage
  // alerts went unseen (2026-07-17). The onboarding digest already posts fine via
  // this exact path (SLACK_BOT_TOKEN → SEO_SLACK_CHANNEL). Point ops at a dedicated
  // channel by setting SLACK_OPS_CHANNEL (e.g. #mindy-alerts) — no code change.
  const token = process.env.SLACK_BOT_TOKEN;
  const channel = process.env.SLACK_OPS_CHANNEL || process.env.SEO_SLACK_CHANNEL || '#seo';
  if (token) {
    try {
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ channel, text: `:rotating_light: *${args.subject}*`, blocks, mrkdwn: true }),
      });
      const result = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (result.ok) return { ok: true, transport: 'bot', channel };
      // Bot not in channel / bad channel id → fall through to the webhook so we still alert.
      console.warn(`[ops-alert] chat.postMessage to ${channel} failed (${result.error}) — trying webhook`);
    } catch (e) {
      console.warn('[ops-alert] chat.postMessage threw — trying webhook:', (e as Error).message);
    }
  }

  // Fallback: a dedicated ops webhook if set, else the shared leads webhook.
  const url = process.env.SLACK_OPS_WEBHOOK_URL || process.env.SLACK_LEAD_WEBHOOK_URL;
  if (!url) {
    console.warn('[ops-alert] no bot-token channel post and no webhook — alert dropped:', args.subject);
    return { ok: false, error: 'no slack target', transport: 'none', channel: null };
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: `:rotating_light: *${args.subject}*`, blocks }),
    });
    if (!res.ok) return { ok: false, error: `Slack HTTP ${res.status}`, transport: 'webhook', channel: 'webhook' };
    return { ok: true, transport: 'webhook', channel: 'webhook' };
  } catch (e) {
    console.error('[ops-alert] Slack post failed:', (e as Error).message);
    return { ok: false, error: (e as Error).message, transport: 'webhook', channel: 'webhook' };
  }
}

/**
 * The record of what was sent (audit 2026-11-29, finding 1: nothing recorded sent alerts). One ops_alert_fires row per
 * attempt, written AFTER the post with its outcome; on success the caller's dedupe state is committed too. Never
 * throws and never blocks the alert: a missing DB / table is logged and skipped.
 */
export async function recordAlertOutcome(args: OpsAlertArgs, d: Delivery, client?: SupabaseClient | null): Promise<void> {
  const sb = client === undefined ? alertStore() : client;
  if (!sb) return;
  const at = new Date().toISOString();
  try {
    const { error } = await sb.from('ops_alert_fires').insert({
      sent_at: at,
      alert_key: args.alertKey ?? args.dedupe?.key ?? null,
      subject: args.subject.slice(0, 300),
      ok: d.ok,
      transport: d.transport,
      channel: d.channel,
      error: d.error ? d.error.slice(0, 300) : null,
    });
    if (error) console.warn('[ops-alert] fires log write failed:', error.message);
  } catch (e) {
    console.warn('[ops-alert] fires log write threw:', (e as Error).message);
  }
  if (d.ok && args.dedupe) {
    try {
      const { error } = await sb.from('ops_alert_state').upsert(
        { alert_key: args.dedupe.key, fingerprint: args.dedupe.fingerprint, last_sent_at: at, updated_at: at },
        { onConflict: 'alert_key' },
      );
      if (error) console.warn('[ops-alert] dedupe state write failed (next run may re-send):', error.message);
    } catch (e) {
      console.warn('[ops-alert] dedupe state write threw (next run may re-send):', (e as Error).message);
    }
  }
}

function alertStore(): SupabaseClient | null {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null;
  try { return getWriteClient(); } catch { return null; }
}
