import { assertNoLegacyDestinations } from '@/lib/email/legacy-destination-guard';
import { reservedDomainBlock } from '@/lib/email/reserved-domains';
import { fillUnsubscribePlaceholder, fillUnsubscribePlaceholderText, listUnsubscribeHeaders, UNSUBSCRIBE_URL_PLACEHOLDER } from '@/lib/email/unsubscribe';

// No signing secret: the signed-in-safe preferences page (never the token-only /alerts/preferences).
const MINDY_UNSUB_FALLBACK = MINDY_PREFERENCES_URL;
import { Resend } from 'resend';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { createSecureAccessUrl } from '@/lib/access-links';
import { appendEmailUtm } from '@/lib/engagement';
import { MINDY_PREFERENCES_URL } from '@/lib/mindy/email-branding';

// Where a PAYING customer lands from a purchase email: the product (the Map). Not
// /market-intelligence — that is an upgrade page (plan cards + trial links) whose email box
// routes to legacy /briefings (src/lib/email/legacy-destination-guard.ts).
const MINDY_PRODUCT_URL = 'https://getmindy.ai/opportunity-map';

// Resend is the ONLY Mindy product-email provider. There is no fallback: the old
// Office365 SMTP fallback authenticated as a govcongiants.com mailbox, so a Resend
// failure silently moved Mindy mail onto another company's domain (last fired
// 2026-08-03, 27 profile_reminder sends). A Resend failure now throws.
const resendApiKey = process.env.RESEND_API_KEY?.replace(/\\n$/, '').trim();
const resend = resendApiKey ? new Resend(resendApiKey) : null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: SupabaseClient<any> | null = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

/**
 * Generic email sending function - Resend only. A provider failure throws; it never
 * changes the sender domain.
 */
interface SendEmailParams {
  to: string;
  subject: string;
  html: string;
  text?: string;
  from?: string;
  // Optional Reply-To. Lets a send from a SEND-ONLY domain (e.g. Resend's
  // mail.getmindy.ai, which has no inbox) route replies to a real receiving
  // address (e.g. the hello@getmindy.ai Google Group). Omit = no reply-to header.
  replyTo?: string;
  emailType?: string;
  eventSource?: string;
  tags?: Record<string, string | number | boolean | null | undefined>;
  metadata?: Record<string, unknown>;
  // Transactional emails (auth, 2FA, password reset, purchase receipts) BYPASS the
  // suppression list + daily cap — the user expects them in response to an action.
  // Default false = it's a digest/alert/marketing email and IS guarded (#58).
  transactional?: boolean;
  /**
   * Called with the guard's reason when the send is BLOCKED before any provider call (the only case
   * sendEmail returns false). Callers that must tell a confirmed recipient suppression
   * (`suppressed:<reason>`) apart from a failed suppression LOOKUP (`suppression_check_failed`, a
   * database error) read it here; `false` alone cannot distinguish them.
   */
  onBlocked?: (reason: string) => void;
  /**
   * Called once a provider has ACCEPTED the message (the only case sendEmail returns true),
   * with which provider took it and its message id. Acceptance is not delivery — bounces arrive
   * later through the Resend webhook. Callers that must report what actually happened read it
   * here; `true` alone cannot say which provider, or prove which message.
   */
  onSent?: (info: { provider: 'resend'; providerMessageId: string | null }) => void;
  /**
   * Opt-in for callers that must report exactly what happened (the Mindy Launch confirmation).
   * Default false keeps today's behaviour for every other stream.
   *
   * When true: if Resend's outcome is UNKNOWN — no response (network error, timeout, lost
   * response) or a 5xx — sendEmail throws EmailOutcomeUnknownError, because Resend may already
   * have accepted the message. An explicit Resend rejection (4xx, e.g. validation or rate limit)
   * throws a plain Error: Resend definitely did not take it. Without strictOutcome every Resend
   * failure throws a plain Error.
   */
  strictOutcome?: boolean;
}

/**
 * The only domain Mindy product email may be sent FROM: the Resend-verified sending domain.
 * Verified 2026-10-27 against Resend's domain list (mail.getmindy.ai = verified; nothing else
 * we own is). Any other sender, and *@govcongiants.com in particular, is refused before the
 * provider call, so a stray EMAIL_FROM or caller override can never put Mindy mail on another
 * company's domain.
 */
export const MINDY_SENDER_DOMAINS: ReadonlySet<string> = new Set(['mail.getmindy.ai']);

/** Domain of a From header (`Name <a@b.c>` or `a@b.c`), lowercased; null if unparseable. */
export function senderDomain(fromAddress: string): string | null {
  const addr = (fromAddress.match(/<([^>]+)>/)?.[1] ?? fromAddress).trim();
  const at = addr.lastIndexOf('@');
  if (at < 1 || at === addr.length - 1) return null;
  return addr.slice(at + 1).toLowerCase();
}

/** Thrown when a send would use a From domain outside MINDY_SENDER_DOMAINS. Nothing is sent. */
export class UnapprovedSenderError extends Error {
  readonly fromAddress: string;
  constructor(fromAddress: string) {
    super(`refusing to send: From "${fromAddress}" is not an approved Mindy sender domain (${[...MINDY_SENDER_DOMAINS].join(', ')})`);
    this.name = 'UnapprovedSenderError';
    this.fromAddress = fromAddress;
  }
}

/**
 * Thrown when Resend returns an error and the message definitely was not sent (or, without
 * `strictOutcome`, for every Resend error). Carries Resend's status + error name so callers can
 * tell a bad recipient (422 "Invalid `to` field") from an outage without parsing a string.
 */
export class ResendSendError extends Error {
  readonly provider = 'resend' as const;
  readonly statusCode: number | null;
  readonly resendName: string | null;
  constructor(statusCode: number | null, resendName: string | null, detail: string) {
    super(`Resend send failed${statusCode ? ` (${statusCode})` : ''}: ${detail}`);
    this.name = 'ResendSendError';
    this.statusCode = statusCode;
    this.resendName = resendName;
  }
}

/** Thrown only under `strictOutcome`: a provider may or may not have accepted the message. */
export class EmailOutcomeUnknownError extends Error {
  readonly provider: 'resend';
  constructor(provider: 'resend', detail: string) {
    super(`outcome unknown at ${provider}: ${detail}`);
    this.name = 'EmailOutcomeUnknownError';
    this.provider = provider;
  }
}

/**
 * Resend SDK (6.x) never throws: a network error, timeout or unreadable response comes back as
 * `{ error: { statusCode: null } }`, the same shape as a rejection. Only a 4xx is an explicit
 * "not accepted". No status (no response) or a 5xx cannot rule out acceptance.
 */
export function resendErrorIsExplicitRejection(error: { statusCode?: number | null } | null | undefined): boolean {
  const code = error?.statusCode;
  return typeof code === 'number' && code >= 400 && code < 500;
}

// Transactional emailTypes that ALWAYS bypass the cap/suppression — an EXPLICIT
// allowlist, not keyword-matching (audit #58 caught `bootcamp_profile_setup`
// false-matching "setup" — a bulk marketing blast must NOT bypass the cap; and
// `welcome_alerts` was being capped when it should always deliver). Keep this list
// in sync with the real emailType strings each sender passes.
const TRANSACTIONAL_TYPES = new Set([
  'two_factor_code', 'mi_account_setup', 'mi_password_reset', 'mindy_free_signup',
  'team_invite', 'welcome_alerts', 'magic_link', 'purchase_receipt', 'access_grant',
  'email_verification', 'mi_signup', 'account_verification', 'access_code',
]);
function isTransactionalType(emailType?: string): boolean {
  if (!emailType) return false;
  if (TRANSACTIONAL_TYPES.has(emailType)) return true;
  // Narrow keyword fallback for genuinely transactional-only words (NOT "setup",
  // which appears in marketing onboarding nudges like bootcamp_profile_setup).
  return /(two_factor|password_reset|magic_link|_receipt|access_grant|verification)/i.test(emailType);
}

// Cap-EXEMPT but suppression-RESPECTED: an expected, time-boxed event sequence the
// recipient registered for (Mindy Launch reminders + the post-event offer). These
// must always reach a registrant on the day regardless of the 3/day cap, but a
// person who UNSUBSCRIBED still gets honored (unlike fully-transactional types).
const CAP_EXEMPT_TYPES = new Set([
  'mindy_launch_confirmation', 'mindy_launch_reminder', 'mindy_launch_lifetime',
  'mindy_apex_offer', // the post-event referral offer — same registrant sequence
  // THE PRODUCT ITSELF must not lose to marketing mail. The cap is first-come,
  // first-served across every stream, so an upgrade drip or a nudge that happened
  // to send earlier in the same 24h could push the daily alert over 3/day and get
  // it recorded as `send_guard_blocked` — the paid user silently loses the thing
  // they signed up for while still receiving the upsell.
  // Real case (2026-07-31): <customer email>, a paying user with 12
  // NAICS and 40 keywords, was blocked out of his alert after an upgrade_drip_d1
  // and several 2FA codes filled his quota. He emailed support saying alerts had
  // stopped.
  // Safe to exempt: daily_alert sends AT MOST once per user per day (the cron's
  // alreadyProcessedToday guard enforces that), so this cannot become a volume
  // leak — it only guarantees the one send wins its slot. Suppression is still
  // respected, so unsubscribes and bounces are untouched.
  'daily_alert',
  'weekly_alert', // same argument, once per week
  // Map Alert is the same product class: the user saved a search and asked to be
  // emailed new matches. Measured 2026-09-09: 10 consecutive daily cron errors,
  // email_send_rejected=12–30, because daily_alert (cap-exempt, still counted)
  // fires in the same 11:00 UTC window and fills the 3/day cap first. Bound:
  // the cron stamps last_seen only after a successful send, so one email per
  // saved search per day of new matches. A user with N watches opted into N
  // emails. Suppression still honored.
  'saved_search_alert',
]);

/**
 * PROMOTIONAL streams — marketing, upsell and re-engagement mail. These stop ONE
 * SLOT EARLY (see emailGuardBlock) so they cannot spend a recipient's last daily
 * slot ahead of the product email that person is paying for. A promo can wait a
 * day; a daily alert cannot.
 *
 * Enumerated from the real emailType strings observed in email_provider_sends over
 * the trailing 30 days (2026-08-03) — NOT guessed. Anything not listed keeps the
 * full cap, so a new stream fails OPEN (sends) rather than being silently throttled
 * by a list nobody remembered to update.
 */
const PROMOTIONAL_TYPES = new Set([
  'upgrade_drip_d1', 'upgrade_drip_d3', 'upgrade_drip_d7', 'upgrade_drip_d14',
  'profile_reminder',   // re-engagement nudge
  'zero_alert_nudge',   // re-engagement nudge
  'free_resource',      // lead-magnet delivery
]);

/**
 * Global send guard (#58) — checks BEFORE any provider call, across ALL ~15 email
 * streams. Returns a reason string to BLOCK, or null to allow. Transactional
 * emails always pass. Eric: <customer email> got 12 emails/day → churned;
 * no single stream was at fault, there was just no global cap.
 */
const DAILY_EMAIL_CAP = Number(process.env.EMAIL_DAILY_CAP || 3); // non-transactional / recipient / day
async function emailGuardBlock(to: string, emailType: string | undefined, transactional: boolean): Promise<string | null> {
  const email = to.toLowerCase().trim();
  // NEVER email a synthetic Coach-Mode client address. {workspaceId}@clients.getmindy.ai
  // is an internal namespace with no MX record — a client row whose
  // alert_recipient_email was never set would otherwise hard-bounce to a non-mail
  // domain, damaging the sender reputation every real Mindy email depends on.
  // Unconditional: even "transactional" must not be delivered here.
  if (email.endsWith('@clients.getmindy.ai')) return 'synthetic_client_address';
  // NEVER email a reserved test domain (example.com, .test, .invalid…) from a deployment: undeliverable by definition.
  // Health checks use unique synthetic addresses there so they never send real mail.
  const reserved = reservedDomainBlock(email);
  if (reserved) return reserved;
  // email_suppressions is MAILBOX suppression (hard bounce, complaint, provider list,
  // repeated transient bounce — written by the Resend webhook, src/lib/email/suppression.ts).
  // It blocks every non-transactional stream below. User-initiated transactional mail
  // (password reset, 2FA, receipts) deliberately bypasses it; Resend's own list is the
  // backstop there. The PRODUCT preference alerts_enabled is NOT consulted here at all —
  // it only shapes the alert crons' audiences — so turning alerts off can never block
  // security mail.
  if (transactional || isTransactionalType(emailType)) return null;
  // 1) Suppression list (unsubscribe / complaint / bounce / frequency). Its own try: a THROWN lookup failure
  //    (client construction, network, a driver exception) must fail closed exactly like a returned error. Before,
  //    it reached the cap's blanket fail-open catch below and the email was sent.
  let suppression: { data: { reason: string } | null; error: unknown };
  try {
    suppression = await getSupabase().from('email_suppressions').select('reason').eq('user_email', email).maybeSingle();
  } catch (e) {
    console.error('[SendEmail] suppression lookup threw (blocking):', e instanceof Error ? e.message : e);
    return 'suppression_check_failed';
  }
  try {
    const sb = getSupabase();
    const { data: supp, error: suppErr } = suppression;
    // SUPPRESSION FAILS CLOSED. The blanket fail-open below is right for the CAP -- a guard
    // bug must not block mail someone is waiting for -- but it is wrong here. A failed
    // lookup and "not suppressed" are indistinguishable, and getting it wrong means mailing
    // someone who unsubscribed or filed a complaint. That is a legal and deliverability
    // problem, not an inconvenience, and it is unrecoverable once sent.
    //
    // Skipping one email to someone who was probably fine costs almost nothing. Sending one
    // to someone who asked us to stop costs the sender reputation every Mindy email depends
    // on. Asymmetric risk, so the tie goes to not sending.
    if (suppErr) return 'suppression_check_failed';
    if (supp) return `suppressed:${supp.reason}`;
    // 2) Per-recipient daily cap across every stream — EXCEPT cap-exempt event
    //    sequences (Mindy Launch), which the registrant expects on the day.
    if (emailType && CAP_EXEMPT_TYPES.has(emailType)) return null;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error: capErr } = await sb.from('email_provider_sends')
      .select('*', { count: 'exact', head: true })
      .eq('user_email', email).gte('sent_at', since);
    // The CAP keeps its fail-open: a count failure means we cannot prove the recipient is
    // over quota, and blocking a daily alert on an unproven suspicion is the worse error.
    // Logged so a silent counting outage cannot masquerade as "nobody hit the cap today".
    if (capErr) console.error('[SendEmail] daily-cap count failed (allowing send):', capErr.message);

    // PROMOTIONAL MAIL YIELDS TO PRODUCT MAIL.
    // The cap alone is first-come, first-served, so whichever stream happens to run
    // first that day wins the slot — and the marketing crons run all day while the
    // daily alert lands once each morning. Exempting daily_alert (above) stops it
    // being blocked, but does nothing to stop a drip filling the inbox ahead of it.
    // So promotional streams stop one slot EARLY, reserving headroom for the
    // product email the user actually pays for. A promo is never worth spending a
    // recipient's last slot: it can wait a day, an alert cannot.
    const effectiveCap = emailType && PROMOTIONAL_TYPES.has(emailType)
      ? Math.max(1, DAILY_EMAIL_CAP - 1)
      : DAILY_EMAIL_CAP;
    if ((count ?? 0) >= effectiveCap) {
      return emailType && PROMOTIONAL_TYPES.has(emailType)
        ? `daily_cap_promo_yield:${count}/${effectiveCap}`
        : `daily_cap:${count}/${DAILY_EMAIL_CAP}`;
    }
  } catch (e) {
    // Fail OPEN (send) on guard errors — never let a guard bug block real email.
    console.error('[SendEmail] guard check failed (allowing):', e);
  }
  return null;
}

function sanitizeResendTagValue(value: unknown): string {
  return String(value ?? 'unknown')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 256) || 'unknown';
}

function toResendTags(tags?: SendEmailParams['tags']) {
  return Object.entries(tags || {})
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .map(([name, value]) => ({
      name: sanitizeResendTagValue(name),
      value: sanitizeResendTagValue(value),
    }));
}

async function recordProviderSend({
  provider,
  providerMessageId,
  to,
  subject,
  emailType,
  eventSource,
  tags,
  metadata,
  status,
}: {
  provider: 'resend';
  providerMessageId?: string | null;
  to: string;
  subject: string;
  emailType?: string;
  eventSource?: string;
  tags?: SendEmailParams['tags'];
  metadata?: Record<string, unknown>;
  status: string;
}) {
  try {
    // Plain insert (NOT upsert-with-onConflict). The dedup index
    // idx_eps_provider_msg is PARTIAL (WHERE provider_message_id IS NOT NULL),
    // and PostgREST's onConflict cannot target a partial index — so the old
    // upsert threw 42P10 for every Resend send (which always has a message id)
    // and the catch below silently dropped the row. Only the (since-removed)
    // Office365 fallback rows ever recorded. A plain insert records both;
    // the partial unique index still rejects a true duplicate (same
    // provider+message_id), which lands in the catch as a harmless no-op.
    await getSupabase()
      .from('email_provider_sends')
      .insert({
        provider,
        provider_message_id: providerMessageId || null,
        user_email: to.toLowerCase().trim(),
        subject,
        email_type: emailType || null,
        event_source: eventSource || null,
        tags: tags || {},
        metadata: metadata || {},
        status,
        sent_at: new Date().toISOString(),
    });
  } catch (error) {
    console.error('[SendEmail] Failed to record provider send:', error);
  }
}

export async function sendEmail({
  to,
  subject,
  html,
  text,
  from,
  replyTo,
  emailType,
  eventSource,
  tags,
  metadata,
  transactional,
  onBlocked,
  onSent,
  strictOutcome,
}: SendEmailParams): Promise<boolean> {
  // GLOBAL SEND GUARD (#58) — suppression + per-recipient daily cap, across every
  // stream, BEFORE we touch any provider. Transactional bypasses.
  const block = await emailGuardBlock(to, emailType, !!transactional);
  if (block) {
    console.log(`[SendEmail] 🛑 blocked ${to} (${emailType || 'general'}): ${block}`);
    try { onBlocked?.(block); } catch { /* a reporting callback must never turn a block into a throw */ }
    return false;
  }

  // EMAIL MIGRATION GUARD — inspect the RENDERED payload, the artifact actually handed to
  // the provider. A daily briefing's footer sent users to /briefings while the template
  // source looked fine, because the destination came from a shared constant three files
  // away. Checking here means every sender inherits the rule, including new ones.
  // Non-production throws; production logs and still sends (a bad landing beats a dropped
  // alert). Unwraps /api/track so a legacy path cannot hide inside a redirect.
  assertNoLegacyDestinations({ html, text, subject, emailType });

  // Mindy transactional sender. mail.getmindy.ai is the verified Resend sending domain
  // (proven in the Mindy Launch); EMAIL_FROM overrides in prod. Everything from Mindy.
  const fromEmail = process.env.EMAIL_FROM || 'alerts@mail.getmindy.ai';
  const fromName = process.env.MINDY_FROM_NAME || "Mindy";
  const fromAddress = from || `${fromName} <${fromEmail}>`;
  // Replies to transactional email route to the support Google Group unless the caller
  // set an explicit reply-to (e.g. event follow-ups reply to the user). Marketing/bulk
  // (reply-to hello@getmindy.ai) is sent via GHL, not this path.
  const replyToAddress = replyTo || process.env.EMAIL_REPLY_TO || 'admin@getmindy.ai';

  // Sender isolation: refuse any From outside the verified Mindy domain BEFORE any provider
  // call. Definite non-send, so a plain error (never "outcome unknown").
  const domain = senderDomain(fromAddress);
  if (!domain || !MINDY_SENDER_DOMAINS.has(domain)) {
    console.error(`[SendEmail] ❌ unapproved sender "${fromAddress}" for ${to}; not sending`);
    throw new UnapprovedSenderError(fromAddress);
  }

  // Resend is the only provider. No API key = a definite non-send: fail loudly rather
  // than reaching for another transport (or another company's domain).
  if (!resend) {
    console.error(`[SendEmail] ❌ RESEND_API_KEY not configured; not sending to ${to}`);
    throw new Error('Email provider unavailable: RESEND_API_KEY is not configured (Mindy has no fallback sender)');
  }

  // ONE-CLICK UNSUBSCRIBE (Eric, 2026-11-27). Every non-transactional send carries RFC 8058 List-Unsubscribe headers
  // (Gmail/Yahoo bulk-sender requirement) and the footer placeholder becomes this recipient's signed link
  // (src/lib/email/unsubscribe.ts). Transactional mail (receipts, password, 2FA) carries no unsubscribe.
  const isTransactional = !!transactional || isTransactionalType(emailType);
  let unsubHeaders: Record<string, string> = {};
  try {
    if (!isTransactional) unsubHeaders = listUnsubscribeHeaders(to, emailType);
    html = fillUnsubscribePlaceholder(html, to, emailType);
    if (text) text = fillUnsubscribePlaceholderText(text, to, emailType);
  } catch (e) {
    // No signing secret: never ship a raw placeholder or an unsigned link. The footer falls back to the
    // preferences page (sign-in), and the missing header is logged loudly.
    console.error('[SendEmail] unsubscribe link could not be signed; footer falls back to preferences:', e instanceof Error ? e.message : e);
    html = html.split(UNSUBSCRIBE_URL_PLACEHOLDER).join(`${MINDY_UNSUB_FALLBACK}`);
    if (text) text = text.split(UNSUBSCRIBE_URL_PLACEHOLDER).join(MINDY_UNSUB_FALLBACK);
  }

  const resendTags = toResendTags(tags);
  let sendResult: Awaited<ReturnType<typeof resend.emails.send>>;
  try {
    sendResult = await resend.emails.send({
      from: fromAddress,
      to: [to],
      replyTo: replyToAddress,
      subject,
      html,
      text: text || html.replace(/<[^>]*>/g, ''),
      tags: resendTags.length > 0 ? resendTags : undefined,
      headers: {
        'X-GCG-Email-Type': sanitizeResendTagValue(emailType || 'general'),
        'X-GCG-Event-Source': sanitizeResendTagValue(eventSource || 'general'),
        ...unsubHeaders,
      },
    });
  } catch (thrown) {
    // SDK 6.x reports failures as `{ error }` rather than throwing, so a throw here is
    // unexpected and we cannot tell whether Resend took the message.
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    console.error(`[SendEmail] ❌ Resend threw for ${to} (no fallback):`, detail);
    if (strictOutcome) throw new EmailOutcomeUnknownError('resend', `threw: ${detail}`);
    throw thrown;
  }
  const { data, error } = sendResult;

  if (error) {
    const status = (error as { statusCode?: number | null }).statusCode;
    console.error(`[SendEmail] ❌ Resend failed for ${to} (no fallback):`, error);
    if (strictOutcome && !resendErrorIsExplicitRejection(error as { statusCode?: number | null })) {
      // Resend may have accepted it; the caller must not report failed or retry blindly.
      throw new EmailOutcomeUnknownError('resend', `${status ?? 'no response'}: ${error.message}`);
    }
    throw new ResendSendError(status ?? null, (error as { name?: string }).name ?? null, error.message);
  }

  await recordProviderSend({
    provider: 'resend',
    providerMessageId: data?.id,
    to,
    subject,
    emailType,
    eventSource,
    tags,
    metadata,
    status: 'sent',
  });

  console.log(`[SendEmail] ✅ Sent via Resend to ${to}: ${subject}`);
  try { onSent?.({ provider: 'resend', providerMessageId: data?.id ?? null }); } catch { /* reporting must never turn a send into a throw */ }
  return true;
}

interface SendAccessCodeEmailParams {
  to: string;
  companyName?: string;
  accessCode: string;
  accessLink: string;
}

interface SendDatabaseAccessEmailParams {
  to: string;
  customerName?: string;
  accessLink: string;
}

interface SendOpportunityHunterProEmailParams {
  to: string;
  customerName?: string;
}

// Email for Federal Contractor Database access
export async function sendDatabaseAccessEmail({
  to,
  customerName,
  accessLink,
}: SendDatabaseAccessEmailParams): Promise<boolean> {
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');
  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #1e3a8a 0%, #1e40af 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #93c5fd; margin: 10px 0 0 0;">Federal Contractor Database</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1e3a8a; margin-top: 0;">Thank You for Your Purchase!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Your payment has been confirmed. You now have <strong>lifetime access</strong> to our Federal Contractor Database featuring:</p>

    <ul style="color: #4b5563;">
      <li><strong>Federal prime contractors</strong> with their contract history</li>
      <li><strong>SBLO contacts</strong> with emails where published</li>
      <li><strong>Supplier portal links</strong> for primes that run them</li>
      <li>Searchable and filterable by NAICS, agency, contract size</li>
    </ul>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${accessLink}" style="background: #2563eb; color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Access Your Database</a>
    </div>

    <p style="color: #6b7280; font-size: 14px;">Or copy and paste this link into your browser:</p>
    <p style="background: #f3f4f6; padding: 12px; border-radius: 6px; word-break: break-all; font-size: 14px;">
      <a href="${accessLink}" style="color: #2563eb;">${accessLink}</a>
    </p>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">💡 Pro Tips:</h3>
      <ul style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Use filters to find contractors by your NAICS codes</li>
        <li>Look for companies with "Supplier Portal" badges to register directly</li>
        <li>Export your filtered results to CSV for outreach</li>
        <li>Bookmark the database page for easy access</li>
      </ul>
    </div>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Save this email for future access.<br>
      Questions? Reply to this email for support.
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: 'Your Federal Contractor Database Access | GovCon Giants',
    html: htmlContent,
    text: `Thank You for Your Purchase!

Hi${customerName ? ` ${customerName}` : ''},

Your payment has been confirmed. You now have lifetime access to our Federal Contractor Database.

Access your database here: ${accessLink}

Features included:
- Federal prime contractors with their contract history
- SBLO contacts with emails where published
- Supplier portal links for primes that run them
- Searchable and filterable by NAICS, agency, contract size

Pro Tips:
- Use filters to find contractors by your NAICS codes
- Look for companies with "Supplier Portal" badges to register directly
- Export your filtered results to CSV for outreach
- Bookmark the database page for easy access

Save this email for future access.
Questions? Reply to this email for support.

- GovCon Giants Team`,
    emailType: 'database_access',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

export async function sendAccessCodeEmail({
  to,
  companyName,
  accessCode,
  accessLink,
}: SendAccessCodeEmailParams): Promise<boolean> {
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');
  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.6; color: #1e293b; max-width: 600px; margin: 0 auto; padding: 20px; background: #f8fafc; }
    .container { background: white; border-radius: 12px; padding: 40px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); }
    .brand { text-align: center; margin-bottom: 30px; }
    .brand-govcon { font-size: 28px; font-weight: 700; color: #1d4ed8; }
    .brand-giants { font-size: 28px; font-weight: 700; color: #f59e0b; }
    h1 { color: #1e40af; text-align: center; margin-bottom: 10px; }
    .subtitle { text-align: center; color: #64748b; margin-bottom: 30px; }
    .access-box { background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border: 2px solid #3b82f6; border-radius: 12px; padding: 30px; text-align: center; margin: 30px 0; }
    .access-code { font-family: monospace; font-size: 24px; font-weight: bold; color: #1e40af; background: white; padding: 10px 20px; border-radius: 8px; display: inline-block; margin: 10px 0; letter-spacing: 2px; }
    .cta-button { display: inline-block; background: #3b82f6; color: white !important; text-decoration: none; padding: 16px 40px; border-radius: 8px; font-weight: 600; font-size: 18px; margin: 20px 0; }
    .cta-button:hover { background: #2563eb; }
    .warning { background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 15px; margin: 20px 0; }
    .warning-title { color: #92400e; font-weight: 600; margin-bottom: 5px; }
    .warning-text { color: #78350f; font-size: 14px; }
    .steps { background: #f0fdf4; border-radius: 8px; padding: 20px; margin: 20px 0; }
    .steps h3 { color: #166534; margin-top: 0; }
    .steps ol { margin: 0; padding-left: 20px; color: #15803d; }
    .steps li { margin-bottom: 8px; }
    .footer { text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e2e8f0; color: #64748b; font-size: 12px; }
  </style>
</head>
<body>
  <div class="container">
    <div class="brand">
      <span class="brand-govcon">GovCon</span><span class="brand-giants">Giants</span>
    </div>

    <h1>Your Report Access is Ready!</h1>
    <p class="subtitle">Thank you for your purchase${companyName ? `, ${companyName}` : ''}!</p>

    <div class="access-box">
      <p style="margin: 0 0 10px 0; color: #1e40af; font-weight: 600;">Your One-Time Access Code:</p>
      <div class="access-code">${accessCode}</div>
      <br><br>
      <a href="${accessLink}" class="cta-button">Access Your Report Now</a>
    </div>

    <div class="warning">
      <div class="warning-title">⚠️ Important: One-Time Use Only</div>
      <div class="warning-text">This access link can only be used once. Make sure to download and save your report before leaving the page.</div>
    </div>

    <div class="steps">
      <h3>How to Get Your Report:</h3>
      <ol>
        <li>Click the button above or copy this link: ${accessLink}</li>
        <li>Enter your business information (NAICS code, location, etc.)</li>
        <li>Select the government agencies you want to target</li>
        <li>Generate and download your personalized report</li>
        <li><strong>Click "Print All (PDF)"</strong> to save a permanent copy of your report</li>
      </ol>
    </div>

    <div style="background: #eff6ff; border: 2px solid #3b82f6; border-radius: 8px; padding: 20px; margin: 20px 0; text-align: center;">
      <h3 style="color: #1e40af; margin: 0 0 10px 0;">🎬 Watch the Tutorial</h3>
      <p style="color: #334155; margin: 0 0 15px 0;">Learn how to get the most out of your Federal Market Assassin report</p>
      <a href="https://vimeo.com/1150857756?fl=tl&fe=ec" style="display: inline-block; background: #1e40af; color: white !important; text-decoration: none; padding: 12px 30px; border-radius: 8px; font-weight: 600;">Watch Now</a>
    </div>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <p style="text-align: center; color: #64748b;">
      Questions? Reply to this email or contact us at admin@getmindy.ai
    </p>

    <div class="footer">
      <span class="brand-govcon">GovCon</span><span class="brand-giants">Giants</span>
      <p>Federal Market Assassin - Your Strategic Advantage in Government Contracting</p>
      <p>&copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.</p>
    </div>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: 'Your Federal Market Assassin Report Access | GovCon Giants',
    html: htmlContent,
    text: `Your Federal Market Assassin Report Access\n\nThank you for your purchase!\n\nYour one-time access code: ${accessCode}\n\nAccess your report here: ${accessLink}\n\nHow to Get Your Report:\n1. Click the link above\n2. Enter your business information (NAICS code, location, etc.)\n3. Select the government agencies you want to target\n4. Generate and download your personalized report\n5. Click "Print All (PDF)" to save a permanent copy\n\nWATCH THE TUTORIAL\nLearn how to get the most out of your report:\nhttps://vimeo.com/1150857756?fl=tl&fe=ec\n\nIMPORTANT: This link can only be used once. Make sure to download your report before leaving the page.\n\n- GovCon Giants Team`,
    emailType: 'access_code',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// Email for Opportunity Hunter Pro access
export async function sendOpportunityHunterProEmail({
  to,
  customerName,
}: SendOpportunityHunterProEmailParams): Promise<boolean> {
  const accessLink = 'https://getmindy.ai/opportunity-hunter';
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #fef3c7; margin: 10px 0 0 0;">Opportunity Hunter Pro</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #d97706; margin-top: 0;">Welcome to Opportunity Hunter Pro!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Thank you for your purchase! Your <strong>Opportunity Hunter Pro</strong> access is now active.</p>

    <div style="background: linear-gradient(135deg, #fef3c7 0%, #fde68a 100%); border: 2px solid #f59e0b; border-radius: 12px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #92400e; margin: 0 0 15px 0;">🎯 Your Pro Features:</h3>
      <ul style="color: #78350f; margin: 0; padding-left: 20px;">
        <li><strong>Agency Pain Points & Priorities</strong> - Know what challenges your target agencies face</li>
        <li><strong>Market Research Tips</strong> - Actionable guidance for each agency</li>
        <li><strong>CSV Export</strong> - Download results for your BD pipeline</li>
        <li><strong>Print Results</strong> - Save reports for offline use</li>
        <li><strong>Unlimited Searches</strong> - Search as many times as you need</li>
      </ul>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${accessLink}" style="background: linear-gradient(135deg, #f59e0b 0%, #d97706 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Access Opportunity Hunter Pro</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">💡 How to Access:</h3>
      <ol style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Go to <a href="${accessLink}" style="color: #166534;">${accessLink}</a></li>
        <li>Click "I Have Access" and enter your email: <strong>${to}</strong></li>
        <li>Start discovering agencies that buy what you sell!</li>
      </ol>
    </div>

    <p style="background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 15px; color: #1e40af;">
      <strong>Your registered email:</strong> ${to}<br>
      <span style="font-size: 14px;">Use this email to verify your Pro access anytime.</span>
    </p>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Save this email for future reference.<br>
      Questions? Reply to this email for support.
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: 'Your Opportunity Hunter Pro Access is Ready! | GovCon Giants',
    html: htmlContent,
    text: `Welcome to Opportunity Hunter Pro!

Hi${customerName ? ` ${customerName}` : ''},

Thank you for your purchase! Your Opportunity Hunter Pro access is now active.

Your Pro Features:
- Agency Pain Points & Priorities - Know what challenges your target agencies face
- Market Research Tips - Actionable guidance for each agency
- CSV Export - Download results for your BD pipeline
- Print Results - Save reports for offline use
- Unlimited Searches - Search as many times as you need

How to Access:
1. Go to ${accessLink}
2. Click "I Have Access" and enter your email: ${to}
3. Start discovering agencies that buy what you sell!

Your registered email: ${to}
Use this email to verify your Pro access anytime.

Save this email for future reference.
Questions? Reply to this email for support.

- GovCon Giants Team`,
    emailType: 'opportunity_hunter_pro',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// Interface for license key email
interface SendLicenseKeyEmailParams {
  to: string;
  customerName?: string;
  licenseKey: string;
  productName: string;
  accessLink?: string;
}

// Generic email for sending license key after purchase
// Interface for free resource confirmation email
interface SendFreeResourceEmailParams {
  to: string;
  name?: string;
  resourceName: string;
  resourceDescription: string;
  downloadUrl: string;
}

// Email for free resource download confirmation
export async function sendFreeResourceEmail({
  to,
  name,
  resourceName,
  resourceDescription,
  downloadUrl,
}: SendFreeResourceEmailParams): Promise<boolean> {
  const fullDownloadUrl = `https://shop.govcongiants.com${downloadUrl}`;
  const freeResourcesUrl = 'https://shop.govcongiants.com/free-resources';
  const storeUrl = 'https://shop.govcongiants.com/store';

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #d1fae5; margin: 10px 0 0 0;">Free Resource Download</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #059669; margin-top: 0;">Your Free Resource is Ready!</h2>

    <p>Hi${name ? ` ${name}` : ''},</p>

    <p>Thank you for downloading <strong>${resourceName}</strong> from GovCon Giants!</p>

    <div style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border: 2px solid #10b981; border-radius: 12px; padding: 25px; margin: 25px 0; text-align: center;">
      <p style="margin: 0 0 5px 0; color: #065f46; font-weight: 600;">${resourceName}</p>
      <p style="margin: 0 0 20px 0; color: #047857; font-size: 14px;">${resourceDescription}</p>
      <a href="${fullDownloadUrl}" style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 16px;">Download Now</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">More Free Resources Available:</h3>
      <ul style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>SBLO Contact List - Direct contacts for small business outreach</li>
        <li>December Spend Forecast - Year-end spending predictions</li>
        <li>Capability Statement Template - Professional template to customize</li>
        <li>SBLO Email Scripts - Ready-to-use outreach templates</li>
        <li>Proposal Response Checklist - Comprehensive compliance checklist</li>
      </ul>
      <p style="margin: 15px 0 0 0;">
        <a href="${freeResourcesUrl}" style="color: #059669; font-weight: 600;">View All Free Resources →</a>
      </p>
    </div>

    <div style="background: linear-gradient(135deg, #1e3a8a 0%, #1e40af 100%); border-radius: 8px; padding: 25px; margin: 25px 0; text-align: center;">
      <h3 style="color: white; margin: 0 0 10px 0;">Ready to Level Up?</h3>
      <p style="color: #93c5fd; margin: 0 0 20px 0;">Check out our premium GovCon tools for serious contractors.</p>
      <a href="${storeUrl}" style="background: #f59e0b; color: #1e3a8a; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block;">View Premium Tools</a>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      You received this email because you downloaded a free resource from GovCon Giants.<br>
      <a href="${freeResourcesUrl}" style="color: #6b7280;">Access your resources anytime</a> using this email: ${to}
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: `Your Free Download: ${resourceName} | GovCon Giants`,
    html: htmlContent,
    text: `Your Free Resource is Ready!

Hi${name ? ` ${name}` : ''},

Thank you for downloading ${resourceName} from GovCon Giants!

${resourceDescription}

Download your resource here: ${fullDownloadUrl}

More Free Resources Available:
- SBLO Contact List - Direct contacts for small business outreach
- December Spend Forecast - Year-end spending predictions
- Capability Statement Template - Professional template to customize
- SBLO Email Scripts - Ready-to-use outreach templates
- Proposal Response Checklist - Comprehensive compliance checklist

View all free resources: ${freeResourcesUrl}

Ready to Level Up?
Check out our premium GovCon tools: ${storeUrl}

You received this email because you downloaded a free resource from GovCon Giants.
Access your resources anytime using this email: ${to}

- GovCon Giants Team`,
    emailType: 'free_resource',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

export async function sendLicenseKeyEmail({
  to,
  customerName,
  licenseKey,
  productName,
  accessLink,
}: SendLicenseKeyEmailParams): Promise<boolean> {
  const activateUrl = 'https://shop.govcongiants.com/activate';

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #1e3a8a 0%, #7c3aed 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #c4b5fd; margin: 10px 0 0 0;">Purchase Confirmation</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1e3a8a; margin-top: 0;">Thank You for Your Purchase!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Your payment for <strong>${productName}</strong> has been confirmed.</p>

    <div style="background: linear-gradient(135deg, #eff6ff 0%, #e0e7ff 100%); border: 2px solid #3b82f6; border-radius: 12px; padding: 25px; margin: 25px 0; text-align: center;">
      <p style="margin: 0 0 10px 0; color: #1e40af; font-weight: 600; font-size: 14px;">Your License Key:</p>
      <div style="font-family: monospace; font-size: 24px; font-weight: bold; color: #1e40af; background: white; padding: 15px 25px; border-radius: 8px; display: inline-block; letter-spacing: 2px; border: 2px dashed #3b82f6;">
        ${licenseKey}
      </div>
      <p style="margin: 15px 0 0 0; color: #64748b; font-size: 13px;">Save this key - you'll need it to activate your access</p>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${activateUrl}" style="background: linear-gradient(135deg, #3b82f6 0%, #7c3aed 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Activate Your License</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">How to Activate:</h3>
      <ol style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Go to <a href="${activateUrl}" style="color: #166534;">${activateUrl}</a></li>
        <li>Enter your email: <strong>${to}</strong></li>
        <li>Enter your license key (optional - email alone works too)</li>
        <li>Click "Activate License" to unlock your tools</li>
      </ol>
    </div>

    ${accessLink ? `
    <p style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 15px; color: #92400e;">
      <strong>Direct Access Link:</strong><br>
      <a href="${accessLink}" style="color: #92400e; word-break: break-all;">${accessLink}</a>
    </p>
    ` : ''}

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      <strong>Keep this email safe!</strong> Your license key is your proof of purchase.<br>
      Questions? Reply to this email or contact admin@getmindy.ai
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: `Your ${productName} License Key | GovCon Giants`,
    html: htmlContent,
    text: `Thank You for Your Purchase!

Hi${customerName ? ` ${customerName}` : ''},

Your payment for ${productName} has been confirmed.

Your License Key: ${licenseKey}

How to Activate:
1. Go to ${activateUrl}
2. Enter your email: ${to}
3. Enter your license key (optional - email alone works too)
4. Click "Activate License" to unlock your tools

${accessLink ? `Direct Access Link: ${accessLink}` : ''}

Keep this email safe! Your license key is your proof of purchase.
Questions? Reply to this email or contact admin@getmindy.ai

- GovCon Giants Team`,
    emailType: 'license_key',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// Email for Content Reaper access
interface SendContentReaperEmailParams {
  to: string;
  customerName?: string;
  tier?: 'standard' | 'full_fix';
}

export async function sendContentReaperEmail({
  to,
  customerName,
  tier = 'standard',
}: SendContentReaperEmailParams): Promise<boolean> {
  const accessLink = 'https://getmindy.ai/content-generator';
  const isFullFix = tier === 'full_fix';
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #ddd6fe; margin: 10px 0 0 0;">Content Reaper${isFullFix ? ' Full Fix' : ''}</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #7c3aed; margin-top: 0;">Your Content Reaper Access is Ready!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Thank you for your purchase! Your <strong>Content Reaper${isFullFix ? ' Full Fix' : ''}</strong> access is now active.</p>

    <div style="background: linear-gradient(135deg, #f5f3ff 0%, #ede9fe 100%); border: 2px solid #7c3aed; border-radius: 12px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #5b21b6; margin: 0 0 15px 0;">🚀 What You Can Do:</h3>
      <ul style="color: #6d28d9; margin: 0; padding-left: 20px;">
        <li><strong>Generate up to 30 LinkedIn posts</strong> per click</li>
        <li><strong>250 federal agencies</strong> with AI-powered pain points</li>
        <li><strong>Export to .docx</strong> for easy editing</li>
        <li><strong>Bulk download as .zip</strong> for your content calendar</li>
        ${isFullFix ? '<li><strong>Advanced AI writing</strong> with enhanced prompts</li>' : ''}
        ${isFullFix ? '<li><strong>Quote card graphics</strong> for visual posts</li>' : ''}
      </ul>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${accessLink}" style="background: linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Start Creating Content</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">💡 How to Access:</h3>
      <ol style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Go to <a href="${accessLink}" style="color: #166534;">${accessLink}</a></li>
        <li>Click "I Have Access" and enter your email: <strong>${to}</strong></li>
        <li>Select your NAICS code and target agencies</li>
        <li>Click "Generate Posts" and watch the magic!</li>
      </ol>
    </div>

    <p style="background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 15px; color: #1e40af;">
      <strong>Your registered email:</strong> ${to}<br>
      <span style="font-size: 14px;">Use this email to verify your access anytime.</span>
    </p>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Save this email for future reference.<br>
      Questions? Reply to this email for support.
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: `Your Content Reaper${isFullFix ? ' Full Fix' : ''} Access is Ready! | GovCon Giants`,
    html: htmlContent,
    text: `Your Content Reaper${isFullFix ? ' Full Fix' : ''} Access is Ready!

Hi${customerName ? ` ${customerName}` : ''},

Thank you for your purchase! Your Content Reaper${isFullFix ? ' Full Fix' : ''} access is now active.

What You Can Do:
- Generate up to 30 LinkedIn posts per click
- 250 federal agencies with AI-powered pain points
- Export to .docx for easy editing
- Bulk download as .zip for your content calendar
${isFullFix ? '- Advanced AI writing with enhanced prompts\n- Quote card graphics for visual posts' : ''}

How to Access:
1. Go to ${accessLink}
2. Click "I Have Access" and enter your email: ${to}
3. Select your NAICS code and target agencies
4. Click "Generate Posts" and watch the magic!

Your registered email: ${to}

Save this email for future reference.
Questions? Reply to this email for support.

- GovCon Giants Team`,
    emailType: 'content_reaper',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// Email for Recompete Tracker access
interface SendRecompeteEmailParams {
  to: string;
  customerName?: string;
}

export async function sendRecompeteEmail({
  to,
  customerName,
}: SendRecompeteEmailParams): Promise<boolean> {
  const accessLink = 'https://getmindy.ai/recompete';
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #059669 0%, #047857 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #a7f3d0; margin: 10px 0 0 0;">Recompete Tracker</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #059669; margin-top: 0;">Your Recompete Tracker Access is Ready!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Thank you for your purchase! Your <strong>Recompete Tracker</strong> access is now active.</p>

    <div style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border: 2px solid #059669; border-radius: 12px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #065f46; margin: 0 0 15px 0;">📋 What You Can Do:</h3>
      <ul style="color: #047857; margin: 0; padding-left: 20px;">
        <li><strong>Expiring contracts</strong> ready to recompete</li>
        <li><strong>Filter by NAICS, agency, state, value</strong></li>
        <li><strong>See incumbent contractors</strong> and contract history</li>
        <li><strong>Export to CSV</strong> for your BD pipeline</li>
        <li><strong>AI Win Probability scores</strong> for each opportunity</li>
        <li><strong>Teaming suggestions</strong> based on your profile</li>
      </ul>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${accessLink}" style="background: linear-gradient(135deg, #059669 0%, #047857 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Find Recompete Opportunities</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">💡 How to Access:</h3>
      <ol style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Go to <a href="${accessLink}" style="color: #166534;">${accessLink}</a></li>
        <li>Click "I Have Access" and enter your email: <strong>${to}</strong></li>
        <li>Use filters to find contracts in your NAICS codes</li>
        <li>Click any contract to see details and incumbent info</li>
      </ol>
    </div>

    <p style="background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 15px; color: #1e40af;">
      <strong>Your registered email:</strong> ${to}<br>
      <span style="font-size: 14px;">Use this email to verify your access anytime.</span>
    </p>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Save this email for future reference.<br>
      Questions? Reply to this email for support.
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: 'Your Recompete Tracker Access is Ready! | GovCon Giants',
    html: htmlContent,
    text: `Your Recompete Tracker Access is Ready!

Hi${customerName ? ` ${customerName}` : ''},

Thank you for your purchase! Your Recompete Tracker access is now active.

What You Can Do:
- Expiring contracts ready to recompete
- Filter by NAICS, agency, state, value
- See incumbent contractors and contract history
- Export to CSV for your BD pipeline
- AI Win Probability scores for each opportunity
- Teaming suggestions based on your profile

How to Access:
1. Go to ${accessLink}
2. Click "I Have Access" and enter your email: ${to}
3. Use filters to find contracts in your NAICS codes
4. Click any contract to see details and incumbent info

Your registered email: ${to}

Save this email for future reference.
Questions? Reply to this email for support.

- GovCon Giants Team`,
    emailType: 'recompete',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// Email for Bundle purchases
interface SendBundleEmailParams {
  to: string;
  customerName?: string;
  bundle: string;
}

export async function sendBundleEmail({
  to,
  customerName,
  bundle,
}: SendBundleEmailParams): Promise<boolean> {
  const activateUrl = 'https://shop.govcongiants.com/activate';
  const dailyAlertsLink = await createSecureAccessUrl(to, 'preferences');

  // Define what's in each bundle
  const bundleContents: Record<string, { name: string; tools: { name: string; link: string; description: string }[] }> = {
    'starter': {
      name: 'GovCon Starter Bundle',
      tools: [
        { name: 'Opportunity Hunter Pro', link: 'https://getmindy.ai/opportunity-hunter', description: 'Find agencies that buy what you sell' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
      ],
    },
    'govcon-starter-bundle': {
      name: 'GovCon Starter Bundle',
      tools: [
        { name: 'Opportunity Hunter Pro', link: 'https://getmindy.ai/opportunity-hunter', description: 'Find agencies that buy what you sell' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
      ],
    },
    'pro': {
      name: 'Pro Giant Bundle',
      tools: [
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Market Assassin Standard', link: 'https://getmindy.ai/market-assassin', description: 'Strategic market intelligence reports' },
        { name: 'Content Reaper', link: 'https://getmindy.ai/content-generator', description: 'AI-powered LinkedIn content generator' },
        { name: 'Mindy AI - 1 Year Access', link: MINDY_PRODUCT_URL, description: 'Daily federal opportunity intelligence and briefings included for 1 year' },
      ],
    },
    'pro-giant-bundle': {
      name: 'Pro Giant Bundle',
      tools: [
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Market Assassin Standard', link: 'https://getmindy.ai/market-assassin', description: 'Strategic market intelligence reports' },
        { name: 'Content Reaper', link: 'https://getmindy.ai/content-generator', description: 'AI-powered LinkedIn content generator' },
        { name: 'Mindy AI - 1 Year Access', link: MINDY_PRODUCT_URL, description: 'Daily federal opportunity intelligence and briefings included for 1 year' },
      ],
    },
    'ultimate': {
      name: 'Ultimate GovCon Bundle',
      tools: [
        { name: 'Content Reaper Full Fix', link: 'https://getmindy.ai/content-generator', description: 'Advanced AI content with quote graphics' },
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Market Assassin Premium', link: 'https://getmindy.ai/market-assassin', description: 'All 8 strategic intelligence reports' },
        { name: 'Opportunity Hunter Pro', link: 'https://getmindy.ai/opportunity-hunter', description: 'Find agencies that buy what you sell' },
        { name: 'Mindy AI - Lifetime Access', link: MINDY_PRODUCT_URL, description: 'Daily federal opportunity intelligence and briefings included for life' },
      ],
    },
    'ultimate-govcon-bundle': {
      name: 'Ultimate GovCon Bundle',
      tools: [
        { name: 'Content Reaper Full Fix', link: 'https://getmindy.ai/content-generator', description: 'Advanced AI content with quote graphics' },
        { name: 'Federal Contractor Database', link: 'https://getmindy.ai/contractor-database', description: 'Prime contractors with SBLO contacts' },
        { name: 'Recompete Tracker', link: 'https://getmindy.ai/recompete', description: 'Expiring contracts to pursue' },
        { name: 'Market Assassin Premium', link: 'https://getmindy.ai/market-assassin', description: 'All 8 strategic intelligence reports' },
        { name: 'Opportunity Hunter Pro', link: 'https://getmindy.ai/opportunity-hunter', description: 'Find agencies that buy what you sell' },
        { name: 'Mindy AI - Lifetime Access', link: MINDY_PRODUCT_URL, description: 'Daily federal opportunity intelligence and briefings included for life' },
      ],
    },
  };

  const selected = bundleContents[bundle] || bundleContents['starter'];
  // Tag our product link so the bundle email's effect on activation is measurable.
  const bundleInfo = {
    ...selected,
    tools: selected.tools.map((t) => (t.link === MINDY_PRODUCT_URL
      ? { ...t, link: appendEmailUtm(t.link, { campaign: 'bundle_welcome', content: bundle }) }
      : t)),
  };

  const toolsHtml = bundleInfo.tools.map(tool => `
    <tr>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb;">
        <a href="${tool.link}" style="color: #1e40af; font-weight: 600; text-decoration: none;">${tool.name}</a>
        <br><span style="color: #6b7280; font-size: 13px;">${tool.description}</span>
      </td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right;">
        <a href="${tool.link}" style="background: #3b82f6; color: white; padding: 6px 12px; text-decoration: none; border-radius: 4px; font-size: 13px;">Access →</a>
      </td>
    </tr>
  `).join('');

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #1e3a8a 0%, #7c3aed 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">GovCon Giants</h1>
    <p style="color: #c4b5fd; margin: 10px 0 0 0;">${bundleInfo.name}</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1e3a8a; margin-top: 0;">🎉 Your Bundle is Ready!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Thank you for purchasing the <strong>${bundleInfo.name}</strong>! All your tools are now active and ready to use.</p>

    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; margin: 25px 0; overflow: hidden;">
      <div style="background: #1e3a8a; color: white; padding: 12px 15px; font-weight: 600;">
        Your Included Tools
      </div>
      <table style="width: 100%; border-collapse: collapse;">
        ${toolsHtml}
      </table>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${activateUrl}" style="background: linear-gradient(135deg, #3b82f6 0%, #7c3aed 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px;">Activate All Tools</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">💡 How to Access Your Tools:</h3>
      <ol style="color: #15803d; margin: 0; padding-left: 20px;">
        <li>Click any tool link above to go directly to it</li>
        <li>Click "I Have Access" and enter your email: <strong>${to}</strong></li>
        <li>Start using your tools immediately!</li>
      </ol>
    </div>

    <p style="background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 15px; color: #1e40af;">
      <strong>Your registered email:</strong> ${to}<br>
      <span style="font-size: 14px;">Use this email to access all your tools.</span>
    </p>

    <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); border: 2px solid #22c55e; border-radius: 12px; padding: 25px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0; text-align: center;">🎁 BONUS: Free Daily Opportunity Alerts</h3>
      <p style="color: #15803d; margin: 0 0 15px 0; text-align: center;">As a GovCon Giants customer, you're automatically enrolled in our <strong>FREE Daily Alerts</strong> beta!</p>
      <p style="color: #166534; margin: 0 0 15px 0; font-size: 14px;">Get personalized federal contract opportunities delivered to your inbox every day. Set up your NAICS codes to receive opportunities matched to YOUR business:</p>
      <div style="text-align: center;">
        <a href="${dailyAlertsLink}" style="display: inline-block; background: #22c55e; color: white !important; text-decoration: none; padding: 14px 35px; border-radius: 8px; font-weight: 600; font-size: 16px;">Set Up Your Daily Alerts</a>
      </div>
    </div>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Save this email - it's your receipt and access guide.<br>
      Questions? Reply to this email for support.
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: `Your ${bundleInfo.name} is Ready! | GovCon Giants`,
    html: htmlContent,
    text: `Your ${bundleInfo.name} is Ready!

Hi${customerName ? ` ${customerName}` : ''},

Thank you for purchasing the ${bundleInfo.name}! All your tools are now active.

Your Included Tools:
${bundleInfo.tools.map(t => `- ${t.name}: ${t.link}\n  ${t.description}`).join('\n')}

How to Access:
1. Click any tool link above
2. Click "I Have Access" and enter your email: ${to}
3. Start using your tools immediately!

Your registered email: ${to}

Save this email - it's your receipt and access guide.
Questions? Reply to this email for support.

- GovCon Giants Team`,
    emailType: 'bundle',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

export async function sendMarketIntelligenceWelcomeEmail({
  to,
  customerName,
}: {
  to: string;
  customerName?: string;
}): Promise<boolean> {
  const setupLink = await createSecureAccessUrl(to, 'preferences');
  const openMindyUrl = appendEmailUtm(MINDY_PRODUCT_URL, { campaign: 'paid_welcome', content: 'open_mindy' });

  return sendEmail({
    to,
    subject: 'Your Mindy AI Access is Ready | GovCon Giants',
    emailType: 'market_intelligence_welcome',
    eventSource: 'stripe_purchase',
    tags: {
      type: 'market_intelligence_welcome',
      product: 'market_intelligence',
    },
    metadata: {
      source: 'stripe_purchase',
    },
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #111827; max-width: 620px; margin: 0 auto; padding: 24px;">
        <h1 style="color: #1e3a8a; margin-bottom: 8px;">Your Mindy AI access is ready</h1>
        <p>Hi${customerName ? ` ${customerName}` : ''},</p>
        <p>Your GovCon Giants Mindy AI purchase is active. Use your purchase email, <strong>${to}</strong>, to access your dashboard and briefings.</p>
        <p style="margin: 28px 0;">
          <a href="${openMindyUrl}" style="background: #1e40af; color: white; padding: 14px 22px; border-radius: 8px; text-decoration: none; font-weight: 700;">Open Mindy AI</a>
        </p>
        <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 18px; margin: 24px 0;">
          <strong>Set up your briefing preferences</strong>
          <p style="margin: 8px 0 14px;">Add your NAICS codes, agencies, keywords, and timezone so the briefings match your business.</p>
          <a href="${setupLink}" style="color: #166534; font-weight: 700;">Set up preferences</a>
        </div>
        <p style="color: #6b7280; font-size: 13px;">Questions? Reply to this email for support.</p>
      </div>
    `,
    text: `Your Mindy AI access is ready.

Hi${customerName ? ` ${customerName}` : ''},

Your GovCon Giants Mindy AI purchase is active.

Access Mindy AI:
${openMindyUrl}

Set up briefing preferences:
${setupLink}

Use this email to access your account: ${to}

Questions? Reply to this email for support.`,
  });
}

// Email for Federal Help Center membership
interface SendFHCWelcomeEmailParams {
  to: string;
  customerName?: string;
}

export async function sendFHCWelcomeEmail({
  to,
  customerName,
}: SendFHCWelcomeEmailParams): Promise<boolean> {
  const fhcLink = 'https://federalhelpcenter.com';
  const maLink = 'https://getmindy.ai/market-assassin';

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  <div style="background: linear-gradient(135deg, #1e40af 0%, #3b82f6 100%); padding: 30px; text-align: center; border-radius: 10px 10px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 28px;">Welcome to Federal Help Center!</h1>
    <p style="color: #bfdbfe; margin: 10px 0 0 0;">Your GovCon Success Journey Starts Now</p>
  </div>

  <div style="background: #ffffff; padding: 30px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 10px 10px;">
    <h2 style="color: #1e40af; margin-top: 0;">🎉 You're In!</h2>

    <p>Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Welcome to the <strong>Federal Help Center</strong> community! Your membership is now active and you have access to everything.</p>

    <div style="background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%); border: 2px solid #3b82f6; border-radius: 12px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #1e40af; margin: 0 0 15px 0;">🎁 Your Membership Includes:</h3>
      <ul style="color: #1e3a8a; margin: 0; padding-left: 20px;">
        <li><strong>Live coaching calls</strong> - Get your questions answered</li>
        <li><strong>Weekly webinars</strong> - Stay updated on GovCon trends</li>
        <li><strong>Training vault</strong> - All our courses and resources</li>
        <li><strong>Community access</strong> - Network with other contractors</li>
        <li><strong>Market Assassin Standard</strong> - Strategic intelligence tool (FREE bonus!)</li>
        <li><strong>Daily Briefings</strong> - Personalized intel delivered to your inbox</li>
      </ul>
    </div>

    <div style="text-align: center; margin: 30px 0;">
      <a href="${fhcLink}" style="background: linear-gradient(135deg, #1e40af 0%, #3b82f6 100%); color: white; padding: 16px 32px; text-decoration: none; border-radius: 8px; font-weight: bold; display: inline-block; font-size: 18px; margin: 5px;">Access Federal Help Center</a>
    </div>

    <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #92400e; margin: 0 0 10px 0;">🎯 Your FREE Tool Access:</h3>
      <p style="color: #78350f; margin: 0 0 15px 0;">As a member, you get <strong>Market Assassin Standard</strong> ($297 value) included free!</p>
      <a href="${maLink}" style="background: #f59e0b; color: #78350f; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block;">Access Market Assassin →</a>
    </div>

    <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 20px; margin: 25px 0;">
      <h3 style="color: #166534; margin: 0 0 10px 0;">📧 Daily Briefings Starting Soon:</h3>
      <p style="color: #15803d; margin: 0;">You'll receive personalized daily intelligence briefings with opportunities, recompetes, and market news tailored to your business. Watch your inbox!</p>
    </div>

    <p style="background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; padding: 15px; color: #1e40af;">
      <strong>Your registered email:</strong> ${to}<br>
      <span style="font-size: 14px;">Use this email to access all membership benefits and tools.</span>
    </p>

    <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 30px 0;">

    <p style="color: #6b7280; font-size: 12px; text-align: center;">
      Questions? Reply to this email or ask in the community.<br>
      We're here to help you win federal contracts!
    </p>

    <p style="text-align: center; color: #9ca3af; font-size: 12px;">
      &copy; ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: 'Welcome to Federal Help Center! Your Membership is Active | GovCon Giants',
    html: htmlContent,
    text: `Welcome to Federal Help Center!

Hi${customerName ? ` ${customerName}` : ''},

Welcome to the Federal Help Center community! Your membership is now active.

Your Membership Includes:
- Live coaching calls - Get your questions answered
- Weekly webinars - Stay updated on GovCon trends
- Training vault - All our courses and resources
- Community access - Network with other contractors
- Market Assassin Standard - Strategic intelligence tool (FREE bonus!)
- Daily Briefings - Personalized intel delivered to your inbox

Access Federal Help Center: ${fhcLink}

Your FREE Tool Access:
As a member, you get Market Assassin Standard ($297 value) included free!
Access it here: ${maLink}

Daily Briefings Starting Soon:
You'll receive personalized daily intelligence briefings with opportunities, recompetes, and market news tailored to your business.

Your registered email: ${to}

Questions? Reply to this email or ask in the community.
We're here to help you win federal contracts!

- GovCon Giants Team`,
    emailType: 'fhc_welcome',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// ============ Mindy → Federal Help Center bonus-access email ============
// Sent to Mindy (Market Intelligence) buyers ON TOP OF their Mindy welcome.
// Framed for someone who bought MINDY and is now told FHC is INCLUDED — the
// opposite framing of sendFHCWelcomeEmail (which is for people who bought FHC).
// Plain-letter (Brunson) style per the marketing-email standard: no gradient
// header, no pill buttons, no images — lands in Primary, reads like a person.

interface SendMindyFHCBonusEmailParams {
  to: string;
  customerName?: string;
}

export async function sendMindyFHCBonusEmail({
  to,
  customerName,
}: SendMindyFHCBonusEmailParams): Promise<boolean> {
  const fhcLink = 'https://federalhelpcenter.com';
  const name = customerName ? ` ${customerName.split(' ')[0]}` : '';

  const htmlContent = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; font-size: 16px; line-height: 1.6; color: #222; background: #ffffff; max-width: 560px; margin: 0 auto; padding: 24px;">
  <p style="margin:0 0 16px;">Hi${name},</p>

  <p style="margin:0 0 16px;">You just got <strong>Mindy</strong> — smart move. But there's something included that most people miss on day one.</p>

  <p style="margin:0 0 16px;">Your purchase also unlocks the <strong><u>Federal Help Center</u></strong> — our coaching + training community — at no extra cost.</p>

  <p style="margin:0 0 6px;">&rarr; <strong>Live coaching calls</strong> — bring your real deals, get unstuck</p>
  <p style="margin:0 0 6px;">&rarr; <strong>Training vault</strong> — the courses and playbooks</p>
  <p style="margin:0 0 20px;">&rarr; <strong>Community</strong> — contractors actually winning work</p>

  <p style="margin:0 0 4px;">&rarr; <a href="${fhcLink}" style="color:#1a0dab; text-decoration: underline; font-weight: bold;">Access the Federal Help Center</a></p>
  <p style="margin:0 0 20px; color:#888; font-size:13px;">(takes about a minute — you get in right from the website)</p>

  <p style="margin:0 0 16px;">Mindy finds you the contracts. The Federal Help Center helps you <strong><u>win</u></strong> them. Use both.</p>

  <p style="margin:0 0 4px;">— Eric</p>

  <p style="margin:20px 0 0; color:#555; font-size:14px;"><strong>P.S.</strong> Watch for your Mindy login email too (separate message) — that's your tool access. This one's your coaching + community.</p>
</body>
</html>`;

  const textContent = `Hi${name},

You just got Mindy - smart move. But there's something included that most people miss on day one.

Your purchase also unlocks the Federal Help Center - our coaching + training community - at no extra cost.

-> Live coaching calls - bring your real deals, get unstuck
-> Training vault - the courses and playbooks
-> Community - contractors actually winning work

-> Access the Federal Help Center: ${fhcLink}
(takes about a minute - you get in right from the website)

Mindy finds you the contracts. The Federal Help Center helps you win them. Use both.

- Eric

P.S. Watch for your Mindy login email too (separate message) - that's your tool access. This one's your coaching + community.`;

  // Send via the Resend-based sendEmail() helper on the VERIFIED Mindy domain
  // (alerts@mail.getmindy.ai), NOT the legacy office365 transporter with
  // alerts@govcongiants.com — office365 silently accepts-then-drops mail for
  // Mindy, and the sender architecture forbids *@govcongiants.com for Mindy.
  // transactional:true so the purchase access email bypasses the daily send cap.
  return sendEmail({
    to,
    from: `Eric Coffie <${process.env.EMAIL_FROM || 'alerts@mail.getmindy.ai'}>`,
    subject: 'One more thing — your Federal Help Center access (included)',
    html: htmlContent,
    text: textContent,
    emailType: 'fhc_bonus_welcome',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}

// ============ Alert Pro Welcome Email ============

interface SendAlertProWelcomeEmailParams {
  to: string;
  customerName?: string;
}

export async function sendAlertProWelcomeEmail({
  to,
  customerName,
}: SendAlertProWelcomeEmailParams): Promise<boolean> {
  const preferencesLink = await createSecureAccessUrl(to, 'preferences');
  const maLink = 'https://getmindy.ai/market-assassin';

  const htmlContent = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5; color: #1f2937; max-width: 600px; margin: 0 auto; padding: 20px; background: #f8fafc;">

  <div style="background: linear-gradient(135deg, #059669 0%, #10b981 100%); padding: 30px; text-align: center; border-radius: 12px 12px 0 0;">
    <h1 style="color: white; margin: 0; font-size: 26px;">🎯 Alert Pro Activated!</h1>
    <p style="color: #d1fae5; margin: 10px 0 0 0; font-size: 16px;">Daily Unlimited Opportunities Start Tomorrow</p>
  </div>

  <div style="background: #ffffff; padding: 28px; border: 1px solid #e2e8f0; border-top: none;">
    <p style="font-size: 16px; margin-top: 0;">Hi${customerName ? ` ${customerName}` : ''},</p>

    <p>Welcome to <strong>Alert Pro</strong>! Starting tomorrow morning, you'll receive daily emails with <em>every</em> SAM.gov opportunity that matches your profile.</p>

    <div style="background: linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%); border: 2px solid #10b981; border-radius: 10px; padding: 20px; margin: 24px 0;">
      <h3 style="color: #065f46; margin: 0 0 14px 0; font-size: 17px;">✅ Your Alert Pro Benefits:</h3>
      <ul style="color: #047857; margin: 0; padding-left: 20px; line-height: 1.8;">
        <li><strong>Daily alerts</strong> — Fresh opportunities every morning</li>
        <li><strong>Unlimited opportunities</strong> — No artificial caps</li>
        <li><strong>Priority scoring</strong> — Best matches ranked first</li>
        <li><strong>Deadline tracking</strong> — Never miss a due date</li>
      </ul>
    </div>

    <div style="background: #fef3c7; border: 1px solid #fbbf24; border-radius: 8px; padding: 18px; margin: 24px 0;">
      <h4 style="color: #92400e; margin: 0 0 10px 0;">⚙️ Customize Your Alerts</h4>
      <p style="color: #78350f; margin: 0 0 12px 0; font-size: 14px;">Update your NAICS codes, business type, and location to get the most relevant opportunities.</p>
      <a href="${preferencesLink}" style="background: #f59e0b; color: #78350f; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block; font-size: 14px;">Manage Preferences →</a>
    </div>

    <div style="background: linear-gradient(135deg, #fef2f2 0%, #fee2e2 100%); border: 1px solid #fca5a5; border-radius: 8px; padding: 18px; margin: 24px 0;">
      <h4 style="color: #991b1b; margin: 0 0 10px 0;">🎯 Ready to Win? Try Market Assassin</h4>
      <p style="color: #7f1d1d; margin: 0 0 12px 0; font-size: 14px;">Finding opportunities is step one. Market Assassin shows you exactly how to win them with agency intelligence, competitor analysis, and strategic positioning reports.</p>
      <a href="${maLink}" style="background: #dc2626; color: white; padding: 10px 18px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block; font-size: 14px;">Explore Market Assassin →</a>
    </div>

    <p style="background: #f1f5f9; border-radius: 8px; padding: 14px; color: #475569; font-size: 14px;">
      <strong>Your email:</strong> ${to}<br>
      <strong>Subscription:</strong> $19/month • Cancel anytime
    </p>
  </div>

  <div style="background: #f1f5f9; padding: 18px; border-radius: 0 0 12px 12px; text-align: center;">
    <p style="color: #64748b; font-size: 12px; margin: 0;">
      Questions? Reply to this email or contact <a href="mailto:admin@getmindy.ai" style="color: #059669;">admin@getmindy.ai</a>
    </p>
    <p style="color: #94a3b8; font-size: 11px; margin: 8px 0 0 0;">
      © ${new Date().getFullYear()} GovCon Giants • getmindy.ai
    </p>
  </div>
</body>
</html>
`;

  return sendEmail({
    to,
    subject: '🎯 Alert Pro Activated - Daily Opportunities Start Tomorrow!',
    html: htmlContent,
    text: `Alert Pro Activated!

Hi${customerName ? ` ${customerName}` : ''},

Welcome to Alert Pro! Starting tomorrow morning, you'll receive daily emails with every SAM.gov opportunity that matches your profile.

Your Alert Pro Benefits:
- Daily alerts - Fresh opportunities every morning
- Unlimited opportunities - No artificial caps
- Priority scoring - Best matches ranked first
- Deadline tracking - Never miss a due date

Manage your preferences: ${preferencesLink}

Ready to Win? Try Market Assassin:
Finding opportunities is step one. Market Assassin shows you exactly how to win them.
${maLink}

Your email: ${to}
Subscription: $19/month • Cancel anytime

Questions? Reply to this email or contact admin@getmindy.ai

- GovCon Giants Team`,
    emailType: 'alert_pro_welcome',
    eventSource: 'stripe-webhook',
    transactional: true,
  });
}
