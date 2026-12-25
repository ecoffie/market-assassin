import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { isOpaqueSupabaseKey, supabaseRestHeaders, withOpaqueKeyFetch } from './api-key-headers.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore plain .mjs CLI module without .d.ts
import { restGet } from '../../../scripts/acquisition-scorecard.mjs';

// Synthetic test keys built by concatenation so the repo secret scanner does not treat fixtures as live keys.
const FAKE_SECRET = 'sb_secret_' + 'unit_test_0123456789abcdef';
const FAKE_PUBLISHABLE = 'sb_publishable_' + 'unit_test_0123456789abcdef';
const FAKE_LEGACY = ['eyJhbGciOiJIUzI1NiJ9', 'eyJyb2xlIjoic2VydmljZV9yb2xlIn0', 'unit_test_sig_012345'].join('.');
const FAKE_USER_JWT = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ1c2VyLTEyMyIsInJvbGUiOiJhdXRoZW50aWNhdGVkIn0', 'user_sig_012345'].join('.');

const BASE_URL = 'https://api-key-unit.supabase.test';

interface RecordedReq {
  method: string;
  url: string;
  apikey: string | null;
  authorization: string | null;
}

function makeCaptureFetch(recorded: RecordedReq[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = init?.headers !== undefined
      ? new Headers(init.headers)
      : input instanceof Request
        ? new Headers(input.headers)
        : new Headers();
    recorded.push({
      method,
      url,
      apikey: headers.get('apikey'),
      authorization: headers.get('authorization'),
    });

    const json = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

    if (url.includes('/auth/v1/admin/users')) return json({ users: [], aud: 'authenticated' });
    if (url.includes('/auth/v1/admin/generate_link')) {
      return json({
        id: '00000000-0000-4000-8000-000000000001',
        email: 'test@example.com',
        action_link: 'https://example.com/verify',
        email_otp: '123456',
        hashed_token: 'abc',
        redirect_to: 'https://example.com',
        verification_type: 'magiclink',
      });
    }
    if (url.includes('/auth/v1/token')) {
      return json({
        access_token: FAKE_USER_JWT,
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: 'ref-123',
        user: {
          id: 'user-123',
          email: 'test@example.com',
          aud: 'authenticated',
          app_metadata: {},
          user_metadata: {},
          created_at: '2026-01-01T00:00:00Z',
        },
      });
    }
    if (url.includes('/storage/v1/object/sign/')) return json({ signedURL: '/object/sign/vault/doc.txt?token=xyz' });
    if (url.includes('/storage/v1/object/list/')) return json([{ name: 'doc.txt' }]);
    if (url.includes('/storage/v1/object/vault/doc.txt')) {
      return new Response('hello', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    return json([]);
  }) as typeof fetch;
}

describe('isOpaqueSupabaseKey', () => {
  it('recognises sb_publishable_ and sb_secret_ keys and rejects bare prefixes, legacy, blank, or invalid shapes', () => {
    expect(isOpaqueSupabaseKey(FAKE_SECRET)).toBe(true);
    expect(isOpaqueSupabaseKey(`  ${FAKE_PUBLISHABLE}  `)).toBe(true);
    expect(isOpaqueSupabaseKey('sb_secret_')).toBe(false);
    expect(isOpaqueSupabaseKey('sb_publishable_')).toBe(false);
    expect(isOpaqueSupabaseKey('sb_secret_has space')).toBe(false);
    expect(isOpaqueSupabaseKey('sb_secret_has.dot')).toBe(false);
    expect(isOpaqueSupabaseKey(FAKE_LEGACY)).toBe(false);
    expect(isOpaqueSupabaseKey('')).toBe(false);
    expect(isOpaqueSupabaseKey(null)).toBe(false);
    expect(isOpaqueSupabaseKey(undefined)).toBe(false);
  });
});

describe('supabaseRestHeaders', () => {
  it('omits Authorization for sb_secret_ and sb_publishable_ keys while sending apikey', () => {
    const secretHeaders = supabaseRestHeaders(FAKE_SECRET, { Accept: 'application/json' });
    expect(secretHeaders).toEqual({ apikey: FAKE_SECRET, Accept: 'application/json' });
    expect(secretHeaders.Authorization).toBeUndefined();

    const pubHeaders = supabaseRestHeaders(FAKE_PUBLISHABLE);
    expect(pubHeaders).toEqual({ apikey: FAKE_PUBLISHABLE });
    expect(pubHeaders.Authorization).toBeUndefined();
  });

  it('keeps Authorization: Bearer for legacy JWT keys during the transition', () => {
    const h = supabaseRestHeaders(FAKE_LEGACY, { Prefer: 'count=exact' });
    expect(h).toEqual({
      apikey: FAKE_LEGACY,
      Authorization: `Bearer ${FAKE_LEGACY}`,
      Prefer: 'count=exact',
    });
  });

  it('preserves an explicit user Authorization header passed in extra (any casing, opaque or legacy key)', () => {
    const h = supabaseRestHeaders(FAKE_PUBLISHABLE, { Authorization: `Bearer ${FAKE_USER_JWT}` });
    expect(h).toEqual({
      apikey: FAKE_PUBLISHABLE,
      Authorization: `Bearer ${FAKE_USER_JWT}`,
    });

    const legacyLower = supabaseRestHeaders(FAKE_LEGACY, { authorization: `Bearer ${FAKE_USER_JWT}`, Apikey: 'override-key' });
    expect(new Headers(legacyLower).get('authorization')).toBe(`Bearer ${FAKE_USER_JWT}`);
    expect(new Headers(legacyLower).get('apikey')).toBe('override-key');
  });
});

describe('withOpaqueKeyFetch', () => {
  it('returns explicit baseFetch unchanged for legacy keys, and resolves globalThis.fetch dynamically when omitted', async () => {
    const base = async () => new Response('ok');
    expect(withOpaqueKeyFetch(FAKE_LEGACY, base as typeof fetch)).toBe(base);
    expect(withOpaqueKeyFetch('', base as typeof fetch)).toBe(base);

    const legacyDynamic = withOpaqueKeyFetch(FAKE_LEGACY);
    const stub = vi.fn(async () => new Response('stubbed'));
    vi.stubGlobal('fetch', stub);
    try {
      const res = await legacyDynamic(`${BASE_URL}/rest/v1/t`);
      expect(await res.text()).toBe('stubbed');
      expect(stub).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('handles init.headers === null without throwing', async () => {
    const seen: Array<string | null> = [];
    const base = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(init?.headers ? new Headers(init.headers).get('authorization') : null);
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const wrapped = withOpaqueKeyFetch(FAKE_SECRET, base);
    await wrapped(`${BASE_URL}/rest/v1/t`, { headers: null as unknown as HeadersInit });
    expect(seen).toEqual([null]);
  });

  it('strips Authorization only when it repeats the opaque key, including on Request inputs', async () => {
    const seen: Array<{ apikey: string | null; auth: string | null }> = [];
    const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const h = init?.headers !== undefined
        ? new Headers(init.headers)
        : input instanceof Request
          ? input.headers
          : new Headers();
      seen.push({ apikey: h.get('apikey'), auth: h.get('authorization') });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    const wrapped = withOpaqueKeyFetch(FAKE_SECRET, base);
    await wrapped(`${BASE_URL}/rest/v1/t`, { headers: { apikey: FAKE_SECRET, Authorization: `Bearer ${FAKE_SECRET}` } });
    await wrapped(`${BASE_URL}/rest/v1/t`, { headers: { apikey: FAKE_SECRET, authorization: `bearer ${FAKE_SECRET}` } });
    await wrapped(`${BASE_URL}/rest/v1/t`, { headers: { apikey: FAKE_SECRET, Authorization: `Bearer ${FAKE_USER_JWT}` } });
    await wrapped(new Request(`${BASE_URL}/rest/v1/t`, { headers: { apikey: FAKE_SECRET, Authorization: `Bearer ${FAKE_SECRET}` } }));
    await wrapped(`${BASE_URL}/rest/v1/t`);

    expect(seen).toEqual([
      { apikey: FAKE_SECRET, auth: null },
      { apikey: FAKE_SECRET, auth: null },
      { apikey: FAKE_SECRET, auth: `Bearer ${FAKE_USER_JWT}` },
      { apikey: FAKE_SECRET, auth: null },
      { apikey: null, auth: null },
    ]);
  });
});

describe('supabase-js 2.90.0 wire headers across REST, RPC, Auth Admin, Sign-In, Storage, and Realtime', () => {
  const recorded: RecordedReq[] = [];
  let captureFetch: typeof fetch;

  beforeEach(() => {
    recorded.length = 0;
    captureFetch = makeCaptureFetch(recorded);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('vanilla supabase-js@2.90.0 sends Authorization: Bearer <sb_secret_> on REST, RPC, auth.admin, and storage', async () => {
    const vanilla = createClient(BASE_URL, FAKE_SECRET, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: captureFetch },
    });
    await vanilla.from('probe').select('*').limit(1);
    await vanilla.from('probe').insert({ id: 1 });
    await vanilla.rpc('probe_fn', {});
    await vanilla.auth.admin.listUsers({ page: 1, perPage: 1 });
    await vanilla.auth.admin.generateLink({ type: 'magiclink', email: 'test@example.com' });
    await vanilla.storage.from('vault').list();
    await vanilla.storage.from('vault').download('doc.txt');
    await vanilla.storage.from('vault').createSignedUrl('doc.txt', 60);

    expect(recorded).toHaveLength(8);
    for (const r of recorded) {
      expect(r.apikey).toBe(FAKE_SECRET);
      expect(r.authorization).toBe(`Bearer ${FAKE_SECRET}`);
    }
  });

  it('withOpaqueKeyFetch drops Authorization: Bearer <sb_secret_> across REST, RPC, auth.admin, and storage while keeping apikey', async () => {
    const wrapped = createClient(BASE_URL, FAKE_SECRET, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withOpaqueKeyFetch(FAKE_SECRET, captureFetch) },
    });
    await wrapped.from('probe').select('*').limit(1);
    await wrapped.from('probe').insert({ id: 1 });
    await wrapped.rpc('probe_fn', {});
    await wrapped.auth.admin.listUsers({ page: 1, perPage: 1 });
    await wrapped.auth.admin.generateLink({ type: 'magiclink', email: 'test@example.com' });
    await wrapped.storage.from('vault').list();
    await wrapped.storage.from('vault').download('doc.txt');
    await wrapped.storage.from('vault').createSignedUrl('doc.txt', 60);

    expect(recorded).toHaveLength(8);
    for (const r of recorded) {
      expect(r.apikey).toBe(FAKE_SECRET);
      expect(r.authorization).toBeNull();
    }
  });

  it('withOpaqueKeyFetch drops Bearer <sb_publishable_> during sign-in, then sends the signed-in user JWT on table reads', async () => {
    const client = createClient(BASE_URL, FAKE_PUBLISHABLE, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withOpaqueKeyFetch(FAKE_PUBLISHABLE, captureFetch) },
    });
    const signIn = await client.auth.signInWithPassword({ email: 'test@example.com', password: 'password123' });
    expect(signIn.error).toBeNull();
    await client.from('user_profiles').select('*').limit(1);

    expect(recorded).toHaveLength(2);
    // Password sign-in: apikey only, no Bearer <sb_publishable_>
    expect(recorded[0]).toMatchObject({ apikey: FAKE_PUBLISHABLE, authorization: null });
    // Post-sign-in query: apikey is sb_publishable_ AND Authorization carries the signed-in user's JWT
    expect(recorded[1]).toMatchObject({ apikey: FAKE_PUBLISHABLE, authorization: `Bearer ${FAKE_USER_JWT}` });
  });

  it('realtime client receives the publishable key in connection params', () => {
    const client = createClient(BASE_URL, FAKE_PUBLISHABLE, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: withOpaqueKeyFetch(FAKE_PUBLISHABLE, captureFetch) },
    });
    const channel = client.channel('scheduled_posts_changes');
    expect(channel.topic).toBe('realtime:scheduled_posts_changes');
    expect((client.realtime as unknown as { apiKey?: string }).apiKey).toBe(FAKE_PUBLISHABLE);
  });

  it('acquisition-scorecard restGet omits Authorization for sb_secret_ keys and keeps it for legacy keys', async () => {
    vi.stubGlobal('fetch', captureFetch);
    const opaqueRes = await restGet(BASE_URL, FAKE_SECRET, '/rest/v1/data_sources?select=key');
    expect(opaqueRes.ok).toBe(true);
    const legacyRes = await restGet(BASE_URL, FAKE_LEGACY, '/rest/v1/data_sources?select=key');
    expect(legacyRes.ok).toBe(true);
    expect(recorded).toHaveLength(2);
    expect(recorded[0]).toMatchObject({ apikey: FAKE_SECRET, authorization: null });
    expect(recorded[1]).toMatchObject({ apikey: FAKE_LEGACY, authorization: `Bearer ${FAKE_LEGACY}` });
  });
});

describe('direct REST scripts use supabaseRestHeaders instead of hardcoding Bearer <supabaseKey>', () => {
  const ROOT = join(__dirname, '..', '..', '..');
  const REST_FILES = [
    'src/lib/data-core/registry-reconcile.mjs',
    'scripts/acquisition-scorecard.mjs',
    'scripts/backfill-setup-emails-snapshots.mjs',
    'scripts/batch-enroll-alerts.js',
    'scripts/fetch-unified-customers.js',
    'scripts/inspect-rpc.js',
    'scripts/merge-agency-intelligence.js',
    'scripts/send-profile-setup-emails.ts',
  ];

  it.each(REST_FILES)('%s uses supabaseRestHeaders and never sends Bearer ${supabaseKey}', (rel) => {
    const src = readFileSync(join(ROOT, rel), 'utf8');
    expect(src).toContain('supabaseRestHeaders');
    // Match any Authorization: Bearer interpolating a Supabase key variable (excluding Stripe keys).
    expect(src).not.toMatch(/['"]?Authorization['"]?\s*:\s*`Bearer \$\{(?!STRIPE_)[^}]*(SUPABASE|KEY|svc|key)[^}]*\}`/i);
  });

  it('tests/test-briefing-system.sh omits Bearer header for opaque Supabase keys', () => {
    const src = readFileSync(join(ROOT, 'tests/test-briefing-system.sh'), 'utf8');
    expect(src).toContain('sb_secret_*');
    expect(src).toContain('SUPABASE_REST_HEADERS');
  });
});
