/**
 * The Competition Health admin route takes the admin password from the x-admin-password HEADER, never the query string
 * (a query-string secret lands in access logs). Audit 2026-11-30, security.
 */
import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/supabase/server-clients', () => ({ getWriteClient: () => ({}) }));
vi.mock('@/lib/analytics/competition-health', () => ({
  computeCompetitionHealth: vi.fn(async () => ({ error: null })),
  buildCompetitionPriorities: vi.fn(() => []),
}));
vi.mock('@/lib/api-auth', () => ({ verifyUserSession: async () => ({ authenticated: false }), getStaffRole: () => null }));

const PW = 'test-admin-password-value';
const real = process.env.ADMIN_PASSWORD;
beforeEach(() => { process.env.ADMIN_PASSWORD = PW; });
afterEach(() => { if (real === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = real; });

const call = async (url: string, headers: Record<string, string> = {}) => {
  const { GET } = await import('./route');
  return GET(new NextRequest(url, { headers }));
};

describe('competition-health admin auth', () => {
  it('accepts the password in the x-admin-password header', async () => {
    const r = await call('https://getmindy.ai/api/admin/competition-health?agency=X', { 'x-admin-password': PW });
    expect(r.status).toBe(200);
  });
  it('refuses a password in the query string, even a correct one (it would land in logs)', async () => {
    const r = await call(`https://getmindy.ai/api/admin/competition-health?password=${PW}&agency=X`);
    expect(r.status).toBe(400);
  });
  it('a wrong or missing header is 401', async () => {
    expect((await call('https://getmindy.ai/api/admin/competition-health', { 'x-admin-password': 'nope' })).status).toBe(401);
    expect((await call('https://getmindy.ai/api/admin/competition-health')).status).toBe(401);
  });
  it('the page sends the header and never puts the password in the URL', () => {
    const page = readFileSync('src/app/admin/competition-health/page.tsx', 'utf8');
    expect(page).not.toMatch(/competition-health\?password=/);
    expect(page).toMatch(/headers: \{ 'x-admin-password': password \}/);
  });
});
