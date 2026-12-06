import { beforeEach, describe, expect, it, vi } from 'vitest';

// The route's contract around the customer receipt. sendEmail and Slack are mocked at the module
// boundary, so these tests exercise the real deliverSupportRequest/sendSupportReceipt.
const st = vi.hoisted(() => ({
  allowed: true,
  slackOk: true,
  inbox: 'ok' as 'ok' | 'reject' | 'throw',
  receipt: 'ok' as 'ok' | 'reject' | 'throw',
  sends: [] as Array<{ to: string; emailType?: string; subject: string }>,
  kv: new Map<string, unknown>(),
  kvDown: false,
}));

vi.mock('@vercel/kv', () => ({
  kv: { set: async (k: string, v: unknown) => { if (st.kvDown) throw new Error('kv down'); st.kv.set(k, v); return 'OK'; } },
}));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: st.allowed }), getClientIP: () => '203.0.113.1' }));
vi.mock('@/lib/slack/post-message', () => ({ postSlackMessage: async () => (st.slackOk ? { ok: true } : { ok: false, error: 'down' }) }));
vi.mock('@/lib/send-email', () => ({
  sendEmail: async (a: { to: string; emailType?: string; subject: string }) => {
    st.sends.push(a);
    const mode = a.emailType === 'support_receipt' ? st.receipt : st.inbox;
    if (mode === 'throw') throw new Error('resend down');
    return mode === 'ok';
  },
}));

const { POST } = await import('./route');

const body = { email: 'jane@acme.com', name: 'Jane', topic: 'Something is broken', message: 'The map will not load.', page: '/opportunity-map' };
const post = (b: unknown = body) => POST(new Request('http://localhost/api/support', { method: 'POST', body: JSON.stringify(b) }));
const receipts = () => st.sends.filter((s) => s.emailType === 'support_receipt');
const inboxSends = () => st.sends.filter((s) => s.emailType === 'support_request');

beforeEach(() => {
  vi.stubEnv('SLACK_BOT_TOKEN', 'x');
  vi.stubEnv('SLACK_SUPPORT_CHANNEL', 'C123');
  vi.stubEnv('SLACK_LEAD_WEBHOOK_URL', '');
  st.allowed = true; st.slackOk = true; st.inbox = 'ok'; st.receipt = 'ok'; st.sends = [];
});

describe('POST /api/support', () => {
  it('Slack up: inbox email AND customer receipt both go out; receipt after the inbox send', async () => {
    const r = await post();
    expect(r.status).toBe(200);
    expect(inboxSends()).toHaveLength(1);
    expect(inboxSends()[0].subject).toBe('[Mindy help] Something is broken — jane@acme.com');
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0].to).toBe('jane@acme.com');
    expect(st.sends.map((s) => s.emailType)).toEqual(['support_request', 'support_receipt']);
  });

  it('receipt only after at least one internal target accepted: Slack-only and inbox-only both receipt', async () => {
    st.inbox = 'reject';
    expect((await post()).status).toBe(200);
    expect(receipts()).toHaveLength(1);
    st.sends = []; st.inbox = 'ok'; st.slackOk = false;
    expect((await post()).status).toBe(200);
    expect(receipts()).toHaveLength(1);
  });

  it('nothing accepted: 502 fallback and NO receipt (never acknowledge a lost request)', async () => {
    st.slackOk = false; st.inbox = 'throw';
    const r = await post();
    expect(r.status).toBe(502);
    expect((await r.json()).message).toMatch(/admin@getmindy\.ai/);
    expect(receipts()).toHaveLength(0);
  });

  it('honeypot: pretends success, sends nothing, no receipt', async () => {
    const r = await post({ ...body, website: 'http://spam.example' });
    expect(r.status).toBe(200);
    expect(st.sends).toHaveLength(0);
  });

  it('rate limited: 429, sends nothing, no receipt', async () => {
    st.allowed = false;
    const r = await post();
    expect(r.status).toBe(429);
    expect(st.sends).toHaveLength(0);
  });

  it('invalid request: 400, no receipt', async () => {
    const r = await post({ ...body, email: 'nope' });
    expect(r.status).toBe(400);
    expect(st.sends).toHaveLength(0);
  });

  it('receipt failure does not fail the request (throw or not accepted)', async () => {
    st.receipt = 'throw';
    const a = await post();
    expect(a.status).toBe(200);
    expect(await a.json()).toEqual({ success: true, message: 'Sent' });
    st.receipt = 'reject';
    expect((await post()).status).toBe(200);
  });

  it('records the reporter for the request id, so a support reply can only go to them', async () => {
    st.kv.clear(); st.kvDown = false; st.slackOk = true; st.inbox = 'ok'; st.receipt = 'ok'; st.sends.length = 0;
    const res = await post();
    expect(res.status).toBe(200);
    const [[key, val]] = [...st.kv.entries()];
    expect(key).toMatch(/^support-request:[0-9a-f-]{36}$/);
    expect(JSON.parse(String(val))).toMatchObject({ email: 'jane@acme.com' });
  });

  it('a KV failure while recording the reporter does not fail the request', async () => {
    st.kv.clear(); st.kvDown = true; st.slackOk = true; st.inbox = 'ok'; st.receipt = 'ok'; st.sends.length = 0;
    const res = await post();
    expect(res.status).toBe(200);
    expect(receipts()).toHaveLength(1);
    st.kvDown = false;
  });
});
