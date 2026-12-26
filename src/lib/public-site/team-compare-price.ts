/**
 * The Team price on the /compare pages. The number comes from the billing seat plan and the page
 * switch is the one /pricing uses, so a comparison page cannot disagree with /pricing.
 */
import { teamSeatPlan } from '@/lib/billing/team-seat-plans';
import { isTeamSeatPricingEnabled } from '@/lib/public-site/team-seat-pricing';

export function teamComparePrice(): { usd: number; text: string } {
  if (!isTeamSeatPricingEnabled()) return { usd: 499, text: 'Team $499/mo' };
  const usd = teamSeatPlan(2)!.monthlyUsd;
  return { usd, text: `Team from $${usd}/mo for 2 users` };
}
