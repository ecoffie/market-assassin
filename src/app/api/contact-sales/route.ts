import { NextResponse } from 'next/server';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';
import { parseContactSales, sendContactSalesToSlack } from '@/lib/sales/contact-sales';
import { saveContactSalesLead } from '@/lib/sales/contact-sales-store';
import { getWriteClient } from '@/lib/supabase/server-clients';
import { sendOpsAlert } from '@/lib/ops-alert';

export const dynamic = 'force-dynamic';

/** POST /api/contact-sales: the public "Contact sales" / pilot form. Saved to `leads` first, then sent to the team's Slack. */
export async function POST(request: Request) {
  const ip = getClientIP(request);
  const rl = await checkRateLimit(`contact-sales:${ip}`, 5, 3600);
  if (!rl.allowed) {
    return NextResponse.json({ success: false, message: 'Too many requests. Please email admin@getmindy.ai.' }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  // Honeypot: bots fill the hidden "website" field. Pretend success, send nothing.
  if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).website === 'string' && (body as Record<string, string>).website.trim()) {
    return NextResponse.json({ success: true, message: 'Sent' });
  }

  const parsed = parseContactSales(body);
  if (!parsed.ok) {
    return NextResponse.json({ success: false, message: 'Please fill in the highlighted fields.', errors: parsed.errors }, { status: 400 });
  }

  // Save first, so a Slack outage never loses an application. Either one landing is enough for the visitor.
  // Client creation is inside the try: a missing-env throw must never skip Slack (Reviewer A on #2847).
  let saved: { ok: boolean; error?: string };
  try {
    saved = await saveContactSalesLead(getWriteClient(), parsed.input);
  } catch (e) {
    saved = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (!saved.ok) console.error('[contact-sales] NOT saved to leads:', saved.error);
  const sent = await sendContactSalesToSlack(parsed.input);
  if (!sent.ok && saved.ok) {
    // Slack IS the notice, so a saved-but-not-sent application must reach a person another way. Deduped per email.
    console.error('[contact-sales] saved to leads but NOT sent to Slack (follow up from the leads table):', sent.error);
    const alerted = await sendOpsAlert({
      subject: 'Contact sales request saved but NOT posted to Slack: follow up from the leads table',
      html: `<p>A ${parsed.input.interest} request from ${parsed.input.company} was saved to leads (source contact-sales) but the Slack post failed: ${sent.error ?? 'unknown'}.</p>`,
      alertKey: 'contact_sales_slack_failed',
      dedupe: { key: 'contact_sales_slack_failed', fingerprint: parsed.input.email },
    }).catch((e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    if (!alerted.ok) console.error('[contact-sales] backup alert also failed:', alerted.error);
  }
  if (!sent.ok && !saved.ok) {
    console.error('[contact-sales] not delivered:', sent.error, parsed.input.email);
    return NextResponse.json(
      { success: false, message: 'We could not send your request right now. Please email admin@getmindy.ai and we will reply quickly.' },
      { status: 502 },
    );
  }
  return NextResponse.json({ success: true, message: 'Sent' });
}
