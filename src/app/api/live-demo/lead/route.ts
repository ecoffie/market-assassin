import { NextRequest, NextResponse } from 'next/server';
import { addContactNote, changeContactTags, findContactByEmail, registerContactForEvent } from '@/lib/ghl/event-registration';
import { checkRateLimit, getClientIP } from '@/lib/rate-limit';
import { liveDemoTags, normalizeAreas } from '@/lib/public-site/live-tour/config';

export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const str = (v: unknown, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * POST /api/live-demo/lead — the work email the /live-demo welcome step asks for before the tour.
 *
 *   { email, areas: ['find'|'compete'|'ai'|'proposal'], q?, state?, website (honeypot) }
 *     → GHL contact tagged `live-demo-tour` + `live-demo-<area>`, with a note of what they searched.
 *
 * An existing contact only gets the tags and a note (its name and other fields are never touched);
 * a new contact is created with the email alone. Nothing is emailed: the tags trigger no workflow.
 * A failed GHL write does NOT stop the tour (the visitor still sees the product): it answers
 * { success: true, saved: false } and logs the error.
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid request' }, { status: 400 });
  }
  if (str(body.website)) return NextResponse.json({ success: true, saved: false }); // honeypot

  const email = str(body.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) return NextResponse.json({ success: false, error: 'Please enter a valid work email.' }, { status: 400 });
  const areas = normalizeAreas(body.areas);
  if (areas.length === 0) return NextResponse.json({ success: false, error: 'Pick at least one area.' }, { status: 400 });

  const rl = await checkRateLimit(`live-demo-lead:${getClientIP(req)}`, 20, 3600);
  if (!rl.allowed) return NextResponse.json({ success: true, saved: false });

  const q = str(body.q, 120);
  const state = str(body.state, 40);
  const tags = liveDemoTags(areas);
  const note = [
    'Started the live product tour on getmindy.ai/live-demo',
    `Areas: ${areas.join(', ')}`,
    q ? `Searched for: ${q}${state ? ` in ${state}` : ''}` : '',
  ].filter(Boolean).join('\n');

  try {
    const existing = await findContactByEmail(email).catch(() => null);
    if (existing) {
      await changeContactTags(existing.id, tags, 'add');
      await addContactNote(existing.id, note).catch(() => {});
      return NextResponse.json({ success: true, saved: true });
    }
    const r = await registerContactForEvent(
      { firstName: '', email, smsConsent: false },
      { tags, source: 'Live product tour', note },
    );
    if (!r.ok) {
      console.error('[live-demo-lead] GHL write failed', r.error);
      return NextResponse.json({ success: true, saved: false });
    }
    return NextResponse.json({ success: true, saved: true });
  } catch (err) {
    console.error('[live-demo-lead] GHL write failed', err instanceof Error ? err.message : err);
    return NextResponse.json({ success: true, saved: false });
  }
}
