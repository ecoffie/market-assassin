/**
 * The replay email for The Lazy Contractor's Blueprint (Nov 28, 2026).
 *
 * Sent once per registrant by POST /api/admin/lazy-blueprint-zoom?action=replay, through the
 * shared sendEmail() (Resend, mail.getmindy.ai). It is marketing mail, not transactional:
 * suppression, the daily cap and one-click unsubscribe all apply.
 */
import { sendEmail } from '@/lib/send-email';
import { LAZY_CONTRACTORS_BLUEPRINT as EVENT } from '@/lib/events/lazy-contractors-blueprint';
import { UNSUBSCRIBE_URL_PLACEHOLDER } from '@/lib/email/unsubscribe';

/** Tag written after a successful send, so a re-run never emails the same person twice. */
export const LAZY_BLUEPRINT_REPLAY_TAG = 'lcb-replay-sent';

/** The YouTube recording of the live event (owner, 2026-11-29). */
export const LAZY_BLUEPRINT_REPLAY_URL = 'https://youtu.be/DxFM8EZBlUI';
const THUMBNAIL_URL = 'https://img.youtube.com/vi/DxFM8EZBlUI/maxresdefault.jpg';

const CLAIM_URL = `https://getmindy.ai${EVENT.claimPath}`;
const PRICING_URL = 'https://getmindy.ai/pricing';
const CALL_URL = 'https://calendly.com/admin-getmindy/30min';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const POINTS = [
  'Let AI find federal contracts that fit what you already do',
  'Spot contracts coming back up for bid before they&rsquo;re posted',
  'See who&rsquo;s buying, what they paid, and who won last time',
  'Turn what AI finds into bids you can actually win',
];

export function renderLazyBlueprintReplay(firstName: string): { subject: string; html: string; text: string } {
  const name = esc((firstName || '').trim() || 'there');
  const subject = "The replay is up: The Lazy Contractor's Blueprint";
  const preview = 'Watch it free, plus 1,000 Mindy credits through Monday';
  const f = 'font-family:Arial,Helvetica,sans-serif;';
  const points = POINTS.map(
    (p) => `<tr><td width="30" valign="top" style="padding:6px 0;color:#16a34a;font-weight:bold;">&#10003;</td><td style="padding:6px 0;">${p}</td></tr>`,
  ).join('\n');

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject)}</title>
<style>@media (max-width:620px){.wrap{width:100%!important}.pad{padding-left:20px!important;padding-right:20px!important}.h1{font-size:28px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#eef2f7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${preview}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eef2f7;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden;">
  <tr><td class="pad" align="center" style="background:#0b1f4d;padding:36px 40px 28px;">
    <p style="margin:0 0 10px;${f}font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#93c5fd;font-weight:bold;">Full replay &middot; Recorded live Nov 28</p>
    <h1 class="h1" style="margin:0;${f}font-size:34px;line-height:1.15;color:#ffffff;font-weight:800;">The Lazy Contractor&rsquo;s Blueprint</h1>
    <p style="margin:12px 0 0;${f}font-size:17px;line-height:1.5;color:#cbd5e1;">Find federal contracts you can win, in minutes instead of hours.</p>
  </td></tr>
  <tr><td class="pad" align="center" style="background:#0b1f4d;padding:0 40px 36px;">
    <a href="${LAZY_BLUEPRINT_REPLAY_URL}" style="text-decoration:none;"><img src="${THUMBNAIL_URL}" width="520" alt="Watch the replay of The Lazy Contractor's Blueprint" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:10px;"></a>
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:22px;"><tr><td align="center" bgcolor="#f59e0b" style="border-radius:8px;">
      <a href="${LAZY_BLUEPRINT_REPLAY_URL}" style="display:inline-block;padding:16px 36px;${f}font-size:18px;font-weight:bold;color:#0b1f4d;text-decoration:none;border-radius:8px;">&#9654;&nbsp; Watch the replay</a>
    </td></tr></table>
  </td></tr>
  <tr><td class="pad" style="padding:34px 40px 8px;${f}font-size:16px;line-height:1.6;color:#1e293b;">
    <p style="margin:0 0 16px;">Hi ${name},</p>
    <p style="margin:0 0 16px;">Thanks for registering for <strong>The Lazy Contractor&rsquo;s Blueprint</strong>. Whether you joined us live or couldn&rsquo;t make it, the full replay is up.</p>
    <p style="margin:0 0 18px;">Eric Coffie shows you the lazy way to win government contracts: let Mindy, our AI, do the searching, so you spend your time bidding instead of digging. You&rsquo;ll see how to:</p>
  </td></tr>
  <tr><td class="pad" style="padding:0 40px 10px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="${f}font-size:16px;line-height:1.5;color:#1e293b;">
${points}
    </table>
  </td></tr>
  <tr><td class="pad" style="padding:22px 40px 8px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fff7e6;border:2px solid #f59e0b;border-radius:12px;"><tr><td align="center" style="padding:24px 24px 26px;${f}">
      <p style="margin:0 0 6px;font-size:13px;letter-spacing:1.5px;text-transform:uppercase;color:#b45309;font-weight:bold;">Ends Monday, Nov 30</p>
      <p style="margin:0 0 8px;font-size:24px;line-height:1.25;color:#0b1f4d;font-weight:800;">&#127873; Claim 1,000 free Mindy credits</p>
      <p style="margin:0 0 18px;font-size:15px;line-height:1.5;color:#475569;">Sign in to your Mindy account, or start a free trial, and claim them in one click.</p>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#1d4ed8" style="border-radius:8px;">
        <a href="${CLAIM_URL}" style="display:inline-block;padding:14px 30px;${f}font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:8px;">Claim my 1,000 credits</a>
      </td></tr></table>
    </td></tr></table>
  </td></tr>
  <tr><td class="pad" align="center" style="padding:26px 40px 10px;${f}font-size:15px;line-height:1.7;color:#334155;">
    <a href="${PRICING_URL}" style="color:#1d4ed8;font-weight:bold;text-decoration:none;">&#128640; Try Mindy</a>
    &nbsp;&nbsp;&middot;&nbsp;&nbsp;
    <a href="${CALL_URL}" style="color:#1d4ed8;font-weight:bold;text-decoration:none;">&#128222; Book a call with our team</a>
  </td></tr>
  <tr><td class="pad" style="padding:18px 40px 34px;${f}font-size:16px;line-height:1.5;color:#1e293b;">
    <p style="margin:0;">Talk soon,</p>
    <p style="margin:4px 0 0;font-weight:bold;">Eric Coffie</p>
    <p style="margin:2px 0 0;font-size:14px;color:#64748b;">GovCon Giants &middot; Mindy</p>
  </td></tr>
  <tr><td align="center" style="background:#f1f5f9;padding:18px 24px;${f}font-size:12px;line-height:1.5;color:#94a3b8;">
    You&rsquo;re getting this because you signed up for The Lazy Contractor&rsquo;s Blueprint on getmindy.ai.<br>
    <a href="${UNSUBSCRIBE_URL_PLACEHOLDER}" style="color:#94a3b8;">Unsubscribe</a>
  </td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = [
    `Hi ${(firstName || '').trim() || 'there'},`,
    '',
    `Thanks for registering for ${EVENT.title}. Whether you joined us live or couldn't make it, the full replay is up:`,
    '',
    `Watch the replay: ${LAZY_BLUEPRINT_REPLAY_URL}`,
    '',
    'Eric Coffie shows you the lazy way to win government contracts: let Mindy, our AI, do the searching, so you spend your time bidding instead of digging. You will see how to:',
    '- Let AI find federal contracts that fit what you already do',
    "- Spot contracts coming back up for bid before they're posted",
    "- See who's buying, what they paid, and who won last time",
    '- Turn what AI finds into bids you can actually win',
    '',
    `Claim 1,000 free Mindy credits through Monday, Nov 30: ${CLAIM_URL}`,
    '',
    `Try Mindy: ${PRICING_URL}`,
    `Book a call with our team: ${CALL_URL}`,
    '',
    'Talk soon,',
    'Eric Coffie',
    'GovCon Giants · Mindy',
    '',
    `Unsubscribe: ${UNSUBSCRIBE_URL_PLACEHOLDER}`,
  ].join('\n');
  return { subject, html, text };
}

/** Sends one replay email. Returns true only when Resend accepted it. */
export async function sendLazyBlueprintReplay(params: { to: string; firstName: string }): Promise<boolean> {
  const { subject, html, text } = renderLazyBlueprintReplay(params.firstName);
  return sendEmail({
    to: params.to,
    subject,
    html,
    text,
    from: `"Eric Coffie" <${process.env.EMAIL_FROM || 'mindy@mail.getmindy.ai'}>`,
    emailType: 'lazy_blueprint_replay',
    eventSource: 'lazy_contractors_blueprint',
    tags: { stream: 'lazy_contractors_blueprint' },
  });
}
