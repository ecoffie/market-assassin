/**
 * Process-local proof that a Request to /api/admin/backfill-stripe was created in-process by
 * /api/cron/sync-stripe-cache after authenticating the caller.
 *
 * Avoids passing ADMIN_PASSWORD through URL query strings or Fetch headers (which can be logged
 * or reflected in Node header-validation exceptions) and cannot be forged by any external HTTP
 * request.
 */
const internalRequests = new WeakSet<Request>();

export function createInternalBackfillRequest(type: 'customers' | 'subscriptions' | 'subscriptions-fast'): Request {
  const req = new Request(
    `https://internal.mindy/api/admin/backfill-stripe?mode=backfill&type=${encodeURIComponent(type)}`,
  );
  internalRequests.add(req);
  return req;
}

export function isInternalBackfillRequest(req: Request): boolean {
  return internalRequests.has(req);
}
