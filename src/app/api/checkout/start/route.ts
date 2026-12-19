/**
 * GET /api/checkout/start?plan=<pro-monthly|pro-annual|team-monthly|team-annual>
 *
 * Instrumented entry point for the plain 14-day trial links on /pricing (hero, Pro card, Team
 * card, comparison table). Records checkout_started (fire-and-forget, never blocks or breaks the
 * redirect), then 302s to the existing Stripe payment link for that plan.
 *
 * Only allow-listed plan keys resolve (TRIAL_PLAN_LINKS): the destination is never read from the
 * query, so this is not an open redirect. Any other query params (prefilled_email,
 * client_reference_id, utm_*) are passed through to the payment link unchanged.
 */
import { NextRequest, NextResponse } from 'next/server';
import { TRIAL_PLAN_LINKS, type TrialPlanKey } from '@/components/public-site/pricing/app-plan-links';
import { scheduleCheckoutStarted } from '@/lib/signup-events';

export const dynamic = 'force-dynamic';

const isPlanKey = (v: string | null): v is TrialPlanKey =>
  !!v && Object.prototype.hasOwnProperty.call(TRIAL_PLAN_LINKS, v);

export async function GET(req: NextRequest) {
  const plan = req.nextUrl.searchParams.get('plan');
  if (!isPlanKey(plan)) return NextResponse.redirect(new URL('/pricing', req.url), 302);

  const dest = new URL(TRIAL_PLAN_LINKS[plan]);
  req.nextUrl.searchParams.forEach((value, key) => {
    if (key !== 'plan') dest.searchParams.append(key, value);
  });

  const [product, billing] = plan.split('-') as ['pro' | 'team', 'monthly' | 'annual'];
  try {
    scheduleCheckoutStarted(`mindy-${product}-${billing === 'annual' ? 'year' : 'month'}`, 'pricing_trial_link', {
      plan,
      billing,
      tier: `${product === 'pro' ? 'briefings' : 'team'}_${billing}`,
    });
  } catch (e) {
    console.error('[checkout:start] checkout_started logging failed; redirecting anyway:', e);
  }
  return NextResponse.redirect(dest.toString(), 302);
}
