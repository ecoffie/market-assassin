/**
 * POST /api/admin/support-reply?password=$ADMIN_PASSWORD
 *
 * Sends the customer the one email the customer-fix fast lane allows (docs/agents/customer-fix-fast-lane.md §5):
 * "your reported problem is fixed" (kind `fixed`) or a plain status update with no promises (kind `update`).
 *
 * Body: { to, kind: 'fixed'|'update', requestId, subject?, body, prUrl?, dryRun? }
 *   - dryRun defaults to TRUE: the rendered subject/html/text come back and nothing is sent.
 *     A real send needs `dryRun: false` explicitly.
 *   - Refunds / credits / billing amounts / links outside getmindy.ai → 422 with reasons (a person sends those).
 *   - `to` must be the reporter /api/support recorded for `requestId` (KV `support-request:<requestId>`, case-
 *     insensitive). No record → 422 unknown_request; a different address → 422 recipient_mismatch; KV down → 503.
 *   - Idempotent per (requestId, kind) via KV `support-reply:<requestId>:<kind>`, written only after the provider
 *     accepted the message. KV unavailable → 503, nothing sent (fail closed: never risk a duplicate).
 *   - After a send, a copy goes to #mindy-support (same bot + channel resolution as help requests; non-fatal).
 *
 * Response: { success, message, sent, duplicate?, preview?, slackCopied?, errors? }
 *
 * Email only through shared sendEmail() (CLAUDE.md rule 7).
 */
import { NextRequest, NextResponse } from 'next/server';
import { kv } from '@vercel/kv';

import { verifyAdminPassword } from '@/lib/admin-auth';
import { checkAdminRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import { EmailOutcomeUnknownError, sendEmail } from '@/lib/send-email';
import { SUPPORT_INBOX_DEFAULT, postToSupportChannel } from '@/lib/support/support-request';
import {
  parseSupportRequestRecord,
  sameRecipient,
  supportRequestKvKey,
  guardrailRefusals,
  parseSupportReply,
  renderSupportReply,
  supportReplyKvKey,
  supportReplyLockKey,
  supportReplySlack,
} from '@/lib/support/support-reply';

export const dynamic = 'force-dynamic';

/** How long a sent marker is kept. Long enough that no agent retry can ever re-send. */
const SENT_TTL_SECONDS = 400 * 24 * 60 * 60;
/** The in-flight claim; only guards two concurrent requests. */
const LOCK_TTL_SECONDS = 120;

function json(status: number, body: Record<string, unknown>) {
  return NextResponse.json(body, { status });
}

export async function POST(request: NextRequest) {
  const rl = await checkAdminRateLimit(getClientIP(request));
  if (!rl.allowed) return rateLimitResponse(rl);

  if (!verifyAdminPassword(request.nextUrl.searchParams.get('password'))) {
    return json(401, { success: false, message: 'Unauthorized', sent: false });
  }

  const raw = await request.json().catch(() => null);
  const parsed = parseSupportReply(raw);
  if (!parsed.ok) {
    return json(400, { success: false, message: 'Invalid request', sent: false, errors: parsed.errors });
  }
  const input = parsed.input;

  const refusals = guardrailRefusals(input.subject, input.body);
  if (refusals.length) {
    return json(422, {
      success: false,
      message: 'Not a fast-lane reply — hand it to a person (docs/agents/customer-fix-fast-lane.md)',
      sent: false,
      errors: refusals,
    });
  }

  // The reply may only go to the person who filed the request (recorded at intake). Fail closed.
  let record;
  try {
    record = parseSupportRequestRecord(await kv.get(supportRequestKvKey(input.requestId)));
  } catch (err) {
    console.error('[support-reply] KV unavailable; cannot check the recipient', err);
    return json(503, { success: false, message: 'Request store (KV) unavailable — cannot confirm the recipient. Retry later.', sent: false });
  }
  if (!record) {
    return json(422, { success: false, message: `No intake record for request ${input.requestId}. Hand it to a person.`, sent: false, errors: ['unknown_request'] });
  }
  if (!sameRecipient(record.email, input.to)) {
    return json(422, { success: false, message: `"to" is not the reporter of request ${input.requestId}. Hand it to a person.`, sent: false, errors: ['recipient_mismatch'] });
  }

  const rendered = renderSupportReply(input);
  const replyTo = process.env.SUPPORT_INBOX || SUPPORT_INBOX_DEFAULT;
  const preview = { to: input.to, replyTo, kind: input.kind, requestId: input.requestId, ...rendered };

  if (input.dryRun) {
    return json(200, { success: true, message: 'Dry run — nothing sent. Send with dryRun:false.', sent: false, preview });
  }

  const sentKey = supportReplyKvKey(input.requestId, input.kind);
  const lockKey = supportReplyLockKey(input.requestId, input.kind);

  // Fail closed: if we cannot prove this (requestId, kind) was not already sent, do not send.
  let claimed: unknown;
  try {
    const already = await kv.get(sentKey);
    if (already) {
      return json(200, { success: true, message: `Already sent a "${input.kind}" reply for ${input.requestId}; not sending again.`, sent: false, duplicate: true });
    }
    claimed = await kv.set(lockKey, new Date().toISOString(), { nx: true, ex: LOCK_TTL_SECONDS });
  } catch (err) {
    console.error('[support-reply] KV unavailable; refusing to send', err);
    return json(503, { success: false, message: 'Idempotency store (KV) unavailable — refusing to send to avoid a duplicate. Retry later.', sent: false });
  }
  if (!claimed) {
    return json(409, { success: false, message: `A "${input.kind}" reply for ${input.requestId} is already being sent.`, sent: false, duplicate: true });
  }

  let providerMessageId: string | null = null;
  let accepted = false;
  try {
    accepted = await sendEmail({
      to: input.to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      replyTo,
      emailType: `support_reply_${input.kind}`,
      eventSource: 'admin_support_reply',
      tags: { kind: input.kind },
      metadata: { requestId: input.requestId, prUrl: input.prUrl ?? null },
      transactional: true,
      strictOutcome: true,
      onSent: (info) => { providerMessageId = info.providerMessageId; },
    });
  } catch (err) {
    if (err instanceof EmailOutcomeUnknownError) {
      // The provider may already have the message. Record it so a retry cannot send a second copy; a person checks.
      await kv.set(sentKey, JSON.stringify({ status: 'outcome_unknown', at: new Date().toISOString(), to: input.to }), { ex: SENT_TTL_SECONDS }).catch((e) => console.error('[support-reply] could not record unknown outcome', e));
      return json(502, { success: false, message: 'Email outcome unknown — it may have been sent. Not retryable; check Resend before doing anything else.', sent: false, errors: [(err as Error).message] });
    }
    await kv.del(lockKey).catch(() => undefined);
    return json(502, { success: false, message: 'Email provider rejected the message; nothing was sent.', sent: false, errors: [(err as Error).message] });
  }

  if (!accepted) {
    await kv.del(lockKey).catch(() => undefined);
    return json(502, { success: false, message: 'Email was not accepted (blocked before send); nothing was sent.', sent: false });
  }

  let idempotencyRecorded = true;
  try {
    await kv.set(sentKey, JSON.stringify({ status: 'sent', at: new Date().toISOString(), to: input.to, prUrl: input.prUrl ?? null, providerMessageId }), { ex: SENT_TTL_SECONDS });
  } catch (err) {
    idempotencyRecorded = false;
    console.error('[support-reply] sent, but could not record the sent marker', err);
  }

  const slack = await postToSupportChannel(supportReplySlack(input)).catch((err: Error) => ({ ok: false, errors: [err.message] }));
  if (!slack.ok) console.warn('[support-reply] #mindy-support copy failed (non-fatal):', slack.errors.join('; '));

  return json(200, {
    success: true,
    message: `Sent "${input.kind}" reply to ${input.to}.`,
    sent: true,
    slackCopied: slack.ok,
    ...(idempotencyRecorded ? {} : { errors: ['sent, but the idempotency marker was not written — do not retry this send'] }),
  });
}
