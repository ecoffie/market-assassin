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
// Target: SLACK_BOT_TOKEN → SLACK_OPS_CHANNEL only, with SLACK_OPS_WEBHOOK_URL as the fallback when the bot post
// fails. No SEO-channel or #leads fallback (2026-11-29). If the channel is unset it logs an error, sends nothing and
// never breaks a cron; the attempt is still recorded in ops_alert_fires.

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
  /** The ops_incidents key this post belongs to (src/lib/ops/alert-incidents.ts). Recorded only when given. */
  incidentKey?: string;
}

type Delivery = { ok: boolean; error?: string; transport: 'bot' | 'webhook' | 'none'; channel: string | null };

const SITE = 'https://getmindy.ai';
export const BODY_LIMIT = 2800; // Slack section text limit is 3000

/** Slack mrkdwn needs &, < and > escaped in text; links are emitted as <url|label> AFTER escaping. */
const slackEscape = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * HTML → Slack mrkdwn. Links KEEP their URL (audit 2026-11-29, finding 2: every <a href> used to lose it, and for
 * several watchdogs the link was the only "what to do"). A site-relative href is made absolute on getmindy.ai; a
 * non-http(s) href (javascript:, mailto:) keeps only its label.
 */
export function htmlToSlack(html: string): string {
  const links: string[] = [];
  const withTokens = html.replace(/<a\b[^>]*\bhref\s*=\s*(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, _q, href: string, inner: string) => {
    const label = decode(inner.replace(/<[^>]+>/g, '')).trim();
    const raw = decode(href).trim();
    const url = raw.startsWith('/') && !raw.startsWith('//') ? `${SITE}${raw}` : raw;
    if (!/^https?:\/\/[^\s<>|]+$/i.test(url)) return label;
    links.push(`<${url}|${(label || url).replace(/[<>|]/g, '').replace(/&/g, '&amp;')}>`);
    return `\u0000L${links.length - 1}\u0000`;
  });
  const text = slackEscape(decode(withTokens
    .replace(/<\s*(br|\/p|\/div|\/h[1-6]|\/li|\/pre)\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')))
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
  return text.replace(/\u0000L(\d+)\u0000/g, (_m, i: string) => links[Number(i)] ?? '');
}

function decode(t: string): string {
  return t.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** Cut at the limit without splitting a <url|label> link, and say so. */
export function truncateBody(body: string, limit = BODY_LIMIT): string {
  if (body.length <= limit) return body;
  const marker = '\n… (truncated)';
  let cut = body.slice(0, limit - marker.length);
  const open = cut.lastIndexOf('<');
  if (open > cut.lastIndexOf('>')) cut = cut.slice(0, open);
  return cut + marker;
}

export async function sendOpsAlert(args: OpsAlertArgs): Promise<{ ok: boolean; error?: string }> {
  const d = await deliver(args);
  await recordAlertOutcome(args, d);
  return d.ok ? { ok: true } : { ok: false, error: d.error };
}

/**
 * Where ops alerts go. ONLY SLACK_OPS_CHANNEL (audit 2026-11-29, finding 2): the old fallbacks put ops alerts in the
 * SEO channel ('#seo') or the muted #leads webhook. The one fallback kept is SLACK_OPS_WEBHOOK_URL — a dedicated ops
 * webhook, which carries its own channel — used when SLACK_OPS_CHANNEL is unset or the bot post fails. Neither set →
 * log loudly and send nothing (the fires log records it).
 */
export function opsTarget(env: NodeJS.ProcessEnv = process.env): { token: string | null; channel: string | null; webhook: string | null } {
  return { token: env.SLACK_BOT_TOKEN || null, channel: env.SLACK_OPS_CHANNEL || null, webhook: env.SLACK_OPS_WEBHOOK_URL || null };
}

async function deliver(args: OpsAlertArgs): Promise<Delivery> {
  const body = truncateBody(htmlToSlack(args.html));
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: `🚨 ${args.subject}`.slice(0, 150), emoji: true } },
    { type: 'section', text: { type: 'mrkdwn', text: body || '_(no detail)_' } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: 'Mindy ops alert · getmindy.ai' }] },
  ];
  const fallbackText = `:rotating_light: *${slackEscape(args.subject)}*`;
  const { token, channel, webhook } = opsTarget();

  if (!channel && !webhook) {
    console.error(`[ops-alert] neither SLACK_OPS_CHANNEL nor SLACK_OPS_WEBHOOK_URL is set — ALERT NOT SENT (no SEO/leads fallback by design): ${args.subject}`);
    return { ok: false, error: 'SLACK_OPS_CHANNEL unset', transport: 'none', channel: null };
  }

  let botError: string | null = null;
  if (!channel) {
    // A webhook carries its own channel: with no SLACK_OPS_CHANNEL, the dedicated ops webhook still delivers.
    botError = 'SLACK_OPS_CHANNEL unset';
    console.error(`[ops-alert] SLACK_OPS_CHANNEL is not set — using SLACK_OPS_WEBHOOK_URL: ${args.subject}`);
  } else if (token) {
    try {
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ channel, text: fallbackText, blocks, mrkdwn: true, unfurl_links: false }),
      });
      const result = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (result.ok) return { ok: true, transport: 'bot', channel };
      botError = result.error ?? `HTTP ${res.status}`;
    } catch (e) {
      botError = (e as Error).message;
    }
    console.warn(`[ops-alert] chat.postMessage to ${channel} failed (${botError})${webhook ? ' — trying the ops webhook' : ''}`);
  } else {
    botError = 'SLACK_BOT_TOKEN unset';
  }

  if (!webhook) {
    console.error(`[ops-alert] ALERT NOT SENT (${botError}; no SLACK_OPS_WEBHOOK_URL): ${args.subject}`);
    return { ok: false, error: botError, transport: token ? 'bot' : 'none', channel };
  }
  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: fallbackText, blocks }),
    });
    if (!res.ok) return { ok: false, error: `bot: ${botError}; webhook: HTTP ${res.status}`, transport: 'webhook', channel: 'ops-webhook' };
    return { ok: true, transport: 'webhook', channel: 'ops-webhook' };
  } catch (e) {
    console.error('[ops-alert] ops webhook post failed:', (e as Error).message);
    return { ok: false, error: `bot: ${botError}; webhook: ${(e as Error).message}`, transport: 'webhook', channel: 'ops-webhook' };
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
      // Only when given: the column arrives with 20261129_ops_incidents_lifecycle.sql, after the fires table itself.
      ...(args.incidentKey ? { incident_key: args.incidentKey } : {}),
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
