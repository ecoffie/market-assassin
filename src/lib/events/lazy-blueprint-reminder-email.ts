/**
 * The "we go live in 30 minutes" reminder for The Lazy Contractor's Blueprint (Nov 28).
 *
 * Sent once per registrant by POST /api/admin/lazy-blueprint-zoom?action=reminder, through the
 * shared sendEmail() (Resend, mail.getmindy.ai). Each person gets their own Zoom link; anyone
 * whose Zoom registration failed gets the meeting's general link instead.
 */
import { sendEmail } from '@/lib/send-email';
import { LAZY_CONTRACTORS_BLUEPRINT as EVENT } from '@/lib/events/lazy-contractors-blueprint';

/** Tag written after a successful send, so a re-run never emails the same person twice. */
export const LAZY_BLUEPRINT_REMINDER_TAG = 'lcb-join-reminder-sent';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function lazyBlueprintGeneralJoinUrl(meetingId: string): string {
  return `https://us06web.zoom.us/j/${meetingId.replace(/\D/g, '')}`;
}

export function renderLazyBlueprintReminder(
  firstName: string,
  joinUrl: string,
  generalUrl: string,
): { subject: string; html: string; text: string } {
  const name = esc((firstName || '').trim() || 'there');
  const subject = 'We go live in 30 minutes: your link inside';
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background-color:#FBFAF7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#12100E;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#FBFAF7;padding:32px 16px;">
    <tr><td align="center">
      <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background-color:#ffffff;border:1px solid #DCD8CF;">
        <tr><td style="background-color:#1B3A6B;padding:28px 32px;text-align:center;">
          <img src="https://getmindy.ai/brand/mindy-logo-3d.png" alt="Mindy" width="48" height="48" style="display:block;margin:0 auto 12px;">
          <p style="margin:0 0 8px;color:#ffffff;font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">Starting in 30 minutes</p>
          <h1 style="margin:0;color:#ffffff;font-size:26px;line-height:1.25;font-weight:700;">${esc(EVENT.title)}</h1>
        </td></tr>
        <tr><td style="padding:28px 32px 0;">
          <p style="margin:0 0 14px;font-size:16px;line-height:1.6;color:#3A352E;">Hi ${name},</p>
          <p style="margin:0 0 20px;font-size:16px;line-height:1.6;color:#3A352E;">We go live at <strong style="color:#12100E;">11:00 AM ET today</strong> (10 CT &middot; 9 MT &middot; 8 PT).</p>
          <p style="margin:0;text-align:center;"><a href="${esc(joinUrl)}" style="display:inline-block;background-color:#1B3A6B;color:#ffffff;padding:14px 32px;text-decoration:none;font-weight:700;font-size:16px;">Join the live event &rarr;</a></p>
          <p style="margin:16px 0 0;font-size:14px;line-height:1.6;color:#6B6459;">If that button doesn&rsquo;t work, use this link and enter your name: <a href="${esc(generalUrl)}" style="color:#1B3A6B;">${esc(generalUrl)}</a></p>
        </td></tr>
        <tr><td style="padding:24px 32px 0;">
          <p style="margin:0 0 14px;font-size:16px;line-height:1.6;color:#3A352E;"><strong style="color:#12100E;">Show up live and you get 1,000 free Mindy credits.</strong> Live attendees only.</p>
          <p style="margin:0;padding:12px 14px;background-color:#FFFAEB;border:1px solid #FEDF89;font-size:14px;line-height:1.6;color:#3A352E;"><strong>Join a few minutes early.</strong> Seats are limited, so early arrivals get in first.</p>
        </td></tr>
        <tr><td style="padding:24px 32px 32px;">
          <p style="margin:0;font-size:16px;line-height:1.6;color:#3A352E;">See you at 11,<br>Eric Coffie</p>
        </td></tr>
        <tr><td style="padding:18px 32px;border-top:1px solid #EDEAE3;text-align:center;">
          <p style="margin:0;font-size:12px;color:#7A7266;">GovCon Giants AI &middot; <a href="https://getmindy.ai" style="color:#1B3A6B;text-decoration:none;">getmindy.ai</a></p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  const text = [
    `Hi ${(firstName || '').trim() || 'there'},`,
    '',
    `${EVENT.title} goes live at 11:00 AM ET today (10 CT · 9 MT · 8 PT).`,
    '',
    `Join the live event: ${joinUrl}`,
    `If that link doesn't work, use this one and enter your name: ${generalUrl}`,
    '',
    'Show up live and you get 1,000 free Mindy credits. Live attendees only.',
    'Join a few minutes early. Seats are limited, so early arrivals get in first.',
    '',
    'See you at 11,',
    'Eric Coffie',
    '',
    'GovCon Giants AI · getmindy.ai',
  ].join('\n');
  return { subject, html, text };
}

/** Sends one reminder. Returns true only when Resend accepted it. */
export async function sendLazyBlueprintReminder(params: {
  to: string;
  firstName: string;
  joinUrl: string;
  generalUrl: string;
}): Promise<boolean> {
  const { subject, html, text } = renderLazyBlueprintReminder(params.firstName, params.joinUrl, params.generalUrl);
  return sendEmail({
    to: params.to,
    subject,
    html,
    text,
    from: `"Mindy" <${process.env.EMAIL_FROM || 'alerts@mail.getmindy.ai'}>`,
    emailType: 'lazy_blueprint_join_reminder',
    eventSource: 'lazy_contractors_blueprint',
    transactional: true,
    tags: { stream: 'lazy_contractors_blueprint' },
  });
}
