/**
 * Admin: Get full user breakdown across all tables
 *
 * GET /api/admin/user-breakdown?password=...
 *
 * Returns:
 * - leads (free resource downloads)
 * - user_profiles (purchases)
 * - user_briefing_profile (alert configs)
 * - user_alert_settings (MA Premium alerts)
 * - user_search_history (OH searches)
 * - purchases from our own records (purchases_canonical; both webhooks write there. The shop is no longer used.)
 */

import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { isExcludedFromMetrics } from '@/lib/mindy/campaign-exclusions';
import { loadOwnPurchases } from '@/lib/billing/legacy-tool-buyers';
import { metricsRegistryUnavailable } from '@/lib/mindy/metrics-registry-guard';

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const password = searchParams.get('password');

  if (password !== ADMIN_PASSWORD) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const registryGate = metricsRegistryUnavailable(); // never a fallback number on a registry outage
  if (registryGate) return registryGate;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
let _supabase: any = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    );
  }
  return _supabase;
}

/**
 * PAGINATED READ — PostgREST caps a response at 1,000 rows regardless of .limit(),
 * with no error and no flag. Every read below feeds a Set or a .length that is
 * PRESENTED AS A POPULATION, so an unpaginated read here does not "miss some rows",
 * it reports a confidently wrong headline.
 *
 * Measured on prod 2026-08-22, before this fix: summary.total_profiles,
 * users_with_alert_config and users_with_ma_alerts each read EXACTLY 1000 while
 * user_notification_settings genuinely held 10,667 rows — the user base understated
 * 10.7x on a dashboard used to size audiences and segments. Three identical 1000s
 * side by side is the cap's signature, not a coincidence.
 */
async function readAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<{ data: T[]; error: { message: string } | null }> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) return { data: out, error };
    if (!data?.length) break;
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return { data: out, error: null };
}

  // Fetch shop purchases in parallel with local queries
  const shopPurchasesPromise = loadOwnPurchases(getSupabase());

  // Get leads (free users)
  const { data: leadsRaw, error: leadsError } = await readAllRows<Record<string, unknown>>((from, to) => getSupabase()
    .from('leads')
    .select('email, name, company, source, resources_accessed, created_at')
    .order('created_at', { ascending: false })
    .range(from, to));

  // Get user_profiles (paying customers)
  const { data: profilesRaw, error: profilesError } = await readAllRows<Record<string, unknown>>((from, to) => getSupabase()
    .from('user_profiles')
    .select('email, access_hunter_pro, access_assassin_standard, access_assassin_premium, access_recompete, access_contractor_db, access_content_standard, access_content_full_fix, access_briefings, created_at')
    .order('created_at', { ascending: false })
    .range(from, to));

  // Purchases from our own records (purchases_canonical). A failed read is reported as unknown, never zero purchases.
  const shopReport = await shopPurchasesPromise;
  const ownPurchases = shopReport.ok ? shopReport.purchases : [];

  const purchases = ownPurchases.map(p => ({
    email: p.email,
    product_name: p.productName ?? null,
    product_id: p.productId,
    amount: p.amountCents == null ? null : p.amountCents / 100,
    created_at: String(p.createdAt ?? ''),
  }));
  const purchasesError = shopReport.ok ? null : { message: `purchases unavailable (${shopReport.reason}): purchase counts are unknown, not zero` };

  // The real per-user profile+alert config all lives in user_notification_settings now.
  // Both user_briefing_profile and user_alert_settings are dead tables (never existed /
  // dropped) → these counts were always 0. Read the REAL table once and derive both.
  // tasks/smart-profile-dead-table-findings.md. (Read-only admin counts — NOT reviving
  // the retired alerts subsystem; those enroll/seed routes stay dead.)
  const { data: briefingProfilesRaw, error: bpError } = await readAllRows<Record<string, unknown>>((from, to) => getSupabase()
    .from('user_notification_settings')
    .select('user_email, naics_codes, agencies, created_at')
    .order('created_at', { ascending: false })
    .range(from, to));

  const { data: alertSettingsRaw, error: asError } = await readAllRows<Record<string, unknown>>((from, to) => getSupabase()
    .from('user_notification_settings')
    .select('user_email, naics_codes, business_type, is_active, total_alerts_sent, created_at')
    .eq('alerts_enabled', true)
    .order('created_at', { ascending: false })
    .range(from, to));

  // Get unique users from search history (OH users who searched)
  const { data: searchUsersRaw, error: suError } = await readAllRows<{ user_email: string | null; tool: string; search_type: string }>((from, to) => getSupabase()
    .from('user_search_history')
    .select('user_email, tool, search_type')
    .order('created_at', { ascending: false })
    .range(from, to));

  // Comp, advocate, partner, canary and internal test accounts are not customers:
  // drop them before anything below counts or lists users.
  const isCustomerRow = (r: { email?: unknown; user_email?: unknown }) =>
    !isExcludedFromMetrics(String(r.email ?? r.user_email ?? ''));
  const leads = leadsRaw?.filter(isCustomerRow);
  const profiles = profilesRaw?.filter(isCustomerRow);
  const briefingProfiles = briefingProfilesRaw?.filter(isCustomerRow);
  const alertSettings = alertSettingsRaw?.filter(isCustomerRow);
  const searchUsers = searchUsersRaw?.filter(isCustomerRow);

  // Dedupe search users
  const uniqueSearchUsers = new Map<string, { tools: Set<string>, searches: number }>();
  searchUsers?.forEach((s: { user_email: string | null; tool: string; search_type: string }) => {
    if (!s.user_email) return;
    if (!uniqueSearchUsers.has(s.user_email)) {
      uniqueSearchUsers.set(s.user_email, { tools: new Set(), searches: 0 });
    }
    const u = uniqueSearchUsers.get(s.user_email)!;
    u.tools.add(s.tool);
    u.searches++;
  });

  // Build summary
  const leadEmails = new Set<string>(leads?.map((l: { email?: string | null }) => l.email?.toLowerCase()).filter((x: string | undefined): x is string => Boolean(x)) || []);
  const profileEmails = new Set<string>(profiles?.map((p: { email?: string | null }) => p.email?.toLowerCase()).filter((x: string | undefined): x is string => Boolean(x)) || []);
  const purchaseEmails = new Set<string>(purchases?.map((p: { email?: string | null }) => p.email?.toLowerCase()).filter((x: string | undefined): x is string => Boolean(x)) || []);
  const searchEmails = new Set([...uniqueSearchUsers.keys()].map(e => e.toLowerCase()));

  // Group purchases by email
  const purchasesByEmail = new Map<string, Array<{ product: string; productId: string; amount: number; date: string }>>();
  purchases?.forEach((p: { email?: string | null; product_name?: string | null; product_id: string; amount?: number | null; created_at: string }) => {
    if (!p.email) return;
    const email = p.email.toLowerCase();
    if (!purchasesByEmail.has(email)) {
      purchasesByEmail.set(email, []);
    }
    purchasesByEmail.get(email)!.push({
      product: p.product_name || p.product_id,
      productId: p.product_id,
      amount: p.amount || 0,
      date: p.created_at,
    });
  });

  // Free users = leads who are NOT in purchases (haven't purchased)
  const freeUsers = [...leadEmails].filter(e => !purchaseEmails.has(e));

  // OH users = searched but not purchased
  const ohFreeUsers = [...searchEmails].filter(e => !purchaseEmails.has(e));

  // Alert tier logic based on ACTUAL purchases
  // Tier mapping:
  // - OH Free: 5 SAM opps/week (no purchases, just used free search)
  // - OH Pro / Any Paid: 15 SAM opps/week (bought any tool)
  // - MA Premium: 15 SAM opps + Free Briefings + AI Recs upsell ($49/mo)

  // Products that grant 15 opps tier (any paid product)
  const PRO_TIER_PRODUCTS = [
    'opportunity-hunter-pro',
    'market-assassin-standard',
    'market-assassin-premium',
    'ultimate-govcon-bundle',
    'contractor-database',
    'recompete-contracts',
    'ai-content-generator',
    'starter-govcon-bundle',
    'pro-giant-bundle',
  ];

  // Products that include MA Standard or Premium (briefings eligible)
  const MA_PRODUCTS = [
    'market-assassin-standard',
    'market-assassin-premium',
    'ultimate-govcon-bundle',
    'pro-giant-bundle',
  ];

  // Products that include MA Premium (briefings + AI recs)
  const MA_PREMIUM_PRODUCTS = [
    'market-assassin-premium',
    'ultimate-govcon-bundle',
  ];

  // Categorize buyers by tier based on purchases
  const proTierBuyers: string[] = [];
  const maBuyers: string[] = [];
  const maPremiumBuyers: string[] = [];
  const ohProBuyers: string[] = [];

  purchasesByEmail.forEach((userPurchases, email) => {
    const productIds = userPurchases.map(p => p.productId.toLowerCase());

    // Check highest tier first
    if (productIds.some(id => MA_PREMIUM_PRODUCTS.some(p => id.includes(p)))) {
      maPremiumBuyers.push(email);
    } else if (productIds.some(id => MA_PRODUCTS.some(p => id.includes(p)))) {
      maBuyers.push(email);
    } else if (productIds.some(id => id.includes('opportunity-hunter-pro'))) {
      ohProBuyers.push(email);
    } else if (productIds.some(id => PRO_TIER_PRODUCTS.some(p => id.includes(p)))) {
      proTierBuyers.push(email);
    }
  });

  // Legacy: Paying customers breakdown from profiles (may be outdated)
  type ProfileAccess = { access_hunter_pro?: boolean; access_assassin_standard?: boolean; access_assassin_premium?: boolean; access_recompete?: boolean; access_contractor_db?: boolean; access_content_standard?: boolean; access_content_full_fix?: boolean };
  const withHunterPro = profiles?.filter((p: ProfileAccess) => p.access_hunter_pro) || [];
  const withMAStandard = profiles?.filter((p: ProfileAccess) => p.access_assassin_standard) || [];
  const withMAPremium = profiles?.filter((p: ProfileAccess) => p.access_assassin_premium) || [];
  const withRecompete = profiles?.filter((p: ProfileAccess) => p.access_recompete) || [];
  const withContractorDB = profiles?.filter((p: ProfileAccess) => p.access_contractor_db) || [];
  const withContentStandard = profiles?.filter((p: ProfileAccess) => p.access_content_standard) || [];
  const withContentFullFix = profiles?.filter((p: ProfileAccess) => p.access_content_full_fix) || [];
  const withAnyPaidTool = profiles?.filter((p: ProfileAccess) =>
    p.access_hunter_pro || p.access_assassin_standard || p.access_assassin_premium ||
    p.access_recompete || p.access_contractor_db || p.access_content_standard || p.access_content_full_fix
  ) || [];

  // Every number derived from purchases is UNKNOWN when the purchase records could not be read: null, never a computed 0 or
  // "everyone is free" (Reviewer B on #2833). Profile-flag counts (paying_customers) do not depend on the shop.
  const shopKnown = shopReport.ok;
  const k = <T,>(v: T): T | null => (shopKnown ? v : null);
  return NextResponse.json({
    purchase_records: shopKnown ? 'available' : 'unavailable',
    summary: {
      total_leads: leads?.length || 0,
      total_profiles: profiles?.length || 0,
      total_purchases: k(purchases?.length || 0),
      unique_buyers: k(purchaseEmails.size),
      free_users: k(freeUsers.length),
      oh_free_users: k(ohFreeUsers.length),
      users_with_searches: uniqueSearchUsers.size,
      users_with_alert_config: briefingProfiles?.length || 0,
      users_with_ma_alerts: alertSettings?.length || 0,
    },
    paying_customers: {
      any_paid_tool: withAnyPaidTool.length,
      hunter_pro: withHunterPro.length,
      ma_standard: withMAStandard.length,
      ma_premium: withMAPremium.length,
      recompete: withRecompete.length,
      contractor_db: withContractorDB.length,
      content_standard: withContentStandard.length,
      content_full_fix: withContentFullFix.length,
    },
    tier_assignment: {
      oh_free: {
        tier: 'free',
        description: 'Free users - 5 SAM opps/week',
        alert_limit: 5,
        count: k(ohFreeUsers.length),
        emails: k(ohFreeUsers.slice(0, 20)),
      },
      oh_pro: {
        tier: 'pro',
        description: 'OH Pro buyers - 15 SAM opps/week',
        alert_limit: 15,
        count: k(ohProBuyers.length),
        emails: k(ohProBuyers),
      },
      any_paid_tool: {
        tier: 'pro',
        description: 'Other paid tools (Recompete, ContractorDB, etc) - 15 SAM opps/week',
        alert_limit: 15,
        count: k(proTierBuyers.length),
        emails: k(proTierBuyers),
      },
      ma_standard: {
        tier: 'ma_standard',
        description: 'MA Standard buyers - 15 SAM opps/week, briefings $29/mo',
        alert_limit: 15,
        briefings_included: false,
        count: k(maBuyers.length),
        emails: k(maBuyers),
      },
      ma_premium: {
        tier: 'ma_premium',
        description: 'MA Premium / Ultimate Bundle - 15 SAM opps + FREE briefings, AI recs $49/mo',
        alert_limit: 15,
        briefings_included: true,
        count: k(maPremiumBuyers.length),
        emails: k(maPremiumBuyers),
      },
    },
    // Total paying customers (from actual purchases)
    total_paying_customers: k(purchaseEmails.size),
    // All customers who get 15 opps (any purchase)
    pro_tier_total: k(ohProBuyers.length + proTierBuyers.length + maBuyers.length + maPremiumBuyers.length),
    purchases_by_product: k((() => {
      const byProduct: Record<string, string[]> = {};
      purchases?.forEach(p => {
        const product = p.product_name || p.product_id || 'unknown';
        if (!byProduct[product]) byProduct[product] = [];
        if (p.email && !byProduct[product].includes(p.email.toLowerCase())) {
          byProduct[product].push(p.email.toLowerCase());
        }
      });
      return Object.entries(byProduct).map(([product, emails]) => ({
        product,
        count: emails.length,
        emails,
      }));
    })()),
    all_buyers: k([...purchasesByEmail.entries()].map(([email, purchases]) => ({
      email,
      total_spent: purchases.reduce((sum, p) => sum + p.amount, 0),
      purchases: purchases.map(p => p.product),
    }))),
    raw: {
      leads: leads?.slice(0, 50),
      profiles: profiles?.slice(0, 50),
      purchases: purchases?.slice(0, 50),
      briefing_profiles: briefingProfiles?.slice(0, 20),
      alert_settings: alertSettings,
      search_users: [...uniqueSearchUsers.entries()].slice(0, 30).map(([email, data]) => ({
        email,
        tools: [...data.tools],
        total_searches: data.searches,
      })),
    },
    errors: {
      leads: leadsError?.message,
      profiles: profilesError?.message,
      purchases: purchasesError?.message,
      briefing_profiles: bpError?.message,
      alert_settings: asError?.message,
      search_history: suError?.message,
    },
  });
}
