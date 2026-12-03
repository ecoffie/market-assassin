import { describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isLegacyProPurchase, loadLegacyProBuyerEmails, loadOwnPurchases } from './legacy-tool-buyers';

type Rows = Record<string, Array<Record<string, unknown>> | { error: string }>;
function fakeSb(rows: Rows) {
  return {
    from: (table: string) => {
      let start = 0; let end = Infinity;
      const chain: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'order']) chain[m] = () => chain;
      chain.range = (a: number, b: number) => { start = a; end = b; return chain; };
      (chain as { then: unknown }).then = (res: (v: unknown) => unknown) => {
        const r = rows[table];
        const v = r && 'error' in r ? { data: null, error: { message: r.error } } : { data: ((r as Array<Record<string, unknown>>) ?? []).slice(start, end + 1), error: null };
        return Promise.resolve(v).then(res);
      };
      return chain;
    },
  } as never;
}

describe('legacy tool buyers come from our own records (the shop report is gone)', () => {
  it('matches the shop-era product slugs by id, name or tier', () => {
    expect(isLegacyProPurchase({ productId: 'market-assassin-premium' })).toBe(true);
    expect(isLegacyProPurchase({ productId: 'price_123', productName: 'Opportunity Hunter Pro' })).toBe(true);
    expect(isLegacyProPurchase({ productId: 'price_123', productName: 'Ultimate GovCon Bundle' })).toBe(true);
    expect(isLegacyProPurchase({ productId: 'price_123', productName: 'Mindy Pro Monthly' })).toBe(false);
  });

  it('union of matching canonical purchases and legacy tool flags, lowercased', async () => {
    const set = await loadLegacyProBuyerEmails(fakeSb({
      purchases_canonical: [
        { user_email: 'A@X.com', product_id: 'contractor-database', product_name: null, tier: null },
        { user_email: 'b@x.com', product_id: 'price_9', product_name: 'Mindy Pro', tier: null },
      ],
      user_profiles: [{ email: 'C@x.com', access_recompete: true }],
    }));
    expect([...(set ?? [])].sort()).toEqual(['a@x.com', 'c@x.com']);
  });

  it('pages past the 1,000-row cap', async () => {
    const many = Array.from({ length: 2500 }, (_, i) => ({ user_email: `u${i}@x.com`, product_id: 'recompete-contracts' }));
    const own = await loadOwnPurchases(fakeSb({ purchases_canonical: many }));
    expect(own.ok && own.purchases.length).toBe(2500);
  });

  it('a failed read is UNKNOWN (null / ok:false), never an empty list', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await loadLegacyProBuyerEmails(fakeSb({ purchases_canonical: { error: 'down' } }))).toBeNull();
    expect(await loadLegacyProBuyerEmails(fakeSb({ purchases_canonical: [], user_profiles: { error: 'down' } }))).toBeNull();
    expect((await loadOwnPurchases(fakeSb({ purchases_canonical: { error: 'down' } }))).ok).toBe(false);
    err.mockRestore();
  });

  it('no caller reaches the shop purchases report any more', () => {
    for (const f of ['src/app/api/cron/weekly-alerts/route.ts', 'src/app/api/admin/trigger-alerts/route.ts', 'src/app/api/admin/user-breakdown/route.ts', 'src/app/api/admin/dashboard/route.ts']) {
      expect(readFileSync(join(process.cwd(), f), 'utf8')).not.toMatch(/shop\.govcongiants\.com\/api|purchases-report/);
    }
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
    // The old literal is assembled here so this test file does not itself restate it.
    const OLD = new RegExp(['admin', '123'].join(''));
    const bad = files.filter((f) => OLD.test(readFileSync(f, 'utf8'))).map((f) => relative(process.cwd(), f));
    expect(bad).toEqual([]);
  });
});

describe('user-breakdown publishes shop-derived numbers as unknown when the report is unavailable (Reviewer B on #2833)', () => {
  it('every purchase-derived field goes through the null wrapper, and shop_buyer_list is reported', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/api/admin/user-breakdown/route.ts'), 'utf8');
    expect(src).toContain("purchase_records: shopKnown ? 'available' : 'unavailable'");
    for (const field of ['total_purchases', 'unique_buyers', 'free_users', 'oh_free_users', 'total_paying_customers', 'pro_tier_total', 'purchases_by_product', 'all_buyers']) {
      expect(src).toMatch(new RegExp(`${field}: k\\(`));
    }
    expect(src.match(/count: k\(/g)?.length).toBe(5);
  });
});
