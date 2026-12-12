/**
 * /api/app/billing/subscriptions  (GET)
 *
 * The signed-in user's plan (Free / Pro / Team / Enterprise, however it was granted) plus
 * every live Stripe subscription they hold across their linked emails: Mindy Pro/Team and
 * MCP credit plans alike. Read-only; cancel/change goes through ./portal (billedTo picks the
 * customer). Auth: standard /app verifyUserOwnsEmail gate.
 *
 * `monthlyMcpCredits` ('included' | 'not_included' | 'unknown' | null) is set for a Pro plan
 * only, so the card can say plainly when Pro access (e.g. a beta-preview grant) carries no
 * recurring MCP allowance. Derived from what the grant paths wrote; display only.
 * See src/lib/mcp/recurring-credit-status.ts.
 *
 * `teamPool` is set when the person's MCP calls bill a Team pool (src/lib/mcp/credit-account.ts):
 * seats, the configured monthly allowance, this month's allowance as actually granted (a Mindy Day
 * doubled month reads as its real amount) and the pool balance. A Team seat's allowance lives in
 * the POOL, never in a personal `pro:<email>:<month>` claim — so before this, a Team-seat buyer
 * whose access_team flag was missing read as "Pro · Monthly MCP credits: not included".
 */
import { NextRequest, NextResponse } from 'next/server';
import { verifyUserOwnsEmail } from '@/lib/api-auth';
import { getStripe } from '@/lib/stripe';
import { getLinkedEmails } from '@/lib/mindy/linked-emails';
import { listLiveSubscriptions } from '@/lib/billing/subscription-list';
import { resolvePlan, planLabelFor } from '@/lib/access/current-plan';
import { recurringMonthlyCreditStatus, type RecurringCreditStatus } from '@/lib/mcp/recurring-credit-status';
import { teamPoolSummaryFor } from '@/lib/mcp/credit-account';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const email = String(request.nextUrl.searchParams.get('email') || '').trim().toLowerCase();
  if (!email) return NextResponse.json({ success: false, error: 'Email is required' }, { status: 400 });

  const auth = await verifyUserOwnsEmail(request, email);
  if (!auth.authenticated) {
    return NextResponse.json({ success: false, error: auth.error || 'Unauthorized' }, { status: 401 });
  }
  const userEmail = auth.email!;

  // Plan and subscriptions are read independently: a Stripe outage must not hide the plan,
  // and an unknown subscription list is reported as unknown (null), never as "none".
  // teamPoolSummaryFor never throws (an unknown pool is null).
  const teamPoolPromise = teamPoolSummaryFor(userEmail);
  const [planResult, subsResult] = await Promise.allSettled([
    resolvePlan(userEmail),
    (async () => {
      if (!process.env.STRIPE_SECRET_KEY) return null;
      return listLiveSubscriptions(getStripe(), await getLinkedEmails(userEmail, { requireComplete: true }));
    })(),
  ]);

  if (planResult.status === 'rejected') console.error('[billing/subscriptions] plan lookup failed:', planResult.reason);
  if (subsResult.status === 'rejected') console.error('[billing/subscriptions] stripe lookup failed:', subsResult.reason);

  const plan = planResult.status === 'fulfilled' ? planResult.value : null;
  const teamPool = await teamPoolPromise;
  let monthlyMcpCredits: RecurringCreditStatus | null = null;
  if (teamPool) monthlyMcpCredits = teamPool.thisMonthCredits ? 'included' : 'unknown';
  // tier-display-ok: the "not included" note is shown for the Pro plan label only.
  else if (plan === 'pro') monthlyMcpCredits = await recurringMonthlyCreditStatus(userEmail);
  return NextResponse.json({
    success: true,
    email: userEmail,
    plan,
    planLabel: plan ? planLabelFor(plan, teamPool?.seats ?? null) : null,
    teamPool,
    subscriptions: subsResult.status === 'fulfilled' ? subsResult.value : null,
    monthlyMcpCredits,
  });
}

