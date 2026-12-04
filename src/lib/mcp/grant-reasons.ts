/**
 * Classification of every credit-GRANT reason for the ChatGPT auto-recharge attribution
 * window (owner decision 2026-10-03).
 *
 * The AUTHORITATIVE allowlist is the SQL function `mcp_grant_resets_chatgpt_window()`
 * (supabase/migrations/20261003_mcp_autorecharge_chatgpt_attribution.sql) — every personal
 * grant path consults it in the same transaction as the grant. This file mirrors it so
 * tests can prove (a) the SQL list equals CHATGPT_WINDOW_RESET_REASONS, (b) every reason
 * the code can produce is classified here (grant-reasons.unit.test.ts scans the source),
 * and (c) any reason NOT in the SQL list — including an unknown one — does not reset.
 *
 * RESET = an independent funding event: new customer entitlement the customer paid for,
 * directly or by subscription. It starts a new window (S := 0).
 * NO RESET = everything else. Unknown/new reasons default to NO RESET.
 *
 * Runtime code does NOT read this file; changing a classification means changing the SQL
 * allowlist (a new migration) AND this mirror — the equality test fails otherwise.
 */

export type GrantWindowClass = 'reset' | 'no_reset' | 'needs_owner';

export interface GrantReasonEntry {
  class: GrantWindowClass;
  why: string;
  /** Where it comes from today ('historical' = in the prod ledger, no current code path). */
  source: string;
}

export const GRANT_REASONS: Record<string, GrantReasonEntry> = {
  // ---- RESET: independent funding events ------------------------------------------
  auto_recharge: { class: 'reset', why: 'successful off-session auto-recharge: the customer\'s card was charged', source: 'autorecharge.ts maybeAutoRecharge + stripe-webhook backstop (same PaymentIntent key)' },
  stripe_topup: { class: 'reset', why: 'customer-paid manual top-up', source: 'stripe-topup.ts handleMcpCreditTopup' },
  pro_monthly: { class: 'reset', why: 'Pro monthly allowance to a personal balance (subscription entitlement)', source: 'cron/grant-mcp-pro-credits (applyCreditOnce mode)' },
  app_tier_pro: { class: 'reset', why: 'Pro subscription invoice: monthly allowance (renewal credit grant)', source: 'app-tier-subscription.ts handleAppTierSubscriptionInvoice' },
  app_tier_team: { class: 'reset', why: 'Team subscription invoice, legacy PERSONAL grant when no pool exists (renewal credit grant)', source: 'app-tier-subscription.ts handleAppTierSubscriptionInvoice' },
  mcp_sub_monthly: { class: 'reset', why: 'MCP subscription renewal credit grant (monthly)', source: 'stripe-subscription.ts' },
  mcp_sub_annual: { class: 'reset', why: 'MCP subscription renewal credit grant (annual)', source: 'stripe-subscription.ts' },

  // ---- NO RESET ---------------------------------------------------------------------
  comp_monthly: { class: 'no_reset', why: 'complimentary monthly allowance (internal team, advocates): no customer payment behind it (owner 2026-10-03)', source: 'cron/grant-mcp-pro-credits (comp groups)' },
  sponsor_monthly: { class: 'no_reset', why: 'sponsored top-up with no recorded payment: the only entitlement (Encore Funding, 2026-09-15) is an owner-approved arrangement; no Stripe customer exists for the sponsor contact or the beneficiary, so it is not a paid funding event. Reclassify only when the sponsorship carries a recorded payment', source: 'cron/grant-mcp-pro-credits → mcp_topup_to_ceiling' },
  pro_monthly_supplement: { class: 'no_reset', why: 'one-time 250 -> 1,500 transition write (scripts/pro-supplement-2026-09.mts, 2026-09-08): not a renewal, and its audience was every Sept pro_monthly 250 recipient, which included comp advocates (5 of 40). Never produced again', source: 'scripts/pro-supplement-2026-09.mts (historical, one run)' },
  signup_grant: { class: 'no_reset', why: 'free signup/welcome credits (promotional)', source: 'mcp_grant_signup_credits (fixed reason)' },
  event_bonus: { class: 'no_reset', why: 'live-event bonus credits (promotional, one per Mindy account per event; registration not required since 2026-11-28)', source: 'api/events/lazy-contractors-blueprint/claim' },
  trial_upgrade_bonus: { class: 'no_reset', why: 'one-time promotional bonus (500) for ending a Pro/Team trial early. It rides on a real payment, but the payment buys the subscription, not these credits: the bonus is a free promo like event_bonus/referral. The trial-ending invoice (billing_reason subscription_update) grants no app_tier allowance, so this upgrade does not open a new window; the next renewal invoice (app_tier_pro/team) does. Promo credit must never make a card charge on ChatGPT-attributed spend look eligible (owner 2026-11-13)', source: 'trial-upgrade-bonus.ts handleTrialUpgradeBonusInvoice (stripe-webhook invoice.paid)' },
  trial_credits: { class: 'no_reset', why: 'one-time 500 credits when a Pro/Team card trial starts (owner 2026-11-18), once per person. No payment has happened yet, so it is promotional like signup_grant and must never make a card charge on ChatGPT-attributed spend look eligible', source: 'trial-credits.ts grantTrialCredits (stripe-webhook checkout.session.completed)' },
  upgrade_bonus: { class: 'no_reset', why: 'one-time promotional 1,000 credits on a person\'s FIRST paid Pro/Team payment (owner 2026-11-18; replaces the per-subscription +500 trial_upgrade_bonus). It rides on a real payment, but the payment buys the subscription, not these credits, so it is a promo like event_bonus/referral and must never make a card charge on ChatGPT-attributed spend look eligible', source: 'trial-upgrade-bonus.ts handleTrialUpgradeBonusInvoice (stripe-webhook invoice.paid)' },
  streak_reward: { class: 'no_reset', why: 'login-streak reward (+25 every 7 days in a row, +100 every 30, owner 2026-11-19), once per person per day: promotional, no payment behind it', source: 'streaks/checkin.ts checkInStreak (POST /api/app/streak)' },
  referral: { class: 'no_reset', why: 'referral bonus (promotional)', source: 'referrals.ts' },
  admin_grant: { class: 'no_reset', why: 'admin/debug grant', source: 'api/admin/mcp-credits, acceptance scripts' },
  comp_reset: { class: 'no_reset', why: 'comp account reset (correction)', source: 'scripts/reset-comp-credits.ts' },
  comp_grant: { class: 'no_reset', why: 'complimentary credit (promotional)', source: 'historical (prod ledger only)' },
  courtesy_credit_restore_first_session: { class: 'no_reset', why: 'courtesy restore (refund/correction)', source: 'historical (prod ledger only)' },
  member_credit_reset: { class: 'no_reset', why: 'member balance reset (correction)', source: 'historical (prod ledger only)' },
  alert_exhausted: { class: 'no_reset', why: 'internal idempotency marker seen in mcp_credit_topups, not a customer funding event', source: 'historical (mcp_credit_topups only)' },
  pool_monthly: { class: 'no_reset', why: 'POOL grant: never touches a personal balance or S', source: 'mcp_replenish_pool' },
  pool_migration_in: { class: 'no_reset', why: 'pool transfer: credits a POOL, never a personal balance', source: 'mcp_transfer_personal_to_pool' },
};

/** Must equal the SQL ARRAY in mcp_grant_resets_chatgpt_window() (test-asserted). */
export const CHATGPT_WINDOW_RESET_REASONS: readonly string[] = Object.entries(GRANT_REASONS)
  .filter(([, e]) => e.class === 'reset')
  .map(([r]) => r)
  .sort();
