import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { __resetShopWarningForTests, fetchShopPurchasesReport, proBuyerEmails, shopAdminPassword } from './purchases-report';

const env = (v?: string) => ({ SHOP_ADMIN_PASSWORD: v } as unknown as NodeJS.ProcessEnv);
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

beforeEach(() => __resetShopWarningForTests());

describe('shop admin password: environment only, no fallback', () => {
  it('missing => unavailable (not_configured), the shop is never called, and it logs once', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchImpl = vi.fn();
    expect(await fetchShopPurchasesReport({ env: env(undefined), fetchImpl: fetchImpl as never })).toEqual({ ok: false, reason: 'not_configured' });
    expect(await fetchShopPurchasesReport({ env: env('  '), fetchImpl: fetchImpl as never })).toEqual({ ok: false, reason: 'not_configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });

  it('sends exactly the env value in the header', async () => {
    const fetchImpl = vi.fn(async () => res(200, { purchases: [] }));
    await fetchShopPurchasesReport({ env: env('from-env'), fetchImpl: fetchImpl as never });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)['x-admin-password']).toBe('from-env');
    expect(shopAdminPassword(env('x'))).toBe('x');
  });

  it('a failed call is unavailable with a reason, never an empty purchase list', async () => {
    expect(await fetchShopPurchasesReport({ env: env('p'), fetchImpl: (async () => res(401, {})) as never })).toEqual({ ok: false, reason: 'http_401' });
    expect(await fetchShopPurchasesReport({ env: env('p'), fetchImpl: (async () => res(200, { nope: 1 })) as never })).toEqual({ ok: false, reason: 'bad_payload' });
    expect(await fetchShopPurchasesReport({ env: env('p'), fetchImpl: (async () => { throw new Error('down'); }) as never })).toEqual({ ok: false, reason: 'fetch_failed' });
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(await fetchShopPurchasesReport({ env: env('p'), fetchImpl: (async () => { throw abort; }) as never })).toEqual({ ok: false, reason: 'timeout' });
  });

  it('a real empty list is ok:true with zero purchases (a genuine zero)', async () => {
    expect(await fetchShopPurchasesReport({ env: env('p'), fetchImpl: (async () => res(200, { purchases: [] })) as never })).toEqual({ ok: true, purchases: [] });
  });

  it('proBuyerEmails lowercases and filters by product', () => {
    const set = proBuyerEmails([{ email: 'A@X.com', productId: 'Market-Assassin-Premium' }, { email: 'b@x.com', productId: 'other' }], ['market-assassin-premium']);
    expect([...set]).toEqual(['a@x.com']);
  });
});

describe('no hardcoded admin password anywhere outside tests', () => {
  const roots = ['src', 'scripts'];
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      if (n === 'node_modules' || n.startsWith('.')) continue;
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else if (/\.(ts|tsx|js|mjs|mts|cjs)$/.test(n) && !/\.test\.|\.spec\.|__fixtures__/.test(f)) files.push(f);
    }
  };
  for (const r of roots) walk(join(process.cwd(), r));

  it('no string literal is sent as an x-admin-password header', () => {
    const LITERAL = /['"]x-admin-password['"]\s*:\s*(['"`][^'"`$]*['"`])/;
    const FALLBACK = /['"]x-admin-password['"]\s*:\s*[^,}\n]*\|\|\s*['"`][^'"`]+['"`]/;
    const bad = files.filter((f) => { const t = readFileSync(f, 'utf8'); return LITERAL.test(t) || FALLBACK.test(t); }).map((f) => relative(process.cwd(), f));
    expect(bad).toEqual([]);
  });

  it('the old shop password string is gone', () => {
    const bad = files.filter((f) => /admin123/.test(readFileSync(f, 'utf8'))).map((f) => relative(process.cwd(), f));
    expect(bad).toEqual([]);
  });
});
