/**
 * Done-for-you admin route: admin only (x-admin-password header or admin session), never a ?password=.
 */
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toolCalls: string[] = [];
const rateLimitMock = vi.fn(async () => ({ allowed: true, remaining: 29, limit: 30, resetAt: 0 }));
vi.mock('@/lib/done-for-you/call', () => ({
  makeToolCaller: (email: string) => async (name: string) => { toolCalls.push(`${email}:${name}`); return { ok: false, error: 'mocked' }; },
}));
vi.mock('@/lib/api-auth', () => ({ verifyUserSession: async () => ({ authenticated: false }), getStaffRole: () => null }));
vi.mock('@/lib/rate-limit', async (orig) => {
  const actual = await orig<typeof import('@/lib/rate-limit')>();
  return {
    ...actual,
    checkAdminRateLimit: (...args: unknown[]) => rateLimitMock(...(args as [])),
  };
});

const PW = 'test-admin-password-value';
const real = process.env.ADMIN_PASSWORD;
beforeEach(() => {
  process.env.ADMIN_PASSWORD = PW;
  toolCalls.length = 0;
  rateLimitMock.mockResolvedValue({ allowed: true, remaining: 29, limit: 30, resetAt: 0 });
});
afterEach(() => { if (real === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = real; });

const post = async (url: string, headers: Record<string, string> = {}, body: unknown = { sells: 'janitorial' }, tool = 'bid-list') => {
  const { POST } = await import('./route');
  return POST(new NextRequest(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }), { params: Promise.resolve({ tool }) });
};
const URL_BASE = 'https://getmindy.ai/api/admin/done-for-you/bid-list';

describe('done-for-you admin auth', () => {
  it('401 without the password, and with a wrong one; no tool runs', async () => {
    expect((await post(URL_BASE)).status).toBe(401);
    expect((await post(URL_BASE, { 'x-admin-password': 'nope' })).status).toBe(401);
    expect(toolCalls).toEqual([]);
  });
  it('400 for a ?password= in the URL, even a correct one', async () => {
    expect((await post(`${URL_BASE}?password=${PW}`)).status).toBe(400);
    expect(toolCalls).toEqual([]);
  });
  it('with the header it runs the tool as the admin actor and renders a document', async () => {
    const r = await post(URL_BASE, { 'x-admin-password': PW });
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.ok).toBe(true);
    expect(toolCalls).toEqual(['admin:find_opportunities']);
    expect(d.html).toContain('<html');
    expect(d.text).toMatch(/Not available/);
  });
  it('429 when admin rate limit is exceeded, before running auth or tools', async () => {
    rateLimitMock.mockResolvedValueOnce({ allowed: false, remaining: 0, limit: 30, resetAt: 0 });
    const r = await post(URL_BASE, { 'x-admin-password': PW });
    expect(r.status).toBe(429);
    expect(toolCalls).toEqual([]);
  });
  it('unknown tool is 404; the page sends the header and is noindex', async () => {
    expect((await post(URL_BASE, { 'x-admin-password': PW }, {}, 'nope')).status).toBe(404);
    const client = readFileSync('src/app/admin/done-for-you/client.tsx', 'utf8');
    expect(client).not.toMatch(/\?password=/);
    expect(client).toMatch(/'x-admin-password': password/);
    expect(readFileSync('src/app/admin/done-for-you/page.tsx', 'utf8')).toMatch(/robots: \{ index: false/);
  });
});
