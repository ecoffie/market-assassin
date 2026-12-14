import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSalesSignupMessage, notifySalesOfSignup, scheduleSalesSignupAlert, SALES_SIGNUP_WEBHOOK_ENV } from './signup-alert';

const AT = new Date('2026-12-14T15:30:00Z'); // 10:30 AM ET

describe('buildSalesSignupMessage', () => {
  it('lists the email, time, source and campaign', () => {
    const { text } = buildSalesSignupMessage({
      email: 'pat@example.com',
      source: 'youtube',
      attribution: { utm_source: 'youtube', utm_medium: 'video', utm_campaign: 'dec-launch', referrer: 'https://youtube.com/' },
      referralCode: 'PARTNER1',
      at: AT,
    });
    expect(text).toContain('*New Mindy sign-up*');
    expect(text).toContain('*Email:* pat@example.com');
    expect(text).toContain('10:30 AM ET');
    expect(text).toContain('*Source:* youtube');
    expect(text).toContain('*Campaign:* video · dec-launch');
    expect(text).toContain('*Came from:* https://youtube.com/');
    expect(text).toContain('*Referral code:* PARTNER1');
  });

  it('shows the marketing channel, not the form name, as the source', () => {
    const { text } = buildSalesSignupMessage({ email: 'a@b.co', source: 'mindy_signup', attribution: { utm_source: 'linkedin' }, at: AT });
    expect(text).toContain('*Source:* linkedin');
    expect(text).toContain('*Sign-up form:* mindy_signup');
  });

  it('does not report the default form name as the source', () => {
    const { text } = buildSalesSignupMessage({ email: 'a@b.co', source: 'mindy_signup', at: AT });
    expect(text).toContain('*Source:* direct / unknown');
  });

  it('skips empty fields', () => {
    const { text } = buildSalesSignupMessage({ email: 'a@b.co', attribution: { utm_source: 'linkedin' }, at: AT });
    expect(text).not.toContain('Sign-up form');
    expect(text).not.toContain('Campaign');
    expect(text).not.toContain('Referral code');
  });

  it('marks queued signups and escapes Slack control characters', () => {
    const { text } = buildSalesSignupMessage({ email: 'a@b.co', source: '<!channel> & co', queued: true, at: AT });
    expect(text).toContain('queued');
    expect(text).toContain('may be an existing customer');
    expect(text).toContain('&lt;!channel&gt; &amp; co');
    expect(text).not.toContain('<!channel>');
  });
});

describe('notifySalesOfSignup', () => {
  const clearTargets = () => {
    for (const k of [SALES_SIGNUP_WEBHOOK_ENV, 'SLACK_BOT_TOKEN', 'SLACK_SALES_CHANNEL', 'SLACK_LEAD_WEBHOOK_URL', 'SLACK_OPS_CHANNEL']) vi.stubEnv(k, '');
  };
  beforeEach(clearTargets);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('does nothing when the webhook is not configured', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
    vi.stubEnv('SLACK_OPS_CHANNEL', 'C_OPS'); // must NOT receive customer emails
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await notifySalesOfSignup({ email: 'a@b.co' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ignores a URL that is not a Slack webhook', async () => {
    vi.stubEnv(SALES_SIGNUP_WEBHOOK_ENV, 'https://evil.example.com/hook');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await notifySalesOfSignup({ email: 'a@b.co' })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the message to Slack', async () => {
    vi.stubEnv(SALES_SIGNUP_WEBHOOK_ENV, 'https://hooks.slack.com/services/T/B/X');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    expect(await notifySalesOfSignup({ email: 'a@b.co', at: AT })).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://hooks.slack.com/services/T/B/X');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body).text).toContain('a@b.co');
  });

  it('never throws when Slack is down', async () => {
    vi.stubEnv(SALES_SIGNUP_WEBHOOK_ENV, 'https://hooks.slack.com/services/T/B/X');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    expect(await notifySalesOfSignup({ email: 'a@b.co' })).toBe(false);
  });

  it('uses the Mindy bot in the sales channel when no dedicated webhook is set', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
    vi.stubEnv('SLACK_SALES_CHANNEL', 'C_SALES');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, ts: '1' }) });
    vi.stubGlobal('fetch', fetchMock);
    expect(await notifySalesOfSignup({ email: 'a@b.co' })).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://slack.com/api/chat.postMessage');
    expect(JSON.parse(init.body).channel).toBe('C_SALES');
  });

  it('falls back to the #leads webhook when the bot fails', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
    vi.stubEnv('SLACK_SALES_CHANNEL', 'C_SALES');
    vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', 'https://hooks.slack.com/services/L/E/AD');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ ok: false, error: 'channel_not_found' }) })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    expect(await notifySalesOfSignup({ email: 'a@b.co' })).toBe(true);
    expect(fetchMock.mock.calls[1][0]).toBe('https://hooks.slack.com/services/L/E/AD');
  });

  it('stops at the overall deadline when Slack hangs, without trying the next target', async () => {
    vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
    vi.stubEnv('SLACK_SALES_CHANNEL', 'C_SALES');
    vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', 'https://hooks.slack.com/services/L/E/AD');
    const fetchMock = vi.fn(() => new Promise(() => {})); // never settles
    vi.stubGlobal('fetch', fetchMock);
    const started = Date.now();
    expect(await notifySalesOfSignup({ email: 'a@b.co' }, 50)).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(fetchMock).toHaveBeenCalledTimes(1); // #leads is not hit after the deadline
  });

  it('aborts a hanging webhook at the deadline', async () => {
    vi.stubEnv(SALES_SIGNUP_WEBHOOK_ENV, 'https://hooks.slack.com/services/T/B/X');
    let seen: AbortSignal | undefined;
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      seen = init.signal as AbortSignal;
      return new Promise((_, reject) => seen!.addEventListener('abort', () => reject(new Error('aborted'))));
    }));
    expect(await notifySalesOfSignup({ email: 'a@b.co' }, 50)).toBe(false);
    expect(seen?.aborted).toBe(true);
  });

  it('scheduling never throws, even outside a request scope', async () => {
    vi.stubEnv(SALES_SIGNUP_WEBHOOK_ENV, 'https://hooks.slack.com/services/T/B/X');
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    expect(() => scheduleSalesSignupAlert({ email: 'a@b.co' })).not.toThrow();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });
});
