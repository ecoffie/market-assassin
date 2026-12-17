/**
 * Mindy app plan checkout links (14-day free trial) — created in Stripe 2026-11-12. Each link
 * carries metadata.tier so the webhook grants the right plan on a $0 trial checkout.
 * Env vars override. Shared by /pricing (SimplePricing) and the unified surface.
 */
export const PRO_TRIAL_MONTHLY = process.env.NEXT_PUBLIC_PRO_TRIAL_CHECKOUT_MONTHLY || 'https://buy.stripe.com/7sYcN64Au4QWcFv70QfnO18';
export const PRO_TRIAL_ANNUAL = process.env.NEXT_PUBLIC_PRO_TRIAL_CHECKOUT_ANNUAL || 'https://buy.stripe.com/fZudRaff82IO48Z5WMfnO19';
export const TEAM_TRIAL_MONTHLY = process.env.NEXT_PUBLIC_TEAM_TRIAL_CHECKOUT_MONTHLY || 'https://buy.stripe.com/eVq28s8QK3MS34VdpefnO1a';
export const TEAM_TRIAL_ANNUAL = process.env.NEXT_PUBLIC_TEAM_TRIAL_CHECKOUT_ANNUAL || 'https://buy.stripe.com/3cI9AU2sm5V020R2KAfnO1b';

export const PRO_MONTHLY_USD = 149;
export const PRO_ANNUAL_USD = 1490;          // $124.17/mo, 17% off
export const TEAM_MONTHLY_USD = 499;
export const TEAM_ANNUAL_USD = 4027;         // $335.58/mo, 33% off
export const TEAM_ANNUAL_PER_MONTH = 335.58;
export const SALES_URL = '/contact-sales';

/** Percent off monthly-billed-for-a-year, rounded. */
export const pctOff = (annual: number, monthly: number) => Math.round((1 - annual / (monthly * 12)) * 100);

/**
 * The four plain trial links, by an allow-listed plan key. /pricing CTAs go through
 * GET /api/checkout/start?plan=<key> (logs checkout_started, then 302s here) instead of linking
 * to Stripe directly, so every trial initiation is counted. Only these keys resolve: the route
 * never redirects to a URL taken from the query.
 */
export const TRIAL_PLAN_LINKS = {
  'pro-monthly': PRO_TRIAL_MONTHLY,
  'pro-annual': PRO_TRIAL_ANNUAL,
  'team-monthly': TEAM_TRIAL_MONTHLY,
  'team-annual': TEAM_TRIAL_ANNUAL,
} as const;
export type TrialPlanKey = keyof typeof TRIAL_PLAN_LINKS;
export const TRIAL_START_PATH = '/api/checkout/start';
export const trialStartHref = (plan: TrialPlanKey) => `${TRIAL_START_PATH}?plan=${plan}`;
