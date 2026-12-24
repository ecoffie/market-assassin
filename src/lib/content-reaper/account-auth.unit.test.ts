/**
 * The saved-posts and profile APIs work on the signed-in Mindy account. Real session tokens and the real verifier
 * run here; only the database client and the purchase lookup are stubbed. Every refused request must return before
 * the database is touched.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

type Op = { table: string; verb: string; filters: Record<string, unknown>; values?: Record<string, unknown> };
const db = vi.hoisted(() => ({ ops: [] as unknown[], createdUsers: [] as unknown[] }));
const ops = db.ops as Op[];

vi.mock('@supabase/supabase-js', () => {
  const from = (table: string) => {
    const op: Op = { table, verb: 'select', filters: {} };
    const result = () => ({
      data: op.verb === 'select' && table === 'content_library' ? [{ id: 'post-1', title: 'Mine' }] : { id: 'row-1', user_id: 'user-1', company_name: 'Acme' },
      error: null,
      count: 1,
    });
    const q: Record<string, unknown> = {};
    const chain = (fn: (...a: never[]) => void) => (...a: never[]) => { fn(...a); return q; };
    Object.assign(q, {
      select: chain(() => {}),
      insert: chain((v: Record<string, unknown>) => { op.verb = 'insert'; op.values = v; }),
      update: chain((v: Record<string, unknown>) => { op.verb = 'update'; op.values = v; }),
      delete: chain(() => { op.verb = 'delete'; }),
      eq: chain((k: string, v: unknown) => { op.filters[k] = v; }),
      contains: chain(() => {}),
      order: chain(() => {}),
      range: chain(() => {}),
      single: async () => result(),
      maybeSingle: async () => result(),
      then: (resolve: (r: unknown) => unknown) => resolve(result()),
    });
    (db.ops as Op[]).push(op);
    return q;
  };
  return {
    createClient: () => ({
      from,
      auth: {
        getUser: async () => ({ data: { user: null }, error: { message: 'invalid JWT', status: 401 } }),
        admin: {
          listUsers: async () => ({ data: { users: [{ id: 'user-1', email: 'me@example.com' }] }, error: null }),
          createUser: async (u: unknown) => { db.createdUsers.push(u); return { data: { user: { id: 'new' } }, error: null }; },
        },
      },
    }),
  };
});
const entitled = vi.hoisted(() => ({ current: true, checked: [] as string[] }));
vi.mock('@/lib/access-codes', () => ({
  hasContentGeneratorAccess: vi.fn(async (e: string) => { entitled.checked.push(e); return entitled.current; }),
}));

const ME = 'me@example.com';
const OTHER = 'other@example.com';
let myToken = '';
let library: typeof import('@/app/api/content-generator/library/route');
let profile: typeof import('@/app/api/content-generator/profile/route');

beforeAll(async () => {
  process.env.TWO_FACTOR_SECRET = 'test-two-factor-secret-for-unit-tests';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'x';
  myToken = (await import('@/lib/two-factor-session')).createMIAuthSessionToken(ME);
  library = await import('@/app/api/content-generator/library/route');
  profile = await import('@/app/api/content-generator/profile/route');
});
beforeEach(() => { ops.length = 0; db.createdUsers.length = 0; entitled.current = true; entitled.checked.length = 0; });

function request(route: string, method: string, email: unknown, token?: string, extra: Record<string, unknown> = {}) {
  const url = new URL(`http://localhost/api/content-generator/${route}`);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token) headers['x-mi-auth-token'] = token;
  if (method === 'GET') {
    if (email !== undefined) url.searchParams.set('email', String(email));
    return new NextRequest(url, { method, headers });
  }
  return new NextRequest(url, { method, headers, body: JSON.stringify({ ...(email === undefined ? {} : { email }), ...extra }) });
}

const CASES = [
  { name: 'library GET', call: (e: unknown, t?: string) => library.GET(request('library', 'GET', e, t)) },
  { name: 'library POST', call: (e: unknown, t?: string) => library.POST(request('library', 'POST', e, t, { title: 'T', content: 'C' })) },
  { name: 'library DELETE', call: (e: unknown, t?: string) => library.DELETE(request('library', 'DELETE', e, t, { postId: 'post-1' })) },
  { name: 'profile GET', call: (e: unknown, t?: string) => profile.GET(request('profile', 'GET', e, t)) },
  { name: 'profile POST', call: (e: unknown, t?: string) => profile.POST(request('profile', 'POST', e, t, { company_name: 'Acme' })) },
];

for (const { name, call } of CASES) {
  describe(name, () => {
    it('signed out, with an email: 401, nothing read or written', async () => {
      const res = await call(ME);
      expect(res.status).toBe(401);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(await res.json()).toMatchObject({ success: false, code: 'sign_in_required', auth_required: true });
      expect(ops).toEqual([]);
      expect(db.createdUsers).toEqual([]);
    });

    it('an unsigned or altered session: 401, nothing read or written', async () => {
      for (const t of ['made-up', ME, `${myToken.split('.')[0]}.AAAA`]) {
        expect((await call(ME, t)).status).toBe(401);
      }
      expect(ops).toEqual([]);
    });

    it("signed in, with another account's email: 401, nothing read or written", async () => {
      for (const e of [OTHER, ` ${OTHER.toUpperCase()} `]) {
        const res = await call(e, myToken);
        expect(res.status).toBe(401);
        expect(await res.json()).toMatchObject({ code: 'different_account', auth_required: true });
      }
      expect(ops).toEqual([]);
      expect(entitled.checked).toEqual([]);
    });

    it("the owner's request works, and touches only the owner's rows", async () => {
      // As the page sends it, in other letter case, and with no email at all.
      for (const e of [ME, ' Me@Example.com ', undefined]) {
        ops.length = 0;
        const res = await call(e, myToken);
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject({ success: true });
        expect(ops.length).toBeGreaterThan(0);
        for (const op of ops) {
          const owner = op.values?.user_email ?? op.filters.user_email ?? op.filters.email ?? op.filters.user_id;
          expect([ME, 'user-1']).toContain(owner);
        }
      }
    });
  });
}

describe('request details', () => {
  it('a body email that is not text is refused', async () => {
    for (const e of [[ME], { email: ME }, 7]) {
      expect((await library.DELETE(request('library', 'DELETE', e, myToken, { postId: 'post-1' }))).status).toBe(401);
    }
    expect(ops).toEqual([]);
  });

  it('delete filters on both the post and the owner', async () => {
    await library.DELETE(request('library', 'DELETE', ME, myToken, { postId: 'post-1' }));
    expect(ops).toEqual([{ table: 'content_library', verb: 'delete', filters: { id: 'post-1', user_email: ME } }]);
    expect((await library.DELETE(request('library', 'DELETE', ME, myToken))).status).toBe(400);
  });

  it('saving still needs Content Reaper access, checked for the signed-in account', async () => {
    entitled.current = false;
    expect((await library.POST(request('library', 'POST', ME, myToken, { title: 'T' }))).status).toBe(403);
    expect((await profile.GET(request('profile', 'GET', ME, myToken))).status).toBe(403);
    expect((await profile.POST(request('profile', 'POST', ME, myToken))).status).toBe(403);
    expect(new Set(entitled.checked)).toEqual(new Set([ME]));
    expect(ops).toEqual([]);
  });
});

describe('the Content Reaper page', () => {
  const PAGE = readFileSync(path.join(process.cwd(), 'public/content-generator/index.html'), 'utf8');

  it('sends the Mindy session on every saved-posts and profile call, and handles a sign-in answer', () => {
    const calls = [...PAGE.matchAll(/fetch\([`']\/api\/content-generator\/(?:library|profile)/g)];
    expect(calls).toHaveLength(4);
    for (const c of calls) {
      const site = PAGE.slice(c.index, c.index + 700);
      expect(site.slice(0, site.indexOf('});') + 3)).toContain('headers: contentAiHeaders()');
      expect(site).toContain('await noteAccountSignIn(response)');
    }
  });

  function loadNotice() {
    const start = PAGE.indexOf('async function noteAccountSignIn(');
    const src = PAGE.slice(start, PAGE.indexOf('let contentAiNoticeShown', start));
    const els: Record<string, { textContent: string; href: string; hidden: boolean; classList: { remove: () => void } }> = {};
    for (const id of ['account-sign-in-notice', 'account-sign-in-message', 'account-sign-in-link']) {
      expect(PAGE).toContain(`id="${id}"`);
      const el = { textContent: '', href: '', hidden: true, classList: { remove: () => { el.hidden = false; } } };
      els[id] = el;
    }
    const fn = new Function('document', 'contentAiSignInUrl', `${src}\nreturn noteAccountSignIn;`)(
      { getElementById: (id: string) => els[id] ?? null }, () => '/app?next=%2Fcontent-generator%2F',
    ) as (r: { status: number; json: () => Promise<unknown> }) => Promise<string | null>;
    return { fn, els };
  }

  it('signed out: shows one notice with a link that comes back to the page', async () => {
    const { fn, els } = loadNotice();
    expect(await fn({ status: 401, json: async () => ({ code: 'sign_in_required' }) })).toMatch(/^Sign in to Mindy/);
    expect(els['account-sign-in-notice'].hidden).toBe(false);
    expect(els['account-sign-in-link']).toMatchObject({ textContent: 'Sign in', href: '/app?next=%2Fcontent-generator%2F' });
  });

  it('signed in to a different account: says so and opens Mindy, with no return link', async () => {
    const { fn, els } = loadNotice();
    expect(await fn({ status: 401, json: async () => ({ code: 'different_account' }) })).toMatch(/different email/);
    expect(els['account-sign-in-link'].href).toBe('/app');
  });

  it('any other answer shows nothing; a 401 with no readable body still asks for sign-in', async () => {
    const { fn, els } = loadNotice();
    for (const status of [200, 403, 500]) expect(await fn({ status, json: async () => ({}) })).toBeNull();
    expect(els['account-sign-in-notice'].hidden).toBe(true);
    expect(await fn({ status: 401, json: async () => { throw new Error('not json'); } })).toMatch(/^Sign in to Mindy/);
  });
});
