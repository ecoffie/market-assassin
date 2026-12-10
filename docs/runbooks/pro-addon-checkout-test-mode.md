# Runbook — Pro + credit add-on checkout: what is proven, what needs a live Stripe TEST-mode check

Applies to the combined checkout (`POST /api/checkout/pro-credits`) and the in-app add-on checkout
(`POST /api/app/billing/pro-addon-checkout`, logic in `src/lib/billing/pro-addon-checkout.ts`).

Approved pricing (Eric, 2026-12-06): add-ons at the standalone credit-plan prices, no bundle discount.
Pro + 3,000 credits = $398/mo ($149 + $249). Add-on credits start when the trial converts.

## Proven in CI with Stripe mocked

| Step | Test |
|---|---|
| Combined session: Pro first, add-on second, 14-day trial, `metadata.tier`, anonymous return to `/app/signup?paid=1` | `src/app/api/checkout/pro-credits/route.unit.test.ts`, `return-path.unit.test.ts` |
| Completed subscription is read back by Billing as one app subscription, $398/mo, add-on listed as owned | `src/app/api/checkout/pro-credits/return-path.unit.test.ts` |
| `checkout.session.completed` for the API-created session grants Pro from `metadata.tier`; the in-app standalone add-on session grants no Pro access | `src/app/api/stripe-webhook/pro-credits-addon.unit.test.ts` |
| Trial-start invoice ($0 add-on line) grants no add-on credits; first paid invoice and early upgrade (`subscription_update`) do | `src/lib/mcp/stripe-subscription.unit.test.ts` |
| A stale Billing tab cannot buy an owned add-on: the server re-reads Stripe (own + linked emails, all non-dead statuses), answers 409, creates nothing; repeats are identical | `src/lib/billing/pro-addon-checkout.unit.test.ts`, `src/components/billing/ProCreditAddons.unit.test.tsx`, `return-path.unit.test.ts` |
| Any unreadable step (linked emails, customers, subscriptions, items, open sessions) refuses with 503 and creates nothing | `pro-addon-checkout.unit.test.ts`, `src/app/api/app/billing/pro-addon-checkout/route.unit.test.ts` |
| At most one open add-on session survives: simultaneous monthly + annual (or same-interval) clicks reconcile after create (oldest wins, the rest expire, the loser retries); same-minute monthly → annual → monthly never returns an expired URL (no idempotency key is used); open sessions are found and expired on every customer behind the caller's emails; the session attaches to the customer holding the subscription | `pro-addon-checkout.unit.test.ts` |
| A standalone $99/mo Entry add-on session grants neither `access_briefings` nor `access_coach_addon`; a real Coach Mode add-on still sets the flag | `src/app/api/stripe-webhook/pro-credits-addon.unit.test.ts` |

## NOT proven: needs a live Stripe TEST-mode run (test keys, a Vercel preview, never production)

Mocks cannot show what Stripe itself does. Do these on a preview deployment with test keys and
Stripe CLI event forwarding to the preview webhook. Record the session, subscription and event ids.

1. **Hosted checkout, combined.** Open `/pricing` signed out, pick +3,000, start the trial, pay with
   test card `4242 4242 4242 4242`. Expect "14 days free, then $398.00 per month" and two lines.
2. **Browser return.** Stripe returns to `/app/signup?paid=1`; the signup form opens for the paid email;
   after signup, Billing shows Pro and "+3,000 credits" as owned.
3. **Webhook delivery with a real signature.** `checkout.session.completed` returns 200 and Pro access
   is granted from `metadata.tier`; `invoice.paid` for the $0 trial invoice grants no add-on credits.
4. **Second checkout unavailable.** In a Billing tab opened BEFORE step 1 completed (stale), click
   "Add +3,000": expect the "already have this add-on" message and no Stripe redirect. Click an
   add-on you do not own: expect a Stripe checkout on the same customer.
5. **Concurrent / outstanding.** Click the same add-on twice quickly, and again after returning from
   Stripe without paying: the same session URL each time. Switch monthly to annual and back: only one
   session is ever open in Stripe, the others show as expired, and the URL you are sent to opens.
   Repeat with a customer that has a duplicate record or a linked email.
6a. **No Coach Mode flag.** Buy the +500 ($99/mo) add-on as a Pro member: `user_profiles.access_coach_addon`
   stays false and the Pro flags are unchanged.
6. **Trial conversion.** Advance the subscription's test clock past the trial: the add-on's 3,000 credits
   are granted on the first paid invoice, once.
7. **Pro price lookup.** The Mindy app product has exactly one active $149/mo and one $1,490/yr
   recurring price (else set `STRIPE_PRO_PRICE_MONTHLY` / `STRIPE_PRO_PRICE_ANNUAL`).

## Known limits

- A reusable Stripe Payment Link for each add-on still exists (it is the standalone credit plan on
  `/mcp/pricing`). Anyone holding that URL can pay on it; only checkouts created by the app are guarded.
- Ownership is read from Stripe at click time. Two checkouts that were both OPEN before either was paid
  are prevented only when they are created through this endpoint (shared session, expired sibling).
- There is no cross-request lock. Concurrency is handled by reconciliation: a loser's URL is never
  returned, but a URL handed to a tab that then loses a race (same-second creation) can be expired.
