import { NextRequest, NextResponse } from 'next/server';
import { withNext } from '@/lib/mindy/safe-next';
import { createClient } from '@supabase/supabase-js';
import { resolveMx } from 'dns/promises';
import { renderMindyEmailLogo } from '@/lib/mindy/email-branding';
import { sendEmail } from '@/lib/send-email';
import { getPartnerReferralByCode } from '@/lib/mindy/partner-referrals';
import { enqueuePendingSignup } from '@/lib/resilience/signup-queue';
import { normalizeAttribution, pushLeadToGhl, isYouTubeSource } from '@/lib/mindy/lead-attribution';
import { scheduleSalesSignupAlert } from '@/lib/sales/signup-alert';
import { signupEmailFormatError, isInvalidRecipientError, MISTYPED_EMAIL_MESSAGE } from '@/lib/mindy/signup-email';
import {
  logSignupEvent, logSignupFailed, logExistingAccountRedirect, extractIpAddress, extractUserAgent,
  SignupEventType, SignupStep, scheduleFreeAccountCreated, shouldRecordFreeAccountCreated,
} from '@/lib/signup-events';

export const runtime = 'nodejs';

const SUCCESS_MESSAGE = 'Check your inbox for a link to set up your account.';
// Shown when the DB is unreachable and we captured the email for later (see
// the outage fallback below). Honest: they ARE signed up, the link is delayed.
const QUEUED_MESSAGE = "You're on the list! We're finishing your setup and will email your link shortly.";
// Cap the auth-link call so a DB outage fails FAST (was hanging the whole POST
// for 30s on supabase.auth.admin.generateLink) instead of blocking the user.
const SETUP_LINK_TIMEOUT_MS = 6000;

// Reject a promise if it doesn't settle within ms — used to bound the auth call.
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}
const SIGNUP_WINDOW_MS = 15 * 60 * 1000;
const MAX_SIGNUP_ATTEMPTS = 5;
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com',
  'anonaddy.com',
  'dispostable.com',
  'fakeinbox.com',
  'guerrillamail.com',
  'maildrop.cc',
  'mailinator.com',
  'moakt.com',
  'sharklasers.com',
  'tempmail.com',
  'temp-mail.org',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
]);
const signupAttempts = new Map<string, { count: number; resetAt: number }>();

function normalizeEmail(email: unknown): string {
  return typeof email === 'string' ? email.toLowerCase().trim() : '';
}

function getSupabaseAuthRedirectUrl(path: string): string {
  // Use getmindy.ai as the beta redirect until getmindy.ai/app is ready.
  const authRedirectOrigin = process.env.MINDY_AUTH_REDIRECT_ORIGIN || process.env.SUPABASE_AUTH_REDIRECT_ORIGIN || 'https://getmindy.ai';
  return `${authRedirectOrigin.replace(/\/$/, '')}${path}`;
}

function getSupabaseAdmin() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    throw new Error('Supabase service role is not configured');
  }

  return createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

function getClientKey(request: NextRequest, email: string): string {
  const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  const ip = forwardedFor || request.headers.get('x-real-ip') || 'unknown';
  return `${ip}:${email}`;
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const attempt = signupAttempts.get(key);

  if (!attempt || attempt.resetAt <= now) {
    signupAttempts.set(key, { count: 1, resetAt: now + SIGNUP_WINDOW_MS });
    return false;
  }

  attempt.count += 1;
  signupAttempts.set(key, attempt);
  return attempt.count > MAX_SIGNUP_ATTEMPTS;
}

async function generateSetupLink(email: string, redirectTo: string): Promise<{ url: string; type: string }> {
  const supabase = getSupabaseAdmin();

  // Try invite first (for new users)
  const invite = await supabase.auth.admin.generateLink({
    type: 'invite',
    email,
    options: { redirectTo },
  });

  const inviteUrl = invite.data?.properties?.action_link;
  if (!invite.error && inviteUrl) {
    return { url: inviteUrl, type: 'invite' };
  }

  // Fall back to recovery (for existing users)
  const recovery = await supabase.auth.admin.generateLink({
    type: 'recovery',
    email,
    options: { redirectTo },
  });

  const recoveryUrl = recovery.data?.properties?.action_link;
  if (!recovery.error && recoveryUrl) {
    return { url: recoveryUrl, type: 'recovery' };
  }

  throw new Error(recovery.error?.message || invite.error?.message || 'Unable to generate setup link');
}

async function validateSignupEmail(email: string): Promise<string | null> {
  // Format (incl. consecutive / leading / trailing dots in the local part) is checked here,
  // BEFORE generateSetupLink creates the auth user. See src/lib/mindy/signup-email.ts.
  const formatError = signupEmailFormatError(email);
  if (formatError) {
    return formatError;
  }

  const domain = email.split('@')[1];
  if (!domain || DISPOSABLE_EMAIL_DOMAINS.has(domain)) {
    return 'Please use a permanent work email address';
  }

  if (process.env.MINDY_SKIP_MX_CHECK === 'true') {
    return null;
  }

  try {
    const records = await resolveMx(domain);
    if (!records.length) {
      return 'Please use an email address that can receive mail';
    }
  } catch (error) {
    console.warn('[Mindy Signup] Email domain MX check failed:', { domain, error });
    return 'Please use an email address that can receive mail';
  }

  return null;
}

function buildWelcomeEmailHtml(setupUrl: string, partnerTrialDays?: number): string {
  const proTrialBlock = partnerTrialDays
    ? `
            <div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:10px; padding:16px; margin:0 0 22px;">
              <p style="font-size:14px; line-height:1.5; margin:0; color:#047857;">
                <strong>Partner offer:</strong> your ${partnerTrialDays}-day Mindy Pro trial activates when you finish setting up your account and sign in.
              </p>
            </div>`
    : '';
  return `
    <div style="margin:0; padding:0; background:#f4f7fb;">
      <div style="display:none; max-height:0; overflow:hidden; opacity:0;">
        Welcome to Mindy - Your AI-powered federal market intelligence assistant.
      </div>
      <div style="font-family: Arial, Helvetica, sans-serif; max-width:680px; margin:0 auto; padding:32px 18px; color:#0f172a;">
        <div style="background:#07111f; border-radius:18px; overflow:hidden; box-shadow:0 18px 45px rgba(15,23,42,0.16);">
          <div style="padding:34px 34px 30px; background:linear-gradient(135deg,#7c3aed 0%,#a855f7 55%,#c084fc 100%); color:#ffffff; text-align:center;">
            ${renderMindyEmailLogo(58)}
            <div style="font-size:13px; font-weight:800; letter-spacing:0.14em; text-transform:uppercase; opacity:0.82;">Welcome to</div>
            <h1 style="font-size:36px; line-height:1.12; margin:12px 0 8px; font-weight:800;">Mindy</h1>
            <p style="font-size:16px; line-height:1.5; margin:0; color:#e9d5ff;">
              Your AI-powered federal market intelligence assistant.
            </p>
          </div>

          <div style="background:#ffffff; padding:34px;">
            <div style="display:inline-block; background:#f3e8ff; color:#7c3aed; border:1px solid #ddd6fe; border-radius:999px; padding:7px 12px; font-size:12px; font-weight:800; letter-spacing:0.04em; text-transform:uppercase;">
              Free Account
            </div>
            <h2 style="font-size:28px; line-height:1.2; margin:18px 0 12px; color:#0f172a; font-weight:800;">Set up your password</h2>
            ${proTrialBlock}
            <p style="font-size:16px; line-height:1.65; margin:0 0 22px; color:#334155;">
              Click below to create your password and start using Mindy. Your free account includes:
            </p>

            <ul style="font-size:15px; line-height:1.8; color:#334155; margin:0 0 22px; padding-left:20px;">
              <li><strong>Daily Federal Opportunities</strong> — matching your NAICS codes</li>
              <li><strong>Market Research</strong> — 4 standard reports, 5/month</li>
              <li><strong>Opportunity Search</strong> — real-time SAM.gov data</li>
            </ul>

            <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:14px; padding:22px; margin:26px 0;">
              <p style="font-size:14px; line-height:1.5; margin:0 0 18px; color:#475569;">
                This secure link will set up your Mindy account.
              </p>
              <a href="${setupUrl}" style="display:block; text-align:center; background:#7c3aed; color:#ffffff; padding:16px 22px; border-radius:10px; text-decoration:none; font-size:16px; font-weight:800;">
                Create my password
              </a>
            </div>

            <div style="background:#faf5ff; border:1px solid #e9d5ff; border-radius:10px; padding:16px; margin:24px 0;">
              <p style="font-size:14px; line-height:1.5; margin:0; color:#7c3aed;">
                <strong>Want daily briefings?</strong> Upgrade to Mindy Pro for daily AI analysis, 33,000+ forecasts, and capture intelligence.
              </p>
            </div>

            <div style="border-top:1px solid #e2e8f0; padding-top:20px; margin-top:24px;">
              <p style="font-size:13px; line-height:1.6; color:#64748b; margin:0 0 8px;">
                Button not working? Paste this secure link into your browser:
              </p>
              <a href="${setupUrl}" style="color:#7c3aed; font-size:13px; line-height:1.5; word-break:break-all;">${setupUrl}</a>
            </div>

            <p style="font-size:13px; line-height:1.6; color:#64748b; margin:24px 0 0;">
              You received this because you signed up for a free Mindy account.
            </p>
          </div>
        </div>
      </div>
    </div>
  `;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const email = normalizeEmail(body.email);
    const referralCode = typeof body.referralCode === 'string' ? body.referralCode : '';
    // Attribution forwarded by the signup form from the gca_attr cookie /
    // gca_attribution localStorage that AttributionTracker maintains. Lets us
    // count free signups by source (e.g. YouTube). Optional — never blocks signup.
    // Fall back to the gca_attr cookie if the client didn't forward it.
    let attribution = normalizeAttribution(body.attribution);
    if (!attribution.utm_source) {
      const cookie = request.cookies.get('gca_attr')?.value;
      if (cookie) {
        try {
          attribution = normalizeAttribution(JSON.parse(decodeURIComponent(cookie)));
        } catch {
          /* malformed cookie — leave as-is */
        }
      }
    }

    // Signup funnel logging (2026-11-14). This is the /app and Opportunity Map signup door, and it logged
    // nothing, so signup_events showed 4 completions in November while ~130 accounts were created.
    // Every call is fire-and-forget and never changes the response.
    const signupSource = typeof body.source === 'string' && body.source.trim() ? body.source.trim().slice(0, 60) : 'mindy_signup';

    if (!email) {
      logSignupFailed(signupSource, new Error('Email is required'), undefined, SignupStep.EMAIL).catch(() => {});
      return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
    }

    logSignupEvent({
      eventType: SignupEventType.SIGNUP_STARTED,
      source: signupSource,
      userEmail: email,
      ipAddress: extractIpAddress(request),
      userAgent: extractUserAgent(request),
      metadata: { utm_source: attribution.utm_source || null, has_next: typeof body.next === 'string' },
    }).catch(() => {});

    if (isRateLimited(getClientKey(request, email))) {
      logSignupFailed(signupSource, new Error('rate_limited'), email).catch(() => {});
      return NextResponse.json({ success: false, error: 'Too many signup attempts. Please try again later.' }, { status: 429 });
    }

    const emailError = await validateSignupEmail(email);
    if (emailError) {
      logSignupFailed(signupSource, new Error(`validation: ${emailError}`), email, SignupStep.EMAIL).catch(() => {});
      return NextResponse.json({ success: false, error: emailError }, { status: 400 });
    }

    // SEC-5d (P0): an anonymous signup NEVER grants a partner trial — the email here is only a
    // claim, not a verified identity (4 of 7 historical MDEAT grants went to accounts that never
    // verified). The code is still accepted (the browser keeps it as mindy_partner_ref) and the
    // trial is granted after sign-in by POST /api/app/partner-referral/claim. No trial, no alerts
    // write, no paid/Pro state change happens here.
    const partner = getPartnerReferralByCode(referralCode);

    // Generate setup link. This calls supabase.auth.admin.generateLink, which
    // needs the database — during a Supabase outage it hangs. Bound it, and if
    // it fails, DON'T lose the prospect: capture the email to the KV queue (which
    // survives the outage) and return a friendly "you're on the list" instead of
    // an error. A recovery job (/api/admin/drain-signup-queue) completes it once
    // the DB is back. Account creation genuinely needs the DB, so this is the
    // most we can do offline — but it means zero lost free-alert signups.
    // ITEM 4 — carry the originating Maps destination through the legacy corridor:
    //   Maps route -> signup -> setup-password email -> onboarding -> back to that Maps URL
    // `body.next` came from the browser, so withNext VALIDATES it and omits it when unsafe
    // (external URL, protocol-relative, or a path back into the legacy /app). A missing or
    // rejected next simply leaves the URL as it is, and the corridor falls back to /today.
    const setupUrl = withNext(
      getSupabaseAuthRedirectUrl('/app/setup-password'),
      typeof body.next === 'string' ? body.next : null,
    );
    let link: { url: string; type: string };
    try {
      link = await withTimeout(generateSetupLink(email, setupUrl), SETUP_LINK_TIMEOUT_MS, 'generateSetupLink');
    } catch (linkError) {
      console.error('[Mindy Signup] setup-link failed (DB likely down) — queuing:', (linkError as Error)?.message);
      const queued = await enqueuePendingSignup({ email, referralCode, source: typeof body.source === 'string' ? body.source : 'mindy_signup' });
      if (queued) {
        logSignupEvent({
          eventType: SignupEventType.SIGNUP_COMPLETED, status: 'success', source: signupSource, userEmail: email,
          metadata: { queued: true },
        }).catch(() => {});
        // Runs after the response is sent, so the user never waits on Slack.
        scheduleSalesSignupAlert({ email, source: signupSource, attribution, referralCode, queued: true });
        return NextResponse.json({ success: true, message: QUEUED_MESSAGE, queued: true });
      }
      logSignupFailed(signupSource, new Error('database unavailable: setup link and queue both failed'), email).catch(() => {});
      // KV also unavailable — last resort, honest error rather than a silent drop.
      return NextResponse.json(
        { success: false, error: "Signups are briefly paused while we restore service. Please try again in a few minutes." },
        { status: 503 }
      );
    }

    // free_account_created — the top of the free→trial funnel (scorecard lever 9). Recorded as soon as the
    // invite link exists, because that is when generateSetupLink has CREATED the auth user: a welcome-email
    // failure below must not lose it, since a retry finds the account and takes the recovery branch.
    // One row per email; fire-and-forget, never changes the response.
    if (shouldRecordFreeAccountCreated(link.type)) {
      scheduleFreeAccountCreated(email, signupSource, {
        link_type: link.type,
        utm_source: attribution.utm_source || null,
        attribution_source: typeof body.source === 'string' ? body.source : null,
      });
    }

    // Send welcome email. If both providers PERMANENTLY reject the recipient address, that is
    // the user's typo, not our outage: answer 400 with a fix-it message instead of a 500.
    // Outages, timeouts, rate limits and every other send failure still fall through to the
    // outer catch (500). Note the auth user already exists at this point (generateSetupLink
    // created it) — the format check above is what prevents that; this is the backstop.
    try {
      await sendEmail({
        to: email,
        subject: 'Welcome to Mindy — Set up your password',
        html: buildWelcomeEmailHtml(link.url, partner?.trialDays),
        text: `Welcome to Mindy! Set up your password: ${link.url}`,
        emailType: 'mindy_free_signup',
        eventSource: 'mindy_signup',
        tags: {
          type: 'mindy_free_signup',
          link: link.type,
        },
        metadata: {
          email,
          linkType: link.type,
          tier: 'free',
        },
      });
    } catch (sendError) {
      if (isInvalidRecipientError(sendError)) {
        console.warn('[Mindy Signup] recipient address rejected by mail provider — returning 400');
        logSignupFailed(signupSource, new Error('validation: recipient rejected by mail provider'), email, SignupStep.EMAIL).catch(() => {});
        return NextResponse.json({ success: false, error: MISTYPED_EMAIL_MESSAGE }, { status: 400 });
      }
      throw sendError;
    }

    // Record source attribution (non-fatal) so free signups are countable by
    // channel — e.g. "how many free signups came from YouTube this week?".
    // Also push YouTube leads into GHL for the nurture rails (list home = GHL).
    try {
      const supabase = getSupabaseAdmin();
      await supabase.from('signup_attribution').insert({
        email,
        source: typeof body.source === 'string' ? body.source : attribution.utm_source || null,
        utm_source: attribution.utm_source || null,
        utm_medium: attribution.utm_medium || null,
        utm_campaign: attribution.utm_campaign || null,
        utm_content: attribution.utm_content || null,
        referrer: attribution.referrer || null,
      });
      if (isYouTubeSource(attribution)) {
        await pushLeadToGhl({ email, attr: attribution, tags: ['mindy-free-signup'] });
      }
    } catch (attrErr) {
      console.warn('[Mindy Signup] attribution record failed (non-fatal):', attrErr);
    }

    // 'invite' = a NEW auth user; 'recovery' = the address already had an account, so this was a returning
    // person using the signup form, not a new signup.
    if (link.type === 'invite') {
      logSignupEvent({
        eventType: SignupEventType.SIGNUP_COMPLETED, status: 'success', source: signupSource, userEmail: email,
        metadata: { link_type: link.type, utm_source: attribution.utm_source || null },
      }).catch(() => {});
      // Tell sales about the new account. Posts to the first configured target:
      // SALES_SIGNUP_SLACK_WEBHOOK_URL, the bot in SLACK_SALES_CHANNEL, or SLACK_LEAD_WEBHOOK_URL,
      // so it goes live on deploy if any of those is already set. Runs after the response.
      scheduleSalesSignupAlert({ email, source: signupSource, attribution, referralCode });
    } else {
      logExistingAccountRedirect(signupSource, email).catch(() => {});
    }

    return NextResponse.json({ success: true, message: SUCCESS_MESSAGE });
  } catch (error) {
    console.error('[Mindy Signup] Failed to create account:', error);
    logSignupFailed('mindy_signup', error).catch(() => {});
    return NextResponse.json({ success: false, error: 'Unable to create account' }, { status: 500 });
  }
}
