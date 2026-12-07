/**
 * Resend inbound-email webhook: receives the Department of War daily contract announcement emails sent to Mindy's
 * DoD inbox and stores them (src/lib/dod-contracts/ingest.ts). Setup and verification:
 * docs/runbooks/dod-contract-announcements.md.
 *
 * Fails closed: without RESEND_INBOUND_WEBHOOK_SECRET or DOD_ANNOUNCEMENTS_INBOX it returns 503 and stores nothing.
 * Every request must carry a valid Svix signature. Mail to any other address is acknowledged and ignored, so
 * Resend does not retry it. A forged announcement is stored as quarantined and writes no award rows.
 */
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { ingestAnnouncementEmail, supabaseAnnouncementStore } from '@/lib/dod-contracts/ingest';

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  const secret = process.env.RESEND_INBOUND_WEBHOOK_SECRET;
  const inbox = process.env.DOD_ANNOUNCEMENTS_INBOX?.trim().toLowerCase();
  if (!secret || !inbox) return NextResponse.json({ error: 'inbound email is not configured' }, { status: 503 });

  const raw = await request.text();
  const resend = new Resend(process.env.RESEND_API_KEY || 're_missing');
  let event: { type?: string; data?: { email_id?: string; to?: string[]; received_for?: string[] } };
  try {
    event = resend.webhooks.verify({
      payload: raw,
      webhookSecret: secret,
      headers: {
        id: request.headers.get('svix-id') || '',
        timestamp: request.headers.get('svix-timestamp') || '',
        signature: request.headers.get('svix-signature') || '',
      },
    }) as typeof event;
  } catch {
    return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  }

  if (event.type !== 'email.received') return NextResponse.json({ ignored: event.type ?? 'unknown' });
  const recipients = [...(event.data?.to ?? []), ...(event.data?.received_for ?? [])].map((a) => (a.match(/<([^>]+)>/)?.[1] ?? a).trim().toLowerCase());
  if (!recipients.includes(inbox)) return NextResponse.json({ ignored: 'not the DoD announcements inbox' });
  const emailId = event.data?.email_id;
  if (!emailId) return NextResponse.json({ error: 'event has no email_id' }, { status: 400 });

  // The webhook carries metadata only; the body comes from the Receiving API.
  const { data: email, error } = await resend.emails.receiving.get(emailId);
  if (error || !email) return NextResponse.json({ error: `could not fetch inbound email: ${error?.message ?? 'not found'}` }, { status: 502 });

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  try {
    const result = await ingestAnnouncementEmail(supabaseAnnouncementStore(supabase), {
      provider_email_id: email.id, message_id: email.message_id, from: email.from, to: email.to, subject: email.subject,
      received_at: email.created_at, text: email.text, html: email.html, headers: email.headers,
    });
    return NextResponse.json(result);
  } catch (err) {
    // 500 makes Resend retry; ingest is idempotent, so a retry cannot duplicate rows.
    return NextResponse.json({ error: (err as Error).message.slice(0, 300) }, { status: 500 });
  }
}
