import { afterEach, describe, expect, it, vi } from 'vitest';

const sendEmail = vi.fn();
vi.mock('@/lib/send-email', () => ({ sendEmail: (...a: unknown[]) => sendEmail(...a) }));
const postSlackMessage = vi.fn();
vi.mock('@/lib/slack/post-message', () => ({ postSlackMessage: (...a: unknown[]) => postSlackMessage(...a) }));

import {
  deliverSupportRequest, newSupportEnvelope, parseSupportRequest, sendSupportReceipt, supportBlocks, supportEmail, supportReceiptEmail,
  SUPPORT_INBOX_SUBJECT_PREFIX,
} from './support-request';
import { helpWidgetScript } from './help-widget';

const good = { email: 'Jane@Acme.com', name: 'Jane', topic: 'Something is broken', message: 'The map\nwill not load.', page: '/opportunity-map?q=secret&token=abc' };
const input = () => { const r = parseSupportRequest(good); if (!r.ok) throw new Error('bad fixture'); return r.input; };
const env = (over: Record<string, unknown> = {}) => ({ ...newSupportEnvelope(input(), new Date('2026-12-02T15:04:05.000Z')), requestId: 'req-123', ...over });

describe('support request', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); sendEmail.mockReset(); postSlackMessage.mockReset(); });

  it('accepts a valid request, lower-cases the email, keeps line breaks, strips the query string', () => {
    const i = input();
    expect(i.email).toBe('jane@acme.com');
    expect(i.message).toBe('The map\nwill not load.');
    expect(i.page).toBe('/opportunity-map');
  });

  it('names every missing or invalid field; name is optional', () => {
    const r = parseSupportRequest({ email: 'nope', topic: 'whatever', message: 'hi' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.sort()).toEqual(['email', 'message', 'topic']);
    expect(parseSupportRequest({ ...good, name: '' }).ok).toBe(true);
  });

  it('drops a page that is not a site path', () => {
    const r = parseSupportRequest({ ...good, page: 'https://evil.example/x' });
    expect(r.ok && r.input.page).toBeFalsy();
  });

  it('escapes Slack markup so a customer cannot inject links or mentions', () => {
    const { blocks } = supportBlocks({ ...input(), message: '<!channel> <http://x|y>' });
    const s = JSON.stringify(blocks);
    expect(s).not.toContain('<!channel>');
    expect(s).not.toContain('<http://x|y>');
  });

  it('escapes HTML in the inbox email', () => {
    const { html } = supportEmail(env({ message: '<script>x</script>', name: '<b>x</b>' }));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>x</b>');
  });

  it('inbox email: exact subject prefix and labelled, machine-readable body', () => {
    const { subject, text } = supportEmail(env());
    expect(SUPPORT_INBOX_SUBJECT_PREFIX).toBe('[Mindy help] ');
    expect(subject).toBe('[Mindy help] Something is broken — jane@acme.com');
    expect(text).toBe([
      'Request-ID: req-123',
      'From: jane@acme.com',
      'Name: Jane',
      'Topic: Something is broken',
      'Page: /opportunity-map',
      'Submitted-At: 2026-12-02T15:04:05.000Z',
      '',
      'Message:',
      'The map\nwill not load.',
      '',
      '--',
      'Reply to this email to answer the customer.',
    ].join('\n'));
  });

  it('inbox email omits Page when the request has none; Name line stays (empty)', () => {
    const { text } = supportEmail(env({ page: undefined, name: undefined }));
    expect(text).not.toMatch(/^Page:/m);
    expect(text).toMatch(/^Name: $/m);
  });

  it('stamps a fresh random Request-ID per request', () => {
    const a = newSupportEnvelope(input());
    const b = newSupportEnvelope(input());
    expect(a.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.requestId).not.toBe(b.requestId);
    expect(new Date(a.submittedAt).toISOString()).toBe(a.submittedAt);
  });

  it('puts the Request-ID in the Slack message too', () => {
    const { blocks } = supportBlocks(env());
    expect(JSON.stringify(blocks)).toContain('Request-ID: req-123');
  });

  it('emails the team inbox EVEN WHEN Slack succeeds, with the same Request-ID', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'x');
    vi.stubEnv('SLACK_SUPPORT_CHANNEL', 'C123');
    postSlackMessage.mockResolvedValue({ ok: true });
    sendEmail.mockResolvedValue(true);
    const r = await deliverSupportRequest(input());
    expect(r.ok).toBe(true);
    expect(r.via).toBe('bot:C123+email');
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.to).toBe('admin@getmindy.ai');
    expect(arg.subject.startsWith('[Mindy help] ')).toBe(true);
    expect(arg.text).toContain(`Request-ID: ${r.requestId}`);
    expect(JSON.stringify(postSlackMessage.mock.calls[0][0].blocks)).toContain(`Request-ID: ${r.requestId}`);
  });

  it('Slack down, inbox up: still delivered, error recorded', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'x');
    vi.stubEnv('SLACK_SUPPORT_CHANNEL', 'C123');
    vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', '');
    postSlackMessage.mockResolvedValue({ ok: false, error: 'channel_not_found' });
    sendEmail.mockResolvedValue(true);
    const r = await deliverSupportRequest(input());
    expect(r.ok).toBe(true);
    expect(r.via).toBe('email');
    expect(r.error).toContain('bot:channel_not_found');
  });

  it('inbox down, Slack up: still delivered', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'x');
    vi.stubEnv('SLACK_SUPPORT_CHANNEL', 'C123');
    postSlackMessage.mockResolvedValue({ ok: true });
    sendEmail.mockRejectedValue(new Error('resend down'));
    const r = await deliverSupportRequest(input());
    expect(r.ok).toBe(true);
    expect(r.via).toBe('bot:C123');
  });

  it('team inbox email has Reply-To set to the customer, and goes to the inbox (not the customer)', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', '');
    vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', '');
    sendEmail.mockResolvedValue(true);
    const r = await deliverSupportRequest(input());
    expect(r.ok).toBe(true);
    expect(r.via).toBe('email');
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.to).toBe('admin@getmindy.ai');
    expect(arg.replyTo).toBe('jane@acme.com');
  });

  it('receipt: subject, promise, request ID, quoted message, reply line; Reply-To = support inbox', async () => {
    sendEmail.mockResolvedValue(true);
    expect(await sendSupportReceipt(env())).toBe(true);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg.to).toBe('jane@acme.com');
    expect(arg.replyTo).toBe('admin@getmindy.ai');
    expect(arg.subject).toBe('We got your request — Mindy');
    expect(arg.text).toContain('within one business day');
    expect(arg.text).toContain('Something is broken');
    expect(arg.text).toContain('Your request ID: req-123');
    expect(arg.text).toContain('> The map\n> will not load.');
    expect(arg.text).toContain('Reply to this email to add details.');
  });

  it('receipt escapes every piece of customer text in HTML', () => {
    const { html } = supportReceiptEmail(env({ name: '<img src=x onerror=1>', message: '<script>alert(1)</script>' }));
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('receipt failure (throw or not accepted) never throws', async () => {
    sendEmail.mockRejectedValueOnce(new Error('resend down'));
    await expect(sendSupportReceipt(env())).resolves.toBe(false);
    sendEmail.mockResolvedValueOnce(false);
    await expect(sendSupportReceipt(env())).resolves.toBe(false);
  });

  it('reports failure when nothing accepted it (never a silent success)', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', '');
    vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', '');
    sendEmail.mockResolvedValue(false);
    const r = await deliverSupportRequest(input());
    expect(r.ok).toBe(false);
  });
});

describe('help widget script', () => {
  it('is valid JavaScript and has no raw </script> breakout', () => {
    const s = helpWidgetScript();
    expect(() => new Function(s)).not.toThrow();
    expect(s.toLowerCase()).not.toContain('</script');
  });

  it('posts to /api/support and skips admin, the support page and embeds', () => {
    const s = helpWidgetScript();
    expect(s).toContain('/api/support');
    expect(s).toContain('admin|support|oauth');
    expect(s).toContain('(embed|shell)=');
  });
});
