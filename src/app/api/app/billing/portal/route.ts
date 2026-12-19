/**
 * /api/app/billing/portal  (POST)
 *
 * Creates a Stripe Billing Portal session and returns its URL. The hosted
 * portal lets the user change plan, cancel, update their card, and download
 * invoices / view payment history — all PCI-handled by Stripe, no card data or
 * subscription-mutation code on our side.
 *
 * The Settings → Billing "Manage Billing" button POSTs here, then redirects the
 * browser to session.url. On exit Stripe returns the user to `return_url`.
 *
 * Requires the Billing Portal to be configured once in the Stripe dashboard
 * (Settings → Billing → Customer portal). If it isn't, Stripe throws and we
 * surface a clear error.
 *
 * Auth: standard /app verifyUserOwnsEmail gate.
 */
import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { resolvePreferredLinkedCustomer } from '@/lib/stripe/resolve-customer';
import { getLinkedEmails } from '@/lib/mindy/linked-emails';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function getStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  return new Stripe(key, { apiVersion: '2025-01-27.acacia' as Stripe.LatestApiVersion });
}

export async function POST(request: NextRequest) {
  let body: { email?: string; returnUrl?: string; billedTo?: string; subscriptionId?: string } = {};
  try { body = await request.json(); } catch { /* empty body ok */ }

  const email = String(body.email || request.nextUrl.searchParams.get('email') || '')
    .trim().toLowerCase();
  if (!email) {
    return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });
  }

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  const userEmail = auth.email!;

  const stripe = getStripe();
  if (!stripe) {
    return NextResponse.json({ success: false, error: 'Billing is not configured' }, { status: 503 });
  }

  // Where Stripe sends the user when they close the portal. Default to the
  // app's settings surface on the requesting origin.
  const origin = request.headers.get('origin') || request.nextUrl.origin;
  const returnUrl = body.returnUrl || `${origin}/app`;

  try {
    // Duplicate-safe resolution — see resolve-customer.ts. With `limit: 1` this opened the
    // billing portal on whichever record Stripe returned first, so a subscriber with two
    // customer records could land in a portal showing no plan and no way to manage it.
    //
    // Also fans out over LINKED emails so the portal opens the customer that actually HOLDS
    // the subscription. Without this, a user who bought under another address (normal
    // behaviour per Eric, 2026-07-29) opened a portal scoped to the wrong customer and had no
    // cancel button — exactly Alisha Martin's case. Signed-in address is tried FIRST.
    const linked = (await getLinkedEmails(userEmail)).map((e) => e.trim().toLowerCase());
    // "Your subscriptions" lists each plan with the email it is billed to; Manage on that row
    // opens the portal on THAT customer. Only an address already linked to this user is honoured;
    // any explicit foreign billedTo is rejected (403) rather than silently falling back (#2228).
    const billedTo = String(body.billedTo || '').trim().toLowerCase();
    if (billedTo && !linked.includes(billedTo)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: billedTo address is not linked to this account' },
        { status: 403 }
      );
    }
    // A named subscription (the past-due banner) opens the portal on the customer that OWNS it: several Stripe
    // customers can share one address, and the preferred one may not hold the flagged plan. Its customer's email
    // must be linked to this user, the same ownership rule as billedTo.
    const subscriptionId = String(body.subscriptionId || '').trim();
    let customer: { id: string } | null = null;
    if (subscriptionId) {
      if (!/^sub_[A-Za-z0-9]{6,64}$/.test(subscriptionId)) {
        return NextResponse.json({ success: false, error: 'Invalid subscriptionId' }, { status: 400 });
      }
      const sub = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] });
      const owner = sub.customer as Stripe.Customer | Stripe.DeletedCustomer;
      const ownerEmail = 'deleted' in owner && owner.deleted ? '' : ((owner as Stripe.Customer).email || '').trim().toLowerCase();
      if (!ownerEmail || !linked.includes(ownerEmail)) {
        return NextResponse.json(
          { success: false, error: 'Forbidden: that subscription is not billed to an address linked to this account' },
          { status: 403 }
        );
      }
      customer = { id: owner.id };
    } else {
      const candidates = billedTo ? [billedTo] : linked;
      customer = (await resolvePreferredLinkedCustomer(stripe, candidates)).customer;
    }
    if (!customer) {
      return NextResponse.json(
        { success: false, error: 'No billing account found for this email. If you just subscribed, give it a minute and retry.' },
        { status: 404 }
      );
    }

    const session = await stripe.billingPortal.sessions.create({
      customer: customer.id,
      return_url: returnUrl,
    });

    return NextResponse.json({ success: true, url: session.url });
  } catch (err) {
    // Most common cause: the Customer Portal hasn't been configured in the
    // Stripe dashboard yet. Surface that clearly.
    const message = err instanceof Error ? err.message : 'Could not open billing portal';
    console.error('[app/billing/portal] failed:', message);
    const isConfigError = /configuration|portal/i.test(message);
    return NextResponse.json(
      {
        success: false,
        error: isConfigError
          ? 'Billing portal is not configured yet. (Stripe → Settings → Billing → Customer portal.)'
          : 'Could not open billing portal',
      },
      { status: 500 }
    );
  }
}
