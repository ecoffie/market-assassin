/**
 * The real route, the real Supabase client and the real limiter, with only the network faked. Every host contacted is
 * recorded, so one call to api.sam.gov (from any code path) fails the suite. No SAM.gov key is set.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const counts = new Map<string, number>();
vi.mock('@vercel/kv', () => ({
  kv: {
    incr: async (k: string) => { counts.set(k, (counts.get(k) ?? 0) + 1); return counts.get(k); },
    expire: async () => 1,
    ttl: async () => 60,
  },
}));

import { GET } from './route';

const row = (over: Record<string, unknown> = {}) => ({
  uei: 'TESTUEI00001', cage_code: '1TST1', legal_business_name: 'TEST WIDGETS, INC.', dba_name: null,
  physical_city: 'TAMPA', physical_state: 'FL', physical_zip: '33601', physical_country: 'USA',
  primary_naics: '541512', naics_codes: ['236220', '541512'], certifications: [], certification_records: [],
  registration_status: 'Active', registration_expiry: '2099-01-01', exclusion_flag: false, sam_url: null, entity_url: null,
  points_of_contact: [{ name: 'Private Person', phone: '555-0100', email: 'private@example.com' }],
  synced_at: '2020-03-27T10:31:17+00:00', source: 'sam_public_extract', sam_source_snapshot: '2020-03-01', ...over,
});

let hosts: string[] = [];
let urls: URL[] = [];
let db: (url: URL) => Response;
const rows = (list: unknown[]) => new Response(JSON.stringify(list), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  hosts = []; urls = []; counts.clear();
  db = () => rows([row()]);
  for (const k of Object.keys(process.env)) if (/SAM/i.test(k)) vi.stubEnv(k, undefined);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://db.test');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test');
  vi.stubEnv('COMPANY_LOOKUP_KEY', undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    hosts.push(url.host); urls.push(url);
    if (url.host !== 'db.test') throw new Error(`unexpected host ${url.host}`);
    return db(url);
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The exact-name query is the one whose pattern is anchored to the whole name. */
const isExact = (u: URL) => (u.searchParams.get('or') ?? '').includes('imatch."^');

/** A full scan page: more companies match than one scan reads. */
const manyRows = () => Array.from({ length: 200 }, (_, i) => row({ uei: `MANY${String(i).padStart(8, '0')}`, legal_business_name: `TEST WIDGETS WEST ${i}` }));

const call = async (qs: string, headers: Record<string, string> = {}) => {
  const res = await GET(new NextRequest(`https://x.test/api/public/company-lookup?${qs}`, { headers }));
  return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() };
};

describe('never contacts SAM.gov', () => {
  it.each([
    ['found', () => rows([row()])],
    ['a miss', () => rows([])],
    ['a database failure', () => new Response('{"message":"boom"}', { status: 500 })],
  ])('only the stored copy is read: %s', async (_label, reply) => {
    db = reply;
    for (const q of ['cage=1TST1', 'uei=TESTUEI00001', 'name=Test+Widgets', 'name=Test+Widgets&state=FL&limit=25']) await call(q);
    expect(hosts.length).toBeGreaterThan(0);
    expect(new Set(hosts)).toEqual(new Set(['db.test']));
  });

  it('nothing the route loads can call SAM.gov', () => {
    const root = process.cwd();
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      const specs = [
        ...Array.from(src.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/g), (m) => m[1]),
        ...Array.from(src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g), (m) => m[1]),
      ];
      for (const s of specs) {
        const base = s.startsWith('@/') ? join(root, 'src', s.slice(2)) : s.startsWith('.') ? resolve(dirname(file), s) : null;
        const hit = base && [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')].find((p) => existsSync(p));
        if (hit) visit(hit);
      }
    };
    visit(join(root, 'src/app/api/public/company-lookup/route.ts'));
    const names = Array.from(seen, (f) => f.slice(root.length + 1));
    expect(names).toContain('src/lib/sam/entity-local-fallback.ts');
    expect(names.filter((f) => /sam\/(entity-api|utils|resolve-uei|index)\.ts$/.test(f))).toEqual([]);
    for (const f of seen) expect(readFileSync(f, 'utf8'), f).not.toMatch(/https?:\/\/api\.sam\.gov/);
  });
});

describe('answers', () => {
  it('found: the public fields only, the file date as as_of, cached for a day', async () => {
    const r = await call('cage=1tst1');
    expect(r.status).toBe(200);
    expect(r.cache).toBe('public, max-age=0, s-maxage=86400');
    expect(r.body).toEqual({
      status: 'found', truncated: false,
      companies: [{
        uei: 'TESTUEI00001', cage: '1TST1', name: 'TEST WIDGETS, INC.', dba: null, city: 'TAMPA', state: 'FL', country: 'USA',
        status: 'Active', expires: '2099-01-01', naics: ['541512', '236220'], certifications: [], as_of: '2020-03-01',
      }],
    });
    expect(urls[0].searchParams.get('cage_code')).toBe('eq.1TST1');
    expect(JSON.stringify(r.body)).not.toMatch(/Private|555|example\.com/);
  });

  it('a past expiry reads Expired even when the stored flag says Active', async () => {
    db = () => rows([row({ registration_expiry: '2020-01-01' })]);
    expect((await call('uei=TESTUEI00001')).body.companies[0].status).toBe('Expired');
  });

  it.each(['cage=1TST1', 'uei=TESTUEI00001', 'name=Nobody'])('a true miss is not_found, 200, cached briefly: %s', async (q) => {
    db = () => rows([]);
    const r = await call(q);
    expect([r.status, r.body.status, r.body.companies]).toEqual([200, 'not_found', []]);
    expect(r.cache).toBe('public, max-age=0, s-maxage=300');
  });

  it.each(['cage=1TST1', 'uei=TESTUEI00001', 'name=Test+Widgets'])('a failed read is unavailable, 503, never cached: %s', async (q) => {
    for (const fail of [
      () => new Response('{"message":"statement timeout"}', { status: 500 }),
      () => { throw new TypeError('fetch failed'); },
    ]) {
      db = fail;
      const r = await call(q);
      expect([r.status, r.body.status, r.cache]).toEqual([503, 'unavailable', 'no-store']);
    }
  });

  it('a common name whose second query fails is unavailable, not a list missing the exact company', async () => {
    db = (u) => (isExact(u) ? new Response('{"message":"x"}', { status: 500 }) : rows(manyRows()));
    expect((await call('name=Test+Widgets')).status).toBe(503);
  });

  it.each(['cage=1TST1', 'uei=TESTUEI00001', 'name=Test'])('a read that hangs is unavailable after 9 seconds: %s', async (q) => {
    vi.useFakeTimers();
    const abort = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { setTimeout(() => abort.abort(new Error('timeout')), ms); return abort.signal; });
    vi.stubGlobal('fetch', (_: unknown, init?: RequestInit) => new Promise((_ok, fail) => init?.signal?.addEventListener('abort', () => fail(init.signal!.reason))));
    try {
      const pending = call(q);
      await vi.advanceTimersByTimeAsync(9_100);
      expect((await pending).status).toBe(503);
    } finally { vi.useRealTimers(); }
  });

  it('no database settings is unavailable', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    for (const q of ['cage=1TST1', 'uei=TESTUEI00001', 'name=Test']) expect((await call(q)).status).toBe(503);
  });

  it.each([
    '', 'cage=1TST1&name=x', 'cage=12', 'cage=1TST1&cage=2TST2', 'uei=SHORT', 'name=%25%25', 'name=a', `name=${'a'.repeat(121)}`,
    'cage=1TST1&state=Florida', 'cage=1TST1&limit=0', 'cage=1TST1&limit=26', 'cage=1TST1&limit=2.5', 'cage=1TST1&limit=abc',
  ])('bad input is 400 and reads nothing: "%s"', async (q) => {
    const r = await call(q);
    expect([r.status, r.cache]).toEqual([400, 'no-store']);
    expect(r.body.error).toBeTruthy();
    expect(r.body.status).toBeUndefined();
    expect(hosts).toEqual([]);
  });

  it('state narrows a code lookup, and reaches the database for a name', async () => {
    expect((await call('cage=1TST1&state=fl')).body.status).toBe('found');
    const other = (await call('cage=1TST1&state=GA')).body;
    expect(other.status).toBe('not_found');
    expect(other.message).toMatch(/^No match in GA /);
    urls = [];
    await call('name=Test&state=fl');
    expect(urls).toHaveLength(1);
    expect(urls.every((u) => u.searchParams.get('physical_state') === 'eq.FL')).toBe(true);
  });
});

describe('name order and the cut', () => {
  it('exact name first (even expired), then active, then expired, and says when it was cut', async () => {
    const exact = row({ uei: 'EXACT0000001', registration_expiry: '2020-01-01' });
    const active = row({ uei: 'ACTIVE000001', legal_business_name: 'TEST WIDGETS WEST' });
    const old = row({ uei: 'EXPIRED00001', legal_business_name: 'TEST WIDGETS EAST', registration_expiry: '2020-01-01' });
    db = () => rows([active, exact, old]);
    const all = (await call('name=Test+Widgets&limit=3')).body;
    expect(all.companies.map((c: { uei: string }) => c.uei)).toEqual(['EXACT0000001', 'ACTIVE000001', 'EXPIRED00001']);
    expect(all.truncated).toBe(false);
    const cut = (await call('name=Test+Widgets&limit=2')).body;
    expect(cut.companies).toHaveLength(2);
    expect(cut.truncated).toBe(true);
    expect(cut.message).toMatch(/More companies match/);
  });
  it('a trade name (DBA) counts as an exact name', async () => {
    db = () => rows([row({ uei: 'ACTIVE000001', legal_business_name: 'TEST WIDGETS WEST' }), row({ uei: 'BYDBA0000001', legal_business_name: 'HOLDCO LLC', dba_name: 'Test Widgets', registration_expiry: '2020-01-01' })]);
    expect((await call('name=Test+Widgets')).body.companies[0].uei).toBe('BYDBA0000001');
  });
  it('a name matching more than one scan reads still puts the exact company first', async () => {
    db = (u) => rows(isExact(u) ? [row({ uei: 'EXACT0000001', registration_expiry: '2020-01-01' })] : manyRows());
    const r = (await call('name=Test+Widgets&limit=5&state=fl')).body;
    expect(r.companies[0].uei).toBe('EXACT0000001');
    expect([r.companies.length, r.truncated]).toEqual([5, true]);
    expect(urls.map((u) => u.searchParams.get('limit'))).toEqual(['200', '6']);
    for (const u of urls) {
      expect(u.searchParams.get('order')).toBe('registration_expiry.desc.nullslast,uei.asc');
      expect(u.searchParams.get('physical_state')).toBe('eq.FL');
    }
  });
});

describe('limits', () => {
  const many = async (n: number, headers: (i: number) => Record<string, string>) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await call('cage=1TST1', headers(i))).status);
    return out;
  };
  it('one address is stopped after 30 a minute, with an uncached 429', async () => {
    const h = () => ({ 'x-forwarded-for': '192.0.2.1' });
    expect((await many(30, h)).every((s) => s === 200)).toBe(true);
    const r = await call('cage=1TST1', h());
    expect([r.status, r.cache]).toEqual([429, 'no-store']);
    expect((await call('cage=1TST1', { 'x-forwarded-for': '192.0.2.2' })).status).toBe(200);
  });
  it('a site with the key: visitors are limited one by one, not as one address', async () => {
    vi.stubEnv('COMPANY_LOOKUP_KEY', 'k');
    const site = (v: string) => ({ 'x-forwarded-for': '192.0.2.1', 'x-company-lookup-key': 'k', 'x-visitor-id': v });
    expect((await many(60, (i) => site(`v${i % 3}`))).every((s) => s === 200)).toBe(true);
    expect((await many(31, () => site('busy'))).pop()).toBe(429);
    expect((await call('cage=1TST1', site('v0'))).status).toBe(200);
  });
  it('without the right key a visitor id buys nothing, and an unset key matches nobody', async () => {
    const h = (key: string) => (i: number) => ({ 'x-forwarded-for': '192.0.2.9', 'x-company-lookup-key': key, 'x-visitor-id': `v${i}` });
    expect((await many(31, h(''))).pop()).toBe(429);
    counts.clear();
    vi.stubEnv('COMPANY_LOOKUP_KEY', 'k');
    expect((await many(31, h('wrong'))).pop()).toBe(429);
  });
});
