# Stripe cancellations deferred by the private account registry

When the advocate registry is unknown, the signed webhook keeps the membership access decision pending and answers 503 so Stripe redelivers. Stripe retries for about 3 days, so each deferral also leaves a durable record (`src/lib/billing/deferred-cancellations.ts`). A completing redelivery removes it, so what remains is the open backlog.

- **Primary store, KV:** key `stripe:deferred-cancellation:<live|test>:<event-id>`, written once per event (`nx`). It holds Stripe IDs, the kind and the event timestamp. No email or payment data.
- **Fallback store, Supabase:** if the KV write fails, an `access_grants` row with `capability = stripe_cancellation_deferred`, `action = deferred`, and the same fields in `metadata`. It also carries the customer email because the column is required. The completing redelivery writes a matching `action = deferred_resolved` row.
- If neither store takes the write, the webhook still answers 503 and logs `deferred cancellation record was not persisted` with the event ID.

A failed Pro or Team revocation WRITE (as opposed to a registry deferral) is never acknowledged either: the webhook answers 500 `revocation_incomplete` and Stripe redelivers. The independent FHC revocation still runs first on every delivery.

## Reconcile after an outage

1. Restore the registry configuration.
2. List the backlog with `listOpenDeferredCancellations` (both stores, deduplicated by mode and event ID, oldest first). An `ok: false` result means a store could not be read: treat it as unknown, never as empty.
3. For each entry, verify the event and subscription in the matching Stripe mode. Confirm the webhook completed the decision (the record is gone) or use the approved replay procedure on that event.
4. For an event outside Stripe's replay window, verify current entitlement sources and route the manual access decision through the release controller.
5. Search webhook logs covering the outage for `deferred cancellation record was not persisted` and reconcile each logged event ID against Stripe. Use Stripe webhook delivery history to recover IDs if application logs have expired.
