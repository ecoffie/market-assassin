/**
 * shop.govcongiants.com purchases report (customer emails): the ONE way to call it.
 *
 * The shop admin password used to be HARDCODED in this public repo as a string literal in four places, including as a
 * literal fallback after process.env.SHOP_ADMIN_PASSWORD (found 2026-11-30). It now comes ONLY from
 * SHOP_ADMIN_PASSWORD, with no fallback. When it is missing, or the shop call fails, the result is `unavailable`:
 * callers must treat that as UNKNOWN, never as "no buyers" or a count of 0.
 */
export const SHOP_PURCHASES_REPORT_URL = 'https://shop.govcongiants.com/api/admin/purchases-report';

export interface ShopPurchase {
  id?: string;
  email: string;
  productId: string;
  productName?: string;
  amountPaid?: number;
  createdAt?: string;
}

export type ShopReport =
  | { ok: true; purchases: ShopPurchase[] }
  | { ok: false; reason: 'not_configured' | 'timeout' | 'fetch_failed' | `http_${number}` | 'bad_payload' };

let warnedMissing = false;

/** The shop admin password from the environment only. Logs ONCE per process when it is missing. */
export function shopAdminPassword(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env.SHOP_ADMIN_PASSWORD || '').trim();
  if (!v && !warnedMissing) {
    warnedMissing = true;
    console.error('[shop] SHOP_ADMIN_PASSWORD is not set: shop purchase data is UNAVAILABLE (not zero)');
  }
  return v || null;
}

export async function fetchShopPurchasesReport(opts: {
  days?: number;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
} = {}): Promise<ShopReport> {
  const password = shopAdminPassword(opts.env);
  if (!password) return { ok: false, reason: 'not_configured' };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 8000);
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${SHOP_PURCHASES_REPORT_URL}?days=${opts.days ?? 365}`, {
      headers: { 'x-admin-password': password },
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) return { ok: false, reason: `http_${res.status}` };
    const data = (await res.json()) as { purchases?: unknown };
    if (!Array.isArray(data?.purchases)) return { ok: false, reason: 'bad_payload' };
    return { ok: true, purchases: data.purchases as ShopPurchase[] };
  } catch (e) {
    return { ok: false, reason: (e as { name?: string })?.name === 'AbortError' ? 'timeout' : 'fetch_failed' };
  } finally {
    clearTimeout(timer);
  }
}

/** Lowercased emails of buyers of any product whose id contains one of `productIds`. */
export function proBuyerEmails(purchases: ShopPurchase[], productIds: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const p of purchases) {
    const id = String(p.productId || '').toLowerCase();
    const email = String(p.email || '').toLowerCase().trim();
    if (email && productIds.some((t) => id.includes(t))) out.add(email);
  }
  return out;
}

/** Test seam only. */
export function __resetShopWarningForTests() { warnedMissing = false; }
