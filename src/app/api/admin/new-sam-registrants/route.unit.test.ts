/**
 * The new-registrants export: admin password only in the x-admin-password HEADER (a query-string secret
 * lands in access logs), grants-only excluded, every page read, and an empty list that is explained
 * (not_backfilled / before_range) instead of reported as zero new contractors.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Call = [string, unknown[]];
const state = vi.hoisted(() => ({
  rows: [] as Record<string, unknown>[],
  populated: 0 as number | null,
  newest: null as string | null,
  calls: [] as [string, unknown[]][],
}));

function builder(kind: 'read' | 'write') {
  const calls: Call[] = [];
  const b: Record<string, unknown> = {};
  for (const m of ['from', 'select', 'gte', 'lte', 'or', 'not', 'order', 'limit', 'range']) {
    b[m] = (...args: unknown[]) => { calls.push([m, args]); state.calls.push([`${kind}.${m}`, args]); return b; };
  }
  b.then = (resolve: (v: unknown) => void) => {
    const head = calls.some(([m, a]) => m === 'select' && (a[1] as { head?: boolean } | undefined)?.head);
    if (head) return resolve({ count: state.populated, error: null });
    return resolve({ data: state.newest ? [{ initial_registration_date: state.newest }] : [], error: null });
  };
  return b;
}

vi.mock('@/lib/supabase/server-clients', () => ({
  getReadClient: () => ({ from: (t: string) => (builder('read').from as (t: string) => unknown)(t) }),
  getWriteClient: () => ({ from: (t: string) => (builder('write').from as (t: string) => unknown)(t) }),
}));
vi.mock('@/lib/supabase/paged-read', () => ({
  fetchAllPaged: async (make: () => unknown) => { make(); return state.rows; },
}));
vi.mock('@/lib/api-auth', () => ({ verifyUserSession: async () => ({ authenticated: false }), getStaffRole: () => null }));

const PW = 'test-admin-password-value';
const real = process.env.ADMIN_PASSWORD;
beforeEach(() => {
  process.env.ADMIN_PASSWORD = PW;
  state.rows = []; state.populated = 0; state.newest = null; state.calls = [];
});
afterEach(() => { if (real === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = real; });

const BASE = 'https://getmindy.ai/api/admin/new-sam-registrants?from=2015-11-17&to=2015-11-23';
const call = async (url: string, headers: Record<string, string> = { 'x-admin-password': PW }) => {
  const { GET } = await import('./route');
  return GET(new NextRequest(url, { headers }));
};

describe('auth', () => {
  it('refuses a password in the query string, even a correct one', async () => {
    const r = await call(`${BASE}&password=${PW}`, {});
    expect(r.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });
  it('a wrong or missing header is 401 and reads nothing', async () => {
    expect((await call(BASE, { 'x-admin-password': 'nope' })).status).toBe(401);
    expect((await call(BASE, {})).status).toBe(401);
    expect(state.calls).toHaveLength(0);
  });
  it('the page sends the header and never puts the password in a URL', () => {
    const page = readFileSync(join(process.cwd(), 'src/app/admin/new-contractors/page.tsx'), 'utf8');
    expect(page).not.toMatch(/password=/);
    expect(page).toMatch(/headers: \{ 'x-admin-password': password \}/);
  });
});

describe('honest empty state', () => {
  it('before the import re-runs: JSON says not_backfilled with no count, and the CSV is refused', async () => {
    const json = await (await call(`${BASE}&format=json`)).json();
    expect(json.success).toBe(true);
    expect(json.data.count).toBeNull();
    expect(json.data.coverage).toMatchObject({ populatedRows: 0, state: 'not_backfilled', downloadable: false });
    expect(json.message).toMatch(/not a count of zero/);
    const csv = await call(BASE);
    expect(csv.status).toBe(409);
  });
  it('dates stored only before the range: before_range, CSV refused', async () => {
    state.populated = 900; state.newest = '2015-11-01';
    const json = await (await call(`${BASE}&format=json`)).json();
    expect(json.data.coverage.state).toBe('before_range');
    expect((await call(BASE)).status).toBe(409);
  });
  it('current data: the count is real and the CSV downloads with its coverage state', async () => {
    state.populated = 900; state.newest = '2015-11-23';
    state.rows = [{ uei: 'ABC123DEF456', legal_business_name: 'Acme LLC', initial_registration_date: '2015-11-20' }];
    const json = await (await call(`${BASE}&format=json`)).json();
    expect(json.data.count).toBe(1);
    expect(json.data.coverage.state).toBe('current');
    const csv = await call(BASE);
    expect(csv.status).toBe(200);
    expect(csv.headers.get('X-Coverage-State')).toBe('current');
    expect(await csv.text()).toContain('Acme LLC');
  });
  it('the populated count is a head count on the primary (the replica returns NULL for head counts)', async () => {
    await call(`${BASE}&format=json`);
    const head = state.calls.find(([m, a]) => m === 'write.select' && (a[1] as { head?: boolean })?.head);
    expect(head).toBeTruthy();
  });
});

describe('query', () => {
  it('filters the range, excludes grants-only (Z1) but keeps unknown purpose, stable order', async () => {
    state.populated = 1; state.newest = '2015-11-23';
    await call(`${BASE}&format=json`);
    const read = state.calls.filter(([m]) => m.startsWith('read.'));
    expect(read).toContainEqual(['read.gte', ['initial_registration_date', '2015-11-17']]);
    expect(read).toContainEqual(['read.lte', ['initial_registration_date', '2015-11-23']]);
    expect(read).toContainEqual(['read.or', ['purpose_of_registration.is.null,purpose_of_registration.neq.Z1']]);
    expect(read).toContainEqual(['read.order', ['uei', { ascending: true }]]);
  });
});
