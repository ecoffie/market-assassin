import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminPassword } from '@/lib/admin-auth';
import { LAZY_CONTRACTORS_BLUEPRINT as EVENT, lazyBlueprintZoomEvent } from '@/lib/events/lazy-contractors-blueprint';
import { addZoomRegistrant, getZoomAttendance, zoomConfigured } from '@/lib/zoom/client';
import { changeContactTags, listContactsByTag, updateContactFields, type TaggedContact } from '@/lib/ghl/event-registration';
import { classifyAttendance, hasZoomLink } from '@/lib/events/lazy-blueprint-attendance';
import { LAZY_BLUEPRINT_REMINDER_TAG, lazyBlueprintGeneralJoinUrl, sendLazyBlueprintReminder } from '@/lib/events/lazy-blueprint-reminder-email';
import { LAZY_BLUEPRINT_REPLAY_TAG, sendLazyBlueprintReplay } from '@/lib/events/lazy-blueprint-replay-email';

import { sendSmsToContact } from '@/lib/ghl/sms';

/** The "we're still live" text. Plain, short, with opt-out wording. */
function liveSmsText(joinUrl: string): string {
  return `Mindy Day is LIVE right now and it's not too late to join: ${joinUrl} Live attendees get 1,000 free Mindy credits. -Eric. Reply STOP to opt out.`;
}

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Run `fn` over items, `n` at a time, collecting failures instead of stopping. */
async function each<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<string[]> {
  const errors: string[] = [];
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const t = items[i++];
      try { await fn(t); } catch (err) { errors.push(err instanceof Error ? err.message : String(err)); }
    }
  }));
  return errors;
}

function setup() {
  const zoomEvent = lazyBlueprintZoomEvent();
  const missing = [
    !zoomConfigured() && 'ZOOM_ACCOUNT_ID / ZOOM_CLIENT_ID / ZOOM_CLIENT_SECRET',
    !zoomEvent && 'LCB_ZOOM_EVENT_ID',
  ].filter(Boolean) as string[];
  return { zoomEvent, missing };
}

/**
 * GET  /api/admin/lazy-blueprint-zoom?password=…  → preview: registrants, how many have a Zoom link.
 * POST /api/admin/lazy-blueprint-zoom?password=…&action=backfill
 *      Adds every registrant without a link to Zoom and saves the link on their GHL contact.
 * POST /api/admin/lazy-blueprint-zoom?password=…&action=attendance[&mode=execute]
 *      Reads Zoom's attendance report and tags each registrant mindy-day-attended or
 *      mindy-day-no-show. Preview by default; mode=execute writes the tags.
 * POST /api/admin/lazy-blueprint-zoom?password=…&action=reminder[&mode=execute][&limit=N]
 *      Emails every registrant their join link (from Mindy, via Resend). Preview by default.
 *      Each sent contact is tagged lcb-join-reminder-sent and skipped on any re-run.
 * POST /api/admin/lazy-blueprint-zoom?password=…&action=replay[&mode=execute][&limit=N]
 *      Emails every registrant the YouTube replay (from Mindy, via Resend). Preview by default.
 *      Marketing mail: suppression and unsubscribe apply. Each sent contact is tagged
 *      lcb-replay-sent and skipped on any re-run.
 */
export async function GET(req: NextRequest) {
  if (!verifyAdminPassword(req.nextUrl.searchParams.get('password'))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  const { zoomEvent, missing } = setup();
  try {
    const registrants = await listContactsByTag(EVENT.ghlTag);
    const withLink = registrants.filter((c) => hasZoomLink(c, EVENT.ghlZoomFieldId)).length;
    return NextResponse.json({
      success: true,
      message: missing.length ? `Not ready: set ${missing.join(', ')}` : 'Ready',
      data: { zoomEvent, registrants: registrants.length, withZoomLink: withLink, withoutZoomLink: registrants.length - withLink },
    });
  } catch (err) {
    return NextResponse.json({ success: false, message: err instanceof Error ? err.message : 'Failed' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (!verifyAdminPassword(sp.get('password'))) {
    return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
  }
  const { zoomEvent, missing } = setup();
  if (!zoomEvent || missing.length) {
    return NextResponse.json({ success: false, message: `Not ready: set ${missing.join(', ')}` }, { status: 400 });
  }
  const action = sp.get('action');

  try {
    const registrants = await listContactsByTag(EVENT.ghlTag);

    if (action === 'backfill') {
      const todo = registrants.filter((c) => c.email && !hasZoomLink(c, EVENT.ghlZoomFieldId));
      let linked = 0;
      const errors = await each(todo, 4, async (c: TaggedContact) => {
        const { joinUrl } = await addZoomRegistrant(zoomEvent.kind, zoomEvent.id, { email: c.email, firstName: c.firstName, lastName: c.lastName });
        await updateContactFields(c.id, [{ id: EVENT.ghlZoomFieldId, key: EVENT.ghlZoomFieldKey, field_value: joinUrl }]);
        linked++;
      });
      return NextResponse.json({
        success: errors.length === 0,
        message: `Added ${linked} of ${todo.length} registrants to Zoom`,
        data: { registrants: registrants.length, needed: todo.length, linked, skippedNoEmail: registrants.filter((c) => !c.email).length },
        ...(errors.length ? { errors: errors.slice(0, 20) } : {}),
      }, { status: errors.length ? 207 : 200 });
    }

    if (action === 'attendance') {
      const { participants, withoutEmail } = await getZoomAttendance(zoomEvent.kind, zoomEvent.id);
      const { attended, noShow, noEmail } = classifyAttendance(registrants, participants);
      const summary = {
        registrants: registrants.length,
        attended: attended.length,
        noShow: noShow.length,
        registrantsWithoutEmail: noEmail.length,
        zoomParticipants: participants.length,
        zoomParticipantsWithoutEmail: withoutEmail,
        showRate: registrants.length ? attended.length / registrants.length : null,
      };
      if (sp.get('mode') !== 'execute') {
        return NextResponse.json({ success: true, message: 'Preview only. Add mode=execute to write the tags.', data: summary });
      }
      const errors = [
        ...(await each(attended, 5, async (c) => {
          await changeContactTags(c.id, [EVENT.attendedTag], 'add');
          if (c.tags.includes(EVENT.noShowTag)) await changeContactTags(c.id, [EVENT.noShowTag], 'remove');
        })),
        ...(await each(noShow, 5, async (c) => {
          await changeContactTags(c.id, [EVENT.noShowTag], 'add');
          if (c.tags.includes(EVENT.attendedTag)) await changeContactTags(c.id, [EVENT.attendedTag], 'remove');
        })),
      ];
      return NextResponse.json({
        success: errors.length === 0,
        message: `Tagged ${attended.length} attended and ${noShow.length} no-show`,
        data: summary,
        ...(errors.length ? { errors: errors.slice(0, 20) } : {}),
      }, { status: errors.length ? 207 : 200 });
    }

    if (action === 'reminder') {
      const general = lazyBlueprintGeneralJoinUrl(zoomEvent.id);
      const todo = registrants.filter((c) => c.email && !c.tags.includes(LAZY_BLUEPRINT_REMINDER_TAG));
      const limit = Number(sp.get('limit')) || todo.length;
      const batch = todo.slice(0, limit);
      const summary = {
        registrants: registrants.length,
        alreadySent: registrants.filter((c) => c.tags.includes(LAZY_BLUEPRINT_REMINDER_TAG)).length,
        noEmail: registrants.filter((c) => !c.email).length,
        toSend: todo.length,
        withPersonalLink: todo.filter((c) => hasZoomLink(c, EVENT.ghlZoomFieldId)).length,
      };
      if (sp.get('mode') !== 'execute') {
        return NextResponse.json({ success: true, message: 'Preview only. Add mode=execute to send.', data: summary });
      }
      let sent = 0;
      const errors = await each(batch, 4, async (c) => {
        const field = c.customFields.find((x) => x.id === EVENT.ghlZoomFieldId);
        const joinUrl = hasZoomLink(c, EVENT.ghlZoomFieldId) ? String(field?.value) : general;
        const ok = await sendLazyBlueprintReminder({ to: c.email, firstName: c.firstName, joinUrl, generalUrl: general });
        if (!ok) throw new Error(`send failed: ${c.email}`);
        sent++;
        await changeContactTags(c.id, [LAZY_BLUEPRINT_REMINDER_TAG], 'add');
      });
      return NextResponse.json({
        success: errors.length === 0,
        message: `Sent ${sent} of ${batch.length} reminders`,
        data: { ...summary, attempted: batch.length, sent, remaining: todo.length - sent },
        ...(errors.length ? { errors: errors.slice(0, 20) } : {}),
      }, { status: errors.length ? 207 : 200 });
    }

    if (action === 'replay') {
      const has = (c: TaggedContact) => c.tags.some((t) => t.toLowerCase() === LAZY_BLUEPRINT_REPLAY_TAG);
      const todo = registrants.filter((c) => c.email && !has(c));
      const limit = Number(sp.get('limit')) || todo.length;
      const batch = todo.slice(0, limit);
      const summary = {
        registrants: registrants.length,
        alreadySent: registrants.filter(has).length,
        noEmail: registrants.filter((c) => !c.email).length,
        toSend: todo.length,
      };
      if (sp.get('mode') !== 'execute') {
        return NextResponse.json({ success: true, message: 'Preview only. Add mode=execute to send.', data: summary });
      }
      let sent = 0;
      const notSent: string[] = [];
      const errors = await each(batch, 4, async (c) => {
        // false = blocked by the send guard (unsubscribed, bounced, daily cap) or refused by Resend.
        if (!(await sendLazyBlueprintReplay({ to: c.email, firstName: c.firstName }))) { notSent.push(c.email); return; }
        sent++;
        await changeContactTags(c.id, [LAZY_BLUEPRINT_REPLAY_TAG], 'add');
      });
      return NextResponse.json({
        success: errors.length === 0,
        message: `Sent ${sent} of ${batch.length} replay emails`,
        data: { ...summary, attempted: batch.length, sent, notSent: notSent.length, remaining: todo.length - sent },
        ...(errors.length ? { errors: errors.slice(0, 20) } : {}),
      }, { status: errors.length ? 207 : 200 });
    }

    if (action === 'live-sms') {
      // One pass over the list in a single request, so a re-run can't double-text from a
      // stale tag search. Only contacts who opted in to texts at registration.
      const general = lazyBlueprintGeneralJoinUrl(zoomEvent.id);
      const optIn = EVENT.smsOptInTag.toLowerCase();
      const todo = registrants.filter((c) => c.phone && c.tags.some((t) => t.toLowerCase() === optIn));
      const message = sp.get('message') || liveSmsText(general);
      const summary = { registrants: registrants.length, toText: todo.length, message };
      if (sp.get('mode') !== 'execute') {
        return NextResponse.json({ success: true, message: 'Preview only. Add mode=execute to send.', data: summary });
      }
      let sent = 0;
      let optedOut = 0;
      const errors = await each(todo, 3, async (c) => {
        const r = await sendSmsToContact(c.id, message);
        if (r.success) { sent++; return; }
        if (r.optedOut) { optedOut++; return; }
        throw new Error(`${c.id}: ${r.error}`);
      });
      return NextResponse.json({
        success: errors.length === 0,
        message: `Texted ${sent} of ${todo.length}`,
        data: { ...summary, sent, optedOut, failed: errors.length },
        ...(errors.length ? { errors: errors.slice(0, 20) } : {}),
      }, { status: errors.length ? 207 : 200 });
    }

    return NextResponse.json({ success: false, message: 'Unknown action: use action=backfill, action=attendance, action=reminder, action=replay or action=live-sms' }, { status: 400 });
  } catch (err) {
    return NextResponse.json({ success: false, message: err instanceof Error ? err.message : 'Failed' }, { status: 500 });
  }
}
