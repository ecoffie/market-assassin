/**
 * POST /api/mindy-launch/send-confirmation
 *
 * Sends the Mindy Free Live Launch confirmation (save-the-date) through the
 * guarded Mindy sendEmail() path — Resend only, from mail.getmindy.ai (no fallback),
 * with suppression + deliverability tracking. This is the SEND owner; govcongiants.com
 * funnels (/api/lead, source=mindy-launch) calls it after recording the signup.
 *
 * Auth: shared secret. Accepts Authorization: Bearer <CRON_SECRET> OR
 * ?password=<ADMIN_PASSWORD>. Without it → 401.
 *
 * Response contract — the caller must read `status`, never infer a send from the
 * HTTP code alone (this used to answer 200 `{ ok: false }` for a blocked send):
 *   200 { ok: true,  status: 'accepted', provider, providerMessageId }  a provider accepted it
 *   422 { ok: false, status: 'blocked', reason }                         guard stopped it; nothing sent
 *   502 { ok: false, status: 'failed', error }                           Resend explicitly rejected it (4xx)
 *   500 { ok: false, status: 'unconfirmed', error? }                     Resend MAY have accepted it
 *                                                                        (no response, 5xx, SDK throw)
 * Acceptance is not delivery. There is no second provider, so this endpoint makes exactly
 * one send attempt per request.
 * There is no idempotency store across requests: a caller must NOT retry a request whose
 * outcome it didn't see.
 */
import { NextRequest, NextResponse } from 'next/server';
import { sendMindyLaunchConfirmationEmail } from '@/lib/mindy/launch-confirmation-email';
import { EmailOutcomeUnknownError } from '@/lib/send-email';
import { scheduleMindyDayRegistered } from '@/lib/signup-events';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  // --- auth ---
  const url = new URL(request.url);
  const password = url.searchParams.get('password');
  const bearer = request.headers.get('authorization')?.replace('Bearer ', '');
  const authorized =
    (process.env.CRON_SECRET && bearer === process.env.CRON_SECRET) ||
    (process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD);
  if (!authorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // --- payload ---
  let body: { email?: string; name?: string; getsZoom?: boolean };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const email = body.email?.trim();
  if (!email) {
    return NextResponse.json({ error: 'email is required' }, { status: 400 });
  }

  // mindy_day_registered — the top of the lead-magnet→trial funnel (scorecard lever 10). This route
  // is the first server-side signal on this side that a Mindy Day registration happened: the external
  // funnels project calls it right after recording the lead. Fire-and-forget: never changes the response.
  // Idempotent on email, so a retried call writes one row, not many.
  scheduleMindyDayRegistered(email, { name: body.name?.trim() || null, gets_zoom: body.getsZoom ?? null });

  let outcome;
  try {
    outcome = await sendMindyLaunchConfirmationEmail({
      to: email,
      name: body.name?.trim() || '',
      getsZoom: body.getsZoom,
    });
  } catch (err) {
    if (err instanceof EmailOutcomeUnknownError) {
      console.error('[mindy-launch/send-confirmation] outcome unknown:', err.message);
      return NextResponse.json({ ok: false, status: 'unconfirmed', error: err.message }, { status: 500 });
    }
    console.error('[mindy-launch/send-confirmation] failed:', err);
    return NextResponse.json(
      { ok: false, status: 'failed', error: err instanceof Error ? err.message : 'send failed' },
      { status: 502 },
    );
  }
  if (outcome.status === 'accepted') {
    return NextResponse.json({ ok: true, ...outcome });
  }
  if (outcome.status === 'blocked') {
    console.error('[mindy-launch/send-confirmation] blocked:', outcome.reason);
    return NextResponse.json({ ok: false, ...outcome }, { status: 422 });
  }
  console.error('[mindy-launch/send-confirmation] provider accepted but did not report which one');
  return NextResponse.json({ ok: false, status: 'unconfirmed' }, { status: 500 });
}
