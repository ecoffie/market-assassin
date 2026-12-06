/**
 * "Get help" support requests → the Mindy team.
 *
 * Used by the help widget on every page (src/lib/support/help-widget.ts) and the /support page.
 *
 * Every request is stamped with a Request-ID and goes to TWO internal targets, in parallel:
 *   A. Slack (first that works wins):
 *        1. SLACK_BOT_TOKEN → chat.postMessage to SLACK_SUPPORT_CHANNEL
 *           (falls back to SLACK_OPS_CHANNEL, then SLACK_SALES_CHANNEL — channels the bot already posts to)
 *        2. SLACK_LEAD_WEBHOOK_URL
 *   B. ALWAYS an email to the team inbox (SUPPORT_INBOX, default admin@getmindy.ai) through shared
 *      sendEmail(), Reply-To = the customer. Its subject and body use a stable, machine-readable
 *      format (see supportEmail) so an agent reading the inbox can pick up every request.
 * A request counts as delivered when at least one target accepted it. If none did, the caller
 * must show the customer the email fallback.
 *
 * Customer receipt (owner-approved 2026-12-02): sendSupportReceipt() sends the address the customer
 * typed a short "we got it" note. The caller sends it ONLY after deliverSupportRequest() returned ok
 * (we never acknowledge a request we lost), and a failed receipt never fails the request.
 */
import { postSlackMessage } from '@/lib/slack/post-message';
import { sendEmail } from '@/lib/send-email';

import { SUPPORT_INBOX_DEFAULT, SUPPORT_TOPICS } from './support-topics';

export { SUPPORT_INBOX_DEFAULT, SUPPORT_TOPICS };

export interface SupportRequestInput {
  name?: string;
  email: string;
  topic: string;
  message: string;
  /** Path the customer was on when they asked (no query string). */
  page?: string;
}

/** A request as delivered: the validated input plus the id and time we stamped on it. */
export interface SupportEnvelope extends SupportRequestInput {
  requestId: string;
  /** ISO-8601 UTC. */
  submittedAt: string;
}

/** Stable inbox subject prefix. An agent reading the support inbox filters on this exact string. */
export const SUPPORT_INBOX_SUBJECT_PREFIX = '[Mindy help] ';

/** Same promise the widget and /support page make ("We usually reply within one business day"). */
export const SUPPORT_REPLY_PROMISE = 'within one business day';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function clean(v: unknown, max: number): string {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

/** Like clean(), but keeps line breaks so a customer's steps stay readable. */
function cleanMessage(v: unknown): string {
  return typeof v === 'string'
    ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 4000)
    : '';
}

/** Keep only the path: a query string can carry tokens or search terms we don't want in Slack. */
function cleanPage(v: unknown): string {
  const s = clean(v, 300);
  if (!s.startsWith('/')) return '';
  return s.split(/[?#]/)[0].slice(0, 200);
}

/** Validate + normalize a raw body. Returns the input or a list of field errors. */
export function parseSupportRequest(body: unknown): { ok: true; input: SupportRequestInput } | { ok: false; errors: string[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const input: SupportRequestInput = {
    name: clean(b.name, 120) || undefined,
    email: clean(b.email, 200).toLowerCase(),
    topic: clean(b.topic, 60),
    message: cleanMessage(b.message),
    page: cleanPage(b.page) || undefined,
  };
  const errors: string[] = [];
  if (!EMAIL_RE.test(input.email)) errors.push('email');
  if (!(SUPPORT_TOPICS as readonly string[]).includes(input.topic)) errors.push('topic');
  if (input.message.length < 5) errors.push('message');
  return errors.length ? { ok: false, errors } : { ok: true, input };
}

/** Stamp a validated request with a fresh Request-ID and submission time. */
export function newSupportEnvelope(i: SupportRequestInput, now: Date = new Date()): SupportEnvelope {
  return { ...i, requestId: crypto.randomUUID(), submittedAt: now.toISOString() };
}

/** Slack mrkdwn escaping: only &, <, > are special. */
export function slackEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function htmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function supportBlocks(i: SupportRequestInput & { requestId?: string }): { text: string; blocks: unknown[] } {
  const e = slackEscape;
  const who = i.name ? `${i.name} (${i.email})` : i.email;
  const text = `Help request: ${i.topic} from ${who}`;
  const fields = [
    `*From*\n${i.name ? e(i.name) + '\n' : ''}<mailto:${encodeURIComponent(i.email).replace(/%40/g, '@')}|${e(i.email)}>`,
    `*Topic*\n${e(i.topic)}`,
  ];
  const context = [
    'Get help · getmindy.ai',
    i.page ? `on ${e(i.page)}` : '',
    'goal: first reply within 1 business day',
    i.requestId ? `Request-ID: ${e(i.requestId)}` : '',
  ].filter(Boolean).join(' · ');
  const blocks = [
    { type: 'header', text: { type: 'plain_text', text: `🛟 ${text}`.slice(0, 150), emoji: true } },
    { type: 'section', fields: fields.map((t) => ({ type: 'mrkdwn', text: t })) },
    { type: 'section', text: { type: 'mrkdwn', text: `*Message*\n${e(i.message).slice(0, 2900)}` } },
    { type: 'context', elements: [{ type: 'mrkdwn', text: context }] },
  ];
  return { text, blocks };
}

/**
 * The team-inbox email. Machine-readable on purpose: one `Label: value` line per header field
 * (Request-ID, From, Name, Topic, optional Page, Submitted-At), a blank line, then `Message:`
 * and the customer's message verbatim.
 */
export function supportEmail(i: SupportEnvelope): { subject: string; html: string; text: string } {
  const subject = `${SUPPORT_INBOX_SUBJECT_PREFIX}${i.topic} — ${i.email}`.slice(0, 200);
  const head: Array<[string, string]> = [
    ['Request-ID', i.requestId],
    ['From', i.email],
    ['Name', i.name || ''],
    ['Topic', i.topic],
  ];
  if (i.page) head.push(['Page', i.page]);
  head.push(['Submitted-At', i.submittedAt]);
  const text = [
    ...head.map(([k, v]) => `${k}: ${v}`),
    '',
    'Message:',
    i.message,
    '',
    '--',
    'Reply to this email to answer the customer.',
  ].join('\n');
  const html = `<p>${head.map(([k, v]) => `<b>${k}:</b> ${htmlEscape(v)}`).join('<br>')}</p>`
    + `<p><b>Message:</b></p><p style="white-space:pre-wrap">${htmlEscape(i.message)}</p>`
    + `<p style="color:#5b6470">Reply to this email to answer the customer.</p>`;
  return { subject, html, text };
}

/** The customer's receipt. Plain and short; every piece of customer text is escaped in HTML. */
export function supportReceiptEmail(i: SupportEnvelope): { subject: string; html: string; text: string } {
  const subject = 'We got your request — Mindy';
  const greeting = i.name ? `Hi ${i.name},` : 'Hi,';
  const intro = `Thanks for reaching out. We received your message about "${i.topic}", and someone on the Mindy team will get back to you ${SUPPORT_REPLY_PROMISE}.`;
  const text = [
    greeting,
    '',
    intro,
    '',
    `Your request ID: ${i.requestId}`,
    '',
    'Your message:',
    i.message.split('\n').map((l) => `> ${l}`).join('\n'),
    '',
    'Reply to this email to add details.',
    '',
    '— The Mindy team',
  ].join('\n');
  const html = `<p>${htmlEscape(greeting)}</p>`
    + `<p>${htmlEscape(intro)}</p>`
    + `<p>Your request ID: <code>${htmlEscape(i.requestId)}</code></p>`
    + `<p>Your message:</p>`
    + `<blockquote style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #d0d5dd;color:#344054;white-space:pre-wrap">${htmlEscape(i.message)}</blockquote>`
    + `<p>Reply to this email to add details.</p>`
    + `<p>— The Mindy team</p>`;
  return { subject, html, text };
}

function supportInbox(): string {
  return process.env.SUPPORT_INBOX || SUPPORT_INBOX_DEFAULT;
}

/**
 * Post a message to the support channel: SLACK_BOT_TOKEN → chat.postMessage to SLACK_SUPPORT_CHANNEL
 * (falls back to SLACK_OPS_CHANNEL, then SLACK_SALES_CHANNEL), then SLACK_LEAD_WEBHOOK_URL.
 * Shared by help requests and the admin support-reply copy so both land in the same place.
 */
export async function postToSupportChannel(msg: { text: string; blocks: unknown[] }): Promise<{ ok: boolean; via?: string; errors: string[] }> {
  const { text, blocks } = msg;
  const channel = process.env.SLACK_SUPPORT_CHANNEL || process.env.SLACK_OPS_CHANNEL || process.env.SLACK_SALES_CHANNEL;
  const errors: string[] = [];

  if (process.env.SLACK_BOT_TOKEN && channel) {
    try {
      const r = await postSlackMessage({ channel, text, blocks });
      if (r.ok) return { ok: true, via: `bot:${channel}`, errors };
      errors.push(`bot:${r.error}`);
    } catch (err) {
      errors.push(`bot:${(err as Error).message}`);
    }
  }

  const url = process.env.SLACK_LEAD_WEBHOOK_URL;
  if (url) {
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, blocks }) });
      if (res.ok) return { ok: true, via: 'webhook', errors };
      errors.push(`webhook:HTTP ${res.status}`);
    } catch (err) {
      errors.push(`webhook:${(err as Error).message}`);
    }
  }
  return { ok: false, errors };
}

async function deliverToSlack(e: SupportEnvelope): Promise<{ via?: string; errors: string[] }> {
  const { via, errors } = await postToSupportChannel(supportBlocks(e));
  return via ? { via, errors } : { errors };
}

/** The team inbox, always. Reply-To is the customer so "Reply" answers them directly. */
async function deliverToInbox(e: SupportEnvelope): Promise<{ ok: boolean; error?: string }> {
  try {
    const mail = supportEmail(e);
    const sent = await sendEmail({
      to: supportInbox(),
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      replyTo: e.email,
      emailType: 'support_request',
      eventSource: 'help_widget',
      transactional: true,
      metadata: { request_id: e.requestId },
    });
    return sent ? { ok: true } : { ok: false, error: 'email:not accepted' };
  } catch (err) {
    return { ok: false, error: `email:${(err as Error).message}` };
  }
}

export interface SupportDelivery {
  /** true when at least one internal target accepted the request. */
  ok: boolean;
  /** Every target that accepted, joined with "+", e.g. "bot:C123+email". */
  via?: string;
  requestId: string;
  envelope: SupportEnvelope;
  /** Targets that failed (also set on success when one of the two failed). */
  error?: string;
}

/** Slack and the team inbox, in parallel. ok = at least one accepted. */
export async function deliverSupportRequest(i: SupportRequestInput | SupportEnvelope): Promise<SupportDelivery> {
  const envelope: SupportEnvelope = 'requestId' in i && i.requestId ? i : newSupportEnvelope(i);
  const [slack, inbox] = await Promise.all([deliverToSlack(envelope), deliverToInbox(envelope)]);
  const via = [slack.via, inbox.ok ? 'email' : undefined].filter(Boolean).join('+');
  const errors = [...slack.errors, ...(inbox.error ? [inbox.error] : [])];
  const base = { requestId: envelope.requestId, envelope };
  if (via) return { ok: true, via, ...base, ...(errors.length ? { error: errors.join('; ') } : {}) };
  return { ok: false, ...base, error: errors.join('; ') || 'no delivery target configured' };
}

/**
 * The customer's receipt. Call ONLY after deliverSupportRequest() returned ok. Never throws:
 * a receipt that fails is logged and the request still stands.
 */
export async function sendSupportReceipt(e: SupportEnvelope): Promise<boolean> {
  try {
    const mail = supportReceiptEmail(e);
    const sent = await sendEmail({
      to: e.email,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      replyTo: supportInbox(),
      emailType: 'support_receipt',
      eventSource: 'help_widget',
      transactional: true,
      metadata: { request_id: e.requestId },
    });
    if (!sent) console.error(`[support] receipt not accepted for request ${e.requestId}`);
    return sent;
  } catch (err) {
    console.error(`[support] receipt failed for request ${e.requestId}:`, (err as Error).message);
    return false;
  }
}
