/**
 * POST /api/app/billing/pro-addon-checkout  { email, addon: entry|mid|growth, billing: monthly|annual }
 *
 * Creates the standalone Stripe Checkout Session for a Pro credit add-on bought inside the app.
 * Ownership of the add-on is re-checked HERE, at purchase time, from Stripe (not from whatever the
 * Billing tab loaded earlier), so a stale or second tab cannot sell the same add-on twice.
 * Logic and every refusal: src/lib/billing/pro-addon-checkout.ts.
 *
 *   200 { success, url }                      → send the browser to Stripe
 *   409 { code: 'addon_already_active' }      → already owned; repeating the call changes nothing
 *   503 { code: 'ownership_unverified' | 'checkout_unavailable' } → refused, nothing was created
 *
 * Auth: the standard /app verifyUserOwnsEmail gate.
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getStripe } from '@/lib/stripe';
import { getLinkedEmails } from '@/lib/mindy/linked-emails';
import { addonById } from '@/lib/billing/pro-credit-addons';
import { createProAddonCheckout } from '@/lib/billing/pro-addon-checkout';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(request: NextRequest) {
  let body: { email?: unknown; addon?: unknown; billing?: unknown } = {};
  try { body = await request.json(); } catch { /* empty body → validation below */ }

  const email = String(body.email || '').trim().toLowerCase();
  if (!email) return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated || !auth.email) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }

  const addon = addonById(typeof body.addon === 'string' ? body.addon : null);
  if (!addon || (body.billing !== 'monthly' && body.billing !== 'annual')) {
    return NextResponse.json({ success: false, error: 'Unknown add-on or billing period' }, { status: 400 });
  }
  if (!process.env.STRIPE_SECRET_KEY) {
    return NextResponse.json({ success: false, code: 'checkout_unavailable', error: 'Billing is not configured' }, { status: 503, headers: NO_STORE });
  }

  let emails: string[];
  try {
    emails = await getLinkedEmails(auth.email, { requireComplete: true });
  } catch (e) {
    console.error('[billing/pro-addon-checkout] linked email lookup failed; refusing checkout:', e);
    emails = [];
  }
  if (!Array.isArray(emails) || emails.length === 0) {
    return NextResponse.json(
      { success: false, code: 'ownership_unverified', error: 'We could not confirm your current add-ons. Reload Billing and try again.' },
      { status: 503, headers: NO_STORE },
    );
  }

  const result = await createProAddonCheckout(getStripe(), {
    callerEmail: auth.email,
    emails,
    addon,
    annual: body.billing === 'annual',
  });
  if (!result.ok) {
    return NextResponse.json({ success: false, code: result.code, error: result.message }, { status: result.httpStatus, headers: NO_STORE });
  }
  return NextResponse.json({ success: true, url: result.url }, { headers: NO_STORE });
}
