import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const sendEmail = vi.fn();
vi.mock('@/lib/send-email', async () => {
  class EmailOutcomeUnknownError extends Error {}
  return { sendEmail: (...a: unknown[]) => sendEmail(...a), EmailOutcomeUnknownError };
});
const postSlackMessage = vi.fn();
vi.mock('@/lib/slack/post-message', () => ({ postSlackMessage: (...a: unknown[]) => postSlackMessage(...a) }));

const store = vi.hoisted(() => ({ map: new Map<string, unknown>(), down: false }));
vi.mock('@vercel/kv', () => {
  const guard = () => { if (store.down) throw new Error('ERR max requests limit exceeded'); };
  return {
    kv: {
      incr: async () => { guard(); return 1; },
      expire: async () => { guard(); return 1; },
      ttl: async () => { guard(); return 60; },
      get: async (k: string) => { guard(); return store.map.get(k) ?? null; },
      set: async (k: string, v: unknown, o?: { nx?: boolean }) => {
        guard();
        if (o?.nx && store.map.has(k)) return null;
        store.map.set(k, v);
        return 'OK';
      },
      del: async (k: string) => { guard(); store.map.delete(k); return 1; },
    },
  };
});

import { POST } from './route';

const good = {
  to: 'Jane@Acme.com',
  kind: 'fixed',
  requestId: 'req-123',
  body: 'Hi Jane,\n\nThe map now loads your saved search again.\n\nThanks for telling us — Mindy team',
  prUrl: 'https://github.com/ecoffie/market-assassin/pull/2999',
};

function call(body: unknown, password: string | null = 'pw') {
  const url = `https://x.test/api/admin/support-reply${password === null ? '' : `?password=${password}`}`;
  return POST(new NextRequest(url, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
}

beforeEach(() => {
  vi.stubEnv('ADMIN_PASSWORD', 'pw');
  vi.stubEnv('SLACK_BOT_TOKEN', 'xoxb-test');
  vi.stubEnv('SLACK_SUPPORT_CHANNEL', 'C-SUPPORT');
  vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', '');
  vi.stubEnv('SUPPORT_INBOX', '');
  store.map.clear();
  store.down = false;
  // The intake record /api/support writes for this request (reporter stored in a different case on purpose).
  store.map.set('support-request:req-123', JSON.stringify({ email: 'jane@acme.com', at: '2020-01-01T00:00:00.000Z' }));
  sendEmail.mockResolvedValue(true);
  postSlackMessage.mockResolvedValue({ ok: true });
});
afterEach(() => { vi.unstubAllEnvs(); sendEmail.mockReset(); postSlackMessage.mockReset(); });

describe('POST /api/admin/support-reply', () => {
  it('requires the admin password', async () => {
    expect((await call(good, null)).status).toBe(401);
    expect((await call(good, 'wrong')).status).toBe(401);
    vi.stubEnv('ADMIN_PASSWORD', '');
    expect((await call(good, '')).status).toBe(401);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('kind is a closed enum', async () => {
    for (const kind of ['refund', 'FIXED', '', undefined, 1]) {
      const r = await call({ ...good, kind, dryRun: false });
      expect(r.status).toBe(400);
      expect((await r.json()).errors.join(' ')).toMatch(/kind/);
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('to must be exactly one valid email', async () => {
    for (const to of ['nope', 'a@b.com,c@d.com', 'a@b.com; c@d.com', 'a b@c.com', '']) {
      expect((await call({ ...good, to, dryRun: false })).status).toBe(400);
    }
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('dryRun defaults to true: returns the rendered preview, sends nothing, writes no KV marker', async () => {
    const r = await call(good);
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j).toMatchObject({ success: true, sent: false });
    expect(j.preview.subject).toBe('Fixed: your Mindy request');
    expect(j.preview.to).toBe('jane@acme.com');
    expect(j.preview.replyTo).toBe('admin@getmindy.ai');
    expect(j.preview.text).toContain("Reply to this email if anything still isn't right.");
    expect(j.preview.html).toContain('Reply to this email if anything still isn&#39;t right.'); // shared htmlEscape escapes the apostrophe
    expect(sendEmail).not.toHaveBeenCalled();
    expect(postSlackMessage).not.toHaveBeenCalled();
    expect([...store.map.keys()].some((k) => k.startsWith('support-reply'))).toBe(false);
  });

  it('a non-boolean dryRun is rejected rather than treated as a send', async () => {
    expect((await call({ ...good, dryRun: 'false' })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('update kind gets its own default subject', async () => {
    const j = await (await call({ ...good, kind: 'update' })).json();
    expect(j.preview.subject).toBe('Update on your Mindy request');
  });

  it('escapes HTML in the body and keeps line breaks', async () => {
    const j = await (await call({ ...good, body: 'Line one <script>alert(1)</script>\nline two & more text here' })).json();
    expect(j.preview.html).not.toContain('<script>');
    expect(j.preview.html).toContain('&lt;script&gt;');
    expect(j.preview.html).toContain('white-space:pre-wrap');
    expect(j.preview.text).toContain('Line one <script>alert(1)</script>\nline two');
  });

  it.each([
    ['a refund', 'We have issued a refund for the trouble, sorry about that.'],
    ['credits', 'We added 50 credits to your account to make up for it.'],
    ['billing', 'Your billing issue is now resolved and the map works.'],
    ['a money amount', 'We took $20 off your next month, the map works now.'],
    ['an outside link', 'The fix is live, see https://github.com/ecoffie/market-assassin/pull/1 for details.'],
    ['a bare outside host', 'The fix is live, details at evil.example.com/fix for you.'],
    ['a www host', 'The fix is live, details at www.example.com for you now.'],
    ['a lookalike host', 'Sign in again at https://getmindy.ai.evil.com/login please.'],
  ])('refuses a body that mentions %s with 422 and sends nothing', async (_label, body) => {
    const r = await call({ ...good, body, dryRun: false });
    expect(r.status).toBe(422);
    const j = await r.json();
    expect(j.sent).toBe(false);
    expect(j.errors.length).toBeGreaterThan(0);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('refuses guardrail words in the subject too, and caps body length', async () => {
    expect((await call({ ...good, subject: 'Your refund', dryRun: false })).status).toBe(422);
    expect((await call({ ...good, body: 'x'.repeat(4001), dryRun: false })).status).toBe(400);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('allows getmindy.ai links and email addresses', async () => {
    const body = 'It is fixed. Open https://getmindy.ai/opportunity-map or mcp.getmindy.ai/mcp, or write to admin@getmindy.ai.';
    const r = await call({ ...good, body });
    expect(r.status).toBe(200);
  });

  it('sends with dryRun:false through sendEmail with the right to/replyTo, then copies #mindy-support', async () => {
    const r = await call({ ...good, dryRun: false });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true, message: 'Sent "fixed" reply to jane@acme.com.', sent: true, slackCopied: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    const arg = sendEmail.mock.calls[0][0];
    expect(arg).toMatchObject({ to: 'jane@acme.com', replyTo: 'admin@getmindy.ai', subject: 'Fixed: your Mindy request', transactional: true, emailType: 'support_reply_fixed' });
    expect(postSlackMessage).toHaveBeenCalledTimes(1);
    expect(postSlackMessage.mock.calls[0][0].channel).toBe('C-SUPPORT');
    expect(JSON.stringify(postSlackMessage.mock.calls[0][0].blocks)).toContain('pull/2999|PR');
    expect(store.map.has('support-reply:req-123:fixed')).toBe(true);
  });

  it('uses SUPPORT_INBOX as Reply-To when set', async () => {
    vi.stubEnv('SUPPORT_INBOX', 'help@getmindy.ai');
    await call({ ...good, dryRun: false });
    expect(sendEmail.mock.calls[0][0].replyTo).toBe('help@getmindy.ai');
  });

  it('is idempotent per (requestId, kind): a second send is a duplicate and sends no email', async () => {
    await call({ ...good, dryRun: false });
    const r2 = await call({ ...good, dryRun: false });
    expect(await r2.json()).toMatchObject({ success: true, sent: false, duplicate: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    // A different kind for the same request is its own send.
    await call({ ...good, kind: 'update', dryRun: false });
    expect(sendEmail).toHaveBeenCalledTimes(2);
  });

  it('a concurrent in-flight claim blocks a second send', async () => {
    store.map.set('support-reply-lock:req-123:fixed', 'now');
    const r = await call({ ...good, dryRun: false });
    expect(r.status).toBe(409);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('KV down → refuses to send (fail closed)', async () => {
    store.down = true;
    const r = await call({ ...good, dryRun: false });
    expect(r.status).toBe(503);
    expect((await r.json()).sent).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a rejected send writes no sent marker and releases the claim so it can be retried', async () => {
    sendEmail.mockRejectedValueOnce(new Error('Resend 422'));
    const r = await call({ ...good, dryRun: false });
    expect(r.status).toBe(502);
    expect(store.map.has('support-reply:req-123:fixed')).toBe(false);
    expect(store.map.has('support-reply-lock:req-123:fixed')).toBe(false);
    expect(postSlackMessage).not.toHaveBeenCalled();
    expect((await call({ ...good, dryRun: false })).status).toBe(200);
  });

  it('an unknown provider outcome is recorded so a retry cannot double-send', async () => {
    const { EmailOutcomeUnknownError } = await import('@/lib/send-email');
    sendEmail.mockRejectedValueOnce(new EmailOutcomeUnknownError('timeout'));
    expect((await call({ ...good, dryRun: false })).status).toBe(502);
    const r2 = await call({ ...good, dryRun: false });
    expect((await r2.json()).duplicate).toBe(true);
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('a failed Slack copy does not fail the send', async () => {
    postSlackMessage.mockResolvedValue({ ok: false, error: 'channel_not_found' });
    const j = await (await call({ ...good, dryRun: false })).json();
    expect(j).toMatchObject({ success: true, sent: true, slackCopied: false });
  });

  it('refuses a request id with no intake record (dry run too): goes to a person', async () => {
    store.map.delete('support-request:req-123');
    const res = await call(good);
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual(['unknown_request']);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('refuses a "to" that is not the reporter of the request', async () => {
    const res = await call({ ...good, to: 'someone.else@acme.com', dryRun: false });
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual(['recipient_mismatch']);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when the request store cannot be read', async () => {
    const realGet = store.map.get.bind(store.map);
    store.map.get = (k: string) => { if (k.startsWith('support-request:')) throw new Error('kv down'); return realGet(k); };
    const res = await call({ ...good, dryRun: false });
    store.map.get = realGet;
    expect(res.status).toBe(503);
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
