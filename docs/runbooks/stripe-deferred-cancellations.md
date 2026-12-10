# Stripe cancellations deferred by the private account registry

When the advocate registry is unknown, the signed webhook keeps the membership access decision pending and answers 503 so Stripe redelivers. Stripe retries for about 3 days, so each deferral also leaves a durable record (`src/lib/billing/deferred-cancellations.ts`). A completing redelivery removes it, so what remains is the open backlog.

- **Primary store, KV:** key `stripe:deferred-cancellation:<live|test>:<event-id>`, written once per event (`nx`). It holds Stripe IDs, the kind and the event timestamp. No email or payment data.
- **Fallback store, Supabase:** if the KV write fails, an `access_grants` row with `capability = stripe_cancellation_deferred`, `action = deferred`, and the same fields in `metadata`. It also carries the customer email because the column is required. The completing redelivery writes a matching `action = deferred_resolved` row.
- If neither store takes the write, the webhook still answers 503 and logs `deferred cancellation record was not persisted` with the event ID.

A failed Pro or Team revocation WRITE (as opposed to a registry deferral) is never acknowledged either: the webhook answers 500 `revocation_incomplete` and Stripe redelivers. The independent FHC revocation still runs first on every delivery.

## Daily reconciliation (no per-event step to remember)

`sync-stripe-cache` runs `src/lib/billing/deferred-cancellation-reconcile-run.ts` every day. It lists every open record across both stores and confirms each against Stripe in the matching mode:

| Outcome | Meaning | Effect |
|---|---|---|
| `moot` | the subscription is no longer ended in Stripe | record cleared |
| `pending` | open for under 24 hours; Stripe is still redelivering | none |
| `at_risk` | open for 24 hours or more, decision never completed | run fails (non-2xx) and ops is paged |
| `expired` | open past Stripe's 72 hour window, or no event timestamp | run fails and ops is paged |
| `unknown` | Stripe could not be read, or the subscription is missing | run fails and ops is paged |

Only **live-mode** records gate the run. `sync-stripe-cache` is a live job, so a `test`-mode record (a Stripe test webhook that reached the shared stores, for example from a preview) is counted as `outOfScope` in the cron result and otherwise left alone: it is never read from Stripe, never cleared, and never fails the run or pages. A missing `STRIPE_TEST_SECRET_KEY` or an aged test record therefore cannot turn the live cron red. Review test records by hand with `listOpenDeferredCancellations` and clear them with `resolveDeferredCancellation('test', <event-id>, ...)` when they are no longer wanted.

A store that cannot be listed also fails the run. Unknown is never reported as "nothing open". The page lists event and subscription IDs only (the immediate `registry_unavailable_retry` alert is IDs only too; store errors in it have any email address removed), once per UTC day and again whenever the set of unresolved events changes.

A deferral that NO store accepted is not covered by the daily page: it pages immediately under `stripe_webhook_registry_unavailable_retry_unpersisted`, one page per event ID, naming the event so it can be reconciled from Stripe.

## Reconcile after an outage

1. Restore the registry configuration.
2. The next daily run lists the backlog (or call `listOpenDeferredCancellations` yourself: both stores, deduplicated by mode and event ID, oldest first; the fallback table is read in pages past PostgREST's 1,000-row cap and an unreadable or runaway table is `ok: false`, never truncated). An `ok: false` result means a store could not be read: treat it as unknown, never as empty.
3. For each entry, verify the event and subscription in the matching Stripe mode. Confirm the webhook completed the decision (the record is gone) or use the approved replay procedure on that event.
4. For an event outside Stripe's replay window, verify current entitlement sources and route the manual access decision through the release controller.
5. Search webhook logs covering the outage for `deferred cancellation record was not persisted` and reconcile each logged event ID against Stripe. Use Stripe webhook delivery history to recover IDs if application logs have expired.
