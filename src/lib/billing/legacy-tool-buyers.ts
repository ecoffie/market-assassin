/**
 * Legacy tool buyers (Opportunity Hunter Pro, Market Assassin, Recompete, Contractor Database, Content Generator and
 * the old bundles) from OUR OWN records only.
 *
 * Until 2026-11-30 four places (weekly-alerts, trigger-alerts, user-breakdown, admin dashboard) fetched this list from
 * the shop.govcongiants.com purchases report with an admin password hardcoded in this public repo. The shop page is no
 * longer used (Eric, 2026-11-30), so the shop call is gone. The same buyers are in our records:
 *   - `purchases` (read through `purchases_canonical`): BOTH webhooks, this app's /api/stripe-webhook and the
 *     govcon-shop webhook, write checkout sessions into this shared table; the view exists precisely because the two
 *     wrote the same session twice;
 *   - `user_profiles` legacy tool flags, set by this app's webhook (updateAccessFlags) at purchase.
 * A failed read is UNKNOWN (null / ok:false), never "no buyers".
 */
import type { SupabaseClient } from '@supabase/supabase-js';

/** Product slugs that granted the 15-opportunity alert tier (the list the shop-report callers used). */
export const LEGACY_PRO_PRODUCTS = [
  'opportunity-hunter-pro', 'market-assassin-standard', 'market-assassin-premium',
  'ultimate-govcon-bundle', 'contractor-database', 'recompete-contracts',
  'ai-content-generator', 'starter-govcon-bundle', 'pro-giant-bundle',
] as const;

/** user_profiles flags this app's webhook sets for those products. */
export const LEGACY_TOOL_FLAGS = [
  'access_hunter_pro', 'access_assassin_standard', 'access_assassin_premium', 'access_recompete',
  'access_contractor_db', 'access_content_standard', 'access_content_full_fix',
] as const;

export interface OwnPurchase {
  email: string;
  productId: string;
  productName: string | null;
  amountCents: number | null;
  createdAt: string | null;
}

export type OwnPurchases = { ok: true; purchases: OwnPurchase[] } | { ok: false; reason: string };

const slug = (v: unknown) => String(v ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-');

/** A purchase row is a legacy Pro-tier product when its id, name or tier names one (the shop webhook stores slugs). */
export function isLegacyProPurchase(row: { productId?: string | null; productName?: string | null; tier?: string | null }): boolean {
  const hay = [row.productId, row.productName, row.tier].map(slug).join(' ');
  return LEGACY_PRO_PRODUCTS.some((p) => hay.includes(p));
}

const PAGE = 1000;

/** Every completed canonical purchase (paginated past PostgREST's 1,000-row cap). */
export async function loadOwnPurchases(sb: Pick<SupabaseClient, 'from'>): Promise<OwnPurchases & { tiers?: Map<OwnPurchase, string | null> }> {
  const purchases: OwnPurchase[] = [];
  const tiers = new Map<OwnPurchase, string | null>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('purchases_canonical')
      .select('user_email, product_id, product_name, tier, amount_cents, created_at')
      .eq('status', 'completed')
      .order('created_at', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return { ok: false, reason: `purchases_canonical read failed: ${error.message}` };
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      const email = String(r.user_email ?? '').toLowerCase().trim();
      if (!email) continue;
      const p: OwnPurchase = {
        email,
        productId: String(r.product_id ?? ''),
        productName: (r.product_name as string | null) ?? null,
        amountCents: typeof r.amount_cents === 'number' ? r.amount_cents : null,
        createdAt: (r.created_at as string | null) ?? null,
      };
      purchases.push(p);
      tiers.set(p, (r.tier as string | null) ?? null);
    }
    if (!data || data.length < PAGE) break;
  }
  return { ok: true, purchases, tiers };
}

/**
 * Emails of legacy Pro-tier buyers: a matching canonical purchase OR a legacy tool flag on the profile.
 * null = UNKNOWN (a read failed), never an empty set.
 */
export async function loadLegacyProBuyerEmails(sb: Pick<SupabaseClient, 'from'>): Promise<Set<string> | null> {
  const own = await loadOwnPurchases(sb);
  if (!own.ok) {
    console.error(`[legacy-tool-buyers] ${own.reason}: buyer list unknown`);
    return null;
  }
  const out = new Set<string>();
  for (const p of own.purchases) {
    if (isLegacyProPurchase({ ...p, tier: own.tiers?.get(p) ?? null })) out.add(p.email);
  }
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from('user_profiles')
      .select(['email', ...LEGACY_TOOL_FLAGS].join(', '))
      .or(LEGACY_TOOL_FLAGS.map((f) => `${f}.eq.true`).join(','))
      .order('email', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      console.error(`[legacy-tool-buyers] user_profiles read failed: ${error.message}: buyer list unknown`);
      return null;
    }
    for (const r of (data ?? []) as unknown as Array<{ email?: string | null }>) {
      const e = String(r.email ?? '').toLowerCase().trim();
      if (e) out.add(e);
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}
