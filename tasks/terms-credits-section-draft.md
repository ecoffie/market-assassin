# DRAFT: Credits section for getmindy.ai/terms

Status: draft for Eric's review (2026-10-24). Not published.
Placement: new Section 5 "Mindy Credits", after Section 4 "Subscriptions" (renumber SMS onward to 6+), and update "Last Updated".
Purpose: the Stripe checkout links for Mindy MCP plans say "Unused credits carry forward"; the current terms say nothing about credits.
Required before turning on the Terms of Service checkbox on the 15 Mindy checkout links.

---

## 5. Mindy Credits

Some Mindy features, including Mindy tools used inside AI assistants such as Claude or ChatGPT, use credits. By purchasing or using credits, you agree to the following:

**How credits are issued**
- Monthly plans add your plan's credits each time your monthly payment is processed.
- Annual plans add the full year of credits at once, when your annual payment is processed.
- Mindy Pro includes a monthly credit allowance, added each billing month while your subscription is active.
- One-time top-ups add credits when the payment is processed.
- New accounts may receive a one-time allotment of free credits when they first connect.

**How credits are used**
- Each tool uses a set number of credits per request. The current cost of each tool is shown in your Mindy account. We may change tool costs going forward; changes do not affect credits already used.
- Credits are used only when a request completes successfully. Requests that fail are not charged.

**Unused credits**
- Credits on your individual account do not expire and carry forward from month to month, including across plan renewals.
- Team plans use a shared credit pool. Each billing month the pool is refreshed up to your plan's monthly allowance; unused pooled credits do not accumulate beyond that allowance.

**Cancellation**
- If you cancel a subscription, no new credits are added after your current billing period ends. Credits already on your individual account remain available while your account remains open.

**Refunds and value**
- Credits are part of a digital service, have no cash value, and are not refundable, consistent with Section 3.
- Credits may not be sold or transferred to another person. At our discretion, we may move credits between accounts that belong to the same customer.
- Free, promotional, or complimentary credits may be changed or withdrawn at any time.

---

## Facts behind each statement (verified 2026-10-24 against origin/main and the live ledger)
- Monthly/annual grants per paid invoice, annual = 12x upfront: `src/lib/mcp/packages.ts` SUBSCRIPTION_PLANS + `subscriptionGrantForPriceId`.
- Pro monthly allowance: `PRO_MONTHLY_CREDITS` (1,500 default) via `pro_monthly` / `app_tier_pro` grants.
- Top-ups: `refill` package, 1,000 credits / $119.
- Free credits on first connect: `SIGNUP_CREDITS` (100 default), `grantSignupCreditsIfFirst`.
- Charged only on success: `src/lib/mcp/metered.ts` "debit on success only".
- No expiry on individual balances: no code path expires or zeroes a personal balance; ledger shows balances accumulating across months (e.g. a Pro customer 250 to 3,500).
- Team pools refresh to a ceiling: `mcp_replenish_pool(..., ceiling, 'pool_monthly')`.
- Same-customer moves: `admin_transfer_out` / `admin_grant` ledger pairs (2026-08-26, 2026-08-27, 2026-10-24).
- Complimentary adjustments: `comp_reset`, `member_credit_reset` (July 2026, comp/member accounts only).
- Tool cost changes: e.g. capability_market_match repriced 100 to 50 credits on 2026-09-08.

## Decisions for Eric (the draft takes the current behavior; change if the policy should differ)
1. Credits after cancellation: draft says they stay usable while the account is open (today's behavior). Alternative: expire after N months of no active subscription.
2. "Do not expire": draft promises this for individual balances. If you might ever want expiry, say "carry forward while your account remains open" instead of "do not expire".
3. Team pool wording: confirm "refreshed up to your plan's monthly allowance" matches how you sell Team.
