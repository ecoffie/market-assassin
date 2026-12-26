import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { getStripe } from '@/lib/stripe';
import { chargeMirrorRow, enrichChargeMetadata } from '@/lib/stripe/charge-sync';
import { customerMirrorRow, recordRecoveredContactEmail, normalizeRecoverableEmail } from '@/lib/stripe/subscription-mirror';
import { isInternalBackfillRequest } from '@/lib/stripe/internal-backfill-auth';
import { applyLiveSubscriptionStamp } from '@/lib/briefings/live-subscription-stamp';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;

// Rate limiting - Stripe allows 100 read requests/second in live mode
const BATCH_SIZE = 100;
const DELAY_BETWEEN_BATCHES = 1000; // 1 second

function matchesAdminPassword(candidate: string | null | undefined, expected: string | undefined): boolean {
  if (!candidate || !expected) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const headerPw = request.headers.get('x-admin-password');
  const queryPw = searchParams.get('password');
  const mode = searchParams.get('mode') || 'preview'; // preview | backfill | classify
  const type = searchParams.get('type') || 'all'; // all | customers | charges | subscriptions | classify

  const hasValidAdminPw =
    matchesAdminPassword(headerPw, process.env.ADMIN_PASSWORD) ||
    matchesAdminPassword(queryPw, process.env.ADMIN_PASSWORD);
  if (!isInternalBackfillRequest(request) && !hasValidAdminPw) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  const stats = {
    customers: { fetched: 0, inserted: 0, errors: 0 },
    charges: { fetched: 0, inserted: 0, errors: 0 },
    subscriptions: { fetched: 0, inserted: 0, errors: 0 },
    classifications: { computed: 0, inserted: 0, errors: 0 },
  };

  const errors: string[] = [];

  try {
    // Check if tables exist
    const tablesExist = await checkTablesExist(supabase);
    if (!tablesExist.allExist) {
      return NextResponse.json({
        success: false,
        error: 'Required tables do not exist',
        missingTables: tablesExist.missing,
        instructions: [
          '1. Go to Supabase Dashboard SQL Editor',
          '2. Run the migration from supabase/migrations/20260429_stripe_data_cache.sql',
          '3. Then run this endpoint again',
        ],
      });
    }

    if (mode === 'preview') {
      // Just count what would be synced
      const customerCount = await countStripeCustomers();
      const chargeCount = await countStripeCharges();
      const subscriptionCount = await countStripeSubscriptions();

      // Count existing in Supabase
      const { count: existingCustomers } = await supabase
        .from('stripe_customers')
        .select('*', { count: 'exact', head: true });
      const { count: existingCharges } = await supabase
        .from('stripe_charges')
        .select('*', { count: 'exact', head: true });
      const { count: existingSubscriptions } = await supabase
        .from('stripe_subscriptions')
        .select('*', { count: 'exact', head: true });
      const { count: existingClassifications } = await supabase
        .from('customer_classifications')
        .select('*', { count: 'exact', head: true });

      return NextResponse.json({
        success: true,
        mode: 'preview',
        stripe: {
          customers: customerCount,
          charges: chargeCount,
          subscriptions: subscriptionCount,
        },
        supabase: {
          customers: existingCustomers || 0,
          charges: existingCharges || 0,
          subscriptions: existingSubscriptions || 0,
          classifications: existingClassifications || 0,
        },
        instructions: {
          backfill: 'Use mode=backfill to sync all Stripe data to Supabase',
          backfillType: 'Use mode=backfill&type=customers to sync only customers',
          classify: 'Use mode=classify to compute classifications from existing data',
        },
        estimatedTime: `~${Math.ceil((customerCount + chargeCount + subscriptionCount) / 100)} seconds`,
      });
    }

    if (mode === 'backfill') {
      // Sync data from Stripe to Supabase
      if (type === 'all' || type === 'customers') {
        await backfillCustomers(supabase, stats, errors);
      }

      if (type === 'all' || type === 'charges') {
        await backfillCharges(supabase, stats, errors);
      }

      if (type === 'all' || type === 'subscriptions') {
        await backfillSubscriptions(supabase, stats, errors);
      }

      // Fast path for the nightly MRR sync: subscriptions only, no per-page
      // sleep, and it self-heals the customer FK inline (upserts a minimal
      // customer row when a subscription references an uncached customer) so we
      // can skip the slow full-customers walk. Keeps the whole sync well under
      // the dispatcher's 290s budget. (Fixes the sync-stripe-cache timeout.)
      if (type === 'subscriptions-fast') {
        await backfillSubscriptionsFast(supabase, stats, errors);
      }

      if (type === 'all' || type === 'classify') {
        if (type === 'all' && errors.length > 0) {
          stats.classifications.errors++;
          errors.push('Classification skipped: upstream mirror backfill had errors');
        } else {
          await computeAllClassifications(supabase, stats, errors);
        }
      }
    }

    if (mode === 'classify') {
      // Only compute classifications from existing data
      await computeAllClassifications(supabase, stats, errors);
    }

    return NextResponse.json({
      success: errors.length === 0,
      mode,
      type,
      stats,
      errors: errors.slice(0, 10), // Limit errors shown
      totalErrors: errors.length,
    });
  } catch (error) {
    console.error('Backfill error:', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      stats,
      errors: errors.slice(0, 10),
    }, { status: 500 });
  }
}

async function checkTablesExist(supabase: any) {
  const tables = ['stripe_customers', 'stripe_charges', 'stripe_subscriptions', 'customer_classifications'];
  const missing: string[] = [];

  for (const table of tables) {
    // truncation-ok: scoped to ONE customer_id — measured 2026-08-23 at a max of 140 charges for
    // any single customer (stripe_charges is 1,448 rows total).
    const { error } = await supabase.from(table).select('*').limit(1);
    if (error?.code === 'PGRST205' || error?.message?.includes('does not exist')) {
      missing.push(table);
    }
  }

  return { allExist: missing.length === 0, missing };
}

async function countStripeCustomers(): Promise<number> {
  let count = 0;
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.CustomerListParams = { limit: 100 };
    if (startingAfter) params.starting_after = startingAfter;

    const customers = await getStripe().customers.list(params);
    count += customers.data.filter(c => c.livemode !== false).length;
    hasMore = customers.has_more;
    if (customers.data.length > 0) {
      startingAfter = customers.data[customers.data.length - 1].id;
    }
  }

  return count;
}

async function countStripeCharges(): Promise<number> {
  let count = 0;
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.ChargeListParams = { limit: 100 };
    if (startingAfter) params.starting_after = startingAfter;

    const charges = await getStripe().charges.list(params);
    count += charges.data.filter(c => c.livemode !== false && c.status === 'succeeded').length;
    hasMore = charges.has_more;
    if (charges.data.length > 0) {
      startingAfter = charges.data[charges.data.length - 1].id;
    }
  }

  return count;
}

async function countStripeSubscriptions(): Promise<number> {
  let count = 0;
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.SubscriptionListParams = { limit: 100, status: 'all' };
    if (startingAfter) params.starting_after = startingAfter;

    const subscriptions = await getStripe().subscriptions.list(params);
    count += subscriptions.data.filter(s => s.livemode !== false).length;
    hasMore = subscriptions.has_more;
    if (subscriptions.data.length > 0) {
      startingAfter = subscriptions.data[subscriptions.data.length - 1].id;
    }
  }

  return count;
}

async function backfillCustomers(supabase: any, stats: any, errors: string[]) {
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.CustomerListParams = { limit: BATCH_SIZE };
    if (startingAfter) params.starting_after = startingAfter;

    const customers = await getStripe().customers.list(params);

    for (const customer of customers.data) {
      // Skip test mode customers
      if (customer.livemode === false) continue;

      stats.customers.fetched++;

      const { error } = await supabase.from('stripe_customers').upsert({
        id: customer.id,
        email: customer.email || '',
        name: customer.name,
        phone: customer.phone,
        metadata: customer.metadata || {},
        created_at: new Date(customer.created * 1000).toISOString(),
        livemode: customer.livemode,
        deleted: customer.deleted || false,
      });

      if (error) {
        stats.customers.errors++;
        errors.push(`Customer ${customer.id}: ${error.message}`);
      } else {
        stats.customers.inserted++;
      }
    }

    hasMore = customers.has_more;
    if (customers.data.length > 0) {
      startingAfter = customers.data[customers.data.length - 1].id;
    }

    // Rate limiting
    if (hasMore) await sleep(DELAY_BETWEEN_BATCHES);
  }
}

async function backfillCharges(supabase: any, stats: any, errors: string[]) {
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.ChargeListParams = { limit: BATCH_SIZE };
    if (startingAfter) params.starting_after = startingAfter;

    const charges = await getStripe().charges.list(params);

    for (const charge of charges.data) {
      // Skip test mode and failed charges
      if (charge.livemode === false) continue;

      stats.charges.fetched++;
      const enrichedMetadata = await enrichChargeMetadata(charge);

      const { error } = await supabase.from('stripe_charges').upsert(chargeMirrorRow(charge, enrichedMetadata));

      if (error) {
        stats.charges.errors++;
        errors.push(`Charge ${charge.id}: ${error.message}`);
      } else {
        stats.charges.inserted++;
      }
    }

    hasMore = charges.has_more;
    if (charges.data.length > 0) {
      startingAfter = charges.data[charges.data.length - 1].id;
    }

    // Rate limiting
    if (hasMore) await sleep(DELAY_BETWEEN_BATCHES);
  }
}

async function backfillSubscriptions(supabase: any, stats: any, errors: string[]) {
  let hasMore = true;
  let startingAfter: string | undefined;

  while (hasMore) {
    const params: Stripe.SubscriptionListParams = { limit: BATCH_SIZE, status: 'all' };
    if (startingAfter) params.starting_after = startingAfter;

    const subscriptions = await getStripe().subscriptions.list(params);

    for (const subscription of subscriptions.data) {
      // Skip test mode
      if (subscription.livemode === false) continue;

      stats.subscriptions.fetched++;

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sub = subscription as any;
      const item = sub.items?.data?.[0];
      const plan = item?.plan;

      const { error } = await supabase.from('stripe_subscriptions').upsert({
        id: sub.id,
        customer_id: typeof sub.customer === 'string'
          ? sub.customer
          : sub.customer?.id,
        status: sub.status,
        current_period_start: sub.current_period_start
          ? new Date(sub.current_period_start * 1000).toISOString()
          : null,
        current_period_end: sub.current_period_end
          ? new Date(sub.current_period_end * 1000).toISOString()
          : null,
        cancel_at_period_end: sub.cancel_at_period_end,
        canceled_at: sub.canceled_at
          ? new Date(sub.canceled_at * 1000).toISOString()
          : null,
        ended_at: sub.ended_at
          ? new Date(sub.ended_at * 1000).toISOString()
          : null,
        trial_start: sub.trial_start
          ? new Date(sub.trial_start * 1000).toISOString()
          : null,
        trial_end: sub.trial_end
          ? new Date(sub.trial_end * 1000).toISOString()
          : null,
        metadata: sub.metadata || {},
        created_at: new Date(sub.created * 1000).toISOString(),
        livemode: sub.livemode,
        plan_id: plan?.id,
        plan_amount: plan?.amount,
        plan_interval: plan?.interval,
        plan_interval_count: plan?.interval_count ?? null,
      });

      if (error) {
        stats.subscriptions.errors++;
        errors.push(`Subscription ${subscription.id}: ${error.message}`);
      } else {
        stats.subscriptions.inserted++;
      }
    }

    hasMore = subscriptions.has_more;
    if (subscriptions.data.length > 0) {
      startingAfter = subscriptions.data[subscriptions.data.length - 1].id;
    }

    // Rate limiting
    if (hasMore) await sleep(DELAY_BETWEEN_BATCHES);
  }
}

/**
 * Subscriptions-only sync optimized for the nightly cron: no per-page sleep, and
 * it satisfies the customer FK inline so we don't need the slow full-customers
 * walk first. Expands `customer` on the list so the minimal customer upsert is
 * free (no extra API call). ~365 subs ≈ 4 pages → a few seconds.
 */
async function backfillSubscriptionsFast(supabase: any, stats: any, errors: string[]) {
  let hasMore = true;
  let startingAfter: string | undefined;
  // Collect all rows, then BULK upsert once at the end — ~365 sequential
  // per-row round-trips was the slow part (~100s); two batched upserts is
  // seconds. (Fixes the residual slowness in the timeout fix.)
  const fullCustomerRows = new Map<string, Record<string, unknown>>();
  const bareCustomerRows = new Map<string, Record<string, unknown>>();
  const invoiceEmailsForBare = new Map<string, { email: string; created: number }>();
  const subRows: Record<string, unknown>[] = [];

  while (hasMore) {
    const params: Stripe.SubscriptionListParams = {
      limit: BATCH_SIZE,
      status: 'all',
      expand: ['data.customer', 'data.latest_invoice'],
    };
    if (startingAfter) params.starting_after = startingAfter;

    const subscriptions = await getStripe().subscriptions.list(params);

    for (const subscription of subscriptions.data) {
      if (subscription.livemode === false) continue;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sub = subscription as any;
      const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;

      // Self-heal the FK: full customers refresh their row; deleted/bare customers only fill the FK
      // (ignoreDuplicates: true) so nightly sync never wipes a recovered email back to ''.
      if (customerId) {
        const isFull = typeof sub.customer === 'object' && sub.customer && !sub.customer.deleted;
        if (isFull) {
          fullCustomerRows.set(customerId, customerMirrorRow(sub.customer));
          bareCustomerRows.delete(customerId);
          invoiceEmailsForBare.delete(customerId);
        } else if (!fullCustomerRows.has(customerId)) {
          if (!bareCustomerRows.has(customerId)) {
            bareCustomerRows.set(customerId, customerMirrorRow(sub.customer));
          }
          const invObj = typeof sub.latest_invoice === 'object' && sub.latest_invoice ? sub.latest_invoice : null;
          const invEmail = normalizeRecoverableEmail(invObj ? invObj.customer_email : null);
          const invCreated = typeof invObj?.created === 'number'
            ? invObj.created
            : (typeof sub.created === 'number' ? sub.created : 0);
          if (invEmail) {
            const prev = invoiceEmailsForBare.get(customerId);
            if (!prev || invCreated > prev.created) {
              invoiceEmailsForBare.set(customerId, { email: invEmail, created: invCreated });
            }
          }
        }
      }

      stats.subscriptions.fetched++;
      const item = sub.items?.data?.[0];
      const plan = item?.plan;
      subRows.push({
        id: sub.id,
        customer_id: customerId,
        status: sub.status,
        current_period_start: sub.current_period_start ? new Date(sub.current_period_start * 1000).toISOString() : null,
        current_period_end: sub.current_period_end ? new Date(sub.current_period_end * 1000).toISOString() : null,
        cancel_at_period_end: sub.cancel_at_period_end,
        canceled_at: sub.canceled_at ? new Date(sub.canceled_at * 1000).toISOString() : null,
        ended_at: sub.ended_at ? new Date(sub.ended_at * 1000).toISOString() : null,
        trial_start: sub.trial_start ? new Date(sub.trial_start * 1000).toISOString() : null,
        trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
        metadata: sub.metadata || {},
        created_at: new Date(sub.created * 1000).toISOString(),
        livemode: sub.livemode,
        plan_id: plan?.id,
        plan_amount: plan?.amount,
        plan_interval: plan?.interval,
        plan_interval_count: plan?.interval_count ?? null,
      });
    }

    hasMore = subscriptions.has_more;
    if (subscriptions.data.length > 0) {
      startingAfter = subscriptions.data[subscriptions.data.length - 1].id;
    }
    // No sleep — Stripe allows 100 reads/s and we're doing ~4 pages.
  }

  // Customers FIRST (the FK), then subscriptions. Chunked so a big account still
  // sends reasonable payloads.
  const chunk = <T,>(arr: T[], n: number): T[][] => {
    const out: T[][] = [];
    for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
    return out;
  };
  for (const batch of chunk([...fullCustomerRows.values()], 500)) {
    const { error } = await supabase.from('stripe_customers').upsert(batch, { onConflict: 'id' });
    if (error) errors.push(`Customers (fk) batch: ${error.message}`);
  }
  for (const batch of chunk([...bareCustomerRows.values()], 500)) {
    const { error } = await supabase.from('stripe_customers').upsert(batch, { onConflict: 'id', ignoreDuplicates: true });
    if (error) errors.push(`Customers (bare fk) batch: ${error.message}`);
  }
  for (const batch of chunk(subRows, 500)) {
    const { error } = await supabase.from('stripe_subscriptions').upsert(batch, { onConflict: 'id' });
    if (error) {
      stats.subscriptions.errors += batch.length;
      errors.push(`Subscriptions batch: ${error.message}`);
    } else {
      stats.subscriptions.inserted += batch.length;
    }
  }
  // Record deleted-customer invoice emails in reporting-only metadata AFTER subscription rows have
  // landed so recovery round-trips can never starve the subscription refresh under a tight budget
  // and canonical stripe_customers.email stays blank for entitlement safety (#2526).
  for (const [custId, recovered] of invoiceEmailsForBare) {
    const recorded = await recordRecoveredContactEmail(supabase, custId, recovered.email, 'latest_invoice');
    if (recorded.error) errors.push(`Customer contact email recovery (${custId}): ${recorded.error}`);
  }
}

async function computeAllClassifications(supabase: any, stats: any, errors: string[]) {
  // Keyset-paginate all customers with email ordered by id so PostgREST's server row cap never
  // truncates and concurrent row deletions cannot shift offsets and silently skip customers.
  // Continue until an explicit empty page (never assume a short page is complete, because
  // PostgREST's max-rows cap can be smaller than PAGE) and guard cursor progress (#3127).
  const PAGE = 1000;
  const MAX_CUSTOMER_PAGES = 1000;
  const customers: Array<{ id: string; email: string }> = [];
  const seenCustomerIds = new Set<string>();
  let lastId: string | null = null;
  for (let pageNum = 0; ; pageNum++) {
    if (pageNum >= MAX_CUSTOMER_PAGES) {
      stats.classifications.errors++;
      errors.push(`Classification customers pagination exceeded ${MAX_CUSTOMER_PAGES} pages (after ${lastId ?? 'start'})`);
      return;
    }
    let q = supabase
      .from('stripe_customers')
      .select('id, email')
      .eq('livemode', true)
      .eq('deleted', false)
      .not('email', 'is', null)
      .not('email', 'eq', '')
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);

    const { data: page, error: customersErr } = await q;

    if (customersErr || !page) {
      stats.classifications.errors++;
      errors.push(`Classification customers read (after ${lastId ?? 'start'}): ${customersErr?.message ?? 'null data'}`);
      return;
    }
    if (page.length === 0) break;

    const nextLastId = page[page.length - 1]?.id;
    if (
      typeof nextLastId !== 'string' ||
      !nextLastId ||
      nextLastId === lastId ||
      seenCustomerIds.has(nextLastId)
    ) {
      stats.classifications.errors++;
      errors.push(`Classification customers pagination cursor did not advance (after ${lastId ?? 'start'})`);
      return;
    }
    for (const row of page) {
      if (typeof row?.id !== 'string' || !row.id || seenCustomerIds.has(row.id)) {
        stats.classifications.errors++;
        errors.push(`Classification customers pagination returned duplicate or invalid id (after ${lastId ?? 'start'})`);
        return;
      }
      seenCustomerIds.add(row.id);
      customers.push(row);
    }
    lastId = nextLastId;
  }

  // Group by normalized email because customer_classifications is keyed by lowercased email.
  // If an email has multiple Stripe customer IDs, we aggregate all of their charges/subscriptions
  // together and skip the ENTIRE email if ANY customer ID's read fails — preventing an empty
  // duplicate customer ID from overwriting a paid customer's classification with $0 / none.
  const byEmail = new Map<string, string[]>();
  for (const customer of customers) {
    const email = customer.email.trim().toLowerCase();
    if (!email) continue;
    const ids = byEmail.get(email);
    if (ids) ids.push(customer.id);
    else byEmail.set(email, [customer.id]);
  }

  for (const [email, customerIds] of byEmail.entries()) {
    try {
      stats.classifications.computed++;

      const allCharges: any[] = [];
      const allSubscriptions: any[] = [];
      let primaryCustomerId = customerIds[0];
      let primaryHasLiveSub = false;
      let readFailed = false;

      for (const customerId of customerIds) {
        // Get charges — never coerce a failed/null read to [] (unknown is never zero; doing so
        // would overwrite a paying customer's classification with $0 spend and briefings_access='none').
        const { data: charges, error: chargesErr } = await supabase
          .from('stripe_charges')
          // truncation-ok: scoped to ONE customer_id — measured 2026-08-23 at a max of 140 charges for
          // any single customer (stripe_charges is 1,448 rows total).
          .select('*')
          .eq('customer_id', customerId)
          .eq('livemode', true)
          .order('created_at', { ascending: false });

        if (chargesErr || !charges) {
          stats.classifications.errors++;
          errors.push(`Classification ${email} (${customerId}): charges read failed (${chargesErr?.message ?? 'null data'})`);
          readFailed = true;
          break;
        }

        // Get subscriptions — preserve existing classification on read failure.
        const { data: subscriptions, error: subsErr } = await supabase
          .from('stripe_subscriptions')
          // truncation-ok: scoped to ONE customer_id — stripe_subscriptions is 406 rows total.
          .select('*')
          .eq('customer_id', customerId)
          .eq('livemode', true);

        if (subsErr || !subscriptions) {
          stats.classifications.errors++;
          errors.push(`Classification ${email} (${customerId}): subscriptions read failed (${subsErr?.message ?? 'null data'})`);
          readFailed = true;
          break;
        }

        const hasLiveSub = subscriptions.some((s: any) => s.status === 'active' || s.status === 'trialing');
        if (hasLiveSub && !primaryHasLiveSub) {
          primaryCustomerId = customerId;
          primaryHasLiveSub = true;
        } else if (
          !primaryHasLiveSub &&
          (charges.length > 0 || subscriptions.length > 0) &&
          allCharges.length === 0 &&
          allSubscriptions.length === 0
        ) {
          primaryCustomerId = customerId;
        }
        allCharges.push(...charges);
        allSubscriptions.push(...subscriptions);
      }

      if (readFailed) continue;

      // Sort merged charges descending by created_at so first_charge_at/last_charge_at remain accurate.
      allCharges.sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));

      // Compute classification
      const classification = classifyCustomer(allCharges, allSubscriptions);
      // A live (active or trialing) subscription earns 'subscription' until its period ends, whatever its price.
      const stamped = applyLiveSubscriptionStamp(classification, allSubscriptions);
      classification.briefingsAccess = stamped.briefingsAccess;
      classification.briefingsExpiry = stamped.briefingsExpiry;

      // Calculate stats
      const validCharges = allCharges.filter((c: any) =>
        c.status === 'succeeded' && c.amount > c.amount_refunded
      );
      const totalSpend = validCharges.reduce((sum: number, c: any) =>
        sum + c.amount - c.amount_refunded, 0
      );

      const activeSubscriptions = allSubscriptions.filter((s: any) =>
        s.status === 'active' || s.status === 'trialing'
      );

      const { error } = await supabase.from('customer_classifications').upsert({
        email,
        customer_id: primaryCustomerId,
        classification: classification.type,
        briefings_access: classification.briefingsAccess,
        briefings_expiry: classification.briefingsExpiry,
        bundle_tier: classification.bundleTier,
        total_spend: totalSpend,
        charge_count: validCharges.length,
        first_charge_at: validCharges[validCharges.length - 1]?.created_at,
        last_charge_at: validCharges[0]?.created_at,
        has_active_subscription: activeSubscriptions.length > 0,
        subscription_type: classification.subscriptionType,
        products_purchased: extractProductNames(allCharges),
        classified_at: new Date().toISOString(),
        classification_version: 2,
      });

      if (error) {
        stats.classifications.errors++;
        errors.push(`Classification ${email}: ${error.message}`);
      } else {
        stats.classifications.inserted++;
      }
    } catch (err) {
      stats.classifications.errors++;
      errors.push(`Classification ${email}: ${err instanceof Error ? err.message : 'Unknown'}`);
    }
  }
}

function classifyCustomer(charges: any[], subscriptions: any[]) {
  const result = {
    type: 'standalone' as string,
    briefingsAccess: 'none' as string,
    briefingsExpiry: null as string | null,
    bundleTier: null as string | null,
    subscriptionType: null as string | null,
  };

  const validCharges = charges.filter(c =>
    c.status === 'succeeded' &&
    c.amount > c.amount_refunded &&
    c.livemode === true
  );

  // Check for Inner Circle ($1500 recurring)
  const innerCircleCharges = validCharges.filter(c => {
    const amount = c.amount;
    const desc = (c.description || '').toLowerCase();
    const hasInvoice = !!c.invoice_id;
    return amount >= 149700 && amount <= 150300 &&
           hasInvoice &&
           (desc.includes('subscription') || desc.includes('inner circle'));
  });

  if (innerCircleCharges.length > 0) {
    const hasActiveInnerCircle = subscriptions.some(s =>
      (s.status === 'active' || s.status === 'trialing') &&
      s.plan_amount >= 149700 && s.plan_amount <= 150300
    );

    if (hasActiveInnerCircle) {
      result.type = 'inner_circle_active';
      result.briefingsAccess = 'lifetime';
      result.subscriptionType = 'inner_circle';
      return result;
    } else {
      result.type = 'inner_circle_churned';
      result.briefingsAccess = 'lifetime';
      result.subscriptionType = 'inner_circle';
      return result;
    }
  }

  // Check for Ultimate Bundle ($1497 one-time)
  const ultimateCharges = validCharges.filter(c => {
    const amount = c.amount;
    const noInvoice = !c.invoice_id;
    return amount >= 149600 && amount <= 149800 && noInvoice;
  });

  if (ultimateCharges.length > 0) {
    result.type = 'ultimate_giant';
    result.briefingsAccess = 'lifetime';
    result.bundleTier = 'Ultimate Bundle';
    return result;
  }

  const isLiveSub = (s: any) => s.status === 'active' || s.status === 'trialing';
  const isProMemberSub = (s: any) =>
    s.plan_amount >= 5100 && s.plan_amount <= 5300 && s.plan_interval === 'month';
  const isMiSub = (s: any) =>
    s.plan_amount >= 4800 && s.plan_amount <= 5000 && s.plan_interval === 'month';
  const hasLiveProMember = subscriptions.some((s) => isLiveSub(s) && isProMemberSub(s));
  const hasLiveMi = subscriptions.some((s) => isLiveSub(s) && isMiSub(s));

  // Check for Pro Giant Bundle ($997)
  const proGiantCharges = validCharges.filter(c => {
    const amount = c.amount;
    return amount >= 99600 && amount <= 99800;
  });

  if (proGiantCharges.length > 0) {
    const purchaseDate = new Date(proGiantCharges[0].created_at);
    purchaseDate.setFullYear(purchaseDate.getFullYear() + 1);
    const bundleStillActive = Number.isFinite(purchaseDate.getTime()) && purchaseDate.getTime() >= Date.now();
    // An expired 1-year Pro Giant bundle on an earlier ID must never override a live subscription.
    if (bundleStillActive || (!hasLiveProMember && !hasLiveMi)) {
      result.type = 'pro_giant';
      result.briefingsAccess = '1_year';
      result.bundleTier = 'Pro Giant Bundle';
      result.briefingsExpiry = purchaseDate.toISOString();
      return result;
    }
  }

  // Prefer live (active/trialing) subscriptions before churned matches so a canceled subscription
  // on an earlier duplicate Stripe customer ID never overrides an active subscription on a later ID.
  if (hasLiveProMember) {
    result.type = 'pro_member_active';
    result.briefingsAccess = 'subscription';
    result.subscriptionType = 'pro_member';
    return result;
  }

  if (hasLiveMi) {
    result.type = 'mi_subscription';
    result.briefingsAccess = 'subscription';
    result.subscriptionType = 'mi';
    return result;
  }

  // No live Pro Member or MI subscription — fall back to churned matches
  if (subscriptions.some(isProMemberSub)) {
    result.type = 'pro_member_churned';
    result.briefingsAccess = 'none';
    result.subscriptionType = 'pro_member';
    return result;
  }

  if (subscriptions.some(isMiSub)) {
    return result;
  }

  // Check for Starter Bundle ($297)
  const starterCharges = validCharges.filter(c => {
    const amount = c.amount;
    return amount >= 29600 && amount <= 29800;
  });

  if (starterCharges.length > 0) {
    result.type = 'starter';
    result.bundleTier = 'Starter Bundle';
    result.briefingsAccess = 'none';
    return result;
  }

  if (validCharges.length > 0) {
    result.type = 'standalone';
  } else {
    result.type = 'free';
  }

  return result;
}

function extractProductNames(charges: any[]): string[] {
  const products = new Set<string>();

  for (const charge of charges) {
    const desc = charge.description || '';
    if (desc.toLowerCase().includes('ultimate')) products.add('Ultimate Bundle');
    if (desc.toLowerCase().includes('pro giant')) products.add('Pro Giant Bundle');
    if (desc.toLowerCase().includes('starter')) products.add('Starter Bundle');
    if (desc.toLowerCase().includes('inner circle')) products.add('Inner Circle');
    if (desc.toLowerCase().includes('market intelligence') || desc.toLowerCase().includes('market assassin')) {
      products.add('Market Intelligence');
    }
    if (desc.toLowerCase().includes('content generator')) products.add('Content Generator');
    if (desc.toLowerCase().includes('contractor database')) products.add('Contractor Database');
    if (desc.toLowerCase().includes('recompete')) products.add('Recompete Tracker');
  }

  return Array.from(products);
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}
