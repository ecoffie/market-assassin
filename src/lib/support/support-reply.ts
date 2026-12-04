/**
 * "Your problem is fixed" replies to a customer, sent by the admin route /api/admin/support-reply.
 *
 * Policy: docs/agents/customer-fix-fast-lane.md (§5). One plain email to the address that reported the problem,
 * through the shared sendEmail(), with a copy in #mindy-support. Anything that is not "fixed" or a plain status
 * update (refunds, credits, billing amounts, outside links) is NOT fast-lane and is refused here with a reason so
 * the agent hands it to a person.
 *
 * Everything in this file is pure (no I/O) so the guardrails are unit-testable on their own.
 */
import { htmlEscape, slackEscape } from './support-request';

export const SUPPORT_REPLY_KINDS = ['fixed', 'update'] as const;
export type SupportReplyKind = (typeof SUPPORT_REPLY_KINDS)[number];

export const SUPPORT_REPLY_BODY_MAX = 4000;
export const SUPPORT_REPLY_BODY_MIN = 20;
export const SUPPORT_REPLY_SUBJECT_MAX = 150;

export const DEFAULT_SUBJECTS: Record<SupportReplyKind, string> = {
  fixed: 'Fixed: your Mindy request',
  update: 'Update on your Mindy request',
};

export const SUPPORT_REPLY_FOOTER = "Reply to this email if anything still isn't right.";

export interface SupportReplyInput {
  to: string;
  kind: SupportReplyKind;
  requestId: string;
  subject: string;
  body: string;
  prUrl?: string;
  /** Default TRUE: a send needs an explicit `dryRun: false`. */
  dryRun: boolean;
}

const EMAIL_RE = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']{2,}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;
const PR_URL_RE = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/;

/** Plain text from the agent: normalise newlines, drop other control characters, keep line breaks. */
function cleanBody(v: string): string {
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
}

/** Validate + normalize a raw body. Never throws. */
export function parseSupportReply(raw: unknown): { ok: true; input: SupportReplyInput } | { ok: false; errors: string[] } {
  const b = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const errors: string[] = [];

  const to = typeof b.to === 'string' ? b.to.trim().toLowerCase() : '';
  if (!EMAIL_RE.test(to) || to.length > 254) errors.push('to: must be exactly one valid email address');

  const kind = b.kind;
  if (typeof kind !== 'string' || !(SUPPORT_REPLY_KINDS as readonly string[]).includes(kind)) {
    errors.push(`kind: must be one of ${SUPPORT_REPLY_KINDS.join(', ')}`);
  }

  const requestId = typeof b.requestId === 'string' ? b.requestId.trim() : '';
  if (!REQUEST_ID_RE.test(requestId)) errors.push('requestId: required, 1-120 chars of A-Z a-z 0-9 . _ : -');

  let subject = '';
  if (b.subject !== undefined && b.subject !== null && b.subject !== '') {
    if (typeof b.subject !== 'string') errors.push('subject: must be a string');
    else {
      subject = b.subject.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!subject) errors.push('subject: must not be blank');
      if (subject.length > SUPPORT_REPLY_SUBJECT_MAX) errors.push(`subject: max ${SUPPORT_REPLY_SUBJECT_MAX} characters`);
    }
  }

  const body = typeof b.body === 'string' ? cleanBody(b.body) : '';
  if (typeof b.body !== 'string') errors.push('body: required plain text');
  else if (body.length < SUPPORT_REPLY_BODY_MIN) errors.push(`body: at least ${SUPPORT_REPLY_BODY_MIN} characters`);
  else if (body.length > SUPPORT_REPLY_BODY_MAX) errors.push(`body: max ${SUPPORT_REPLY_BODY_MAX} characters`);

  let prUrl: string | undefined;
  if (b.prUrl !== undefined && b.prUrl !== null && b.prUrl !== '') {
    if (typeof b.prUrl !== 'string' || !PR_URL_RE.test(b.prUrl.trim())) errors.push('prUrl: must be a https://github.com/<owner>/<repo>/pull/<n> URL');
    else prUrl = b.prUrl.trim();
  }

  let dryRun = true;
  if (b.dryRun !== undefined) {
    if (typeof b.dryRun !== 'boolean') errors.push('dryRun: must be a boolean (send requires dryRun:false)');
    else dryRun = b.dryRun;
  }

  if (errors.length) return { ok: false, errors };
  const k = kind as SupportReplyKind;
  return { ok: true, input: { to, kind: k, requestId, subject: subject || DEFAULT_SUBJECTS[k], body, prUrl, dryRun } };
}

// ── Guardrails: what is NOT a fast-lane reply ───────────────────────────────────────────────────────────────────

const MONEY_WORDS = /\b(refund\w*|credit\w*|billing|billed|invoice\w*|charged|charges|chargeback\w*|reimburs\w*|compensat\w*|coupon\w*|discount\w*|promo code\w*|prorat\w*|payment\w*|subscription price\w*|free months?)\b/i;
const MONEY_AMOUNT = /[$€£]\s?\d|\b\d[\d,]*(?:\.\d+)?\s?(?:usd|dollars?|bucks)\b/i;

/** http(s) URLs, `www.` hosts, and `host.tld/path` tokens. An email address (x@host) is not a link. */
const LINK_RE = /\bhttps?:\/\/[^\s<>"'()]+|(?<![@\w.-])www\.[a-z0-9.-]+\.[a-z]{2,}[^\s<>"'()]*|(?<![@\w./-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'()]*/gi;

function hostOf(link: string): string | null {
  const withScheme = /^https?:\/\//i.test(link) ? link : `https://${link}`;
  try {
    return new URL(withScheme).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedHost(host: string | null): boolean {
  return !!host && (host === 'getmindy.ai' || host.endsWith('.getmindy.ai'));
}

/**
 * Reasons this reply must go to a person instead (empty = fast-lane OK). Checked on subject + body.
 */
export function guardrailRefusals(subject: string, body: string): string[] {
  const reasons: string[] = [];
  const all = `${subject}\n${body}`;
  const word = all.match(MONEY_WORDS);
  if (word) reasons.push(`mentions refunds/credits/billing ("${word[0]}") — not fast-lane; a person must send this`);
  const amount = all.match(MONEY_AMOUNT);
  if (amount) reasons.push(`mentions a money amount ("${amount[0].trim()}") — not fast-lane; a person must send this`);
  const offending = (all.match(LINK_RE) || []).filter((l) => !isAllowedHost(hostOf(l)));
  if (offending.length) {
    reasons.push(`links outside getmindy.ai (${[...new Set(offending)].slice(0, 3).join(', ')}) — not fast-lane; a person must send this`);
  }
  return reasons;
}

// ── Rendering ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface RenderedSupportReply {
  subject: string;
  html: string;
  text: string;
}

export function renderSupportReply(i: Pick<SupportReplyInput, 'subject' | 'body'>): RenderedSupportReply {
  const paragraphs = i.body
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px;white-space:pre-wrap">${htmlEscape(p)}</p>`)
    .join('');
  const html = '<!doctype html><html><body style="margin:0;padding:0;background:#f5f6f8">'
    + '<div style="max-width:560px;margin:0 auto;padding:24px 16px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Helvetica,Arial,sans-serif;color:#1d2430;font-size:15px;line-height:1.55">'
    + '<div style="font-weight:700;font-size:18px;letter-spacing:.2px;margin-bottom:16px;color:#1d2430">Mindy</div>'
    + `<div style="background:#ffffff;border:1px solid #e3e6eb;border-radius:8px;padding:24px">${paragraphs}</div>`
    + `<p style="margin:16px 0 0;color:#5b6470;font-size:13px">${htmlEscape(SUPPORT_REPLY_FOOTER)}</p>`
    + '</div></body></html>';
  const text = `${i.body}\n\n—\n${SUPPORT_REPLY_FOOTER}\n`;
  return { subject: i.subject, html, text };
}

/**
 * The reporter of a support request, recorded at intake (/api/support) so a reply can only go to the person
 * who asked. Without it the reply route would trust whatever `to` the caller passed.
 */
export const SUPPORT_REQUEST_TTL_SECONDS = 400 * 24 * 60 * 60;
export function supportRequestKvKey(requestId: string): string {
  return `support-request:${requestId}`;
}
export interface SupportRequestRecord { email: string; at: string }
/** Reads a stored record; anything without an email string is treated as absent. */
export function parseSupportRequestRecord(v: unknown): SupportRequestRecord | null {
  const o = typeof v === 'string' ? (() => { try { return JSON.parse(v); } catch { return null; } })() : v;
  return o && typeof o === 'object' && typeof (o as { email?: unknown }).email === 'string'
    ? { email: (o as { email: string }).email, at: String((o as { at?: unknown }).at ?? '') }
    : null;
}
export function sameRecipient(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function supportReplyKvKey(requestId: string, kind: SupportReplyKind): string {
  return `support-reply:${requestId}:${kind}`;
}

/** Short-lived claim so two concurrent sends for one (requestId, kind) cannot both go out. */
export function supportReplyLockKey(requestId: string, kind: SupportReplyKind): string {
  return `support-reply-lock:${requestId}:${kind}`;
}

/** The #mindy-support copy of a reply that was sent. */
export function supportReplySlack(i: SupportReplyInput): { text: string; blocks: unknown[] } {
  const e = slackEscape;
  const text = `Support reply sent (${i.kind}) to ${i.to} · request ${i.requestId}`;
  const context = [`request \`${e(i.requestId)}\``];
  if (i.prUrl) context.push(`<${i.prUrl}|PR>`);
  context.push('sent by /api/admin/support-reply (customer-fix fast lane)');
  return {
    text,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `✉️ Reply sent (${i.kind}) to ${i.to}`.slice(0, 150), emoji: true } },
      { type: 'section', text: { type: 'mrkdwn', text: `*Subject*\n${e(i.subject)}` } },
      { type: 'section', text: { type: 'mrkdwn', text: `*Message*\n${e(i.body).slice(0, 2900)}` } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: context.join(' · ') }] },
    ],
  };
}
