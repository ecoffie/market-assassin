import { beforeEach, describe, expect, it, vi } from 'vitest';

const st = vi.hoisted(() => ({ saved: { ok: true } as { ok: boolean; error?: string }, sent: { ok: true } as { ok: boolean; error?: string }, order: [] as string[] }));
vi.mock('@/lib/rate-limit', () => ({ checkRateLimit: async () => ({ allowed: true }), getClientIP: () => '203.0.113.1' }));
vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({}) }));
vi.mock('@/lib/sales/contact-sales-store', () => ({ saveContactSalesLead: async () => { st.order.push('save'); return st.saved; } }));
vi.mock('@/lib/sales/contact-sales', async (orig) => ({
  ...(await orig<typeof import('@/lib/sales/contact-sales')>()),
  sendContactSalesToSlack: async () => { st.order.push('slack'); return st.sent; },
}));

const { POST } = await import('./route');
const ok = { name: 'Buyer', email: 'buyer@example.gov', company: 'Example Office', teamSize: '2–10', interest: 'Government agency', message: 'Pilot please' };
const post = () => POST(new Request('http://localhost/api/contact-sales', { method: 'POST', body: JSON.stringify(ok) }));

beforeEach(() => { st.saved = { ok: true }; st.sent = { ok: true }; st.order = []; });

describe('POST /api/contact-sales', () => {
  it('saves to leads BEFORE sending to Slack', async () => {
    expect((await post()).status).toBe(200);
    expect(st.order).toEqual(['save', 'slack']);
  });
  it('saved but Slack down: still a success for the visitor (nothing lost)', async () => {
    st.sent = { ok: false, error: 'slack down' };
    expect((await post()).status).toBe(200);
  });
  it('not saved but Slack delivered: success', async () => {
    st.saved = { ok: false, error: 'db down' };
    expect((await post()).status).toBe(200);
  });
  it('neither landed: 502 with the email fallback', async () => {
    st.saved = { ok: false, error: 'db down' };
    st.sent = { ok: false, error: 'slack down' };
    const r = await post();
    expect(r.status).toBe(502);
    expect((await r.json()).message).toMatch(/admin@getmindy\.ai/);
  });
});
