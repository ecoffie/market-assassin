import { NextResponse } from 'next/server';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';
import { kv } from '@vercel/kv';
import { supportRequestKvKey, SUPPORT_REQUEST_TTL_SECONDS } from '@/lib/support/support-reply';
import { deliverSupportRequest, parseSupportRequest, sendSupportReceipt, SUPPORT_INBOX_DEFAULT } from '@/lib/support/support-request';

export const dynamic = 'force-dynamic';

const FALLBACK = `We could not send your message right now. Please email ${SUPPORT_INBOX_DEFAULT} and we will reply quickly.`;

/**
 * POST /api/support — the "Get help" widget and /support page. Delivers to the Mindy team (Slack + the
 * support inbox), then emails the customer a receipt. The receipt goes out only once the request was
 * delivered to at least one internal target, never on a rate-limit block or a honeypot hit, and its
 * failure never fails the request.
 */
export async function POST(request: Request) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`support:${ip}`, 8, 3600);
  if (!rl.allowed) {
    return NextResponse.json({ success: false, message: `Too many requests. Please email ${SUPPORT_INBOX_DEFAULT}.` }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  // Honeypot: bots fill the hidden "website" field. Pretend success, send nothing.
  if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).website === 'string' && (body as Record<string, string>).website.trim()) {
    return NextResponse.json({ success: true, message: 'Sent' });
  }

  const parsed = parseSupportRequest(body);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, message: 'Please fill in the highlighted fields.', errors: parsed.errors }, { status: 400 });
  }

  const sent = await deliverSupportRequest(parsed.input);
  if (!sent.ok) {
    console.error('[support] not delivered:', sent.error);
    return NextResponse.json({ success: false, message: FALLBACK }, { status: 502 });
  }
  if (sent.error) console.warn(`[support] request ${sent.requestId} delivered via ${sent.via}; partial failure: ${sent.error}`);
  // Remember who asked, so /api/admin/support-reply can only answer this reporter. Non-fatal: a KV miss only means
  // a later fast-lane reply is refused and goes to a person.
  await kv.set(supportRequestKvKey(sent.requestId), JSON.stringify({ email: sent.envelope.email, at: sent.envelope.submittedAt }), { ex: SUPPORT_REQUEST_TTL_SECONDS })
    .catch((err) => console.error(`[support] could not record reporter for ${sent.requestId}:`, err));
  // sendSupportReceipt never throws; the catch is a belt for the "receipt never fails the request" contract.
  await sendSupportReceipt(sent.envelope).catch((err) => console.error('[support] receipt threw:', err));
  return NextResponse.json({ success: true, message: 'Sent' });
}
